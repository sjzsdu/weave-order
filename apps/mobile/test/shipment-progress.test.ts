import { describe, expect, it } from "vitest";
import type { Order, Shipment } from "@weave-order/schema";
import {
  buildOrderProgress,
  formatQuantityByUnit,
  lineProgressPct,
  quantityColumnOf,
  summarizeUnits,
} from "../src/domain/shipment/progress";

/**
 * C-002「读模型」的端上实现：DRAFT/PACKED 计占用、SHIPPED/DELIVERED 计实发、
 * CANCELLED 不计、未发 Q−S、可新建 Q−S−R、按行按单位、负值保留、进度 99% 上限。
 *
 * 这些数字决定「还能不能发货」的判断，用一条恒真断言覆盖没有意义：
 * 每条用例都构造一个能区分对错的快照（跨单位、超发、已取消、刚好齐量）。
 */

const TENANT = "00000000-0000-4000-8000-000000000001";

function order(items: Order["items"]): Order {
  return {
    id: "55555555-5555-4555-8555-0000000000aa",
    tenantId: TENANT,
    customerId: "11111111-1111-4111-8111-111111111111",
    quoteId: null,
    code: "SO-TEST-0001",
    status: "IN_PRODUCTION",
    currency: "CNY",
    items,
    total: { amount: 0, currency: "CNY" },
    dueDate: null,
    progressPct: 0,
    createdAt: "2026-12-01T00:00:00.000Z",
    updatedAt: "2026-12-01T00:00:00.000Z",
  };
}

function line(
  id: string,
  position: number,
  value: number,
  unit: Order["items"][number]["quantity"]["unit"],
): Order["items"][number] {
  return {
    id,
    sampleId: "22222222-2222-4222-8222-111111111111",
    position,
    description: `行 ${position}`,
    quantity: { value, unit },
    unitPrice: { amount: 1000, currency: "CNY" },
    lineTotal: { amount: 1000, currency: "CNY" },
  };
}

function shipment(
  id: string,
  status: Shipment["status"],
  items: Array<{
    orderItemId: string;
    value: number;
    unit: Shipment["items"][number]["quantity"]["unit"];
  }>,
): Shipment {
  return {
    id,
    tenantId: TENANT,
    orderId: "55555555-5555-4555-8555-0000000000aa",
    status,
    carrier: null,
    trackingNumber: null,
    address: null,
    items: items.map((item, index) => ({
      id: `${id.slice(0, 30)}${String(index).padStart(2, "0")}`,
      orderItemId: item.orderItemId,
      quantity: { value: item.value, unit: item.unit },
    })),
    shippedAt: null,
    deliveredAt: null,
    createdAt: "2026-12-02T00:00:00.000Z",
  };
}

const LINE_A = "44444444-4444-4444-8444-000000000001";
const LINE_B = "44444444-4444-4444-8444-000000000002";
const LINE_C = "44444444-4444-4444-8444-000000000003";

describe("发货单状态 → 数量列", () => {
  it("DRAFT/PACKED 计占用，SHIPPED/DELIVERED 计实发，CANCELLED 都不计", () => {
    expect(quantityColumnOf("DRAFT")).toBe("occupied");
    expect(quantityColumnOf("PACKED")).toBe("occupied");
    expect(quantityColumnOf("SHIPPED")).toBe("shipped");
    expect(quantityColumnOf("DELIVERED")).toBe("shipped");
    expect(quantityColumnOf("CANCELLED")).toBe("ignored");
  });
});

describe("订单分批发货读模型", () => {
  it("实发 / 占用 / 未发 / 可新建 按行计算，取消的发货单不进任何一列", () => {
    const progress = buildOrderProgress(order([line(LINE_A, 1, 600, "meter")]), [
      shipment("66666666-6666-4666-8666-000000000001", "SHIPPED", [
        { orderItemId: LINE_A, value: 450, unit: "meter" },
      ]),
      shipment("66666666-6666-4666-8666-000000000002", "PACKED", [
        { orderItemId: LINE_A, value: 50, unit: "meter" },
      ]),
      shipment("66666666-6666-4666-8666-000000000003", "DRAFT", [
        { orderItemId: LINE_A, value: 100, unit: "meter" },
      ]),
      // 已取消：如果被算进占用，可新建会变成 0，这条用例就会失败。
      shipment("66666666-6666-4666-8666-000000000004", "CANCELLED", [
        { orderItemId: LINE_A, value: 80, unit: "meter" },
      ]),
    ]);

    const [only] = progress.lines;
    expect(only?.orderedMilli).toBe(600_000);
    expect(only?.shippedMilli).toBe(450_000);
    expect(only?.occupiedMilli).toBe(150_000);
    expect(only?.unshippedMilli).toBe(150_000);
    expect(only?.availableMilli).toBe(0);
    expect(only?.progressPct).toBe(75);
    expect(progress.anomalies).toEqual([]);
    expect(progress.fullyShipped).toBe(false);
  });

  it("负值保留并进异常：超发行的未发是负数，进度压到 99", () => {
    const progress = buildOrderProgress(order([line(LINE_C, 1, 120, "meter")]), [
      shipment("66666666-6666-4666-8666-000000000005", "SHIPPED", [
        { orderItemId: LINE_C, value: 130, unit: "meter" },
      ]),
    ]);

    const [only] = progress.lines;
    expect(only?.unshippedMilli).toBe(-10_000);
    expect(only?.availableMilli).toBe(-10_000);
    expect(only?.progressPct).toBe(99);
    expect(progress.anomalies).toHaveLength(1);
    expect(progress.anomalies[0]).toMatchObject({ kind: "OVER_SHIPPED", exceedMilli: 10_000 });
    expect(progress.fullyShipped).toBe(false);
  });

  it("不同单位各占一段，米与件不会凑成一个订购合计", () => {
    const progress = buildOrderProgress(
      order([line(LINE_A, 1, 600, "meter"), line(LINE_B, 2, 2000, "piece")]),
      [
        shipment("66666666-6666-4666-8666-000000000006", "SHIPPED", [
          { orderItemId: LINE_A, value: 600, unit: "meter" },
        ]),
      ],
    );

    expect(progress.units).toHaveLength(2);
    const meter = progress.units.find((unit) => unit.unit === "meter");
    const piece = progress.units.find((unit) => unit.unit === "piece");
    expect(meter?.orderedMilli).toBe(600_000);
    expect(meter?.shippedMilli).toBe(600_000);
    expect(piece?.orderedMilli).toBe(2_000_000);
    expect(piece?.availableMilli).toBe(2_000_000);
    // 整单进度是行占比的平均：一行 100、一行 0 → 50，而不是拿数量硬除。
    expect(progress.progressPct).toBe(50);
  });

  it("只有每行齐量且无异常才到 100；其余最高 99", () => {
    const full = buildOrderProgress(order([line(LINE_A, 1, 500, "meter")]), [
      shipment("66666666-6666-4666-8666-000000000007", "DELIVERED", [
        { orderItemId: LINE_A, value: 500, unit: "meter" },
      ]),
    ]);
    expect(full.fullyShipped).toBe(true);
    expect(full.progressPct).toBe(100);

    // 一行齐量、一行差一毫：整单停在 99，不会被凑成 100。
    const almost = buildOrderProgress(
      order([line(LINE_A, 1, 500, "meter"), line(LINE_B, 2, 400, "meter")]),
      [
        shipment("66666666-6666-4666-8666-000000000008", "SHIPPED", [
          { orderItemId: LINE_A, value: 500, unit: "meter" },
          { orderItemId: LINE_B, value: 399.999, unit: "meter" },
        ]),
      ],
    );
    expect(almost.fullyShipped).toBe(false);
    expect(almost.progressPct).toBe(99);
  });

  it("千分之一精度按整数毫单位求和，不产生浮点尾巴", () => {
    const progress = buildOrderProgress(order([line(LINE_A, 1, 1, "meter")]), [
      shipment("66666666-6666-4666-8666-000000000009", "SHIPPED", [
        { orderItemId: LINE_A, value: 0.1, unit: "meter" },
        { orderItemId: LINE_A, value: 0.2, unit: "meter" },
      ]),
    ]);
    expect(progress.lines[0]?.shippedMilli).toBe(300);
    expect(progress.lines[0]?.unshippedMilli).toBe(700);
  });

  it("lineProgressPct：无异常且齐量才给 100，超发压回 99", () => {
    expect(lineProgressPct(100_000, 100_000, false)).toBe(100);
    expect(lineProgressPct(100_000, 120_000, true)).toBe(99);
    expect(lineProgressPct(100_000, 0, false)).toBe(0);
    expect(lineProgressPct(0, 0, false)).toBe(0);
  });

  it("summarizeUnits 同单位相加、不同单位分开", () => {
    const units = summarizeUnits([
      {
        orderItemId: LINE_A,
        position: 1,
        description: "A",
        unit: "meter",
        orderedMilli: 1_000,
        shippedMilli: 400,
        occupiedMilli: 0,
        unshippedMilli: 600,
        availableMilli: 600,
        progressPct: 40,
      },
      {
        orderItemId: LINE_B,
        position: 2,
        description: "B",
        unit: "meter",
        orderedMilli: 2_000,
        shippedMilli: 2_000,
        occupiedMilli: 0,
        unshippedMilli: 0,
        availableMilli: 0,
        progressPct: 100,
      },
      {
        orderItemId: LINE_C,
        position: 3,
        description: "C",
        unit: "kilogram",
        orderedMilli: 5_000,
        shippedMilli: 0,
        occupiedMilli: 0,
        unshippedMilli: 5_000,
        availableMilli: 5_000,
        progressPct: 0,
      },
    ]);
    expect(units).toHaveLength(2);
    expect(units.find((unit) => unit.unit === "meter")).toMatchObject({
      orderedMilli: 3_000,
      shippedMilli: 2_400,
      lineCount: 2,
    });
    expect(units.find((unit) => unit.unit === "kilogram")?.orderedMilli).toBe(5_000);
  });

  it("formatQuantityByUnit 不把米和件合并成一个数", () => {
    expect(
      formatQuantityByUnit([
        { quantity: { value: 1.5, unit: "meter" } },
        { quantity: { value: 2, unit: "meter" } },
        { quantity: { value: 3, unit: "piece" } },
      ]),
    ).toBe("3.5 米 · 3 件");
    expect(formatQuantityByUnit([])).toBe("—");
  });
});
