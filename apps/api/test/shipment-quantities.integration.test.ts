import { Pool } from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createDb, orderBoxItems, orderBoxes, orderShipmentItems } from "@weave-order/db";
import type { Db } from "@weave-order/db";
import type { Unit } from "@weave-order/schema";
import { eq } from "drizzle-orm";
import { createKernel, isKernelError } from "../src/kernel";
import type { Kernel, KernelContext } from "../src/kernel";

/**
 * 确认发货硬闸的数量口径回归（WAN-283）。
 *
 * 守的是 WAN-280 复核判 FAIL 的两条数据正确性缺陷：
 *   - 作废箱仍被计入：作废只改箱状态、不删箱内明细，计数必须先排除作废箱，
 *     否则「建两箱 → 作废一箱」要么被误拒、要么被误放；
 *   - 跨单位求和：米与千克凑成一个数，少发会被多发抵消（false pass）。
 *
 * 与仓库其它集成测试一样做「无库探测」：没有本地 PostgreSQL 时整组跳过。
 */
const DATABASE_URL =
  process.env.DATABASE_URL ?? "postgres://weave:weave@localhost:5433/weave_order";
const HUMAN: KernelContext = { actor: { type: "HUMAN", id: "shipment-quantities-human" } };

let probe: Pool | null = null;
let available = false;
let db: Db | null = null;

beforeAll(async () => {
  probe = new Pool({ connectionString: DATABASE_URL, connectionTimeoutMillis: 1500, max: 2 });
  try {
    const table = await probe.query<{ exists: boolean }>(
      `SELECT to_regclass('public.order_boxes') IS NOT NULL
          AND to_regclass('public.order_box_items') IS NOT NULL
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

interface SeededOrder {
  orderId: string;
  orderItemIds: string[];
}

/** 建客户 + 每行一个样品 + 已确认订单，返回订单与订单行 id（按输入顺序）。 */
async function seedOrder(
  kernel: Kernel,
  prefix: string,
  lines: ReadonlyArray<{ unit: Unit; quantity: number }>,
): Promise<SeededOrder> {
  const id = suffix();
  const customer = await kernel.customers.create(
    { code: `${prefix}-C-${id}`, name: "发货数量口径客户" },
    HUMAN,
  );
  const items: Array<{
    sampleId: string;
    quantity: { value: number; unit: Unit };
    unitPrice: { amount: number; currency: "CNY" };
  }> = [];
  for (const [index, line] of lines.entries()) {
    const sample = await kernel.samples.create(
      {
        code: `${prefix}-S${index}-${id}`,
        name: `发货数量口径面料${index}`,
        unit: line.unit,
        costFloor: { amount: 100, currency: "CNY" },
      },
      HUMAN,
    );
    items.push({
      sampleId: sample.id,
      quantity: { value: line.quantity, unit: line.unit },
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
  // 订单行 id 按 position 对齐输入顺序。
  const byPosition = [...order.items].sort((a, b) => a.position - b.position);
  return { orderId: order.id, orderItemIds: byPosition.map((item) => item.id) };
}

/** 断言内核拒绝，并回传失败消息。 */
async function expectRejected(
  run: Promise<unknown>,
  reason: string,
): Promise<string> {
  try {
    await run;
  } catch (error) {
    if (!isKernelError(error)) throw error;
    expect(error.details.reason).toBe(reason);
    return error.message;
  }
  throw new Error(`期望内核拒绝（${reason}），但调用成功了`);
}

describe("确认发货硬闸的数量口径", () => {
  it("作废箱释放占用：建两箱 → 作废其中一箱 → 确认发货成功", async (ctx) => {
    const database = db;
    if (!available || !database) {
      ctx.skip();
      return;
    }
    const kernel = kernelOf();
    const { orderId, orderItemIds } = await seedOrder(kernel, "SQ-VOID", [
      { unit: "meter", quantity: 10 },
    ]);
    const shipment = await kernel.orderShipments.create(
      {
        orderId,
        address: "作废箱回归地址",
        items: [{ orderItemId: orderItemIds[0]!, quantity: { value: 10, unit: "meter" } }],
      },
      HUMAN,
    );

    // 建两箱：10 米均分成 5 米 + 5 米。
    await kernel.print.jobs.createBoxes({ shipmentId: shipment.id, count: 2 }, HUMAN);
    const view = await kernel.print.views.getShipmentView(shipment.id);
    expect(view.boxes).toHaveLength(2);
    const [voided, kept] = view.boxes;

    // 作废其中一箱。
    await kernel.print.jobs.voidBox(voided!.id, "测试作废", HUMAN);
    // 作废后重新装箱：剩余货并回保留的箱（作废箱的明细还在库里，只是箱状态变了）。
    await database
      .update(orderBoxItems)
      .set({ quantityMilli: 10_000 })
      .where(eq(orderBoxItems.boxId, kept!.id));

    // 修复前：作废箱的 5000 仍被计入，总数 15000 != 10000 → 被 422 误拒。
    // 修复后：作废箱不占量，活箱 10000 == 发货 10000 → 放行。
    const shipped = await kernel.orderShipments.markShipped(shipment.id, HUMAN);
    expect(shipped.status).toBe("SHIPPED");
  }, 30_000);

  it("作废箱数量不再占量：作废一箱后活箱只剩一半 → 422", async (ctx) => {
    const database = db;
    if (!available || !database) {
      ctx.skip();
      return;
    }
    const kernel = kernelOf();
    const { orderId, orderItemIds } = await seedOrder(kernel, "SQ-VOID2", [
      { unit: "meter", quantity: 10 },
    ]);
    const shipment = await kernel.orderShipments.create(
      {
        orderId,
        address: "作废箱不占量地址",
        items: [{ orderItemId: orderItemIds[0]!, quantity: { value: 10, unit: "meter" } }],
      },
      HUMAN,
    );
    await kernel.print.jobs.createBoxes({ shipmentId: shipment.id, count: 2 }, HUMAN);
    const view = await kernel.print.views.getShipmentView(shipment.id);
    const [voided] = view.boxes;
    await kernel.print.jobs.voidBox(voided!.id, "测试作废", HUMAN);

    // 修复前：作废箱的 5000 仍被计入，总数 10000 == 发货 10000 → 错误放行。
    // 修复后：活箱只剩 5000 < 发货 10000 → 拒绝。
    const message = await expectRejected(
      kernel.orderShipments.markShipped(shipment.id, HUMAN),
      "SHIPMENT_QUANTITY_MISMATCH",
    );
    expect(message).toContain("数量");
  }, 30_000);

  it("同一订单行两个单位：逐组相等放行，任一组不等 422", async (ctx) => {
    const database = db;
    if (!available || !database) {
      ctx.skip();
      return;
    }
    const kernel = kernelOf();
    const { orderId, orderItemIds } = await seedOrder(kernel, "SQ-MULTI", [
      { unit: "meter", quantity: 10 },
    ]);
    const orderItemId = orderItemIds[0]!;
    const shipment = await kernel.orderShipments.create(
      {
        orderId,
        address: "多单位地址",
        items: [{ orderItemId, quantity: { value: 10, unit: "meter" } }],
      },
      HUMAN,
    );
    // 同一订单行的第二个单位：内核建发货单会按订单行单位校验（UNIT_MISMATCH），
    // 这里直写发货明细模拟多单位数据（米 + 千克）。
    const kilo = await database
      .insert(orderShipmentItems)
      .values({
        tenantId: kernel.tenantId,
        shipmentId: shipment.id,
        orderItemId,
        quantityMilli: 2_000,
        unit: "kilogram",
      })
      .returning();
    expect(kilo).toHaveLength(1);

    await kernel.print.jobs.createBoxes({ shipmentId: shipment.id, count: 1 }, HUMAN);
    const view = await kernel.print.views.getShipmentView(shipment.id);
    const boxId = view.boxes[0]!.id;
    const boxRows = await database
      .select()
      .from(orderBoxItems)
      .where(eq(orderBoxItems.boxId, boxId));
    expect(boxRows).toHaveLength(2);

    // 米 10 + 千克 2，逐组相等 → 放行。
    const shipped = await kernel.orderShipments.markShipped(shipment.id, HUMAN);
    expect(shipped.status).toBe("SHIPPED");
  }, 30_000);

  it("同一订单行两个单位：米少发千克多发、总和相同 → 422", async (ctx) => {
    const database = db;
    if (!available || !database) {
      ctx.skip();
      return;
    }
    const kernel = kernelOf();
    const { orderId, orderItemIds } = await seedOrder(kernel, "SQ-OFFSET", [
      { unit: "meter", quantity: 10 },
    ]);
    const orderItemId = orderItemIds[0]!;
    const shipment = await kernel.orderShipments.create(
      {
        orderId,
        address: "跨单位抵消地址",
        items: [{ orderItemId, quantity: { value: 10, unit: "meter" } }],
      },
      HUMAN,
    );
    await database
      .insert(orderShipmentItems)
      .values({
        tenantId: kernel.tenantId,
        shipmentId: shipment.id,
        orderItemId,
        quantityMilli: 2_000,
        unit: "kilogram",
      })
      .returning();
    await kernel.print.jobs.createBoxes({ shipmentId: shipment.id, count: 1 }, HUMAN);
    const view = await kernel.print.views.getShipmentView(shipment.id);
    const boxId = view.boxes[0]!.id;
    const boxRows = await database
      .select()
      .from(orderBoxItems)
      .where(eq(orderBoxItems.boxId, boxId));

    // 米 8 + 千克 4，总和 12 == 发货总和 12：跨单位求和看不出问题。
    for (const row of boxRows) {
      await database
        .update(orderBoxItems)
        .set({ quantityMilli: row.unit === "meter" ? 8_000 : 4_000 })
        .where(eq(orderBoxItems.id, row.id));
    }

    // 修复前：全局求和 12000 == 12000 → 错误放行（少发的米被多发的千克抵消）。
    // 修复后：按（订单行, 单位）分组，米那组 8 != 10 → 拒绝。
    const message = await expectRejected(
      kernel.orderShipments.markShipped(shipment.id, HUMAN),
      "SHIPMENT_QUANTITY_MISMATCH",
    );
    expect(message).toContain("数量");
  }, 30_000);

  it("两个订单行各自单位不同：逐组相等放行，跨单位抵消 422", async (ctx) => {
    const database = db;
    if (!available || !database) {
      ctx.skip();
      return;
    }
    const kernel = kernelOf();
    const { orderId, orderItemIds } = await seedOrder(kernel, "SQ-TWO-LINE", [
      { unit: "meter", quantity: 10 },
      { unit: "kilogram", quantity: 5 },
    ]);
    const shipment = await kernel.orderShipments.create(
      {
        orderId,
        address: "两行不同单位地址",
        items: [
          { orderItemId: orderItemIds[0]!, quantity: { value: 10, unit: "meter" } },
          { orderItemId: orderItemIds[1]!, quantity: { value: 5, unit: "kilogram" } },
        ],
      },
      HUMAN,
    );
    await kernel.print.jobs.createBoxes({ shipmentId: shipment.id, count: 1 }, HUMAN);
    const view = await kernel.print.views.getShipmentView(shipment.id);
    const boxId = view.boxes[0]!.id;
    const boxRows = await database
      .select()
      .from(orderBoxItems)
      .where(eq(orderBoxItems.boxId, boxId));
    expect(boxRows).toHaveLength(2);

    // 米 10、千克 5，逐组相等 → 放行。
    const shipped = await kernel.orderShipments.markShipped(shipment.id, HUMAN);
    expect(shipped.status).toBe("SHIPPED");
  }, 30_000);

  it("两个订单行各自单位不同：米少发千克多发、总和相同 → 422", async (ctx) => {
    const database = db;
    if (!available || !database) {
      ctx.skip();
      return;
    }
    const kernel = kernelOf();
    const { orderId, orderItemIds } = await seedOrder(kernel, "SQ-TWO-OFFSET", [
      { unit: "meter", quantity: 10 },
      { unit: "kilogram", quantity: 5 },
    ]);
    const shipment = await kernel.orderShipments.create(
      {
        orderId,
        address: "两行跨单位抵消地址",
        items: [
          { orderItemId: orderItemIds[0]!, quantity: { value: 10, unit: "meter" } },
          { orderItemId: orderItemIds[1]!, quantity: { value: 5, unit: "kilogram" } },
        ],
      },
      HUMAN,
    );
    await kernel.print.jobs.createBoxes({ shipmentId: shipment.id, count: 1 }, HUMAN);
    const view = await kernel.print.views.getShipmentView(shipment.id);
    const boxId = view.boxes[0]!.id;
    const boxRows = await database
      .select()
      .from(orderBoxItems)
      .where(eq(orderBoxItems.boxId, boxId));

    // 米 8、千克 7，总和 15 == 发货总和 15。
    for (const row of boxRows) {
      await database
        .update(orderBoxItems)
        .set({ quantityMilli: row.unit === "meter" ? 8_000 : 7_000 })
        .where(eq(orderBoxItems.id, row.id));
    }

    // 修复前：全局求和 15000 == 15000 → 错误放行。
    // 修复后：米那组 8 != 10 → 拒绝。
    await expectRejected(
      kernel.orderShipments.markShipped(shipment.id, HUMAN),
      "SHIPMENT_QUANTITY_MISMATCH",
    );
  }, 30_000);

  it("发货行没有任何箱内明细 → 422", async (ctx) => {
    const database = db;
    if (!available || !database) {
      ctx.skip();
      return;
    }
    const kernel = kernelOf();
    const { orderId, orderItemIds } = await seedOrder(kernel, "SQ-NOGROUP", [
      { unit: "meter", quantity: 10 },
      { unit: "meter", quantity: 5 },
    ]);
    const shipment = await kernel.orderShipments.create(
      {
        orderId,
        address: "缺组地址",
        items: [
          { orderItemId: orderItemIds[0]!, quantity: { value: 10, unit: "meter" } },
          { orderItemId: orderItemIds[1]!, quantity: { value: 5, unit: "meter" } },
        ],
      },
      HUMAN,
    );
    await kernel.print.jobs.createBoxes({ shipmentId: shipment.id, count: 1 }, HUMAN);
    // 第二条发货行没有任何箱内明细（模拟装箱漏行）。
    await database
      .delete(orderBoxItems)
      .where(eq(orderBoxItems.orderItemId, orderItemIds[1]!));

    const message = await expectRejected(
      kernel.orderShipments.markShipped(shipment.id, HUMAN),
      "SHIPMENT_QUANTITY_MISMATCH",
    );
    expect(message).toContain("数量");
    // 缺的是发货行那一组：箱内按 0 记。
    expect(message).toContain("箱内 0");
    expect(message).toContain("应发 5");
  }, 30_000);

  it("箱内明细没有对应发货行 → 422", async (ctx) => {
    const database = db;
    if (!available || !database) {
      ctx.skip();
      return;
    }
    const kernel = kernelOf();
    const { orderId, orderItemIds } = await seedOrder(kernel, "SQ-ORPHAN", [
      { unit: "meter", quantity: 10 },
      { unit: "meter", quantity: 5 },
    ]);
    const shipment = await kernel.orderShipments.create(
      {
        orderId,
        address: "孤儿明细地址",
        items: [{ orderItemId: orderItemIds[0]!, quantity: { value: 10, unit: "meter" } }],
      },
      HUMAN,
    );
    await kernel.print.jobs.createBoxes({ shipmentId: shipment.id, count: 1 }, HUMAN);
    const view = await kernel.print.views.getShipmentView(shipment.id);
    const boxId = view.boxes[0]!.id;
    const shipmentItemId = shipment.items[0]!.id;
    // 箱内明细指向本单另一条订单行（本单没有这条发货行）：
    // 数量拆成 5000 + 5000，总和与发货数量相同，只能靠分组发现。
    await database
      .update(orderBoxItems)
      .set({ quantityMilli: 5_000 })
      .where(eq(orderBoxItems.boxId, boxId));
    await database.insert(orderBoxItems).values({
      tenantId: kernel.tenantId,
      boxId,
      shipmentItemId,
      orderItemId: orderItemIds[1]!,
      quantityMilli: 5_000,
      unit: "meter",
    });

    // 修复前：全局求和 10000 == 10000 → 错误放行。
    // 修复后：订单行 orderItemIds[1] 没有对应发货行 → 拒绝。
    await expectRejected(
      kernel.orderShipments.markShipped(shipment.id, HUMAN),
      "SHIPMENT_QUANTITY_MISMATCH",
    );
  }, 30_000);

  it("箱内明细多出一组（没有对应发货行）→ 422 并报出缺的是发货行", async (ctx) => {
    const database = db;
    if (!available || !database) {
      ctx.skip();
      return;
    }
    const kernel = kernelOf();
    const { orderId, orderItemIds } = await seedOrder(kernel, "SQ-EXTRA", [
      { unit: "meter", quantity: 10 },
      { unit: "meter", quantity: 5 },
    ]);
    const shipment = await kernel.orderShipments.create(
      {
        orderId,
        address: "多出分组地址",
        items: [{ orderItemId: orderItemIds[0]!, quantity: { value: 10, unit: "meter" } }],
      },
      HUMAN,
    );
    await kernel.print.jobs.createBoxes({ shipmentId: shipment.id, count: 1 }, HUMAN);
    const view = await kernel.print.views.getShipmentView(shipment.id);
    const boxId = view.boxes[0]!.id;
    // 箱内多出一行：本单没有这条发货行的订单行。
    await database.insert(orderBoxItems).values({
      tenantId: kernel.tenantId,
      boxId,
      shipmentItemId: shipment.items[0]!.id,
      orderItemId: orderItemIds[1]!,
      quantityMilli: 5_000,
      unit: "meter",
    });

    const message = await expectRejected(
      kernel.orderShipments.markShipped(shipment.id, HUMAN),
      "SHIPMENT_QUANTITY_MISMATCH",
    );
    // 缺的是发货行那一组：应发按 0 记。
    expect(message).toContain("箱内 5");
    expect(message).toContain("应发 0");
  }, 30_000);

  it("原有硬闸不回归：无箱 / 差异未核对 / 缺地址与电话仍是 422", async (ctx) => {
    const database = db;
    if (!available || !database) {
      ctx.skip();
      return;
    }
    const kernel = kernelOf();
    // 每个发货单用各自的订单行：同一订单行的累计发货量不得超过订购量。
    const { orderId, orderItemIds } = await seedOrder(kernel, "SQ-GATES", [
      { unit: "meter", quantity: 10 },
      { unit: "meter", quantity: 10 },
      { unit: "meter", quantity: 10 },
    ]);

    // 无箱。
    const noBoxes = await kernel.orderShipments.create(
      {
        orderId,
        address: "硬闸地址",
        items: [{ orderItemId: orderItemIds[0]!, quantity: { value: 10, unit: "meter" } }],
      },
      HUMAN,
    );
    await expectRejected(
      kernel.orderShipments.markShipped(noBoxes.id, HUMAN),
      "SHIPMENT_NO_BOXES",
    );

    // 差异未核对。
    const discrepancy = await kernel.orderShipments.create(
      {
        orderId,
        address: "硬闸地址",
        items: [{ orderItemId: orderItemIds[1]!, quantity: { value: 10, unit: "meter" } }],
      },
      HUMAN,
    );
    await kernel.print.jobs.createBoxes({ shipmentId: discrepancy.id, count: 1 }, HUMAN);
    const view = await kernel.print.views.getShipmentView(discrepancy.id);
    await database
      .update(orderBoxes)
      .set({ hasDiscrepancy: true })
      .where(eq(orderBoxes.id, view.boxes[0]!.id));
    await expectRejected(
      kernel.orderShipments.markShipped(discrepancy.id, HUMAN),
      "SHIPMENT_DISCREPANCY_UNRESOLVED",
    );

    // 缺收货地址与联系电话（客户没有联系电话）。
    const noContact = await kernel.orderShipments.create(
      {
        orderId,
        items: [{ orderItemId: orderItemIds[2]!, quantity: { value: 10, unit: "meter" } }],
      },
      HUMAN,
    );
    await kernel.print.jobs.createBoxes({ shipmentId: noContact.id, count: 1 }, HUMAN);
    await expectRejected(
      kernel.orderShipments.markShipped(noContact.id, HUMAN),
      "SHIPMENT_ADDRESS_MISSING",
    );
  }, 30_000);
});
