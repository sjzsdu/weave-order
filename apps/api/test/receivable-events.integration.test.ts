import { Pool } from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createDb } from "@weave-order/db";
import { sql } from "drizzle-orm";
import type { Db } from "@weave-order/db";
import { createKernel } from "../src/kernel";
import type { Kernel, KernelContext } from "../src/kernel";

/**
 * C-003 应收事件落库与幂等回执（集成）。
 *
 * 与仓库其它集成测试一样做「无库探测」：没有本地 PostgreSQL 时整组跳过；
 * 一旦有库（docker compose up -d && pnpm db:migrate）就真的落库断言。
 *
 * 断言的是账本纪律，不是实现细节：
 * - 事件 + 幂等键 + 审计三者同事务（失败时都不落库）；
 * - 同键同事件重放返回首次回执，不重复写流水、不重复加 paidAmount；
 * - 同键不同指纹 409 且不写任何行；
 * - 并发两次登记回款：一笔成功，另一笔按幂等返回首次回执，无丢账、无重复入账。
 */

const DATABASE_URL =
  process.env.DATABASE_URL ?? "postgres://weave:weave@localhost:5433/weave_order";

const HUMAN: KernelContext = {
  actor: { type: "HUMAN", id: "receivable-event-human", role: "OWNER" },
};
const SYSTEM: KernelContext = { actor: { type: "SYSTEM", id: "receivable-event-system" } };
const AGENT: KernelContext = { actor: { type: "AGENT", id: "receivable-event-agent" } };

let pool: Pool | null = null;
let available = false;
let db: Db | null = null;
let tenantId: string | null = null;

beforeAll(async () => {
  const probe = new Pool({ connectionString: DATABASE_URL, connectionTimeoutMillis: 1500, max: 3 });
  try {
    const table = await probe.query<{ exists: boolean }>(
      `SELECT to_regclass('public.receivables') IS NOT NULL
          AND to_regclass('public.receivable_events') IS NOT NULL
          AND to_regclass('public.receivable_event_keys') IS NOT NULL AS exists`,
    );
    available = table.rows[0]?.exists === true;
    if (available) {
      db = createDb(DATABASE_URL).db;
      // 留着这条连接给后面的原生 SQL 用（数事件行、验证只追加触发器）。
      pool = probe;
      // 自建租户：默认租户被别的集成测试共用，本文件往里写订单会让
      // 「默认租户订单数」这类断言互相干扰（share 集成就踩过这个坑）。
      const bootstrap = createKernel(db);
      const tenant = await bootstrap.tenancy.createTenant(
        { slug: `ri-${suffix()}`, name: "应收事件租户", casdoorOrg: `ri-org-${suffix()}` },
        SYSTEM,
      );
      tenantId = tenant.id;
    }
  } catch {
    available = false;
  } finally {
    if (!available) await probe.end();
  }
});

afterAll(async () => {
  if (pool && available && tenantId) {
    const tenant = [tenantId];
    // 应收事件与幂等回执挂在 receivables 上（restrict），必须先清。
    await pool.query("DELETE FROM receivable_event_keys WHERE tenant_id = ANY($1::uuid[])", [
      tenant,
    ]);
    // 应收事件只追加（触发器拒绝 DELETE）。测试库临时关触发器清自建数据，
    // 否则每次跑测试都往共享库留垃圾；线上不会执行这段代码。
    await pool.query(
      "ALTER TABLE receivable_events DISABLE TRIGGER weave_receivable_events_no_delete",
    );
    await pool.query("DELETE FROM receivable_events WHERE tenant_id = ANY($1::uuid[])", [tenant]);
    await pool.query(
      "ALTER TABLE receivable_events ENABLE TRIGGER weave_receivable_events_no_delete",
    );
    await pool.query("DELETE FROM receivable_payments WHERE tenant_id = ANY($1::uuid[])", [tenant]);
    await pool.query("DELETE FROM receivables WHERE tenant_id = ANY($1::uuid[])", [tenant]);
    await pool.query("DELETE FROM order_items WHERE tenant_id = ANY($1::uuid[])", [tenant]);
    await pool.query("DELETE FROM orders WHERE tenant_id = ANY($1::uuid[])", [tenant]);
    await pool.query("DELETE FROM customer_contexts WHERE tenant_id = ANY($1::uuid[])", [tenant]);
    await pool.query("DELETE FROM customers WHERE tenant_id = ANY($1::uuid[])", [tenant]);
    await pool.query("DELETE FROM memberships WHERE tenant_id = ANY($1::uuid[])", [tenant]);
    await pool.query("DELETE FROM tenants WHERE id = ANY($1::uuid[])", [tenant]);
  }
  await pool?.end();
});

function kernelOf(): Kernel {
  if (!db || !tenantId) throw new Error("数据库不可用");
  return createKernel(db, undefined, { tenantId });
}

const suffix = () => `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;

async function seedReceivable(
  kernel: Kernel,
  cents: number,
): Promise<{ receivableId: string; orderId: string }> {
  const id = suffix();
  const customer = await kernel.customers.create(
    { code: `CC-C-${id}`, name: "应收事件客户" },
    HUMAN,
  );
  const sample = await kernel.samples.create(
    {
      code: `CC-S-${id}`,
      name: "应收事件面料",
      unit: "meter",
      costFloor: { amount: 1, currency: "CNY" },
    },
    HUMAN,
  );
  const order = await kernel.orders.create(
    {
      customerId: customer.id,
      code: `CC-O-${id}`,
      currency: "CNY",
      items: [
        {
          sampleId: sample.id,
          quantity: { value: 1, unit: "meter" },
          unitPrice: { amount: cents, currency: "CNY" },
        },
      ],
    },
    HUMAN,
  );
  await kernel.orders.confirm(order.id, HUMAN);
  const { receivable } = await kernel.receivables.create(
    {
      orderId: order.id,
      amount: { amount: cents, currency: "CNY" },
      dueDate: "2026-12-31T00:00:00.000Z",
    },
    HUMAN,
  );
  return { receivableId: receivable.id, orderId: order.id };
}

/**
 * 直接数行数：内核只暴露业务读模型，事件表与幂等键表要自己数才看得见落库纪律。
 * 表名与列名都是本文件里的常量，不接受外部输入。
 */
async function countRows(
  table:
    | "receivable_events"
    | "receivable_event_keys"
    | "receivable_payments"
    | "receivables"
    | "audit_log",
  where: string,
  params: unknown[],
): Promise<number> {
  const result = await pool!.query<{ count: string }>(
    `SELECT count(*)::text AS count FROM ${table} WHERE ${where}`,
    params,
  );
  return Number(result.rows[0]?.count ?? 0);
}

describe("应收事件与幂等回执（集成）", () => {
  it("建应收：事件、幂等键、审计各写一行，同一事务", async (ctx) => {
    if (!available) ctx.skip();
    const kernel = kernelOf();
    const id = suffix();
    const customer = await kernel.customers.create(
      { code: `CC-C-${id}`, name: "建应收客户" },
      HUMAN,
    );
    const sample = await kernel.samples.create(
      {
        code: `CC-S-${id}`,
        name: "建应收面料",
        unit: "meter",
        costFloor: { amount: 1, currency: "CNY" },
      },
      HUMAN,
    );
    const order = await kernel.orders.create(
      {
        customerId: customer.id,
        code: `CC-O-${id}`,
        currency: "CNY",
        items: [
          {
            sampleId: sample.id,
            quantity: { value: 1, unit: "meter" },
            unitPrice: { amount: 1000, currency: "CNY" },
          },
        ],
      },
      HUMAN,
    );
    await kernel.orders.confirm(order.id, HUMAN);

    const { receivable, receipt } = await kernel.receivables.create(
      {
        orderId: order.id,
        amount: { amount: 1000, currency: "CNY" },
        dueDate: "2026-12-31T00:00:00.000Z",
        idempotencyKey: `create-${id}`,
      },
      HUMAN,
    );

    expect(await countRows("receivable_events", "receivable_id = $1", [receivable.id])).toBe(1);
    expect(await countRows("receivable_event_keys", "receivable_id = $1", [receivable.id])).toBe(1);
    expect(
      await countRows("audit_log", "entity_id = $1 AND action = 'RECEIVABLE_CREATED'", [
        receivable.id,
      ]),
    ).toBe(1);
    expect(receipt.eventId).toMatch(/^[0-9a-f-]{36}$/);
    expect(receipt.projectionVersion).toBe(1);
    expect(receipt.fingerprintVersion).toBe(1);
    expect(receipt.fingerprintHash).toMatch(/^[0-9a-f]{64}$/);
    expect(receipt.idempotencyKey).toBe(`create-${id}`);
  });

  it("登记回款：事件、幂等键各加一行，投影版本递增", async (ctx) => {
    if (!available) ctx.skip();
    const kernel = kernelOf();
    const { receivableId } = await seedReceivable(kernel, 1000);
    const key = `pay-${suffix()}`;

    const first = await kernel.receivables.recordPayment(
      { receivableId, amount: { amount: 400, currency: "CNY" }, idempotencyKey: key },
      HUMAN,
    );
    expect(first.receipt.projectionVersion).toBe(2);
    expect(await countRows("receivable_events", "receivable_id = $1", [receivableId])).toBe(2);
    expect(await countRows("receivable_event_keys", "receivable_id = $1", [receivableId])).toBe(2);
    expect(
      await countRows("audit_log", "entity_id = $1 AND action = 'RECEIVABLE_PAYMENT_RECORDED'", [
        receivableId,
      ]),
    ).toBe(1);

    const second = await kernel.receivables.recordPayment(
      { receivableId, amount: { amount: 600, currency: "CNY" }, idempotencyKey: `${key}-b` },
      HUMAN,
    );
    expect(second.receipt.projectionVersion).toBe(3);
    expect(second.receivable.status).toBe("PAID");
    expect(await countRows("receivable_events", "receivable_id = $1", [receivableId])).toBe(3);
  });

  it("同键同事件重放：返回首次回执与首次那一行，不重复写流水、不重复加 paidAmount", async (ctx) => {
    if (!available) ctx.skip();
    const kernel = kernelOf();
    const { receivableId } = await seedReceivable(kernel, 1000);
    const key = `replay-${suffix()}`;
    const input = { receivableId, amount: { amount: 400, currency: "CNY" }, idempotencyKey: key };

    const first = await kernel.receivables.recordPayment(input, HUMAN);
    const replay = await kernel.receivables.recordPayment(input, HUMAN);

    expect(replay.receipt.receiptId).toBe(first.receipt.receiptId);
    expect(replay.receipt.eventId).toBe(first.receipt.eventId);
    expect(replay.receipt.fingerprintHash).toBe(first.receipt.fingerprintHash);
    expect(replay.receipt.confirmedAt).toBe(first.receipt.confirmedAt);
    expect(replay.receipt.projectionVersion).toBe(first.receipt.projectionVersion);
    expect(replay.payment.id).toBe(first.payment.id);

    expect(await countRows("receivable_payments", "receivable_id = $1", [receivableId])).toBe(1);
    expect(await countRows("receivable_events", "receivable_id = $1", [receivableId])).toBe(2);
    expect(await countRows("receivable_event_keys", "receivable_id = $1", [receivableId])).toBe(2);
    expect(
      await countRows("audit_log", "entity_id = $1 AND action = 'RECEIVABLE_PAYMENT_RECORDED'", [
        receivableId,
      ]),
    ).toBe(1);

    const after = await kernel.receivables.getById(receivableId);
    expect(after.paidAmount.amount).toBe(400);
    expect(after.status).toBe("PARTIAL");
  });

  it("同键不同指纹：409 且不写任何行", async (ctx) => {
    if (!available) ctx.skip();
    const kernel = kernelOf();
    const { receivableId } = await seedReceivable(kernel, 1000);
    const key = `conflict-${suffix()}`;

    await kernel.receivables.recordPayment(
      { receivableId, amount: { amount: 400, currency: "CNY" }, idempotencyKey: key },
      HUMAN,
    );

    await expect(
      kernel.receivables.recordPayment(
        { receivableId, amount: { amount: 500, currency: "CNY" }, idempotencyKey: key },
        HUMAN,
      ),
    ).rejects.toMatchObject({
      code: "KERNEL_REJECTED",
      details: { reason: "IDEMPOTENCY_KEY_CONFLICT" },
    });

    expect(await countRows("receivable_payments", "receivable_id = $1", [receivableId])).toBe(1);
    expect(await countRows("receivable_events", "receivable_id = $1", [receivableId])).toBe(2);
    expect(await countRows("receivable_event_keys", "receivable_id = $1", [receivableId])).toBe(2);
    const after = await kernel.receivables.getById(receivableId);
    expect(after.paidAmount.amount).toBe(400);
  });

  it("建应收同键重放：返回首次那张应收，不再新建一张", async (ctx) => {
    if (!available) ctx.skip();
    const kernel = kernelOf();
    const id = suffix();
    const customer = await kernel.customers.create({ code: `CC-C-${id}`, name: "重放客户" }, HUMAN);
    const sample = await kernel.samples.create(
      {
        code: `CC-S-${id}`,
        name: "重放面料",
        unit: "meter",
        costFloor: { amount: 1, currency: "CNY" },
      },
      HUMAN,
    );
    const order = await kernel.orders.create(
      {
        customerId: customer.id,
        code: `CC-O-${id}`,
        currency: "CNY",
        items: [
          {
            sampleId: sample.id,
            quantity: { value: 1, unit: "meter" },
            unitPrice: { amount: 1000, currency: "CNY" },
          },
        ],
      },
      HUMAN,
    );
    await kernel.orders.confirm(order.id, HUMAN);
    const input = {
      orderId: order.id,
      amount: { amount: 1000, currency: "CNY" },
      dueDate: "2026-12-31T00:00:00.000Z",
      idempotencyKey: `create-replay-${id}`,
    };

    const first = await kernel.receivables.create(input, HUMAN);
    const replay = await kernel.receivables.create(input, HUMAN);

    expect(replay.receivable.id).toBe(first.receivable.id);
    expect(replay.receipt.receiptId).toBe(first.receipt.receiptId);
    expect(replay.receipt.eventId).toBe(first.receipt.eventId);
    expect(await countRows("receivables", "order_id = $1", [order.id])).toBe(1);
    expect(await countRows("receivable_events", "receivable_id = $1", [first.receivable.id])).toBe(
      1,
    );
  });

  it("失败的事务里事件、幂等键、审计都不落库", async (ctx) => {
    if (!available) ctx.skip();
    const kernel = kernelOf();
    const { receivableId } = await seedReceivable(kernel, 1000);

    // 金额超过未收余额 → 内核拒绝。
    await expect(
      kernel.receivables.recordPayment(
        {
          receivableId,
          amount: { amount: 5000, currency: "CNY" },
          idempotencyKey: `bad-${suffix()}`,
        },
        HUMAN,
      ),
    ).rejects.toMatchObject({ code: "KERNEL_REJECTED" });

    expect(await countRows("receivable_events", "receivable_id = $1", [receivableId])).toBe(1);
    expect(await countRows("receivable_event_keys", "receivable_id = $1", [receivableId])).toBe(1);
    expect(
      await countRows("audit_log", "entity_id = $1 AND action = 'RECEIVABLE_PAYMENT_RECORDED'", [
        receivableId,
      ]),
    ).toBe(0);
  });

  it("并发两次登记回款：一笔成功，另一笔按幂等返回首次回执，无丢账、无重复入账", async (ctx) => {
    if (!available) ctx.skip();
    const kernel = kernelOf();
    const { receivableId } = await seedReceivable(kernel, 1000);
    const key = `race-${suffix()}`;
    const input = { receivableId, amount: { amount: 400, currency: "CNY" }, idempotencyKey: key };

    const attempts = await Promise.allSettled([
      kernel.receivables.recordPayment(input, HUMAN),
      kernel.receivables.recordPayment(input, HUMAN),
    ]);
    const fulfilled = attempts.filter((entry) => entry.status === "fulfilled");
    expect(fulfilled.length).toBe(2);

    const receipts = fulfilled.map((entry) =>
      entry.status === "fulfilled" ? entry.value.receipt : undefined,
    );
    // 两边要么都拿到同一张首次回执，要么一边明确 409：不能出现两笔都入账。
    const receiptIds = new Set(receipts.map((receipt) => receipt?.receiptId));
    expect(receiptIds.size).toBe(1);

    expect(await countRows("receivable_payments", "receivable_id = $1", [receivableId])).toBe(1);
    expect(await countRows("receivable_events", "receivable_id = $1", [receivableId])).toBe(2);
    const after = await kernel.receivables.getById(receivableId);
    expect(after.paidAmount.amount).toBe(400);
  });

  it("并发两次登记回款（不同键、同一余额）：两笔都入账，账本不丢", async (ctx) => {
    if (!available) ctx.skip();
    const kernel = kernelOf();
    const { receivableId } = await seedReceivable(kernel, 1000);

    const attempts = await Promise.allSettled([
      kernel.receivables.recordPayment(
        { receivableId, amount: { amount: 400, currency: "CNY" }, idempotencyKey: `a-${suffix()}` },
        HUMAN,
      ),
      kernel.receivables.recordPayment(
        { receivableId, amount: { amount: 600, currency: "CNY" }, idempotencyKey: `b-${suffix()}` },
        HUMAN,
      ),
    ]);
    expect(attempts.every((entry) => entry.status === "fulfilled")).toBe(true);
    expect(await countRows("receivable_payments", "receivable_id = $1", [receivableId])).toBe(2);
    const after = await kernel.receivables.getById(receivableId);
    expect(after.paidAmount.amount).toBe(1000);
    expect(after.status).toBe("PAID");
  });

  it("智能体仍然无权记账（收款只接受 HUMAN）", async (ctx) => {
    if (!available) ctx.skip();
    const kernel = kernelOf();
    const { receivableId } = await seedReceivable(kernel, 1000);
    await expect(
      kernel.receivables.recordPayment(
        {
          receivableId,
          amount: { amount: 100, currency: "CNY" },
          idempotencyKey: `agent-${suffix()}`,
        },
        AGENT,
      ),
    ).rejects.toMatchObject({ code: "PERMISSION_DENIED" });
    expect(await countRows("receivable_events", "receivable_id = $1", [receivableId])).toBe(1);
  });

  it("事件表只追加：数据库拒绝 UPDATE", async (ctx) => {
    if (!available) ctx.skip();
    const kernel = kernelOf();
    const { receivableId } = await seedReceivable(kernel, 1000);
    await expect(
      db!.execute(
        sql`UPDATE receivable_events SET projection_version = 99 WHERE receivable_id = ${receivableId}::uuid`,
      ),
    ).rejects.toThrow();
  });
});
