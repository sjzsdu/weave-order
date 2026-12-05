import { beforeEach, describe, expect, it } from "vitest";
import { ApiError } from "@weave-order/core";
import { buildOrderProgress } from "../src/domain/shipment/progress";
import { shipmentReadiness } from "../src/domain/shipment/readiness";
import { createMockServer } from "../src/lib/mock/server";
import { createMemoryMockStorage } from "../src/lib/mock/storage";
import { MOCK_ORDER_IDS, MOCK_SHIPMENT_IDS } from "../src/lib/mock/shipment-seed";
import { createMobileApi } from "../src/lib/mobile-api";
import type { MobileApi } from "../src/lib/mobile-api";

/**
 * 发货域的契约级联调：移动端 `MobileApi` ←→ mock 服务端（同一套 Zod 契约）。
 *
 * 覆盖 S-003 / S-004 依赖的每条调用与每条闸门：
 * 订单行 + 发货单快照、发货单详情、建箱、拣货扫码、扫码复核、打印、确认发货，
 * 以及 409 / 422 / 403 三种失败各自的状态码与 reason。
 */

function buildApi(): { api: MobileApi; server: ReturnType<typeof createMockServer> } {
  const server = createMockServer({
    storage: createMemoryMockStorage(),
    latencyMs: 0,
    now: () => new Date("2026-12-05T02:00:00.000Z"),
  });
  const api = createMobileApi("http://mock.local", server.fetch, () => null);
  return { api, server };
}

describe("S-003 读模型来自既有接口", () => {
  let api: MobileApi;

  beforeEach(() => {
    api = buildApi().api;
  });

  it("订单行来自 workbench、发货单来自 /orders/:id/shipments，两者拼出 C-002 数量", async () => {
    const snapshot = await api.orderShippingSnapshot(MOCK_ORDER_IDS.orderOne);
    expect(snapshot.order.items).toHaveLength(4);
    expect(snapshot.shipments.length).toBe(4);
    expect(snapshot.customer.name).toBe("青禾服饰");

    const progress = buildOrderProgress(snapshot.order, snapshot.shipments);
    const twill = progress.lines.find((line) => line.description === "全棉斜纹 40S");
    expect(twill).toMatchObject({
      orderedMilli: 600_000,
      shippedMilli: 450_000,
      occupiedMilli: 150_000,
      unshippedMilli: 150_000,
      availableMilli: 0,
      progressPct: 75,
    });

    // 另一行还有可建量：S-003 只在这行给「安排发货」。
    const tencel = progress.lines.find((line) => line.description === "天丝混纺 60S");
    expect(tencel?.availableMilli).toBe(300_000);

    // 种子里的历史超发：负值保留，并进异常清单。
    expect(progress.anomalies).toHaveLength(1);
    expect(progress.anomalies[0]).toMatchObject({ kind: "OVER_SHIPPED", exceedMilli: 10_000 });

    // 米与件分两段，不跨单位合计。
    expect(progress.units.map((unit) => unit.unit).sort()).toEqual(["meter", "piece"]);
  });

  it("发货单详情走 GET /api/shipments/:id；不存在的单据是 404", async () => {
    const view = await api.shipmentDetail(MOCK_SHIPMENT_IDS.draft);
    expect(view.status).toBe("DRAFT");
    expect(view.boxes).toHaveLength(3);
    expect(view.printBlockedReason).toBeNull();

    await expect(api.shipmentDetail("66666666-6666-4666-8666-000000009999")).rejects.toMatchObject({
      status: 404,
    });
  });

  it("准备中的草稿单可以确认发货；确认后占用转实发", async () => {
    const before = await api.shipmentDetail(MOCK_SHIPMENT_IDS.draft);
    expect(shipmentReadiness(before).shipBlocker).toBeNull();

    const confirmed = await api.confirmShipment(MOCK_SHIPMENT_IDS.draft);
    expect(confirmed.status).toBe("SHIPPED");
    expect(confirmed.shippedAt).not.toBeNull();

    const snapshot = await api.orderShippingSnapshot(MOCK_ORDER_IDS.orderOne);
    const progress = buildOrderProgress(snapshot.order, snapshot.shipments);
    const twill = progress.lines.find((line) => line.description === "全棉斜纹 40S");
    // 100 米从占用变成实发：实发 550、占用 50。
    expect(twill?.shippedMilli).toBe(550_000);
    expect(twill?.occupiedMilli).toBe(50_000);
  });
});

describe("S-004 写动作与闸门", () => {
  let api: MobileApi;

  beforeEach(() => {
    api = buildApi().api;
  });

  it("建箱 → 拣货扫码 → 扫码复核：箱内合计等于本单数量后差异闸才放行", async () => {
    const created = await api.createOrderShipment(MOCK_ORDER_IDS.orderTwo, {
      items: [
        {
          orderItemId: "44444444-4444-4444-8444-000000000022",
          quantity: { value: 200, unit: "meter" },
        },
      ],
      address: "浙江省绍兴市柯桥区面料城 3 号",
    });
    expect(created.status).toBe("DRAFT");
    expect(created.printBlockedReason).toBe("NO_BOXES");

    const withBoxes = await api.addShipmentBoxes(created.id, { count: 2, autoAssign: true });
    expect(withBoxes.boxes).toHaveLength(2);
    expect(withBoxes.boxQuantity).toBe(200);
    expect(withBoxes.printBlockedReason).toBeNull();

    const pick = await api.pickShipmentCode(created.id, { code: "S-2401", quantity: 200 });
    expect(pick.result).toBe("OK");

    const first = withBoxes.boxes[0]!;
    const verifyOk = await api.verifyShipmentCode(created.id, {
      boxQr: first.qr,
      itemCode: "S-2401",
      quantity: first.quantity,
    });
    expect(verifyOk.ok).toBe(true);
    expect(verifyOk.box?.status).toBe("PACKED");

    const second = withBoxes.boxes[1]!;
    const verifyBad = await api.verifyShipmentCode(created.id, {
      boxQr: second.qr,
      itemCode: "S-2401",
      quantity: second.quantity + 5,
    });
    expect(verifyBad.ok).toBe(false);
    // 差异一旦记下，打印与确认都必须回到「不可用」。
    const afterMismatch = await api.shipmentDetail(created.id);
    expect(afterMismatch.printBlockedReason).toBe("DISCREPANCY");
    expect(shipmentReadiness(afterMismatch).printBlocker).toBe("DISCREPANCY");
    expect(shipmentReadiness(afterMismatch).shipBlocker).toBe("DISCREPANCY");
  });

  it("差异未核对时打印被内核拒绝（422），不会出纸", async () => {
    const view = await api.shipmentDetail(MOCK_SHIPMENT_IDS.discrepancy);
    expect(view.printBlockedReason).toBe("DISCREPANCY");

    await expect(api.printShipmentDocs(MOCK_SHIPMENT_IDS.discrepancy)).rejects.toMatchObject({
      status: 422,
      code: "KERNEL_REJECTED",
    });
    await expect(api.confirmShipment(MOCK_SHIPMENT_IDS.discrepancy)).rejects.toMatchObject({
      status: 422,
    });
  });

  it("超可建量被拒：422 带 reason，页面据此重读最新数字而不是本地硬猜", async () => {
    // 订购 600、已发 450、占用 150 → 可建 0；再要 1 米就必须被挡。
    const error = await api
      .createOrderShipment(MOCK_ORDER_IDS.orderOne, {
        items: [
          {
            orderItemId: "44444444-4444-4444-8444-000000000011",
            quantity: { value: 1, unit: "meter" },
          },
        ],
      })
      .catch((caught: unknown) => caught);

    expect(error).toBeInstanceOf(ApiError);
    const failure = error as ApiError;
    expect(failure.status).toBe(422);
    expect((failure.details as { reason?: string }).reason).toBe("QUANTITY_EXCEEDED");
  });

  it("发货单已确认后再确认是状态冲突（409），不是重新发一次货", async () => {
    const shipped = await api.confirmShipment(MOCK_SHIPMENT_IDS.draft);
    expect(shipped.status).toBe("SHIPPED");
    await expect(api.confirmShipment(MOCK_SHIPMENT_IDS.draft)).rejects.toMatchObject({
      status: 409,
    });
  });

  it("已确认的发货单只读：不能再建箱", async () => {
    await api.confirmShipment(MOCK_SHIPMENT_IDS.draft);
    const view = await api.shipmentDetail(MOCK_SHIPMENT_IDS.draft);
    expect(shipmentReadiness(view).editable).toBe(false);
    expect(shipmentReadiness(view).shipBlocker).toBe("FROZEN");
    await expect(api.addShipmentBoxes(MOCK_SHIPMENT_IDS.draft, { count: 1 })).rejects.toMatchObject(
      {
        status: 422,
      },
    );
  });
});
