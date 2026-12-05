import { sql } from "drizzle-orm";
import {
  check,
  index,
  integer,
  pgTable,
  text,
  timestamp,
  uniqueIndex,
  uuid,
  varchar,
} from "drizzle-orm/pg-core";
import { customers } from "./customers";
import { items } from "./items";
import { quoteShareEvents, quoteShares } from "./shares";

/**
 * 事项时间线与业务员「小织收件箱」的投影账本（C-001 v7）。
 *
 * 为什么单独一张表、而不是复用 `audit_log`：
 * - `audit_log` 是系统审计（按月 RANGE 分区、保留 24 个月、快照裁剪），
 *   分区裁剪会删掉投影事实；它也没有 `event_id` 幂等键与 `item_id` / `assignee_id`。
 * - 本表是**业务读模型的事实源**：只追加一行投影，正文不复制（正文唯一归属是
 *   `QUESTION_ASKED` 事件 `meta.message`）。
 *
 * 三条纪律：
 * - **只追加**：事实列（`event_id` / `item_id` / `share_id` / `customer_id` /
 *   `assignee_id` / `line_index` / `source` / `created_at`）写入后不再改写；
 *   唯一可更新列是 `handled_at` / `handled_by`（标记已处理动作写入）。
 * - **幂等**：`UNIQUE(tenant_id, event_id)` —— 同一 `event_id` 重复投递只留一行。
 * - **不删行**：正常路径没有删除；唯一例外是 import reset 在同一事务内的显式审计清理。
 *
 * 外键刻意不对称：
 * - `event_id` / `share_id` / `customer_id` → `RESTRICT`：留言事实链的一环，
 *   不允许被 `delete(quotes)` 的级联静默抹掉（那会让「客户问了」这件事凭空消失）。
 * - `item_id` → `SET NULL`：事项可以删，留言投影要退化成「只在收件箱可见」。
 */
export const itemTimelineEvents = pgTable(
  "item_timeline_events",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    tenantId: uuid("tenant_id").notNull(),
    /** 留言事实幂等键；禁止级联删除，import reset 按 C-001 显式审计清理。 */
    eventId: uuid("event_id")
      .notNull()
      .references(() => quoteShareEvents.id, { onDelete: "restrict" }),
    /** 挂载点；报价无 itemId 时为 NULL，事项删除后退化为仅收件箱可见。 */
    itemId: uuid("item_id").references(() => items.id, { onDelete: "set null" }),
    /** 来源链接；撤回后仍可路由。 */
    shareId: uuid("share_id")
      .notNull()
      .references(() => quoteShares.id, { onDelete: "restrict" }),
    /** 留言客户。 */
    customerId: uuid("customer_id")
      .notNull()
      .references(() => customers.id, { onDelete: "restrict" }),
    /** 收件业务员，取 `quote_shares.created_by` 的成员 ID 快照。 */
    assigneeId: varchar("assignee_id", { length: 128 }).notNull(),
    /** 按行提问的行号；整单提问时为 NULL。 */
    lineIndex: integer("line_index"),
    /** 投影来源；当前仅「客户留言」一种，用约束钉死，不给未来事件开口子。 */
    source: text("source").notNull(),
    /**
     * 时间线排序取 `QUESTION_ASKED` 的**事实时间**，由 worker 显式写入。
     * 刻意不设 DEFAULT：套 `.defaultNow()` 会让排序变成「投影落库时间」，
     * 批量补投时同一批留言的时间线会塌成一格。
     */
    createdAt: timestamp("created_at", { withTimezone: true }).notNull(),
    /** 标记已处理的时间；NULL 即未读/未处理。 */
    handledAt: timestamp("handled_at", { withTimezone: true }),
    /** 标记人，与 `handled_at` 同一动作写入。 */
    handledBy: varchar("handled_by", { length: 128 }),
  },
  (table) => [
    // 幂等：一条留言一条投影行；worker 用 ON CONFLICT ... DO NOTHING 写入。
    uniqueIndex("item_timeline_events_tenant_event_idx").on(table.tenantId, table.eventId),
    // 事项时间线：按事项取时间线。
    index("item_timeline_events_tenant_item_created_idx").on(
      table.tenantId,
      table.itemId,
      table.createdAt,
    ),
    // 收件箱读模型：未处理过滤与排序。
    index("item_timeline_events_tenant_assignee_handled_created_idx").on(
      table.tenantId,
      table.assigneeId,
      table.handledAt,
      table.createdAt,
    ),
    // 按来源链接查看投影。
    index("item_timeline_events_tenant_share_created_idx").on(
      table.tenantId,
      table.shareId,
      table.createdAt,
    ),
    check("item_timeline_events_source_check", sql`${table.source} = 'QUOTE_SHARE_QUESTION'`),
  ],
);

export type ItemTimelineEventRow = typeof itemTimelineEvents.$inferSelect;
export type NewItemTimelineEventRow = typeof itemTimelineEvents.$inferInsert;
