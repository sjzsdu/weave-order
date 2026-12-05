import { Pool } from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createDb, orderShipmentItems, orderShipments } from "@weave-order/db";
import type { Db } from "@weave-order/db";
import { statusForFailureCode } from "@weave-order/schema";
import type { Unit } from "@weave-order/schema";
import { eq } from "drizzle-orm";
import { createKernel, isKernelError } from "../src/kernel";
import type { Kernel, KernelContext } from "../src/kernel";

/**
 * 建发货单：锁订单 → 校验可建量 必须在同一个事务里（WAN-343）。
 *
 * 契约依据：
 *   - C-002 写模型「创建发货单 | 锁订单 → 校验租户/订单/请求键 → 状态与可建量 → 同事务写键、指纹、行、审计」；
 *   - C-002 规则 5「并发 60 + 60 时最多一笔占用成功」。
 *
 * 修复前的主状态死角：可建量读的是事务外的 `this.db` 快照，事务从插入前才开始。
 * 同一订单行（订购 100）并发两次各建 60，两笔读到相同的 shipped，都通过
 * `shipped + add > quantityMilli` → 两张 DRAFT 合计 120，确认发货也不会被拦。
 *
 * 与仓库其它集成测试一样做「无库探测」：没有本地 PostgreSQL 时整组跳过；
 * 但这组用例的性质只成立在真实 PG 上，不允许在 CI 静默跳过——
 * 已在 `scripts/assert-db-tests.mjs` 的 REQUIRED 里登记（CI 下 skip > 0 即构红）。
 */
const DATABASE_URL =
  process.env.DATABASE_URL ?? "postgres://weave:weave@localhost:5433/weave_order";
const HUMAN: KernelContext = { actor: { type: "HUMAN", id: "create-lock-human", role: "OWNER" } };

let probe: Pool | null = null;
let available = false;
let db: Db | null = null;

beforeAll(async () => {
  probe = new Pool({ connectionString: DATABASE_URL, connectionTimeoutMillis: 1500, max: 2 });
  try {
    const table = await probe.query<{ exists: boolean }>(
      `SELECT to_regclass('public.orders') IS NOT NULL
          AND to_regclass('public.order_items') IS NOT NULL
          AND to_regclass('public.shipments') IS NOT NULL
          AND to_regclass('public.shipment_items') IS NOT NULL AS exists`,
    );
    available = table.rows[0]?.exists === true;
    if (available) db = createDb(DATABASE_URL).db;
  } catch {
    available = false;
  } finally {
    await probe?.end();
    probe = null;
  }
});

afterAll(async () => {
  await probe?.end();
});

function kernelOf(): Kernel {
  if (!db) throw new Error("数据库不可用");
  return createKernel(db);
}

const suffix = () => `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;

/** 建客户 + 每行一个样品 + 已确认订单，返回订单与订单行 id（按输入顺序）。 */
async function seedOrder(
  kernel: Kernel,
  prefix: string,
  quantities: readonly number[],
): Promise<{ orderId: string; orderItemIds: string[] }> {
  const id = suffix();
  const customer = await kernel.customers.create(
    { code: `${prefix}-C-${id}`, name: "建单并发客户" },
    HUMAN,
  );
  const items: Array<{
    sampleId: string;
    quantity: { value: number; unit: Unit };
    unitPrice: { amount: number; currency: "CNY" };
  }> = [];
  for (const [index, quantity] of quantities.entries()) {
    const sample = await kernel.samples.create(
      {
        code: `${prefix}-S${index}-${id}`,
        name: `建单并发面料${index}`,
        unit: "meter",
        costFloor: { amount: 100, currency: "CNY" },
      },
      HUMAN,
    );
    items.push({
      sampleId: sample.id,
      quantity: { value: quantity, unit: "meter" },
      unitPrice: { amount: 1000, currency: "CNY" },
    });
  }
  const order = await kernel.orders.create(
    {
      customerId: customer.id,
      code: `${prefix}-O-${id}`,
      currency: "CNY",
      items,
    },
    HUMAN,
  );
  await kernel.orders.confirm(order.id, HUMAN);
  const byPosition = [...order.items].sort((a, b) => a.position - b.position);
  return { orderId: order.id, orderItemIds: byPosition.map((item) => item.id) };
}

function draftInput(orderId: string, orderItemId: string, value: number) {
  return {
    orderId,
    address: "并发建单测试地址",
    items: [{ orderItemId, quantity: { value, unit: "meter" as Unit } }],
  };
}

/** 库里该订单下的发货单明细（含状态），用于核对「实际写进去了什么」。 */
async function readShipmentRows(database: Db, orderId: string) {
  return database
    .select({
      shipmentId: orderShipments.id,
      status: orderShipments.status,
      orderItemId: orderShipmentItems.orderItemId,
      quantityMilli: orderShipmentItems.quantityMilli,
    })
    .from(orderShipmentItems)
    .innerJoin(orderShipments, eq(orderShipments.id, orderShipmentItems.shipmentId))
    .where(eq(orderShipments.orderId, orderId));
}

function assertQuantityExceeded(reason: unknown) {
  if (!isKernelError(reason)) throw reason;
  expect(reason.details.reason).toBe("QUANTITY_EXCEEDED");
  // 入参合法、业务规则不接受：422，不是 400/409。
  expect(statusForFailureCode(reason.code, reason.details.reason)).toBe(422);
}

describe("建发货单的可建量闸", () => {
  it("同一订单行并发两次各建 60（订购 100）→ 只成功一笔，库里只有一张 DRAFT", async (ctx) => {
    const database = db;
    if (!available || !database) {
      ctx.skip();
      return;
    }
    const kernel = kernelOf();
    // 三轮：单轮跑赢竞态的概率不该被当作通过，重复到「锁住才成立」为止。
    for (let round = 0; round < 3; round += 1) {
      const { orderId, orderItemIds } = await seedOrder(kernel, `OS-LOCK-${round}`, [100]);
      const orderItemId = orderItemIds[0]!;

      const results = await Promise.allSettled([
        kernel.orderShipments.create(draftInput(orderId, orderItemId, 60), HUMAN),
        kernel.orderShipments.create(draftInput(orderId, orderItemId, 60), HUMAN),
      ]);

      const fulfilled = results.filter((result) => result.status === "fulfilled");
      const rejected = results.filter(
        (result): result is PromiseRejectedResult => result.status === "rejected",
      );
      expect(fulfilled).toHaveLength(1);
      expect(rejected).toHaveLength(1);
      assertQuantityExceeded(rejected[0]!.reason);

      const rows = await readShipmentRows(database, orderId);
      expect(rows).toHaveLength(1);
      expect(rows[0]!.status).toBe("DRAFT");
      expect(rows[0]!.quantityMilli).toBe(60_000);
    }
  }, 60_000);

  it("串行两次各建 60（订购 100）→ 第二次 422，占用口径与并发路径一致", async (ctx) => {
    const database = db;
    if (!available || !database) {
      ctx.skip();
      return;
    }
    const kernel = kernelOf();
    const { orderId, orderItemIds } = await seedOrder(kernel, "OS-SERIAL", [100]);
    const orderItemId = orderItemIds[0]!;

    await kernel.orderShipments.create(draftInput(orderId, orderItemId, 60), HUMAN);
    let caught: unknown = null;
    try {
      await kernel.orderShipments.create(draftInput(orderId, orderItemId, 60), HUMAN);
    } catch (error) {
      caught = error;
    }
    expect(caught).not.toBeNull();
    assertQuantityExceeded(caught);

    const rows = await readShipmentRows(database, orderId);
    expect(rows).toHaveLength(1);
    expect(rows[0]!.quantityMilli).toBe(60_000);
  }, 30_000);

  it("不同订单行并发建单（各占满自己那行）→ 两笔都成功，订单锁不误拒", async (ctx) => {
    const database = db;
    if (!available || !database) {
      ctx.skip();
      return;
    }
    const kernel = kernelOf();
    const { orderId, orderItemIds } = await seedOrder(kernel, "OS-TWO-LINES", [100, 100]);

    const results = await Promise.allSettled([
      kernel.orderShipments.create(draftInput(orderId, orderItemIds[0]!, 100), HUMAN),
      kernel.orderShipments.create(draftInput(orderId, orderItemIds[1]!, 100), HUMAN),
    ]);
    expect(results.map((result) => result.status)).toEqual(["fulfilled", "fulfilled"]);

    const rows = await readShipmentRows(database, orderId);
    expect(rows).toHaveLength(2);
    expect(rows.reduce((sum, row) => sum + row.quantityMilli, 0)).toBe(200_000);
  }, 30_000);
});
