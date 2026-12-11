/**
 * 报价列表按「最近更新」倒序展示（WAN-403 B10）。
 *
 * 后端 `/api/quotes` 按 createdAt 倒序翻页（游标也是 createdAt），但列表那一列
 * 显示的是 updatedAt：改过价的旧单会落在日期序列中间，用户按列头找最新一版
 * 就会找错。展示层按列头声明的口径重排当前页，和看到的日期保持一致。
 */
export function sortQuotesByUpdatedAt<T extends { id: string; updatedAt: string }>(
  items: readonly T[],
): T[] {
  return [...items].sort((left, right) => {
    const byDate = right.updatedAt.localeCompare(left.updatedAt);
    if (byDate !== 0) return byDate;
    // 同一时刻用 id 兜底，保证翻页/refetch 后顺序稳定。
    return left.id.localeCompare(right.id);
  });
}
