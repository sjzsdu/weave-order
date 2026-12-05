/**
 * 发货数量口径：箱内明细与本单发货明细按（订单行, 单位）逐组相等。
 *
 * 与 C-002 读模型同口径，两条都不能破：
 * - 不跨单位合计：米与千克不是同一个数，跨单位求和会让少发被多发抵消；
 * - 作废箱释放占用：作废箱只改箱状态、不删明细，计数时必须先排除。
 *
 * 规则只有这一处实现，`OrderShipmentService.assertShippable` 是唯一调用方。
 */

/** 一条数量事实：订单行 + 单位 + 千分之一单位数量。 */
export interface ShipmentQuantityFact {
  orderItemId: string;
  unit: string;
  quantityMilli: number;
}

/** 首个对不上的分组：箱内合计与本单发货合计。 */
export interface ShipmentQuantityMismatch {
  orderItemId: string;
  unit: string;
  boxedMilli: number;
  shipmentMilli: number;
}

interface QuantityGroup {
  orderItemId: string;
  unit: string;
  totalMilli: number;
}

/** 分组键：订单行与单位共同决定一个数量桶，单位不同不得并进同一桶。 */
function groupKey(orderItemId: string, unit: string): string {
  return `${orderItemId}\u0000${unit}`;
}

/** 按（订单行, 单位）归并数量；同一桶内可以来自多箱多行。 */
function groupByLineAndUnit(facts: readonly ShipmentQuantityFact[]): Map<string, QuantityGroup> {
  const groups = new Map<string, QuantityGroup>();
  for (const fact of facts) {
    const key = groupKey(fact.orderItemId, fact.unit);
    const group = groups.get(key);
    if (group) {
      group.totalMilli += fact.quantityMilli;
      continue;
    }
    groups.set(key, {
      orderItemId: fact.orderItemId,
      unit: fact.unit,
      totalMilli: fact.quantityMilli,
    });
  }
  return groups;
}

/**
 * 比较箱内明细与本单发货明细。
 *
 * 返回 null 表示逐组相等；否则返回首个对不上的分组。
 * 缺组同样算对不上：发货行没有任何箱内明细、箱内明细没有对应发货行，
 * 都不能靠另一个分组的数量凑平。
 */
export function compareShipmentQuantities(
  boxItems: readonly ShipmentQuantityFact[],
  shipmentItems: readonly ShipmentQuantityFact[],
): ShipmentQuantityMismatch | null {
  const boxed = groupByLineAndUnit(boxItems);
  const shipped = groupByLineAndUnit(shipmentItems);
  for (const [key, group] of shipped) {
    const match = boxed.get(key);
    if (!match) {
      return {
        orderItemId: group.orderItemId,
        unit: group.unit,
        boxedMilli: 0,
        shipmentMilli: group.totalMilli,
      };
    }
    if (match.totalMilli !== group.totalMilli) {
      return {
        orderItemId: group.orderItemId,
        unit: group.unit,
        boxedMilli: match.totalMilli,
        shipmentMilli: group.totalMilli,
      };
    }
  }
  for (const [key, group] of boxed) {
    if (shipped.has(key)) continue;
    return {
      orderItemId: group.orderItemId,
      unit: group.unit,
      boxedMilli: group.totalMilli,
      shipmentMilli: 0,
    };
  }
  return null;
}
