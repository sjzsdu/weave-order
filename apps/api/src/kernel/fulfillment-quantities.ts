import { z } from "zod";
import {
  CreateShipmentInput,
  OrderLineItem,
  Shipment,
  ShipmentLineItem,
} from "@weave-order/schema";
import type { Quantity, Unit } from "@weave-order/schema";
import { KernelError } from "./errors";
import { quantityToMilli } from "./money";

// Accept full schema objects too; only these projected fields enter the calculation.
const OrderQuantity = OrderLineItem.pick({ id: true, quantity: true }).strip();
const ShipmentQuantity = Shipment.pick({ id: true, status: true, items: true }).strip();

export type OrderQuantityInput = Pick<OrderLineItem, "id" | "quantity">;
export type ShipmentQuantityInput = Pick<Shipment, "id" | "status" | "items">;

export interface QuantityTotals {
  unit: Unit;
  orderedMilli: bigint;
  reservedMilli: bigint;
  shippedMilli: bigint;
  remainingMilli: bigint;
  availableMilli: bigint;
}

export interface FulfillmentLine extends QuantityTotals {
  orderItemId: string;
}

export interface QuantityAnomaly {
  orderItemId: string;
  reason: "OVER_SHIPPED" | "OVER_RESERVED";
}

export interface FulfillmentQuantities {
  lines: FulfillmentLine[];
  byUnit: QuantityTotals[];
  /** Mixed units have no meaningful numeric grand total. */
  total: QuantityTotals | null;
  /** Detached input facts retain IDs, order, original values and cancelled entries. */
  facts: ShipmentQuantityInput[];
  anomalies: QuantityAnomaly[];
  progressPct: number;
  fullyShipped: boolean;
}

function reject(reason: string): never {
  throw new KernelError("KERNEL_REJECTED", reason, { reason });
}

function parse<T>(schema: z.ZodType<T>, input: unknown): T {
  const result = schema.safeParse(input);
  if (!result.success) reject("INVALID_QUANTITY_INPUT");
  return result.data;
}

function milli(quantity: Quantity): bigint {
  // Quantity has already enforced positivity, finiteness and the existing 1e9 limit.
  const value = quantityToMilli(quantity.value);
  if (!Number.isSafeInteger(value) || value <= 0) reject("INVALID_QUANTITY");
  return BigInt(value);
}

function unique(ids: string[]): void {
  if (new Set(ids).size !== ids.length) reject("DUPLICATE_QUANTITY_FACT");
}

function itemMilli(
  item: Pick<ShipmentLineItem, "orderItemId" | "quantity">,
  lines: Map<string, FulfillmentLine>,
): bigint {
  const line = lines.get(item.orderItemId);
  if (!line) reject("ORDER_ITEM_NOT_FOUND");
  if (line.unit !== item.quantity.unit) reject("UNIT_MISMATCH");
  return milli(item.quantity);
}

/**
 * Pure, exact ledger projection for order-shipments/orders/workbench/print-view.
 * Callers must supply one authorized order's facts from one consistent snapshot.
 * This does not authorize writes, lock rows, repair history or change order stages.
 * BigInt is intentional: callers must explicitly serialize exact milli quantities.
 */
export function aggregateFulfillmentQuantities(
  orderItems: readonly OrderQuantityInput[],
  shipments: readonly ShipmentQuantityInput[],
): FulfillmentQuantities {
  const ordered = parse(z.array(OrderQuantity).min(1), orderItems);
  const facts = parse(z.array(ShipmentQuantity), shipments);
  unique(ordered.map((line) => line.id));
  unique(facts.map((shipment) => shipment.id));
  unique(facts.flatMap((shipment) => shipment.items.map((item) => item.id)));
  const lines = ordered.map((item): FulfillmentLine => ({
    orderItemId: item.id,
    unit: item.quantity.unit,
    orderedMilli: milli(item.quantity),
    reservedMilli: 0n,
    shippedMilli: 0n,
    remainingMilli: 0n,
    availableMilli: 0n,
  }));
  const byId = new Map(lines.map((line) => [line.orderItemId, line]));
  for (const shipment of facts) {
    for (const item of shipment.items) {
      const amount = itemMilli(item, byId);
      const line = byId.get(item.orderItemId)!;
      if (shipment.status === "DRAFT" || shipment.status === "PACKED") line.reservedMilli += amount;
      if (shipment.status === "SHIPPED" || shipment.status === "DELIVERED")
        line.shippedMilli += amount;
    }
  }
  const anomalies: QuantityAnomaly[] = [];
  const units = new Map<Unit, QuantityTotals>();
  for (const line of lines) {
    line.remainingMilli = line.orderedMilli - line.shippedMilli;
    line.availableMilli = line.remainingMilli - line.reservedMilli;
    if (line.remainingMilli < 0n)
      anomalies.push({ orderItemId: line.orderItemId, reason: "OVER_SHIPPED" });
    if (line.reservedMilli > 0n && line.availableMilli < 0n) {
      anomalies.push({ orderItemId: line.orderItemId, reason: "OVER_RESERVED" });
    }
    const total = units.get(line.unit) ?? {
      unit: line.unit,
      orderedMilli: 0n,
      reservedMilli: 0n,
      shippedMilli: 0n,
      remainingMilli: 0n,
      availableMilli: 0n,
    };
    total.orderedMilli += line.orderedMilli;
    total.reservedMilli += line.reservedMilli;
    total.shippedMilli += line.shippedMilli;
    total.remainingMilli += line.remainingMilli;
    total.availableMilli += line.availableMilli;
    units.set(line.unit, total);
  }
  const byUnit = [...units.values()];
  const total = byUnit.length === 1 ? byUnit[0]! : null;
  const fullyShipped = anomalies.length === 0 && lines.every((line) => line.remainingMilli === 0n);
  const pct = total
    ? (total.shippedMilli * 100n) / total.orderedMilli
    : lines.reduce((sum, line) => sum + (line.shippedMilli * 10000n) / line.orderedMilli, 0n) /
      (BigInt(lines.length) * 100n);
  // Cap before Number conversion; anomalous facts themselves are never truncated.
  const progressPct = fullyShipped ? 100 : Number(pct > 99n ? 99n : pct);
  return { lines, byUnit, total, facts, anomalies, progressPct, fullyShipped };
}

/** Validate a new request against a snapshot; it provides no concurrency guarantee. */
export function validateShipmentQuantityRequest(
  orderItems: readonly OrderQuantityInput[],
  shipments: readonly ShipmentQuantityInput[],
  requested: ReadonlyArray<Pick<ShipmentLineItem, "orderItemId" | "quantity">>,
): void {
  const items = parse(CreateShipmentInput.shape.items, requested);
  const snapshot = aggregateFulfillmentQuantities(orderItems, shipments);
  if (snapshot.anomalies.length > 0) reject("QUANTITY_EXCEEDED");
  const lines = new Map(snapshot.lines.map((line) => [line.orderItemId, line]));
  const amounts = new Map<string, bigint>();
  for (const item of items) {
    const amount = itemMilli(item, lines);
    amounts.set(item.orderItemId, (amounts.get(item.orderItemId) ?? 0n) + amount);
  }
  for (const [id, amount] of amounts) {
    if (amount > lines.get(id)!.availableMilli) reject("QUANTITY_EXCEEDED");
  }
}
