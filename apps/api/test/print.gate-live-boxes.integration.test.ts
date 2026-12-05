import { Pool } from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createDb, orderBoxItems, orderBoxes, tenants } from "@weave-order/db";
import type { Db } from "@weave-order/db";
import { and, eq } from "drizzle-orm";
import { createKernel, isKernelError } from "../src/kernel";
import type { Kernel, KernelContext } from "../src/kernel";
import { requirePrintTestEnv } from "./support/print-env";

/**
 * 打印闸按活箱计算（产品规则 11「作废箱不参与打印、复核与发货统计」）。
 *
 * 契约依据：
 *   - 产品模块 04-orders-shipping 规则 11；
 *   - C-002 写模型「作废箱 | 仅未复核箱；释放占用；已实发不可作废」。
 *
 * 修复前的缺口：确认发货的数量闸（WAN-283 / PR #203）与差异闸（WAN-299 / PR #213）
 * 都已改成只看活箱，但打印侧仍按全量箱判断——历史上「已作废且带 has_discrepancy」的箱
 * 继续以 DISCREPANCY 挡住一键打印，作废箱的数量还会误触发 QUANTITY_MISMATCH。
 *
 * 真实 PostgreSQL + 真内核（不走 mock）：每条用例都落到真表上。
 * 没有数据库时整组报错而不是跳过（见 test/support/print-env.ts），CI 还会断言执行数。
 */
const DATABASE_URL =
  process.env.DATABASE_URL ?? "postgres://weave:weave@localhost:5433/weave_order";
const HUMAN: KernelContext = {
  actor: { type: "HUMAN", id: "print-live-boxes-owner", role: "OWNER" },
};

let probe: Pool | null = null;
let available = false;
let db: Db | null = null;
let tenantId = "";

const suffix = () => `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;

beforeAll(async () => {
  probe = new Pool({ connectionString: DATABASE_URL, connectionTimeoutMillis: 1500, max: 2 });
  try {
    const table = await probe.query<{ exists: boolean }>(
      `SELECT to_regclass('public.order_boxes') IS NOT NULL
          AND to_regclass('public.order_box_items') IS NOT NULL
          AND to_regclass('public.shipment_items') IS NOT NULL
          AND to_regclass('public.print_jobs') IS NOT NULL AS exists`,
    );
    available = table.rows[0]?.exists === true;
  } catch {
    available = false;
  } finally {
    await probe?.end();
    probe = null;
  }
  if (!available) return;
  // 独立租户：待发货列表（listPendingShipping）按租户取订单，
  // 共用默认租户会把别的用例的订单混进来。
  const handle = createDb(DATABASE_URL);
  db = handle.db;
  const rows = await handle.db
    .insert(tenants)
    .values({ slug: `print-live-${suffix()}`, name: "打印活箱闸测试租户" })
    .returning();
  tenantId = rows[0]!.id;
});

afterAll(async () => {
  await probe?.end();
});

function kernelOf(): Kernel {
  if (!db) throw new Error("数据库不可用");
  return createKernel(db, undefined, { tenantId });
}

interface Seeded {
  orderId: string;
  shipmentId: string;
  sampleCode: string;
}

/** 建客户 + 样品 + 已确认订单 + 发货单（单行 10 米）。 */
async function seedShipment(kernel: Kernel, prefix: string): Promise<Seeded> {
  const id = suffix();
  const customer = await kernel.customers.create(
    { code: `${prefix}-C-${id}`, name: `活箱客户 ${id}` },
    HUMAN,
  );
  const sample = await kernel.samples.create(
    {
      code: `${prefix}-S-${id}`,
      name: "40S 精梳棉汗布",
      category: "cotton",
      unit: "meter",
      costFloor: { amount: 300, currency: "CNY" },
    },
    HUMAN,
  );
  const order = await kernel.orders.create(
    {
      customerId: customer.id,
      code: `${prefix}-O-${id}`,
      currency: "CNY",
      items: [
        {
          sampleId: sample.id,
          quantity: { value: 10, unit: "meter" },
          unitPrice: { amount: 1000, currency: "CNY" },
        },
      ],
    },
    HUMAN,
  );
  await kernel.orders.confirm(order.id, HUMAN);
  const confirmed = await kernel.orders.getById(order.id);
  const shipment = await kernel.orderShipments.create(
    {
      orderId: order.id,
      carrier: "顺丰",
      trackingNumber: `SF${id}`,
      address: "绍兴市柯桥区创意路 8 号",
      items: [
        {
          orderItemId: confirmed.items[0]!.id,
          quantity: { value: 10, unit: "meter" },
        },
      ],
    },
    HUMAN,
  );
  return { orderId: order.id, shipmentId: shipment.id, sampleCode: sample.code };
}

/** 断言内核拒绝，并校验业务 reason。 */
async function expectRejected(run: Promise<unknown>, reason: string): Promise<void> {
  try {
    await run;
  } catch (error) {
    expect(isKernelError(error)).toBe(true);
    if (isKernelError(error)) expect(error.details.reason).toBe(reason);
    return;
  }
  throw new Error(`期望内核拒绝（${reason}），但调用成功了`);
}

/**
 * 造历史遗留数据：作废箱仍带着未清掉的 has_discrepancy。
 *
 * 顺序很关键：现在的作废前置要求「无差异才可作废」，所以必须先作废、再补上差异标记，
 * 才能复现「修复前作废不清差异」留下的存量形态。
 */
async function markLeftoverDiscrepancy(database: Db, boxId: string): Promise<void> {
  await database.update(orderBoxes).set({ hasDiscrepancy: true }).where(eq(orderBoxes.id, boxId));
}

/**
 * 模拟「作废箱里的货已并回活箱，但作废箱的明细行没清」的历史形态：
 * 活箱数量等于发货数量，作废箱仍占着旧数量。
 */
async function repackIntoLiveBox(
  database: Db,
  voidedBoxId: string,
  liveBoxId: string,
): Promise<void> {
  const moved = await database
    .select()
    .from(orderBoxItems)
    .where(eq(orderBoxItems.boxId, voidedBoxId));
  expect(moved.length).toBeGreaterThan(0);
  for (const item of moved) {
    const liveRows = await database
      .select()
      .from(orderBoxItems)
      .where(
        and(eq(orderBoxItems.boxId, liveBoxId), eq(orderBoxItems.orderItemId, item.orderItemId)),
      );
    const live = liveRows[0];
    if (!live) throw new Error("活箱缺少对应订单行，无法模拟并箱");
    await database
      .update(orderBoxItems)
      .set({ quantityMilli: live.quantityMilli + item.quantityMilli })
      .where(eq(orderBoxItems.id, live.id));
  }
}

describe("打印闸按活箱计算（产品规则 11）", () => {
  it("验收 1：只有作废箱带遗留差异 → 打印闸不报 DISCREPANCY，一键打印放行", async (ctx) => {
    if (!available || !db) {
      requirePrintTestEnv(ctx, "缺少 order_boxes 等打印表（PostgreSQL 未迁移）");
      return;
    }
    const database = db;
    const kernel = kernelOf();
    const { shipmentId } = await seedShipment(kernel, "PL-DIFF");
    await kernel.print.jobs.createBoxes({ shipmentId, count: 2, autoAssign: true }, HUMAN);
    const created = await kernel.print.views.getShipmentView(shipmentId);
    expect(created.boxes).toHaveLength(2);
    const [voided, live] = created.boxes;

    // 正常作废一箱（此时无差异，前置放行），再补上历史遗留的差异标记。
    await kernel.print.jobs.voidBox(voided!.id, "活箱闸测试作废", HUMAN);
    await markLeftoverDiscrepancy(database, voided!.id);
    // 作废箱里的货并回活箱：活箱 10 米 = 发货 10 米。
    await repackIntoLiveBox(database, voided!.id, live!.id);

    // 修复前：差异闸看全量箱，作废箱的 has_discrepancy 把一键打印挡住。
    const view = await kernel.print.views.getShipmentView(shipmentId);
    expect(view.printBlockedReason).not.toBe("DISCREPANCY");
    expect(view.printBlockedReason).toBeNull();

    // 打印确实不被阻断：拣货单一键打印能入队。
    const bundle = await kernel.print.jobs.enqueueBundle(
      { shipmentId, pickingListCopies: 1, deliveryNoteCopies: 0, boxLabelCopies: 0 },
      HUMAN,
    );
    expect(bundle.jobs).toHaveLength(1);
  }, 30_000);

  it("验收 2：活箱带 has_discrepancy → 仍然是 DISCREPANCY", async (ctx) => {
    if (!available || !db) {
      requirePrintTestEnv(ctx, "缺少 order_boxes 等打印表（PostgreSQL 未迁移）");
      return;
    }
    const database = db;
    const kernel = kernelOf();
    const { shipmentId } = await seedShipment(kernel, "PL-LIVE-DIFF");
    await kernel.print.jobs.createBoxes({ shipmentId, count: 1, autoAssign: true }, HUMAN);
    const view = await kernel.print.views.getShipmentView(shipmentId);
    await markLeftoverDiscrepancy(database, view.boxes[0]!.id);

    const after = await kernel.print.views.getShipmentView(shipmentId);
    expect(after.printBlockedReason).toBe("DISCREPANCY");
    await expectRejected(
      kernel.print.jobs.enqueueBundle(
        { shipmentId, pickingListCopies: 1, deliveryNoteCopies: 1, boxLabelCopies: 1 },
        HUMAN,
      ),
      "PRINT_DISCREPANCY_UNRESOLVED",
    );
  }, 30_000);

  it("验收 3：作废箱数量不计入 boxQuantity → 活箱合计与发货数量一致时不报 QUANTITY_MISMATCH", async (ctx) => {
    if (!available || !db) {
      requirePrintTestEnv(ctx, "缺少 order_boxes 等打印表（PostgreSQL 未迁移）");
      return;
    }
    const database = db;
    const kernel = kernelOf();
    const { shipmentId } = await seedShipment(kernel, "PL-QTY");
    await kernel.print.jobs.createBoxes({ shipmentId, count: 2, autoAssign: true }, HUMAN);
    const created = await kernel.print.views.getShipmentView(shipmentId);
    const [voided, live] = created.boxes;
    expect(created.totalQuantity).toBe(10);

    await kernel.print.jobs.voidBox(voided!.id, "活箱闸测试作废", HUMAN);
    // 作废箱仍占着 5 米（历史形态），活箱并回后是 10 米。
    await repackIntoLiveBox(database, voided!.id, live!.id);

    // 修复前：boxQuantity = 10（活箱）+ 5（作废箱）= 15，与发货数量 10 不符 → 误报数量不一致。
    const view = await kernel.print.views.getShipmentView(shipmentId);
    expect(view.boxQuantity).toBe(10);
    expect(view.printBlockedReason).toBeNull();
  }, 30_000);

  it("验收 4：全部箱都被作废 → 按「无箱」处理 NO_BOXES，一键打印不放行", async (ctx) => {
    if (!available || !db) {
      requirePrintTestEnv(ctx, "缺少 order_boxes 等打印表（PostgreSQL 未迁移）");
      return;
    }
    const kernel = kernelOf();
    const { shipmentId } = await seedShipment(kernel, "PL-ALL-VOID");
    await kernel.print.jobs.createBoxes({ shipmentId, count: 1, autoAssign: true }, HUMAN);
    const view = await kernel.print.views.getShipmentView(shipmentId);
    await kernel.print.jobs.voidBox(view.boxes[0]!.id, "活箱闸测试作废", HUMAN);

    // 修复前：作废箱仍算「有箱」，打印闸放行。
    const after = await kernel.print.views.getShipmentView(shipmentId);
    expect(after.printBlockedReason).toBe("NO_BOXES");
    expect(after.boxes).toHaveLength(1);
    expect(after.boxes[0]!.status).toBe("VOIDED");

    // 箱唛与发货单都被挡住，拣货单也不放行（一键打印整单不放行）。
    await expectRejected(
      kernel.print.jobs.enqueue(
        { kind: "BOX_LABEL", shipmentId, boxId: view.boxes[0]!.id, copies: 1 },
        HUMAN,
      ),
      "PRINT_QUANTITY_MISMATCH",
    );
    await expectRejected(
      kernel.print.jobs.enqueueBundle(
        { shipmentId, pickingListCopies: 1, deliveryNoteCopies: 1, boxLabelCopies: 1 },
        HUMAN,
      ),
      "PRINT_QUANTITY_MISMATCH",
    );
  }, 30_000);

  it("验收 5：待发货列表的 hasDiscrepancy 只反映活箱", async (ctx) => {
    if (!available || !db) {
      requirePrintTestEnv(ctx, "缺少 order_boxes 等打印表（PostgreSQL 未迁移）");
      return;
    }
    const database = db;
    const kernel = kernelOf();

    // 订单甲：活箱带差异 → 列表必须标记。
    const flagged = await seedShipment(kernel, "PL-LIST-FLAG");
    await kernel.print.jobs.createBoxes(
      { shipmentId: flagged.shipmentId, count: 1, autoAssign: true },
      HUMAN,
    );
    const flaggedView = await kernel.print.views.getShipmentView(flagged.shipmentId);
    await markLeftoverDiscrepancy(database, flaggedView.boxes[0]!.id);

    // 订单乙：唯一一箱作废且带遗留差异 → 列表不得标记。
    const voided = await seedShipment(kernel, "PL-LIST-VOID");
    await kernel.print.jobs.createBoxes(
      { shipmentId: voided.shipmentId, count: 1, autoAssign: true },
      HUMAN,
    );
    const voidedView = await kernel.print.views.getShipmentView(voided.shipmentId);
    await kernel.print.jobs.voidBox(voidedView.boxes[0]!.id, "活箱闸测试作废", HUMAN);
    await markLeftoverDiscrepancy(database, voidedView.boxes[0]!.id);

    const summaries = await kernel.print.views.listPendingShipping(50);
    const byOrder = new Map(summaries.map((summary) => [summary.orderId, summary]));
    expect(byOrder.get(flagged.orderId)?.hasDiscrepancy).toBe(true);
    // 修复前：作废箱的差异会显示在订单行上。
    expect(byOrder.get(voided.orderId)?.hasDiscrepancy).toBe(false);
  }, 30_000);
});
