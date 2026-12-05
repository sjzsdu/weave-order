import { Pool } from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createDb, orderBoxItems, orderBoxes } from "@weave-order/db";
import type { Db } from "@weave-order/db";
import { statusForFailureCode } from "@weave-order/schema";
import type { Unit } from "@weave-order/schema";
import { eq } from "drizzle-orm";
import { createKernel, isKernelError } from "../src/kernel";
import type { Kernel, KernelContext } from "../src/kernel";

/**
 * 作废箱的契约前置与确认发货的差异闸口径（WAN-299）。
 *
 * 契约依据：
 *   - C-002 写模型「作废箱 | 仅未复核箱；释放占用；已实发不可作废」；
 *   - ST-02「任意未发货状态可 VOIDED（仅未复核箱，已实发不可作废）」；
 *   - 产品规则 11「作废箱不参与打印、复核与发货统计」。
 *
 * 修复前的主状态死角：差异箱可以被作废，而作废只改 status、不清 has_discrepancy；
 * 确认发货的差异闸又是全量箱判断，于是作废箱一直以 SHIPMENT_DISCREPANCY_UNRESOLVED
 * 挡住发货，用户只能去处理一个已经丢弃的箱。
 *
 * 与仓库其它集成测试一样做「无库探测」：没有本地 PostgreSQL 时整组跳过。
 */
const DATABASE_URL =
  process.env.DATABASE_URL ?? "postgres://weave:weave@localhost:5433/weave_order";
const HUMAN: KernelContext = { actor: { type: "HUMAN", id: "box-void-guards-human" } };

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
  sampleCodes: string[];
}

/** 建客户 + 每行一个样品 + 已确认订单，返回订单与订单行 id（按输入顺序）。 */
async function seedOrder(
  kernel: Kernel,
  prefix: string,
  lines: ReadonlyArray<{ unit: Unit; quantity: number }>,
): Promise<SeededOrder> {
  const id = suffix();
  const customer = await kernel.customers.create(
    { code: `${prefix}-C-${id}`, name: "作废箱前置客户" },
    HUMAN,
  );
  const items: Array<{
    sampleId: string;
    quantity: { value: number; unit: Unit };
    unitPrice: { amount: number; currency: "CNY" };
  }> = [];
  const sampleCodes: string[] = [];
  for (const [index, line] of lines.entries()) {
    const sampleCode = `${prefix}-S${index}-${id}`;
    const sample = await kernel.samples.create(
      {
        code: sampleCode,
        name: `作废箱前置面料${index}`,
        unit: line.unit,
        costFloor: { amount: 100, currency: "CNY" },
      },
      HUMAN,
    );
    sampleCodes.push(sample.code);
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
  const byPosition = [...order.items].sort((a, b) => a.position - b.position);
  return {
    orderId: order.id,
    orderItemIds: byPosition.map((item) => item.id),
    sampleCodes,
  };
}

/** 断言内核拒绝，并回传失败消息。 */
async function expectRejected(run: Promise<unknown>, reason: string): Promise<string> {
  try {
    await run;
  } catch (error) {
    if (!isKernelError(error)) throw error;
    expect(error.details.reason).toBe(reason);
    // 新 reason 落在 422：入参合法但业务规则不接受，不进冲突表。
    expect(statusForFailureCode(error.code, error.details.reason)).toBe(422);
    return error.message;
  }
  throw new Error(`期望内核拒绝（${reason}），但调用成功了`);
}

describe("作废箱的契约前置", () => {
  it("未复核、无差异、未实发的箱 → 作废成功", async (ctx) => {
    if (!available || !db) {
      ctx.skip();
      return;
    }
    const kernel = kernelOf();
    const { orderId, orderItemIds } = await seedOrder(kernel, "BV-OK", [
      { unit: "meter", quantity: 10 },
    ]);
    const shipment = await kernel.orderShipments.create(
      {
        orderId,
        address: "作废箱放行地址",
        items: [{ orderItemId: orderItemIds[0]!, quantity: { value: 10, unit: "meter" } }],
      },
      HUMAN,
    );
    await kernel.print.jobs.createBoxes({ shipmentId: shipment.id, count: 1 }, HUMAN);
    const view = await kernel.print.views.getShipmentView(shipment.id);
    const boxId = view.boxes[0]!.id;

    const after = await kernel.print.jobs.voidBox(boxId, "测试作废", HUMAN);
    const voided = after.boxes.find((box) => box.id === boxId);
    expect(voided?.status).toBe("VOIDED");
  }, 30_000);

  it("有未处理差异的箱 → 422（BOX_HAS_DISCREPANCY），箱状态不变", async (ctx) => {
    const database = db;
    if (!available || !database) {
      ctx.skip();
      return;
    }
    const kernel = kernelOf();
    const { orderId, orderItemIds } = await seedOrder(kernel, "BV-DIFF", [
      { unit: "meter", quantity: 10 },
    ]);
    const shipment = await kernel.orderShipments.create(
      {
        orderId,
        address: "差异箱作废地址",
        items: [{ orderItemId: orderItemIds[0]!, quantity: { value: 10, unit: "meter" } }],
      },
      HUMAN,
    );
    await kernel.print.jobs.createBoxes({ shipmentId: shipment.id, count: 1 }, HUMAN);
    const view = await kernel.print.views.getShipmentView(shipment.id);
    const boxId = view.boxes[0]!.id;
    await database
      .update(orderBoxes)
      .set({ hasDiscrepancy: true })
      .where(eq(orderBoxes.id, boxId));

    // 修复前：没有任何前置校验，差异箱被直接作废。
    const message = await expectRejected(
      kernel.print.jobs.voidBox(boxId, "测试作废", HUMAN),
      "BOX_HAS_DISCREPANCY",
    );
    expect(message).toContain("差异");
    const rows = await database
      .select()
      .from(orderBoxes)
      .where(eq(orderBoxes.id, boxId));
    expect(rows[0]!.status).not.toBe("VOIDED");
  }, 30_000);

  it("已复核的箱 → 422（BOX_ALREADY_VERIFIED），箱状态不变", async (ctx) => {
    const database = db;
    if (!available || !database) {
      ctx.skip();
      return;
    }
    const kernel = kernelOf();
    const { orderId, orderItemIds } = await seedOrder(kernel, "BV-VERIFIED", [
      { unit: "meter", quantity: 10 },
    ]);
    const shipment = await kernel.orderShipments.create(
      {
        orderId,
        address: "已复核箱作废地址",
        items: [{ orderItemId: orderItemIds[0]!, quantity: { value: 10, unit: "meter" } }],
      },
      HUMAN,
    );
    await kernel.print.jobs.createBoxes({ shipmentId: shipment.id, count: 1 }, HUMAN);
    const view = await kernel.print.views.getShipmentView(shipment.id);
    const boxId = view.boxes[0]!.id;
    await database
      .update(orderBoxes)
      .set({ status: "PACKED", verifiedAt: new Date(), verifiedBy: "verifier" })
      .where(eq(orderBoxes.id, boxId));

    const message = await expectRejected(
      kernel.print.jobs.voidBox(boxId, "测试作废", HUMAN),
      "BOX_ALREADY_VERIFIED",
    );
    expect(message).toContain("复核");
    const rows = await database
      .select()
      .from(orderBoxes)
      .where(eq(orderBoxes.id, boxId));
    expect(rows[0]!.status).not.toBe("VOIDED");
  }, 30_000);

  it("已实发发货单下的箱 → 422（BOX_ALREADY_SHIPPED），箱状态不变", async (ctx) => {
    const database = db;
    if (!available || !database) {
      ctx.skip();
      return;
    }
    const kernel = kernelOf();
    const { orderId, orderItemIds } = await seedOrder(kernel, "BV-SHIPPED", [
      { unit: "meter", quantity: 10 },
    ]);
    const shipment = await kernel.orderShipments.create(
      {
        orderId,
        address: "已实发作废地址",
        items: [{ orderItemId: orderItemIds[0]!, quantity: { value: 10, unit: "meter" } }],
      },
      HUMAN,
    );
    await kernel.print.jobs.createBoxes({ shipmentId: shipment.id, count: 1 }, HUMAN);
    const view = await kernel.print.views.getShipmentView(shipment.id);
    const boxId = view.boxes[0]!.id;
    // 先正常确认发货：发货单进入 SHIPPED（箱本身没有 SHIPPED 值，实发只能查发货单）。
    const shipped = await kernel.orderShipments.markShipped(shipment.id, HUMAN);
    expect(shipped.status).toBe("SHIPPED");

    const message = await expectRejected(
      kernel.print.jobs.voidBox(boxId, "测试作废", HUMAN),
      "BOX_ALREADY_SHIPPED",
    );
    expect(message).toContain("实发");
    const rows = await database
      .select()
      .from(orderBoxes)
      .where(eq(orderBoxes.id, boxId));
    expect(rows[0]!.status).not.toBe("VOIDED");
  }, 30_000);

  it("重复作废同一箱 → 幂等：不报错，状态保持 VOIDED", async (ctx) => {
    if (!available || !db) {
      ctx.skip();
      return;
    }
    const kernel = kernelOf();
    const { orderId, orderItemIds } = await seedOrder(kernel, "BV-IDEMPOTENT", [
      { unit: "meter", quantity: 10 },
    ]);
    const shipment = await kernel.orderShipments.create(
      {
        orderId,
        address: "重复作废地址",
        items: [{ orderItemId: orderItemIds[0]!, quantity: { value: 10, unit: "meter" } }],
      },
      HUMAN,
    );
    await kernel.print.jobs.createBoxes({ shipmentId: shipment.id, count: 1 }, HUMAN);
    const view = await kernel.print.views.getShipmentView(shipment.id);
    const boxId = view.boxes[0]!.id;

    await kernel.print.jobs.voidBox(boxId, "第一次作废", HUMAN);
    const again = await kernel.print.jobs.voidBox(boxId, "重复点击", HUMAN);
    expect(again.boxes.find((box) => box.id === boxId)?.status).toBe("VOIDED");
  }, 30_000);

  it("作废箱不再接受复核扫码 → WRONG_BOX，箱状态不变", async (ctx) => {
    const database = db;
    if (!available || !database) {
      ctx.skip();
      return;
    }
    const kernel = kernelOf();
    const { orderId, orderItemIds, sampleCodes } = await seedOrder(kernel, "BV-SCAN", [
      { unit: "meter", quantity: 10 },
    ]);
    const shipment = await kernel.orderShipments.create(
      {
        orderId,
        address: "作废箱复核地址",
        items: [{ orderItemId: orderItemIds[0]!, quantity: { value: 10, unit: "meter" } }],
      },
      HUMAN,
    );
    await kernel.print.jobs.createBoxes({ shipmentId: shipment.id, count: 1 }, HUMAN);
    const view = await kernel.print.views.getShipmentView(shipment.id);
    const box = view.boxes[0]!;
    const itemCode = sampleCodes[0]!;

    await kernel.print.jobs.voidBox(box.id, "测试作废", HUMAN);
    const scanned = await kernel.print.jobs.verifyScan(
      { shipmentId: shipment.id, boxQr: box.qr, itemCode, quantity: 10 },
      HUMAN,
    );
    expect(scanned.ok).toBe(false);
    expect(scanned.result).toBe("WRONG_BOX");

    // 作废箱不被复核改回 PACKED。
    const rows = await database
      .select()
      .from(orderBoxes)
      .where(eq(orderBoxes.id, box.id));
    expect(rows[0]!.status).toBe("VOIDED");
    expect(rows[0]!.verifiedAt).toBeNull();
  }, 30_000);
});

describe("确认发货的差异闸只看活箱", () => {
  it("活箱有差异 → 确认发货仍 422 SHIPMENT_DISCREPANCY_UNRESOLVED", async (ctx) => {
    const database = db;
    if (!available || !database) {
      ctx.skip();
      return;
    }
    const kernel = kernelOf();
    const { orderId, orderItemIds } = await seedOrder(kernel, "BV-LIVE-DIFF", [
      { unit: "meter", quantity: 10 },
    ]);
    const shipment = await kernel.orderShipments.create(
      {
        orderId,
        address: "活箱差异地址",
        items: [{ orderItemId: orderItemIds[0]!, quantity: { value: 10, unit: "meter" } }],
      },
      HUMAN,
    );
    await kernel.print.jobs.createBoxes({ shipmentId: shipment.id, count: 1 }, HUMAN);
    const view = await kernel.print.views.getShipmentView(shipment.id);
    await database
      .update(orderBoxes)
      .set({ hasDiscrepancy: true })
      .where(eq(orderBoxes.id, view.boxes[0]!.id));

    const message = await expectRejected(
      kernel.orderShipments.markShipped(shipment.id, HUMAN),
      "SHIPMENT_DISCREPANCY_UNRESOLVED",
    );
    expect(message).toContain("差异");
  }, 30_000);

  it("作废箱遗留 has_discrepancy + 活箱无差异 + 数量一致 → 确认发货放行", async (ctx) => {
    const database = db;
    if (!available || !database) {
      ctx.skip();
      return;
    }
    const kernel = kernelOf();
    const { orderId, orderItemIds } = await seedOrder(kernel, "BV-VOID-DIFF", [
      { unit: "meter", quantity: 10 },
    ]);
    const shipment = await kernel.orderShipments.create(
      {
        orderId,
        address: "作废箱遗留差异地址",
        items: [{ orderItemId: orderItemIds[0]!, quantity: { value: 10, unit: "meter" } }],
      },
      HUMAN,
    );
    await kernel.print.jobs.createBoxes({ shipmentId: shipment.id, count: 2 }, HUMAN);
    const view = await kernel.print.views.getShipmentView(shipment.id);
    expect(view.boxes).toHaveLength(2);
    const [voided, kept] = view.boxes;

    // 正常作废一箱（此时它还没有差异，前置放行）。
    await kernel.print.jobs.voidBox(voided!.id, "测试作废", HUMAN);
    // 历史数据自愈场景：作废箱仍带着未清掉的 has_discrepancy（修复前作废不清差异）。
    await database
      .update(orderBoxes)
      .set({ hasDiscrepancy: true })
      .where(eq(orderBoxes.id, voided!.id));
    // 剩余货并回保留的箱：活箱数量与发货数量一致。
    await database
      .update(orderBoxItems)
      .set({ quantityMilli: 10_000 })
      .where(eq(orderBoxItems.boxId, kept!.id));

    // 修复前：差异闸看全量箱，作废箱的 has_discrepancy 把发货挡住，
    // 用户只能去处理一个已经丢弃的箱。
    const shipped = await kernel.orderShipments.markShipped(shipment.id, HUMAN);
    expect(shipped.status).toBe("SHIPPED");
  }, 30_000);
});
