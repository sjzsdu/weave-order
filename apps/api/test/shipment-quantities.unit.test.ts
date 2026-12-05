import { describe, expect, it } from "vitest";
import { compareShipmentQuantities } from "../src/kernel/shipment-quantities";

/**
 * 发货数量口径的纯函数单测（WAN-283）。
 *
 * 守的是 WAN-280 复核判 FAIL 的两条数据正确性缺陷：
 *   - 跨单位合计：米与千克凑成一个数，少发会被多发抵消（false pass）；
 *   - 缺组：发货行没有箱内明细、箱内明细没有对应发货行，都靠别的分组凑平。
 *
 * 作废箱的排除在内核集成用例里验（apps/api/test/shipment-quantities.integration.test.ts）。
 */
describe("发货数量按（订单行, 单位）分组比较", () => {
  it("同订单行同单位、逐组相等 → 通过", () => {
    const mismatch = compareShipmentQuantities(
      [{ orderItemId: "line-a", unit: "meter", quantityMilli: 10_000 }],
      [{ orderItemId: "line-a", unit: "meter", quantityMilli: 10_000 }],
    );
    expect(mismatch).toBeNull();
  });

  it("同一订单行两个单位、逐组相等 → 通过（不跨单位合计）", () => {
    const mismatch = compareShipmentQuantities(
      [
        { orderItemId: "line-a", unit: "meter", quantityMilli: 10_000 },
        { orderItemId: "line-a", unit: "kilogram", quantityMilli: 2_000 },
      ],
      [
        { orderItemId: "line-a", unit: "meter", quantityMilli: 10_000 },
        { orderItemId: "line-a", unit: "kilogram", quantityMilli: 2_000 },
      ],
    );
    expect(mismatch).toBeNull();
  });

  it("同一订单行两个单位：米少发、千克多发，总和相同 → 拒绝（跨单位抵消）", () => {
    const mismatch = compareShipmentQuantities(
      [
        { orderItemId: "line-a", unit: "meter", quantityMilli: 8_000 },
        { orderItemId: "line-a", unit: "kilogram", quantityMilli: 4_000 },
      ],
      [
        { orderItemId: "line-a", unit: "meter", quantityMilli: 10_000 },
        { orderItemId: "line-a", unit: "kilogram", quantityMilli: 2_000 },
      ],
    );
    expect(mismatch).not.toBeNull();
    expect(mismatch?.unit).toBe("meter");
    expect(mismatch?.boxedMilli).toBe(8_000);
    expect(mismatch?.shipmentMilli).toBe(10_000);
  });

  it("两个订单行各自单位不同、逐组相等 → 通过", () => {
    const mismatch = compareShipmentQuantities(
      [
        { orderItemId: "line-a", unit: "meter", quantityMilli: 10_000 },
        { orderItemId: "line-b", unit: "kilogram", quantityMilli: 5_000 },
      ],
      [
        { orderItemId: "line-a", unit: "meter", quantityMilli: 10_000 },
        { orderItemId: "line-b", unit: "kilogram", quantityMilli: 5_000 },
      ],
    );
    expect(mismatch).toBeNull();
  });

  it("两个订单行单位不同：一个少发一个多发，总和相同 → 拒绝", () => {
    const mismatch = compareShipmentQuantities(
      [
        { orderItemId: "line-a", unit: "meter", quantityMilli: 8_000 },
        { orderItemId: "line-b", unit: "kilogram", quantityMilli: 7_000 },
      ],
      [
        { orderItemId: "line-a", unit: "meter", quantityMilli: 10_000 },
        { orderItemId: "line-b", unit: "kilogram", quantityMilli: 5_000 },
      ],
    );
    expect(mismatch).not.toBeNull();
    expect(mismatch?.unit).toBe("meter");
    expect(mismatch?.boxedMilli).toBe(8_000);
    expect(mismatch?.shipmentMilli).toBe(10_000);
  });

  it("单位不同即使数值相同也不是同一组 → 拒绝", () => {
    const mismatch = compareShipmentQuantities(
      [{ orderItemId: "line-a", unit: "meter", quantityMilli: 10_000 }],
      [{ orderItemId: "line-a", unit: "kilogram", quantityMilli: 10_000 }],
    );
    expect(mismatch).not.toBeNull();
    // 发货组先比：发货的千克没有对应的箱内明细，箱内按 0 记。
    expect(mismatch?.unit).toBe("kilogram");
    expect(mismatch?.boxedMilli).toBe(0);
    expect(mismatch?.shipmentMilli).toBe(10_000);
  });

  it("发货行没有任何箱内明细 → 拒绝（箱内按 0 记）", () => {
    const mismatch = compareShipmentQuantities(
      [{ orderItemId: "line-a", unit: "meter", quantityMilli: 10_000 }],
      [
        { orderItemId: "line-a", unit: "meter", quantityMilli: 10_000 },
        { orderItemId: "line-b", unit: "meter", quantityMilli: 5_000 },
      ],
    );
    expect(mismatch).not.toBeNull();
    expect(mismatch?.orderItemId).toBe("line-b");
    expect(mismatch?.boxedMilli).toBe(0);
    expect(mismatch?.shipmentMilli).toBe(5_000);
  });

  it("箱内明细没有对应发货行 → 拒绝（应发按 0 记）", () => {
    const mismatch = compareShipmentQuantities(
      [
        { orderItemId: "line-a", unit: "meter", quantityMilli: 10_000 },
        { orderItemId: "line-b", unit: "meter", quantityMilli: 5_000 },
      ],
      [{ orderItemId: "line-a", unit: "meter", quantityMilli: 10_000 }],
    );
    expect(mismatch).not.toBeNull();
    expect(mismatch?.orderItemId).toBe("line-b");
    expect(mismatch?.boxedMilli).toBe(5_000);
    expect(mismatch?.shipmentMilli).toBe(0);
  });

  it("同一组跨多箱累加后才相等 → 通过；累加后不等 → 拒绝", () => {
    const equal = compareShipmentQuantities(
      [
        { orderItemId: "line-a", unit: "meter", quantityMilli: 4_000 },
        { orderItemId: "line-a", unit: "meter", quantityMilli: 6_000 },
      ],
      [{ orderItemId: "line-a", unit: "meter", quantityMilli: 10_000 }],
    );
    expect(equal).toBeNull();

    const unequal = compareShipmentQuantities(
      [
        { orderItemId: "line-a", unit: "meter", quantityMilli: 4_000 },
        { orderItemId: "line-a", unit: "meter", quantityMilli: 5_000 },
      ],
      [{ orderItemId: "line-a", unit: "meter", quantityMilli: 10_000 }],
    );
    expect(unequal?.boxedMilli).toBe(9_000);
    expect(unequal?.shipmentMilli).toBe(10_000);
  });
});
