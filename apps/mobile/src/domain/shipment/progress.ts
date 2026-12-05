import type { Order, Shipment, ShipmentStatus, Unit } from "@weave-order/schema";
import { formatQuantity, toMilli } from "../../lib/format";

/**
 * 订单分批发货读模型（C-002「读模型」的产品化实现）。
 *
 * 数字口径只有一条来源：
 * - `DRAFT` / `PACKED` 计入占用 `R`，`SHIPPED` / `DELIVERED` 计入实发 `S`，
 *   `CANCELLED` 两列都不计；
 * - 未发 = `Q − S`，可新建 = `Q − S − R`；
 * - 按订单行与单位分别计算，**不跨单位合计**（米和公斤凑不成一个数）；
 * - 负值保留并标异常，不截零；
 * - 进度 0–100 整数，只有「每行齐量且无异常」才允许 100，否则最高 99。
 *
 * 这里只做契约规定的换算：行、单位、数量都来自 `GET /api/orders/:id` 与
 * `GET /api/orders/:id/shipments` 的快照，页面不自造业务字段。
 * 运算走整数毫单位（`lib/format.toMilli`），避免浮点误差改写「是否超发」的判断。
 */

export interface OrderLineProgress {
  orderItemId: string;
  position: number;
  description: string;
  unit: Unit;
  /** 订购 Q。 */
  orderedMilli: number;
  /** 实发 S：SHIPPED / DELIVERED 的发货明细之和。 */
  shippedMilli: number;
  /** 占用 R：DRAFT / PACKED 的发货明细之和。 */
  occupiedMilli: number;
  /** 未发 = Q − S，可为负。 */
  unshippedMilli: number;
  /** 可新建 = Q − S − R，可为负。 */
  availableMilli: number;
  /** 0–100；只有本行齐量且无异常才是 100。 */
  progressPct: number;
}

export type AnomalyKind = "OVER_SHIPPED" | "OVER_OCCUPIED";

export interface ProgressAnomaly {
  orderItemId: string;
  position: number;
  description: string;
  unit: Unit;
  kind: AnomalyKind;
  /** 超出的数量（正数）：超发量或超出可建量。 */
  exceedMilli: number;
  shippedMilli: number;
  orderedMilli: number;
}

export interface UnitProgress {
  unit: Unit;
  orderedMilli: number;
  shippedMilli: number;
  occupiedMilli: number;
  unshippedMilli: number;
  availableMilli: number;
  lineCount: number;
}

export interface OrderProgress {
  orderId: string;
  orderNo: string;
  status: Order["status"];
  lines: OrderLineProgress[];
  /** 每个单位一段，不跨单位合并。 */
  units: UnitProgress[];
  anomalies: ProgressAnomaly[];
  /** 每行占比的整数平均；非「每行齐量且无异常」最高 99。 */
  progressPct: number;
  /** 每行都齐量且无异常。 */
  fullyShipped: boolean;
}

/** 发货单状态 → 计入哪一列。CANCELLED 为枚举保留值，两列都不计。 */
export function quantityColumnOf(status: ShipmentStatus): "shipped" | "occupied" | "ignored" {
  if (status === "SHIPPED" || status === "DELIVERED") return "shipped";
  if (status === "DRAFT" || status === "PACKED") return "occupied";
  return "ignored";
}

/**
 * 单行进度：齐量且无异常给 100，其余最多 99。
 *
 * 超发（S > Q）落在 `floor(S/Q*100)` 会算出 100 以上，必须压回 99 ——
 * 否则「超发」在界面上看起来比「正好发完」还完整。
 */
export function lineProgressPct(
  orderedMilli: number,
  shippedMilli: number,
  anomalous: boolean,
): number {
  if (orderedMilli <= 0) return 0;
  if (!anomalous && shippedMilli >= orderedMilli) return 100;
  const raw = Math.floor((shippedMilli * 100) / orderedMilli);
  return Math.max(0, Math.min(99, raw));
}

export function buildOrderProgress(order: Order, shipments: readonly Shipment[]): OrderProgress {
  const shippedByLine = new Map<string, number>();
  const occupiedByLine = new Map<string, number>();
  for (const shipment of shipments) {
    const column = quantityColumnOf(shipment.status);
    if (column === "ignored") continue;
    const target = column === "shipped" ? shippedByLine : occupiedByLine;
    for (const item of shipment.items) {
      target.set(
        item.orderItemId,
        (target.get(item.orderItemId) ?? 0) + toMilli(item.quantity.value),
      );
    }
  }

  const lines: OrderLineProgress[] = [...order.items]
    .sort((left, right) => left.position - right.position)
    .map((item) => {
      const orderedMilli = toMilli(item.quantity.value);
      const shippedMilli = shippedByLine.get(item.id) ?? 0;
      const occupiedMilli = occupiedByLine.get(item.id) ?? 0;
      const unshippedMilli = orderedMilli - shippedMilli;
      const availableMilli = unshippedMilli - occupiedMilli;
      const anomalous = unshippedMilli < 0 || availableMilli < 0;
      return {
        orderItemId: item.id,
        position: item.position,
        description: item.description,
        unit: item.quantity.unit,
        orderedMilli,
        shippedMilli,
        occupiedMilli,
        unshippedMilli,
        availableMilli,
        progressPct: lineProgressPct(orderedMilli, shippedMilli, anomalous),
      };
    });

  const anomalies: ProgressAnomaly[] = [];
  for (const line of lines) {
    if (line.unshippedMilli < 0) {
      anomalies.push({
        orderItemId: line.orderItemId,
        position: line.position,
        description: line.description,
        unit: line.unit,
        kind: "OVER_SHIPPED",
        exceedMilli: -line.unshippedMilli,
        shippedMilli: line.shippedMilli,
        orderedMilli: line.orderedMilli,
      });
      continue;
    }
    if (line.availableMilli < 0) {
      anomalies.push({
        orderItemId: line.orderItemId,
        position: line.position,
        description: line.description,
        unit: line.unit,
        kind: "OVER_OCCUPIED",
        exceedMilli: -line.availableMilli,
        shippedMilli: line.shippedMilli,
        orderedMilli: line.orderedMilli,
      });
    }
  }

  return {
    orderId: order.id,
    orderNo: order.code,
    status: order.status,
    lines,
    units: summarizeUnits(lines),
    anomalies,
    progressPct: overallProgressPct(lines),
    fullyShipped: lines.length > 0 && lines.every((line) => line.progressPct === 100),
  };
}

/** 按单位汇总；同一单位内相加，不同单位各占一段。 */
export function summarizeUnits(lines: readonly OrderLineProgress[]): UnitProgress[] {
  const byUnit = new Map<Unit, UnitProgress>();
  for (const line of lines) {
    const entry = byUnit.get(line.unit) ?? {
      unit: line.unit,
      orderedMilli: 0,
      shippedMilli: 0,
      occupiedMilli: 0,
      unshippedMilli: 0,
      availableMilli: 0,
      lineCount: 0,
    };
    byUnit.set(line.unit, {
      unit: line.unit,
      orderedMilli: entry.orderedMilli + line.orderedMilli,
      shippedMilli: entry.shippedMilli + line.shippedMilli,
      occupiedMilli: entry.occupiedMilli + line.occupiedMilli,
      unshippedMilli: entry.unshippedMilli + line.unshippedMilli,
      availableMilli: entry.availableMilli + line.availableMilli,
      lineCount: entry.lineCount + 1,
    });
  }
  return [...byUnit.values()];
}

/**
 * 整单进度：行占比的整数平均。
 *
 * 不用数量相除，是因为不同单位的数量不能相加（C-002）；
 * 只有每行 100 时平均才可能到 100，因此「非齐量最高 99」自动成立。
 */
export function overallProgressPct(lines: readonly OrderLineProgress[]): number {
  if (lines.length === 0) return 0;
  const total = lines.reduce((sum, line) => sum + line.progressPct, 0);
  return Math.max(0, Math.min(100, Math.floor(total / lines.length)));
}

/** 展示用的发货单号；与内核 `shipmentNo()` 同一规则（ID 前 8 位）。 */
export function shipmentNo(shipmentId: string): string {
  return `SH-${shipmentId.slice(0, 8).toUpperCase()}`;
}

/**
 * 明细行 → 一段数量文本：同一单位内相加，不同单位用 `·` 并排，绝不合并成一个数。
 * 发货单列表与箱记录都用它，措辞和口径只有一处。
 */
export function formatQuantityByUnit(
  items: ReadonlyArray<{ quantity: { value: number; unit: Unit } }>,
): string {
  const byUnit = new Map<Unit, number>();
  for (const item of items) {
    byUnit.set(
      item.quantity.unit,
      (byUnit.get(item.quantity.unit) ?? 0) + toMilli(item.quantity.value),
    );
  }
  if (byUnit.size === 0) return "—";
  return [...byUnit].map(([unit, milli]) => formatQuantity(milli, unit)).join(" · ");
}
