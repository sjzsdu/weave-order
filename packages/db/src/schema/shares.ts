import { sql } from "drizzle-orm";
import {
  boolean,
  check,
  index,
  integer,
  jsonb,
  pgTable,
  text,
  timestamp,
  uniqueIndex,
  uuid,
  varchar,
} from "drizzle-orm/pg-core";
import type { JsonValue, QuoteShareContactSnapshot } from "@weave-order/schema";
import { customerContacts } from "./customer-contacts";
import { customers } from "./customers";
import { quoteShareEventEnum } from "./enums";
import { quotes } from "./quotes";

/**
 * 报价分享：只存 token 哈希，明文只在创建时返回一次。
 * `tokenHash` 全局唯一，使无登录的公开路由可以只按哈希定位租户。
 */
export const quoteShares = pgTable(
  "quote_shares",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    tenantId: uuid("tenant_id").notNull(),
    quoteId: uuid("quote_id")
      .notNull()
      .references(() => quotes.id, { onDelete: "cascade" }),
    version: integer("version").notNull().default(1),
    /** 分享给哪位联系人；联系人归档不物理删，未来物理删也只 set null，外发记录不悬挂。 */
    contactId: uuid("contact_id").references(() => customerContacts.id, { onDelete: "set null" }),
    /** 发送时的姓名 + 邮箱快照：联系人改名 / 归档后时间线仍可读。 */
    contactSnapshot: jsonb("contact_snapshot").$type<QuoteShareContactSnapshot>(),
    tokenHash: varchar("token_hash", { length: 128 }).notNull(),
    expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
    requirePhoneTail: boolean("require_phone_tail").notNull().default(false),
    allowPdf: boolean("allow_pdf").notNull().default(true),
    revokedAt: timestamp("revoked_at", { withTimezone: true }),
    createdBy: varchar("created_by", { length: 128 }).notNull(),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    uniqueIndex("quote_shares_token_hash_idx").on(table.tokenHash),
    index("quote_shares_tenant_quote_idx").on(table.tenantId, table.quoteId),
    index("quote_shares_tenant_contact_idx").on(table.tenantId, table.contactId),
  ],
);

export const quoteShareEvents = pgTable(
  "quote_share_events",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    tenantId: uuid("tenant_id").notNull(),
    shareId: uuid("share_id")
      .notNull()
      .references(() => quoteShares.id, { onDelete: "cascade" }),
    event: quoteShareEventEnum("event").notNull(),
    meta: jsonb("meta").$type<JsonValue>(),
    ipHash: varchar("ip_hash", { length: 128 }),
    uaHash: varchar("ua_hash", { length: 128 }),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    index("quote_share_events_share_created_idx").on(table.shareId, table.createdAt),
    // 分享面板的 SQL 聚合按 (租户, 链接, 事件类型) 过滤后取时间；没有这条索引会退化为整表扫。
    index("quote_share_events_tenant_share_event_created_idx").on(
      table.tenantId,
      table.shareId,
      table.event,
      table.createdAt,
    ),
    // `count(distinct ip_hash)` 若没有按 ip_hash 有序的索引，会对全部 VIEWED 行做外部排序。
    index("quote_share_events_tenant_share_event_ip_idx").on(
      table.tenantId,
      table.shareId,
      table.event,
      table.ipHash,
    ),
    // 单例事实：每链接最多一条 GENERATED / SENT / REVOKED。
    // 部分唯一索引（而非全表唯一）——COPIED 与 VIEWED 按时间窗口去重，不加唯一约束。
    uniqueIndex("quote_share_events_singleton_event_idx")
      .on(table.tenantId, table.shareId, table.event)
      .where(sql`${table.event} in ('GENERATED','SENT','REVOKED')`),
  ],
);

/**
 * 客户留言投递队列（`quote_share_message_outbox`）。
 *
 * 为什么需要这张表：`QUESTION_ASKED` 事件只回答「客户问了什么」，是**事实**；
 * 下游（报价绑定事项的时间线、业务员「小织收件箱」）需要一条**可领取、可重试**的
 * 投递载体。事件行本身不能当队列用——它没有状态、没有重试次数、没有退避时间。
 *
 * 三条铁律：
 * - **同事务写入**：与 `QUESTION_ASKED` 事件在一个事务里落库，不会出现「留言有了但没人知道要投」；
 * - **不复制正文**：正文唯一归属是事件 `meta.message`，投递表只存路由与投递状态；
 * - **只存状态**：投递失败退避重试，耗尽转 DEAD，**不删**事件与投递行。
 *
 * 幂等：`UNIQUE(tenant_id, event_id)` —— 一条留言一条投递行，消费方以 `event_id` 为幂等键。
 */
export const quoteShareMessageOutbox = pgTable(
  "quote_share_message_outbox",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    tenantId: uuid("tenant_id").notNull(),
    /** 投递对应的留言事实。禁止级联删除：投递行是事实链的一环，不能被连带抹掉。 */
    eventId: uuid("event_id")
      .notNull()
      .references(() => quoteShareEvents.id, { onDelete: "restrict" }),
    /** 所属分享链接。链接撤回后仍可路由（撤回只置 revoked_at，不删行）。 */
    shareId: uuid("share_id")
      .notNull()
      .references(() => quoteShares.id, { onDelete: "restrict" }),
    /** 留言归属客户：路由到事项的 `share → quote → item` 链路上的一环。 */
    customerId: uuid("customer_id")
      .notNull()
      .references(() => customers.id, { onDelete: "restrict" }),
    /** 收件业务员，取 `quote_shares.created_by`。 */
    assigneeId: varchar("assignee_id", { length: 128 }).notNull(),
    /** 按行提问的行号；整单提问时为 null。 */
    lineIndex: integer("line_index"),
    /** PENDING / DELIVERED / DEAD。 */
    status: text("status").notNull().default("PENDING"),
    /** 失败次数，≥0。 */
    attempts: integer("attempts").notNull().default(0),
    /** 下次重试时间；worker 按 (租户, 状态, 该时间) 领取。 */
    nextAttemptAt: timestamp("next_attempt_at", { withTimezone: true }).notNull().defaultNow(),
    /** 机器可读失败码；未失败时为 null。 */
    lastError: varchar("last_error", { length: 500 }),
    /** 投递成功时间。 */
    deliveredAt: timestamp("delivered_at", { withTimezone: true }),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    // 幂等：一条留言一条投递行。消费方也用 event_id 去重。
    uniqueIndex("quote_share_message_outbox_tenant_event_idx").on(table.tenantId, table.eventId),
    // worker 领取：WHERE status='PENDING' AND next_attempt_at <= now() ORDER BY next_attempt_at
    index("quote_share_message_outbox_tenant_status_next_idx").on(
      table.tenantId,
      table.status,
      table.nextAttemptAt,
    ),
    // 按链接查看留言投递历史（分享面板）。
    index("quote_share_message_outbox_tenant_share_created_idx").on(
      table.tenantId,
      table.shareId,
      table.createdAt,
    ),
    check(
      "quote_share_message_outbox_status_check",
      sql`${table.status} in ('PENDING','DELIVERED','DEAD')`,
    ),
    check("quote_share_message_outbox_attempts_check", sql`${table.attempts} >= 0`),
  ],
);

export type QuoteShareMessageOutboxRow = typeof quoteShareMessageOutbox.$inferSelect;
export type NewQuoteShareMessageOutboxRow = typeof quoteShareMessageOutbox.$inferInsert;
