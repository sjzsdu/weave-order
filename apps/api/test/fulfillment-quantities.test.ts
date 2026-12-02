import { describe, expect, it, vi } from "vitest";
import type { Quantity, ShipmentStatus } from "@weave-order/schema";
import {
  aggregateFulfillmentQuantities as aggregate,
  validateShipmentQuantityRequest as validate,
} from "../src/kernel/fulfillment-quantities";
import type {
  OrderQuantityInput,
  ShipmentQuantityInput,
} from "../src/kernel/fulfillment-quantities";
import { KernelError } from "../src/kernel/errors";

// Importing the production module must never load these runtime services.
vi.mock("@weave-order/db", () => {
  throw new Error("DB imported");
});
vi.mock("pg", () => {
  throw new Error("PG imported");
});
vi.mock("@nestjs/core", () => {
  throw new Error("Nest imported");
});

const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const line = (n = 1, value = 100, unit: Quantity["unit"] = "meter"): OrderQuantityInput => ({
  id: id(n),
  quantity: { value, unit },
});
const item = (n = 1, value = 10, unit: Quantity["unit"] = "meter") => ({
  orderItemId: id(n),
  quantity: { value, unit },
});
const shipment = (
  n: number,
  status: ShipmentStatus,
  entries = [item()],
): ShipmentQuantityInput => ({
  id: id(n + 100),
  status,
  items: entries.map((entry, index) => ({ ...entry, id: id(1000 + n * 100 + index) })),
});

function rejects(fn: () => unknown, reason: string) {
  expect(fn).toThrow(KernelError);
  try {
    fn();
  } catch (error) {
    expect((error as KernelError).details.reason).toBe(reason);
  }
}

describe("production fulfillment quantities (offline)", () => {
  it("imports without DB/Nest and starts an empty ledger at zero", () => {
    const result = aggregate([line()], []);
    expect(result.lines[0]).toEqual({
      orderItemId: id(1),
      unit: "meter",
      orderedMilli: 100000n,
      reservedMilli: 0n,
      shippedMilli: 0n,
      remainingMilli: 100000n,
      availableMilli: 100000n,
    });
    expect(result.progressPct).toBe(0);
    expect(result.fullyShipped).toBe(false);
  });

  it.each(["DRAFT", "PACKED", "SHIPPED", "DELIVERED", "CANCELLED"] as const)(
    "classifies %s facts",
    (status) => {
      const result = aggregate([line()], [shipment(1, status)]);
      expect(result.lines[0]?.reservedMilli).toBe(
        ["DRAFT", "PACKED"].includes(status) ? 10000n : 0n,
      );
      expect(result.lines[0]?.shippedMilli).toBe(
        ["SHIPPED", "DELIVERED"].includes(status) ? 10000n : 0n,
      );
      expect(result.facts[0]?.status).toBe(status);
    },
  );

  it("rejects a second 60 request and reports historical 60+60 over-reservation", () => {
    const first = shipment(1, "DRAFT", [item(1, 60)]);
    rejects(() => validate([line()], [first], [item(1, 60)]), "QUANTITY_EXCEEDED");
    const result = aggregate([line()], [first, shipment(2, "PACKED", [item(1, 60)])]);
    expect(result.lines[0]?.availableMilli).toBe(-20000n);
    expect(result.lines[0]?.reservedMilli).toBe(120000n);
    expect(result.anomalies).toEqual([{ orderItemId: id(1), reason: "OVER_RESERVED" }]);
    expect(result.fullyShipped).toBe(false);
    rejects(
      () => validate([line(), line(2)], [first, shipment(2, "DRAFT", [item(1, 60)])], [item(2)]),
      "QUANTITY_EXCEEDED",
    );
  });

  it("projects 10+90 through reserved, partly shipped and fully shipped stages", () => {
    const first = shipment(1, "DRAFT");
    expect(aggregate([line()], [first]).progressPct).toBe(0);
    first.status = "SHIPPED";
    const second = shipment(2, "PACKED", [item(1, 90)]);
    const partial = aggregate([line()], [first, second]);
    expect(partial.progressPct).toBe(10);
    expect(partial.fullyShipped).toBe(false);
    expect(partial.lines[0]?.remainingMilli).toBe(90000n);
    expect(partial.lines[0]?.availableMilli).toBe(0n);
    second.status = "DELIVERED";
    const full = aggregate([line()], [first, second]);
    expect(full.progressPct).toBe(100);
    expect(full.fullyShipped).toBe(true);
    expect(full.anomalies).toEqual([]);
  });

  it("cancellation releases reservation while retaining facts and shipped progress", () => {
    const facts = [shipment(1, "SHIPPED"), shipment(2, "CANCELLED", [item(1, 90)])];
    const result = aggregate([line()], facts);
    expect(result.progressPct).toBe(10);
    expect(result.lines[0]?.availableMilli).toBe(90000n);
    expect(result.facts).toEqual(facts);
    validate([line()], facts, [item(1, 90)]);
  });

  it("sums separate same-line entries but preserves original order, IDs and values", () => {
    const facts = [shipment(1, "SHIPPED", [item(1, 0.333), item(1, 0.667)])];
    const before = structuredClone(facts);
    const result = aggregate([line(1, 1)], facts);
    expect(result.lines[0]?.shippedMilli).toBe(1000n);
    expect(result.fullyShipped).toBe(true);
    expect(result.facts).toEqual(before);
    result.facts[0]!.items[0]!.quantity.value = 5;
    expect(facts).toEqual(before);
    rejects(() => validate([line(1, 1)], [], [item(1, 0.6), item(1, 0.6)]), "QUANTITY_EXCEEDED");
  });

  it("keeps different order rows of the same sample independent", () => {
    const orders = [1, 2].map((n) => ({ ...line(n, 10), sampleId: id(55) }));
    const result = aggregate(orders, [shipment(1, "SHIPPED", [item(1, 10)])]);
    expect(result.lines.map((row) => row.shippedMilli)).toEqual([10000n, 0n]);
    expect(result.progressPct).toBe(50);
    expect(result.fullyShipped).toBe(false);
  });

  it("weights same-unit progress by quantity and floors it", () => {
    const result = aggregate(
      [line(1, 10), line(2, 90)],
      [shipment(1, "SHIPPED", [item(1, 10), item(2, 0.999)])],
    );
    expect(result.progressPct).toBe(10);
    expect(result.total?.shippedMilli).toBe(10999n);
  });

  it("groups mixed units and computes equally weighted per-line basis points", () => {
    const result = aggregate(
      [line(), line(2, 2, "kilogram")],
      [shipment(1, "DELIVERED", [item(1, 100), item(2, 1, "kilogram")])],
    );
    expect(result.total).toBeNull();
    expect(result.byUnit.map((row) => [row.unit, row.shippedMilli])).toEqual([
      ["meter", 100000n],
      ["kilogram", 1000n],
    ]);
    expect(result.progressPct).toBe(75);
    expect(result.fullyShipped).toBe(false);
  });

  it("floors each mixed-unit row before averaging", () => {
    const result = aggregate(
      [line(1, 100000), line(2, 100000, "yard")],
      [shipment(1, "SHIPPED", [item(1, 25010), item(2, 24990, "yard")])],
    );
    expect(result.progressPct).toBe(25);
    // Exact average is just over 25%; flooring each row to basis points yields 24%.
    const boundary = aggregate(
      [line(1, 100000), line(2, 100000, "yard")],
      [shipment(1, "SHIPPED", [item(1, 25009.999), item(2, 24990.002, "yard")])],
    );
    expect(boundary.progressPct).toBe(24);
  });

  it.each([false, true])("never reports 100 until every row is full (mixed=%s)", (mixed) => {
    const unit = mixed ? "piece" : "meter";
    const result = aggregate(
      [line(1, 1e9), line(2, 1, unit)],
      [shipment(1, "SHIPPED", [item(1, 1e9), item(2, 0.999, unit)])],
    );
    expect(result.progressPct).toBe(99);
    expect(result.fullyShipped).toBe(false);
  });

  it("retains historical over-shipment and negative remaining instead of correcting it", () => {
    const facts = [shipment(1, "SHIPPED", [item(1, 120)])];
    const result = aggregate([line()], facts);
    expect(result.facts).toEqual(facts);
    expect(result.lines[0]?.shippedMilli).toBe(120000n);
    expect(result.lines[0]?.remainingMilli).toBe(-20000n);
    expect(result.anomalies).toEqual([{ orderItemId: id(1), reason: "OVER_SHIPPED" }]);
    expect(result.fullyShipped).toBe(false);
    expect(result.progressPct).toBe(99);
    rejects(() => validate([line()], facts, [item()]), "QUANTITY_EXCEEDED");
  });

  it("does not conceal one overfilled row with another unfinished row", () => {
    const result = aggregate([line(), line(2)], [shipment(1, "SHIPPED", [item(1, 200)])]);
    expect(result.progressPct).toBe(99);
    expect(result.fullyShipped).toBe(false);
    expect(result.anomalies[0]?.reason).toBe("OVER_SHIPPED");
  });

  it("blocks completion when an otherwise fully shipped order still has reservations", () => {
    const result = aggregate(
      [line()],
      [shipment(1, "SHIPPED", [item(1, 100)]), shipment(2, "DRAFT")],
    );
    expect(result.fullyShipped).toBe(false);
    expect(result.progressPct).toBe(99);
    expect(result.anomalies[0]?.reason).toBe("OVER_RESERVED");
  });

  it.each([0, -1, NaN, Infinity, 1e9 + 1, Number.MAX_SAFE_INTEGER])(
    "rejects invalid quantity %s",
    (value) => {
      rejects(() => aggregate([line(1, value)], []), "INVALID_QUANTITY_INPUT");
      rejects(() => validate([line()], [], [item(1, value)]), "INVALID_QUANTITY_INPUT");
    },
  );

  it("rounds each input with quantityToMilli and rejects rounded zero even when cancelled", () => {
    expect(
      aggregate([line(1, 0.001)], [shipment(1, "SHIPPED", [item(1, 0.0005)])]).fullyShipped,
    ).toBe(true);
    rejects(() => aggregate([line(1, 0.00049)], []), "INVALID_QUANTITY");
    rejects(
      () => aggregate([line()], [shipment(1, "CANCELLED", [item(1, 0.00049)])]),
      "INVALID_QUANTITY",
    );
    rejects(() => validate([line()], [], [item(1, 0.00049)]), "INVALID_QUANTITY");
  });

  it.each(["DRAFT", "CANCELLED"] as const)(
    "rejects unit mismatch and unknown row even for %s",
    (status) => {
      rejects(
        () => aggregate([line()], [shipment(1, status, [item(1, 10, "yard")])]),
        "UNIT_MISMATCH",
      );
      rejects(() => aggregate([line()], [shipment(1, status, [item(2)])]), "ORDER_ITEM_NOT_FOUND");
      rejects(() => validate([line()], [], [item(1, 10, "yard")]), "UNIT_MISMATCH");
      rejects(() => validate([line()], [], [item(2)]), "ORDER_ITEM_NOT_FOUND");
    },
  );

  it("rejects repeated fact IDs rather than double-counting or silently deduplicating", () => {
    const fact = shipment(1, "DRAFT");
    rejects(() => aggregate([line(), line()], []), "DUPLICATE_QUANTITY_FACT");
    rejects(() => aggregate([line()], [fact, fact]), "DUPLICATE_QUANTITY_FACT");
    rejects(
      () => aggregate([line()], [{ ...fact, items: [fact.items[0]!, fact.items[0]!] }]),
      "DUPLICATE_QUANTITY_FACT",
    );
    rejects(() => aggregate([line()], [fact, { ...fact, id: id(999) }]), "DUPLICATE_QUANTITY_FACT");
  });

  it("rejects malformed structures, IDs, states, units and empty ledgers/requests", () => {
    for (const invalid of [[], null, [{ id: "bad", quantity: { value: 1, unit: "meter" } }]]) {
      rejects(() => aggregate(invalid as OrderQuantityInput[], []), "INVALID_QUANTITY_INPUT");
    }
    for (const invalid of [
      null,
      [{ ...shipment(1, "DRAFT"), status: "UNKNOWN" }],
      [{ ...shipment(1, "DRAFT"), items: [] }],
      [shipment(1, "DRAFT", [item(1, 1, "unknown" as Quantity["unit"])])],
    ]) {
      rejects(
        () => aggregate([line()], invalid as ShipmentQuantityInput[]),
        "INVALID_QUANTITY_INPUT",
      );
    }
    rejects(() => validate([line()], [], []), "INVALID_QUANTITY_INPUT");
  });

  it("keeps sums and ratio multiplication exact beyond Number safe integer", () => {
    const orders = Array.from({ length: 9010 }, (_, index) => line(index + 1, 1e9));
    const facts = [
      shipment(
        1,
        "SHIPPED",
        orders.map((row) => ({ orderItemId: row.id, quantity: row.quantity })),
      ),
    ];
    const result = aggregate(orders, facts);
    expect(result.total?.orderedMilli).toBe(9010000000000000n);
    expect(result.total?.shippedMilli).toBe(9010000000000000n);
    expect(result.progressPct).toBe(100);
    expect(result.fullyShipped).toBe(true);
    const partial = aggregate([line(1, 1e9)], [shipment(1, "SHIPPED", [item(1, 999999999.999)])]);
    expect(partial.progressPct).toBe(99);
    expect(partial.lines[0]?.remainingMilli).toBe(1n);
    const repeated = shipment(
      2,
      "DRAFT",
      Array.from({ length: 9010 }, () => item(1, 1e9)),
    );
    expect(aggregate([line(1, 1e9)], [repeated]).lines[0]?.reservedMilli).toBe(9010000000000000n);
    rejects(
      () =>
        validate(
          [line(1, 1e9)],
          [],
          repeated.items.map(({ orderItemId, quantity }) => ({ orderItemId, quantity })),
        ),
      "QUANTITY_EXCEEDED",
    );
  });
});
