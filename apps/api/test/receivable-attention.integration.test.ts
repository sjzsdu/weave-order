import { randomUUID } from "node:crypto";
import { Pool } from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createDb } from "@weave-order/db";
import type { Db } from "@weave-order/db";
import { createKernel } from "../src/kernel";
import type { Kernel, KernelContext } from "../src/kernel";
import { createApprovalService } from "../src/approval/approval.service";

/**
 * 待关注「待收款」摘要读法的集成验收（WAN-424）。
 *
 * 与仓库其它集成测试同款「无库探测」：没有本地 PostgreSQL 时整组跳过。
 * 断言的是账本口径，不是 SQL 写法：
 * - 未结笔数 / 逾期笔数 / 逾期天数与应收列表同源；
 * - 金额是未收余额（扣掉已登记回款），不是应收原额；
 * - 数据范围沿用 receivable.read 的 ownerScopeFilter（OWN 只看自己的客户）。
 */
const DATABASE_URL =
  process.env.DATABASE_URL ?? "postgres://weave:weave@localhost:5433/weave_order";

const SYSTEM: KernelContext = { actor: { type: "SYSTEM", id: "attention-bootstrap" } };
const HUMAN: KernelContext = { actor: { type: "HUMAN", id: "attention-owner", role: "OWNER" } };
const AGENT: KernelContext = { actor: { type: "AGENT", id: "attention-agent" } };

let pool: Pool | null = null;
let db: Db | null = null;
let available = false;
const suffix = () => `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`;
const createdTenants: string[] = [];

beforeAll(async () => {
  pool = new Pool({ connectionString: DATABASE_URL, connectionTimeoutMillis: 1500, max: 2 });
  try {
    const check = await pool.query<{ exists: boolean }>(
      "SELECT to_regclass('public.receivables') IS NOT NULL AS exists",
    );
    available = check.rows[0]?.exists === true;
    if (available) db = createDb(DATABASE_URL).db;
  } catch {
    available = false;
  }
});

afterAll(async () => {
  if (pool && available && createdTenants.length > 0) {
    await pool.query("DELETE FROM receivable_event_keys WHERE tenant_id = ANY($1::uuid[])", [
      createdTenants,
    ]);
    await pool.query(
      "ALTER TABLE receivable_events DISABLE TRIGGER weave_receivable_events_no_delete",
    );
    await pool.query("DELETE FROM receivable_events WHERE tenant_id = ANY($1::uuid[])", [
      createdTenants,
    ]);
    await pool.query(
      "ALTER TABLE receivable_events ENABLE TRIGGER weave_receivable_events_no_delete",
    );
    await pool.query("DELETE FROM receivable_payments WHERE tenant_id = ANY($1::uuid[])", [
      createdTenants,
    ]);
    await pool.query("DELETE FROM receivables WHERE tenant_id = ANY($1::uuid[])", [createdTenants]);
    await pool.query("DELETE FROM order_items WHERE tenant_id = ANY($1::uuid[])", [createdTenants]);
    await pool.query("DELETE FROM orders WHERE tenant_id = ANY($1::uuid[])", [createdTenants]);
    await pool.query("DELETE FROM customer_contexts WHERE tenant_id = ANY($1::uuid[])", [
      createdTenants,
    ]);
    // 驳回行用例会建报价单：quote_items 先删，quotes 才能在 customers 之前清掉。
    await pool.query("DELETE FROM quote_items WHERE tenant_id = ANY($1::uuid[])", [createdTenants]);
    await pool.query("DELETE FROM quotes WHERE tenant_id = ANY($1::uuid[])", [createdTenants]);
    await pool.query("DELETE FROM customers WHERE tenant_id = ANY($1::uuid[])", [createdTenants]);
    await pool.query("DELETE FROM samples WHERE tenant_id = ANY($1::uuid[])", [createdTenants]);
    await pool.query("DELETE FROM memberships WHERE tenant_id = ANY($1::uuid[])", [createdTenants]);
    await pool.query("DELETE FROM tenants WHERE id = ANY($1::uuid[])", [createdTenants]);
  }
  await pool?.end();
});

async function tenantKernel(id: string): Promise<{ kernel: Kernel; tenantId: string }> {
  if (!db) throw new Error("数据库不可用");
  const bootstrap = createKernel(db);
  const tenant = await bootstrap.tenancy.createTenant(
    { slug: `att-${id}`, name: `Attention ${id}`, casdoorOrg: `att-${id}` },
    SYSTEM,
  );
  createdTenants.push(tenant.id);
  return { kernel: createKernel(db, undefined, { tenantId: tenant.id }), tenantId: tenant.id };
}

describe("待关注应收摘要（集成）", () => {
  it("未结笔数 / 逾期天数 / 未收余额与应收列表同源", async (ctx) => {
    if (!available) return ctx.skip();
    const id = suffix();
    const { kernel } = await tenantKernel(id);
    const customer = await kernel.customers.create(
      { code: `ATT-C-${id}`, name: "摘要客户" },
      HUMAN,
    );
    const sample = await kernel.samples.create(
      {
        code: `ATT-S-${id}`,
        name: "摘要面料",
        unit: "meter",
        costFloor: { amount: 500, currency: "CNY" },
      },
      HUMAN,
    );
    const order = await kernel.orders.create(
      {
        customerId: customer.id,
        code: `ATT-O-${id}`,
        currency: "CNY",
        dueDate: new Date(Date.now() - 5 * 86_400_000).toISOString(),
        items: [
          {
            sampleId: sample.id,
            quantity: { value: 10, unit: "meter" },
            unitPrice: { amount: 1_000, currency: "CNY" },
          },
        ],
      },
      HUMAN,
    );
    await kernel.orders.confirm(order.id, HUMAN);
    const { receivable } = await kernel.receivables.create(
      {
        orderId: order.id,
        amount: { amount: order.total.amount, currency: "CNY" },
        dueDate: new Date(Date.now() - 5 * 86_400_000).toISOString(),
      },
      HUMAN,
    );
    await kernel.receivables.recordPayment(
      {
        receivableId: receivable.id,
        amount: { amount: 5_000, currency: "CNY" },
        paidAt: new Date().toISOString(),
      },
      HUMAN,
    );

    const summary = await kernel.workbench.receivableAttentionSummary(HUMAN);
    const listed = await kernel.workbench.listReceivables({ bucket: "overdue", limit: 20 }, HUMAN);
    const row = listed.receivables.find((entry) => entry.id === receivable.id);

    expect(summary.unpaidCount).toBe(1);
    expect(summary.overdueCount).toBe(1);
    expect(summary.items.map((item) => item.id)).toContain(receivable.id);
    expect(summary.items[0]?.daysOverdue).toBe(row?.daysOverdue);
    expect(summary.items[0]?.amount.amount).toBe(row?.balance.amount);
    expect(summary.items[0]?.customerName).toBe(customer.name);
  }, 90_000);

  it("OWN 数据范围：只读自己名下的客户应收", async (ctx) => {
    if (!available || !db || !pool) return ctx.skip();
    const id = suffix();
    const { kernel, tenantId } = await tenantKernel(id);
    const teamId = randomUUID();
    const memberA = await kernel.tenancy.createMembership(
      {
        tenantId,
        subject: `att-a-${id}`,
        casdoorOrg: `att-${id}`,
        role: "SALES",
        dataScope: "OWN",
        teamId,
      },
      SYSTEM,
    );
    const memberB = await kernel.tenancy.createMembership(
      {
        tenantId,
        subject: `att-b-${id}`,
        casdoorOrg: `att-${id}`,
        role: "SALES",
        dataScope: "OWN",
        teamId,
      },
      SYSTEM,
    );
    const contextOf = (memberId: string): KernelContext => ({
      actor: { type: "HUMAN", id: `att-${memberId}`, role: "SALES" },
      dataScope: "OWN",
      ownerId: memberId,
      teamId,
    });

    const customerA = await kernel.customers.create(
      { code: `ATTA-${id}`, name: "A 的客户" },
      contextOf(memberA.id),
    );
    await kernel.customers.create({ code: `ATTB-${id}`, name: "B 的客户" }, contextOf(memberB.id));
    const sample = await kernel.samples.create(
      {
        code: `ATTS-${id}`,
        name: "范围面料",
        unit: "meter",
        costFloor: { amount: 500, currency: "CNY" },
      },
      HUMAN,
    );
    const order = await kernel.orders.create(
      {
        customerId: customerA.id,
        code: `ATTO-${id}`,
        currency: "CNY",
        dueDate: new Date(Date.now() - 3 * 86_400_000).toISOString(),
        items: [
          {
            sampleId: sample.id,
            quantity: { value: 10, unit: "meter" },
            unitPrice: { amount: 1_000, currency: "CNY" },
          },
        ],
      },
      contextOf(memberA.id),
    );
    await kernel.orders.confirm(order.id, contextOf(memberA.id));
    await kernel.receivables.create(
      {
        orderId: order.id,
        amount: { amount: order.total.amount, currency: "CNY" },
        dueDate: new Date(Date.now() - 3 * 86_400_000).toISOString(),
      },
      contextOf(memberA.id),
    );

    const mine = await kernel.workbench.receivableAttentionSummary(contextOf(memberA.id));
    const others = await kernel.workbench.receivableAttentionSummary(contextOf(memberB.id));

    expect(mine.unpaidCount).toBe(1);
    expect(mine.items[0]?.customerName).toBe(customerA.name);
    expect(others.unpaidCount).toBe(0);
    expect(others.items).toEqual([]);
  }, 90_000);

  it("驳回报价在 panorama 里带真实单号与审计 note（待关注有异常行的数据源）", async (ctx) => {
    if (!available) return ctx.skip();
    const id = suffix();
    const { kernel } = await tenantKernel(id);
    const customer = await kernel.customers.create(
      { code: `ATT-R-${id}`, name: "驳回客户" },
      HUMAN,
    );
    const sample = await kernel.samples.create(
      {
        code: `ATT-RS-${id}`,
        name: "驳回面料",
        unit: "meter",
        costFloor: { amount: 500, currency: "CNY" },
      },
      HUMAN,
    );
    const draft = await kernel.quotes.generateDraft(
      {
        customerId: customer.id,
        currency: "CNY",
        items: [
          {
            fabricSampleId: sample.id,
            quantity: { value: 10, unit: "meter" },
            unitPrice: { amount: 1_000, currency: "CNY" },
          },
        ],
      },
      AGENT,
    );
    const reason = "客户说太贵，改价后重提";
    const rejected = await kernel.quotes.rejectDraft(draft.id, HUMAN, reason);
    expect(rejected.status).toBe("REJECTED");

    const snapshot = await createApprovalService(kernel).panorama(HUMAN);
    const row = snapshot.items.find((entry) => entry.id === draft.id);
    expect(row?.status).toBe("REJECTED");
    // 单号来自 quotes.code，原因来自审计 note——前端不得自己编。
    expect(typeof row?.code).toBe("string");
    expect((row?.code ?? "").length).toBeGreaterThan(0);
    expect(row?.statusNote).toBe(reason);
  }, 90_000);
});
