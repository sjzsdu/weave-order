import { Pool } from "pg";
import { eq } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createDb, quotes } from "@weave-order/db";
import type { Db } from "@weave-order/db";
import { createKernel } from "../src/kernel";
import type { Kernel, KernelContext } from "../src/kernel";
import { LocalStubEmbeddingProvider } from "../src/platform/embedding";

/**
 * WAN-380：报价过期状态必须全局一致（真实 PG）。
 *
 * 过期是时间事实，不落库（产品契约 §3「过期按时间判定，不依赖状态落库」）。
 * 读取一律现算，于是「列表 / 详情 / 分享 / 事项 / 待办队列」如果各自判断，
 * 就会各说各话：列表写着「已发出」，「已过期」tab 却是空的，待办里还挂着
 * 一张永远批不了的单。这条用例把五个读口径钉在同一份时间事实上。
 */
const DATABASE_URL =
  process.env.DATABASE_URL ?? "postgres://weave:weave@localhost:5433/weave_order";
const SYSTEM: KernelContext = { actor: { type: "SYSTEM", id: "expiry-bootstrap" } };
const OWNER: KernelContext = { actor: { type: "HUMAN", id: "expiry-owner", role: "OWNER" } };

let pool: Pool | null = null;
let db: Db | null = null;
let available = false;
const createdTenants: string[] = [];
const suffix = () => `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`;

beforeAll(async () => {
  pool = new Pool({ connectionString: DATABASE_URL, connectionTimeoutMillis: 1500, max: 3 });
  try {
    const check = await pool.query<{ exists: boolean }>(
      "SELECT to_regclass('public.quotes') IS NOT NULL AS exists",
    );
    available = check.rows[0]?.exists === true;
    if (available) db = createDb(DATABASE_URL).db;
  } catch {
    available = false;
  }
});

afterAll(async () => {
  if (pool && available && createdTenants.length > 0) {
    await pool.query("DELETE FROM quote_items WHERE tenant_id = ANY($1::uuid[])", [createdTenants]);
    await pool.query("DELETE FROM quotes WHERE tenant_id = ANY($1::uuid[])", [createdTenants]);
    await pool.query("DELETE FROM items WHERE tenant_id = ANY($1::uuid[])", [createdTenants]);
    await pool.query("DELETE FROM customer_contacts WHERE tenant_id = ANY($1::uuid[])", [
      createdTenants,
    ]);
    await pool.query("DELETE FROM customer_contexts WHERE tenant_id = ANY($1::uuid[])", [
      createdTenants,
    ]);
    await pool.query("DELETE FROM customers WHERE tenant_id = ANY($1::uuid[])", [createdTenants]);
    await pool.query("DELETE FROM samples WHERE tenant_id = ANY($1::uuid[])", [createdTenants]);
    await pool.query("DELETE FROM tenants WHERE id = ANY($1::uuid[])", [createdTenants]);
  }
  await pool?.end();
});

async function isolatedTenant(id: string) {
  if (!db) throw new Error("数据库不可用");
  const owner = createKernel(db);
  const tenant = await owner.tenancy.createTenant(
    { slug: `expiry-${id}-${suffix()}`, name: `Expiry ${id}`, casdoorOrg: `expiry-${id}` },
    SYSTEM,
  );
  createdTenants.push(tenant.id);
  const kernel = createKernel(db, new LocalStubEmbeddingProvider(), { tenantId: tenant.id });
  return { tenant, kernel };
}

/**
 * 造三张单：一张过期的草稿、一张过期的已发出、一张都在有效期内的草稿。
 * 过期靠改 `expires_at` 造 —— 账本里永远只有 DRAFT / SENT / REJECTED。
 */
async function seedQuotes(kernel: Kernel, db: Db) {
  const customer = await kernel.customers.create(
    { code: `EX-C-${suffix()}`, name: "过期口径客户" },
    OWNER,
  );
  const sample = await kernel.samples.create(
    {
      code: `EX-S-${suffix()}`,
      name: "过期口径面料",
      unit: "meter",
      costFloor: { amount: 1200, currency: "CNY" },
    },
    OWNER,
  );
  const item = await kernel.items.create(
    { customerId: customer.id, sampleId: sample.id, quantity: { value: 100, unit: "meter" } },
    OWNER,
  );
  const itemId = item.item!.id;

  const make = async (validityDays: number) =>
    kernel.quotes.createForItem(
      itemId,
      { unitPrice: { amount: 1800, currency: "CNY" }, validityDays },
      OWNER,
    );

  const expiredDraft = await make(14);
  const expiredSent = await make(14);
  const confirmed = await kernel.quotes.confirmDraft(
    expiredSent.draft.id,
    OWNER,
    expiredSent.version,
    "expiry-confirm-1",
  );
  expect(confirmed.status).toBe("SENT");
  const freshDraft = await make(14);

  // 把有效期挪到过去：账本状态不变，读取口径必须自己算出「已过期」。
  const past = new Date(Date.now() - 86_400_000);
  await db.update(quotes).set({ expiresAt: past }).where(eq(quotes.id, expiredDraft.draft.id));
  await db.update(quotes).set({ expiresAt: past }).where(eq(quotes.id, expiredSent.draft.id));

  return { itemId, expiredDraft, expiredSent, freshDraft };
}

describe("报价过期状态全局一致（WAN-380）", () => {
  it("详情与列表都按 expiresAt 现算，过期就是已过期", async (ctx) => {
    if (!available || !db) return ctx.skip();
    const { kernel } = await isolatedTenant("detail");
    const { expiredDraft, expiredSent, freshDraft } = await seedQuotes(kernel, db);

    expect((await kernel.quotes.get(expiredDraft.draft.id)).status).toBe("EXPIRED");
    expect((await kernel.quotes.get(expiredSent.draft.id)).status).toBe("EXPIRED");
    expect((await kernel.quotes.get(freshDraft.draft.id)).status).toBe("DRAFT");

    // 审批视图与列表同口径：不能一个说「已过期」另一个说「已发出」。
    expect((await kernel.quotes.getApprovalView(expiredSent.draft.id, OWNER)).status).toBe(
      "EXPIRED",
    );

    const all = await kernel.quotes.listWorkbench({ limit: 50 }, OWNER);
    const byId = new Map(all.items.map((item) => [item.id, item]));
    expect(byId.get(expiredDraft.draft.id)?.status).toBe("EXPIRED");
    expect(byId.get(expiredSent.draft.id)?.status).toBe("EXPIRED");
    expect(byId.get(freshDraft.draft.id)?.status).toBe("DRAFT");
    // 过期单不再占用「待你决定」的位置。
    expect(byId.get(expiredDraft.draft.id)?.pendingApproval).toBe(false);
  }, 30_000);

  it("「已过期」tab 能筛出真实过期单，「已发出」tab 不再含过期单", async (ctx) => {
    if (!available || !db) return ctx.skip();
    const { kernel } = await isolatedTenant("tabs");
    const { expiredDraft, expiredSent, freshDraft } = await seedQuotes(kernel, db);

    const expired = await kernel.quotes.listWorkbench({ status: "EXPIRED", limit: 50 }, OWNER);
    const expiredIds = expired.items.map((item) => item.id);
    expect(expiredIds).toContain(expiredDraft.draft.id);
    expect(expiredIds).toContain(expiredSent.draft.id);
    expect(expiredIds).not.toContain(freshDraft.draft.id);

    const sent = await kernel.quotes.listWorkbench({ status: "SENT", limit: 50 }, OWNER);
    expect(sent.items.map((item) => item.id)).not.toContain(expiredSent.draft.id);

    const draft = await kernel.quotes.listWorkbench({ status: "DRAFT", limit: 50 }, OWNER);
    expect(draft.items.map((item) => item.id)).not.toContain(expiredDraft.draft.id);
    expect(draft.items.map((item) => item.id)).toContain(freshDraft.draft.id);
  }, 30_000);

  it("过期草稿不进待办队列：批不了的单不该占着「等你决定」", async (ctx) => {
    if (!available || !db) return ctx.skip();
    const { kernel } = await isolatedTenant("queue");
    const { expiredDraft, freshDraft } = await seedQuotes(kernel, db);

    const pending = await kernel.quotes.list(50, OWNER, { pendingOnly: true });
    const pendingIds = pending.map((item) => item.id);
    expect(pendingIds).not.toContain(expiredDraft.draft.id);
    expect(pendingIds).toContain(freshDraft.draft.id);
    expect(pending.find((item) => item.id === expiredDraft.draft.id)?.pending).toBeUndefined();
  }, 30_000);

  it("过期报价不能再确认，但已定稿过的事项仍算有业务结果", async (ctx) => {
    if (!available || !db) return ctx.skip();
    const { kernel } = await isolatedTenant("confirm");
    const { itemId, expiredDraft, expiredSent } = await seedQuotes(kernel, db);

    // 过期价不能对客户生效：过期草稿的确认被内核拒绝（账本状态仍是 DRAFT，
    // 所以拦下它的是有效期这一关，而不是状态这一关）。
    await expect(
      kernel.quotes.confirmDraft(expiredDraft.draft.id, OWNER, expiredDraft.version, "expiry-1"),
    ).rejects.toSatisfy(
      (error: unknown) =>
        typeof error === "object" &&
        error !== null &&
        (error as { details?: { reason?: string } }).details?.reason === "QUOTE_EXPIRED",
    );

    // 已确认过就算有可观察的业务结果：过期不改写历史，事项照样能完成。
    const completed = await kernel.items.complete(itemId, OWNER);
    expect(completed.item.status).toBe("COMPLETED");

    // 而过期这件事在读取侧仍然成立：同一张已发出的单对外显示已过期。
    expect((await kernel.quotes.get(expiredSent.draft.id)).status).toBe("EXPIRED");
  }, 30_000);
});
