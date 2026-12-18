import { inArray } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createDb, fieldOptions, opportunityMiningConfig, tenants } from "@weave-order/db";
import type { Db } from "@weave-order/db";
import type { MemberRole } from "@weave-order/schema";
import type { DatabaseProbe } from "@weave-order/test-support";
import { probeDatabase } from "@weave-order/test-support";
import { createKernel } from "../src/kernel";
import type { Kernel, KernelContext } from "../src/kernel";

/**
 * 挖掘关键词配置（s-020 商机挖掘闭环第一环）的内核集成验收（真实 PostgreSQL）。
 *
 * 覆盖：读写往返、空 / 超限校验、重复词去重、租户隔离、能力闸。
 * 读路径的「未配置 = 空数组」是前端弹配置面板的依据，必须有真实库兜住。
 * 本地离线可跳过，CI 下库不可用直接失败（WAN-320）。
 */
const DATABASE_URL =
  process.env.DATABASE_URL ?? "postgres://weave:weave@localhost:5433/weave_order";

const OWNER: KernelContext = { actor: { type: "HUMAN", id: "mining-owner", role: "OWNER" } };
const VIEWER: KernelContext = { actor: { type: "HUMAN", id: "mining-viewer", role: "VIEWER" } };
const NO_READ: KernelContext = {
  actor: { type: "HUMAN", id: "mining-no-read", role: "UNKNOWN" as MemberRole },
};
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
    checkSql: "SELECT to_regclass('public.opportunity_mining_config') IS NOT NULL AS exists",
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
    // 按外键顺序清理：配置 → 租户开通预置的字段选项 → 租户。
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
    { slug: `mining-${suffix()}`, name: "挖掘配置集成测试公司", casdoorOrg: `mining-${suffix()}` },
    SYSTEM,
  );
  createdTenantIds.push(tenant.id);
  return { kernel: createKernel(conn, undefined, { tenantId: tenant.id }), tenantId: tenant.id };
}

function expectDenied(promise: Promise<unknown>, code = "PERMISSION_DENIED"): Promise<void> {
  return expect(promise).rejects.toMatchObject({ code });
}

describe("挖掘关键词配置（集成）", () => {
  it("没配置过的租户读出空关键词：前端据此先弹配置面板", async (ctx) => {
    if (!database.require(ctx)) return;
    const { kernel } = await isolatedKernel();
    expect((await kernel.opportunities.miningConfig(OWNER)).keywords).toEqual([]);
  });

  it("保存后读回同一组关键词；重复词只留一个、空白被裁掉", async (ctx) => {
    if (!database.require(ctx)) return;
    const { kernel } = await isolatedKernel();
    const saved = await kernel.opportunities.saveMiningConfig(
      { keywords: [" 针织面料 ", "越南采购商", "针织面料"] },
      OWNER,
    );
    expect(saved.keywords).toEqual(["针织面料", "越南采购商"]);
    expect((await kernel.opportunities.miningConfig(OWNER)).keywords).toEqual([
      "针织面料",
      "越南采购商",
    ]);
  });

  it("空数组与超过 10 个的关键词都被拒，且不落库", async (ctx) => {
    if (!database.require(ctx)) return;
    const { kernel } = await isolatedKernel();
    await expect(kernel.opportunities.saveMiningConfig({ keywords: [] }, OWNER)).rejects.toThrow();
    await expect(
      kernel.opportunities.saveMiningConfig(
        { keywords: Array.from({ length: 11 }, (_, index) => `词${index}`) },
        OWNER,
      ),
    ).rejects.toThrow();
    // 拒绝之后库里仍然没有配置行。
    expect((await kernel.opportunities.miningConfig(OWNER)).keywords).toEqual([]);
  });

  it("配置按租户隔离：别的租户读不到，也改不掉这一行", async (ctx) => {
    if (!database.require(ctx)) return;
    const first = await isolatedKernel();
    const second = await isolatedKernel();
    await first.kernel.opportunities.saveMiningConfig({ keywords: ["针织面料"] }, OWNER);

    expect((await second.kernel.opportunities.miningConfig(OWNER)).keywords).toEqual([]);
    await second.kernel.opportunities.saveMiningConfig({ keywords: ["梭织坯布"] }, OWNER);
    expect((await first.kernel.opportunities.miningConfig(OWNER)).keywords).toEqual(["针织面料"]);
  });

  it("能力闸：无 opportunity.read 读不到，无 opportunity.convert 存不了", async (ctx) => {
    if (!database.require(ctx)) return;
    const { kernel } = await isolatedKernel();
    await expectDenied(kernel.opportunities.miningConfig(NO_READ));
    await expectDenied(kernel.opportunities.saveMiningConfig({ keywords: ["针织面料"] }, VIEWER));
  });
});
