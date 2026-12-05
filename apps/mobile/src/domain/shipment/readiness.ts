import type { ShipmentView } from "@weave-order/schema";

/**
 * 发货单可写性判定（C-002「写模型」+ 产品规则 8/9）。
 *
 * 页面只按这份判定显隐，不各自拼条件：
 *
 * - `printBlockedReason` 是服务端给的权威拦截原因（箱唛与明细不一致 / 无箱 /
 *   数量不符），非空时打印与确认发货都必须**不可用**——差异未核对前不允许出纸，
 *   也不允许确认（产品规则 8）；
 * - 已确认（`SHIPPED` / `DELIVERED`）或已取消的发货单只读：箱、扫码、确认全部关闭；
 * - 收货地址不是端上能算死的闸：内核允许「地址为空但客户有联系电话」通过，
 *   端上没有客户电话，因此只提示、不冒充拦截。
 */

export type ShipmentBlocker = "DISCREPANCY" | "NO_BOXES" | "QUANTITY_MISMATCH" | "FROZEN";

export interface ShipmentReadiness {
  /** 是否还能建箱 / 扫码（只有 DRAFT / PACKED 可以）。 */
  editable: boolean;
  /** 打印被拦的原因；null = 可以打印。 */
  printBlocker: ShipmentBlocker | null;
  /** 确认发货被拦的原因；null = 可以确认。 */
  shipBlocker: ShipmentBlocker | null;
  /** 参与统计的箱（作废箱不算）。 */
  liveBoxCount: number;
  /** 未封箱的箱。 */
  openBoxCount: number;
  /** 有差异待核对的箱。 */
  discrepancyBoxCount: number;
  /** 箱内合计与发货数量是否一致。 */
  quantitiesMatched: boolean;
  /** 收货地址是否已填（空只提示，不拦确认）。 */
  hasAddress: boolean;
}

function fromPrintReason(reason: ShipmentView["printBlockedReason"]): ShipmentBlocker | null {
  if (reason === "DISCREPANCY") return "DISCREPANCY";
  if (reason === "NO_BOXES") return "NO_BOXES";
  if (reason === "QUANTITY_MISMATCH") return "QUANTITY_MISMATCH";
  return null;
}

export function shipmentReadiness(view: ShipmentView): ShipmentReadiness {
  const liveBoxes = view.boxes.filter((box) => box.status !== "VOIDED");
  const editable = view.status === "DRAFT" || view.status === "PACKED";
  const printBlocker = fromPrintReason(view.printBlockedReason);
  // 已冻结的发货单：补打沿原快照仍可做，但确认发货没有意义。
  const shipBlocker: ShipmentBlocker | null = editable ? printBlocker : "FROZEN";
  return {
    editable,
    printBlocker,
    shipBlocker,
    liveBoxCount: liveBoxes.length,
    openBoxCount: liveBoxes.filter((box) => box.status === "OPEN").length,
    discrepancyBoxCount: liveBoxes.filter((box) => box.hasDiscrepancy).length,
    quantitiesMatched: Math.abs(view.boxQuantity - view.totalQuantity) <= 0.0005,
    hasAddress: Boolean(view.address?.trim()),
  };
}

/** 拦截原因的一句话说明：页面和确认弹层共用，避免两处措辞不同。 */
export const SHIPMENT_BLOCKER_TEXT: Record<ShipmentBlocker, string> = {
  DISCREPANCY: "箱唛与明细不一致：先核对差异，再打印或确认",
  NO_BOXES: "还没有箱：先建箱并完成扫码复核",
  QUANTITY_MISMATCH: "箱内合计与发货数量不一致：先核对差异",
  FROZEN: "发货单已确认或已取消：只读，不提供编辑与确认",
};
