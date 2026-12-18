import { inArray } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  createDb,
  fieldOptions,
  opportunityMiningConfig,
  opportunityMiningState,
  opportunities,
  tenants,
} from "@weave-order/db";
import type { Db } from "@weave-order/db";
import type { DatabaseProbe } from "@weave-order/test-support";
import { probeDatabase } from "@weave-order/test-support";
import { createKernel } from "../src/kernel";
import type { Kernel, KernelContext } from "../src/kernel";
import type { OpportunityMiningDeps } from "../src/kernel/opportunity-mining";
import { HumanActorService } from "../src/http/human-actor.service";
import { OpportunityMiningService } from "../src/http/opportunity-mining.service";

/**
 * 挖掘 HTTP 组合根（s-020）的请求/后台分离验收（真实 PostgreSQL）。
 *
 * `start()` 必须在搜索/抽取**还没跑完时**就返回 active=true；之后轮询状态行
 * 要能看到 found 递增与最终 active=false。组合根在进 executor 前失败时，
 * runDetached 会吞异常，必须由组合根自己把 active 结算为 error。
 */
const DATABASE_URL =
  process.env.DATABASE_URL ?? "postgres://weave:weave@localhost:5433/weave_order";

const OWNER: KernelContext = { actor: { type: "HUMAN", id: "mining-owner", role: "OWNER" } };
const SYSTEM: KernelContext = { actor: { type: "SYSTEM", id: "mining-bootstrap" } };

let database!: DatabaseProbe;
let handle: ReturnType<typeof createDb> | null = null;
let db: Db | null = null;
const createdTenantIds: string[] = [];
const suffix = () => `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`;

beforeAll(async () => {
  database = await probeDatabase({
    envVar: "DATABASE_URL",
    label: "业务库 weave_order",
    url: DATABASE_URL,
    checkSql: "SELECT to_regclass('public.opportunity_mining_state') IS NOT NULL AS exists",
    hint: "先 `docker compose up -d`，再跑 `pnpm db:migrate`",
  });
  if (database.available) {
    handle = createDb(DATABASE_URL);
    db = handle.db;
  }
});

afterAll(async () => {
  if (db && createdTenantIds.length > 0) {
    const ids = [...createdTenantIds];
    await db.delete(opportunities).where(inArray(opportunities.tenantId, ids));
    await db.delete(opportunityMiningState).where(inArray(opportunityMiningState.tenantId, ids));
    await db.delete(opportunityMiningConfig).where(inArray(opportunityMiningConfig.tenantId, ids));
    await db.delete(fieldOptions).where(inArray(fieldOptions.tenantId, ids));
    await db.delete(tenants).where(inArray(tenants.id, ids));
  }
  await handle?.pool.end();
});

function requireDb(): Db {
  if (!db) throw new Error("数据库不可用");
  return db;
}

async function isolatedKernel(): Promise<{ kernel: Kernel; tenantId: string }> {
  const conn = requireDb();
  const owner = createKernel(conn);
  const tenant = await owner.tenancy.createTenant(
    {
      slug: `mining-http-${suffix()}`,
      name: "挖掘 HTTP 集成测试公司",
      casdoorOrg: `mining-http-${suffix()}`,
    },
    SYSTEM,
  );
  createdTenantIds.push(tenant.id);
  return { kernel: createKernel(conn, undefined, { tenantId: tenant.id }), tenantId: tenant.id };
}

/** dev 路径不需要真实 auth：无 authorization 时 HumanActorService 直接用 fallbackKernel。 */
function human(): HumanActorService {
  return new HumanActorService(undefined as never);
}

async function stateOf(tenantId: string) {
  const rows = await requireDb()
    .select()
    .from(opportunityMiningState)
    .where(inArray(opportunityMiningState.tenantId, [tenantId]))
    .limit(1);
  return rows[0];
}

async function waitFor<T>(read: () => Promise<T | undefined>, predicate: (value: T) => boolean) {
  const deadline = Date.now() + 2000;
  while (Date.now() < deadline) {
    const value = await read();
    if (value !== undefined && predicate(value)) return value;
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
  throw new Error("等待状态流转超时");
}

/** 测试替身：第二个关键词慢 250ms，用来观察「请求已返回、found 还在涨」的中间态。 */
class SlowMiningService extends OpportunityMiningService {
  constructor(
    kernel: Kernel,
    actor: HumanActorService,
    private readonly deps: OpportunityMiningDeps,
  ) {
    super(kernel, actor);
  }

  protected override buildDeps(): OpportunityMiningDeps {
    return this.deps;
  }
}

class BrokenDepsService extends OpportunityMiningService {
  protected override buildDeps(): OpportunityMiningDeps {
    throw new Error("模型配置解析失败（内部细节）");
  }
}

describe("挖掘组合根：请求/后台分离（集成）", () => {
  it("慢 provider 下 start() 立即返回 active=true，随后 found 递进并最终结算", async (ctx) => {
    if (!database.require(ctx)) return;
    const { kernel, tenantId } = await isolatedKernel();
    await kernel.opportunities.saveMiningConfig({ keywords: ["关键词一", "关键词二"] }, OWNER);
    const page = (name: string) => ({
      title: name,
      url: `https://example.com/${encodeURIComponent(name)}`,
      snippet: `${name} 求购纺织面料`,
    });
    const deps: OpportunityMiningDeps = {
      search: {
        name: "slow-search",
        search: ({ keyword }) =>
          keyword === "关键词一"
            ? Promise.resolve([page("一号公司")])
            : new Promise((resolve) => setTimeout(() => resolve([page("二号公司")]), 250)),
      },
      extract: ({ pages }) =>
        Promise.resolve(
          pages.map((item) => ({
            companyName: item.title,
            source: "公开搜索",
            reason: "公开求购信息与品类匹配",
          })),
        ),
    };
    const service = new SlowMiningService(kernel, human(), deps);

    const before = Date.now();
    const status = await service.start(undefined);
    expect(Date.now() - before).toBeLessThan(100);
    expect(status.active).toBe(true);

    const running = await waitFor(
      () => stateOf(tenantId),
      (state) => state.active && state.found === 1,
    );
    expect(running.error).toBeNull();
    const finished = await waitFor(
      () => stateOf(tenantId),
      (state) => !state.active && state.found === 2,
    );
    expect(finished.error).toBeNull();
    expect(finished.lastRunAt).not.toBeNull();
  });

  it("进 executor 前组装失败也会结算 error，不留 active 悬挂", async (ctx) => {
    if (!database.require(ctx)) return;
    const { kernel, tenantId } = await isolatedKernel();
    await kernel.opportunities.saveMiningConfig({ keywords: ["针织面料"] }, OWNER);
    const service = new BrokenDepsService(kernel, human());

    const status = await service.start(undefined);
    expect(status.active).toBe(true);
    const settled = await waitFor(
      () => stateOf(tenantId),
      (state) => !state.active && state.error !== null,
    );
    expect(settled.error).toContain("没有完成");
    expect(settled.error).not.toContain("内部细节");
  });
});
