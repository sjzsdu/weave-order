import { sql } from "drizzle-orm";
import type { SQL } from "drizzle-orm";
import type { CustomerFilter } from "@weave-order/schema";
import type { KernelContext } from "./audit";
import { escapeLikePattern } from "./like";

/**
 * 客户筛选谓词：列表与联系人导出共用的一段 WHERE 条件（WAN-285）。
 *
 * 为什么抽出来：产品要求「导出按当前筛选范围导出」，即导出与列表必须看到
 * 同一批客户。筛选条件若在两处各写一遍，改一边就会漂移，导出的范围与用户
 * 看到的列表对不上——那正是这个缺陷的根因。
 *
 * 约定：
 * - 条件一律引用 `customers.*` 列（调用方保证查询里有 `customers` 表或别名）；
 * - 只管筛选维度，分页 / 排序 / 草稿开关是列表独有的，不在这里；
 * - 数据范围（OWN / TEAM / ALL）由 `ownerScopeFilter` 负责，这里只处理
 *   「我的」这一层 UI 收窄。
 */
export function customerFilterConditions(
  filter: CustomerFilter | undefined,
  ctx?: KernelContext,
): SQL[] {
  const conditions: SQL[] = [];
  if (!filter) return conditions;

  // 「我的」只是收窄。没有成员身份（本地演示 / 系统任务）时不额外限制，
  // 真正的越权由 data-scope 拦，不靠这个筛选兜底。
  // TEAM 范围下「我的」= 本组：再按 owner_id=self 收窄会让经理看到空列表，
  // 与「经理能看到业务员的客户」的数据范围语义冲突；ALL 范围仍只保留本人。
  if (filter.owner === "mine" && ctx?.ownerId && ctx.dataScope !== "TEAM") {
    conditions.push(sql`customers.owner_id = ${ctx.ownerId}`);
  }
  if (filter.tier) conditions.push(sql`customers.tier = ${filter.tier}`);
  if (filter.query) {
    const pattern = `%${escapeLikePattern(filter.query)}%`;
    // 搜索扩展到联系人姓名 / 手机 / 邮箱 / 微信：用 EXISTS 判存在性，
    // 不做 join 聚合，避免一个客户多个联系人多出重复行。
    conditions.push(
      sql`(customers.name ILIKE ${pattern} ESCAPE '\\'
        OR customers.code ILIKE ${pattern} ESCAPE '\\'
        OR EXISTS (
          SELECT 1 FROM customer_contacts cc
          WHERE cc.tenant_id = customers.tenant_id
            AND cc.customer_id = customers.id
            AND cc.archived_at IS NULL
            AND (cc.name ILIKE ${pattern} ESCAPE '\\'
                 OR cc.phone ILIKE ${pattern} ESCAPE '\\'
                 OR cc.email ILIKE ${pattern} ESCAPE '\\'
                 OR cc.wechat ILIKE ${pattern} ESCAPE '\\')
        ))`,
    );
  }
  if (filter.overdueOnly) {
    conditions.push(sql`EXISTS (
      SELECT 1 FROM receivables
      WHERE receivables.tenant_id = customers.tenant_id
        AND receivables.customer_id = customers.id
        AND receivables.status IN ('PENDING', 'PARTIAL', 'OVERDUE')
        AND receivables.due_date < now()
    )`);
  }
  return conditions;
}
