import { inArray } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  createDb,
  customerContacts,
  customerContexts,
  customers,
  fieldOptions,
  opportunityMiningState,
  opportunities,
  tenants,
} from "@weave-order/db";
import type { Db } from "@weave-order/db";
import type { MemberRole } from "@weave-order/schema";
import type { DatabaseProbe } from "@weave-order/test-support";
import { probeDatabase } from "@weave-order/test-support";
import { createKernel } from "../src/kernel";
import type { Kernel, KernelContext } from "../src/kernel";
import type { OpportunityMiningDeps } from "../src/kernel/opportunity-mining";

/**
 * 商机最小接口的内核集成验收（真实 PostgreSQL）。
 *
 * 覆盖 review 第 3 条：权限闸（读 / 写）、租户隔离、状态机单向性、
 * 以及 v1 stub「开始挖掘不能锁进无出口的 active=true 终态」。
 * 本地离线可跳过，CI 下库不可用直接失败（WAN-320）。
 */
const DATABASE_URL =
  process.env.DATABASE_URL ?? "postgres://weave:weave@localhost:5433/weave_order";

const OWNER: KernelContext = { actor: { type: "HUMAN", id: "opp-owner", role: "OWNER" } };
const VIEWER: KernelContext = { actor: { type: "HUMAN", id: "opp-viewer", role: "VIEWER" } };
const NO_READ: KernelContext = {
  actor: { type: "HUMAN", id: "opp-no-read", role: "UNKNOWN" as MemberRole },
};
const SYSTEM: KernelContext = { actor: { type: "SYSTEM", id: "opp-bootstrap" } };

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
    checkSql: "SELECT to_regclass('public.opportunities') IS NOT NULL AS exists",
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
    // 按外键顺序清理（与 contacts.integration.test.ts 一致）：
    // 商机 → 客户联系人/上下文 → 客户 → 租户开通预置的字段选项 → 租户。
    // 建客户会自动写 customer_contacts / customer_contexts，漏删会 23503。
    await db.delete(opportunityMiningState).where(inArray(opportunityMiningState.tenantId, ids));
    await db.delete(opportunities).where(inArray(opportunities.tenantId, ids));
    await db.delete(customerContacts).where(inArray(customerContacts.tenantId, ids));
    await db.delete(customerContexts).where(inArray(customerContexts.tenantId, ids));
    await db.delete(customers).where(inArray(customers.tenantId, ids));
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
    { slug: `opp-${suffix()}`, name: "商机集成测试公司", casdoorOrg: `opp-${suffix()}` },
    SYSTEM,
  );
  createdTenantIds.push(tenant.id);
  return { kernel: createKernel(conn, undefined, { tenantId: tenant.id }), tenantId: tenant.id };
}

async function seedOpportunity(tenantId: string, companyName = "无锡恒力织造有限公司") {
  const [row] = await requireDb()
    .insert(opportunities)
    .values({ tenantId, companyName, source: "公开信息", reason: "匹配理由", status: "open" })
    .returning();
  return row!;
}

function expectDenied(promise: Promise<unknown>, code = "PERMISSION_DENIED"): Promise<void> {
  return expect(promise).rejects.toMatchObject({ code });
}

describe("商机内核接口（集成）", () => {
  it("无 opportunity.read 的成员读列表与挖掘状态一律 403", async (ctx) => {
    if (!database.require(ctx)) return;
    const { kernel } = await isolatedKernel();
    await expectDenied(kernel.opportunities.list(undefined, NO_READ));
    await expectDenied(kernel.opportunities.miningStatus(NO_READ));
  });

  it("缺 opportunity.convert 的成员（VIEWER）不能忽略 / 转客户 / 启动挖掘", async (ctx) => {
    if (!database.require(ctx)) return;
    const { kernel, tenantId } = await isolatedKernel();
    const row = await seedOpportunity(tenantId);
    const customer = await kernel.customers.create(
      { code: `C-${suffix()}`, name: "同租户客户", contactName: "张三" },
      OWNER,
    );

    await expectDenied(kernel.opportunities.ignore(row.id, VIEWER));
    await expectDenied(kernel.opportunities.convert(row.id, { customerId: customer.id }, VIEWER));
    await expectDenied(kernel.opportunities.startMining(VIEWER));
  });

  it("忽略与转客户改状态；已处理条目重复操作被拒", async (ctx) => {
    if (!database.require(ctx)) return;
    const { kernel, tenantId } = await isolatedKernel();
    const ignored = await seedOpportunity(tenantId, "忽略测试公司");
    const converted = await seedOpportunity(tenantId, "转客户测试公司");
    const customer = await kernel.customers.create(
      { code: `C-${suffix()}`, name: "转化客户", contactName: "李四" },
      OWNER,
    );

    expect((await kernel.opportunities.ignore(ignored.id, OWNER)).status).toBe("ignored");
    const done = await kernel.opportunities.convert(
      converted.id,
      { customerId: customer.id },
      OWNER,
    );
    expect(done).toMatchObject({ status: "converted", customerId: customer.id });

    // 三态单向：converted/ignored 不能再被处理。
    await expectDenied(kernel.opportunities.ignore(converted.id, OWNER), "KERNEL_REJECTED");
    await expectDenied(
      kernel.opportunities.convert(ignored.id, { customerId: customer.id }, OWNER),
      "KERNEL_REJECTED",
    );
  });

  it("转客户带其它租户 customerId 被拒，商机保持 open", async (ctx) => {
    if (!database.require(ctx)) return;
    const { kernel, tenantId } = await isolatedKernel();
    const other = await isolatedKernel();
    const row = await seedOpportunity(tenantId);
    const foreignCustomer = await other.kernel.customers.create(
      { code: `C-${suffix()}`, name: "别的租户客户", contactName: "王五" },
      OWNER,
    );

    await expectDenied(
      kernel.opportunities.convert(row.id, { customerId: foreignCustomer.id }, OWNER),
      "RESOURCE_NOT_FOUND",
    );
    const list = await kernel.opportunities.list(undefined, OWNER);
    expect(list.opportunities.find((item) => item.id === row.id)?.status).toBe("open");
  });

  it("入队挖掘任务（s-020）：active=true 且运行中重复入队被拒，跑完解锁", async (ctx) => {
    if (!database.require(ctx)) return;
    const { kernel } = await isolatedKernel();
    // 没配关键词先被拒（前端据此弹配置面板），落不了任务行。
    await expect(kernel.opportunities.startMining(OWNER)).rejects.toMatchObject({
      code: "KERNEL_REJECTED",
      details: { reason: "MINING_NOT_CONFIGURED" },
    });
    await kernel.opportunities.saveMiningConfig({ keywords: ["针织面料"] }, OWNER);

    const started = await kernel.opportunities.startMining(OWNER);
    expect(started).toMatchObject({ active: true, found: 0, error: null });
    expect(started.lastRunAt).not.toBeNull();
    // 运行中重复入队被拒（并发闸）；管道跑完后解锁。
    await expect(kernel.opportunities.startMining(OWNER)).rejects.toMatchObject({
      code: "KERNEL_REJECTED",
      details: { reason: "MINING_ALREADY_ACTIVE" },
    });
    await kernel.opportunities.executeMining(emptyChannel());
    expect((await kernel.opportunities.startMining(OWNER)).active).toBe(true);
  });

  it("挖掘中徽章数与该页签条目数同源：active 时等于 open 条数", async (ctx) => {
    if (!database.require(ctx)) return;
    const { kernel, tenantId } = await isolatedKernel();
    await seedOpportunity(tenantId, "公司 A");
    await seedOpportunity(tenantId, "公司 B");
    const ignored = await seedOpportunity(tenantId, "公司 C");
    await kernel.opportunities.ignore(ignored.id, OWNER);

    // 直接模拟管道运行态（v1 stub 自己不会置 active=true）。
    await requireDb()
      .insert(opportunityMiningState)
      .values({ tenantId, active: true, found: 1 })
      .onConflictDoUpdate({
        target: opportunityMiningState.tenantId,
        set: { active: true, found: 1 },
      });

    const list = await kernel.opportunities.list(undefined, OWNER);
    const miningRows = list.opportunities.filter((item) => item.status === "open");
    expect(list.counts.mining).toBe(miningRows.length);
    expect(list.counts.mining).toBe(2); // found=1 不参与徽章计数

    // 管道跑完（active=false）后该页签为空，徽章同为 0。
    await kernel.opportunities.saveMiningConfig({ keywords: ["针织面料"] }, OWNER);
    await kernel.opportunities.startMining(OWNER);
    await kernel.opportunities.executeMining(emptyChannel());
    const settled = await kernel.opportunities.list(undefined, OWNER);
    expect(settled.counts.mining).toBe(0);
  });
});

/** 空渠道：管道入队后不产出任何线索，只驱动状态机走完一轮。 */
function emptyChannel(): OpportunityMiningDeps {
  return {
    search: { name: "empty", search: () => Promise.resolve([]) },
    extract: () => Promise.resolve([]),
  };
}
