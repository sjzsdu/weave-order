import { sql } from "drizzle-orm";
import {
  check,
  index,
  integer,
  jsonb,
  pgTable,
  primaryKey,
  text,
  timestamp,
  uniqueIndex,
  uuid,
} from "drizzle-orm/pg-core";
import type { CreateReceivableEventV1, RecordPaymentEventV1 } from "@weave-order/schema";
import { receivables } from "./receivables";

/** 事件负载：建应收与登记回款各有自己的字段集合（C-003 字节协议）。 */
export type ReceivableEventPayload = CreateReceivableEventV1 | RecordPaymentEventV1;

/**
 * 应收事件：只追加的账本事件流。
 *
 * 为什么已经有 `receivables`（余额投影）与 `receivable_payments`（流水）还要这张表：
 * 已确认的应收不可改，补充只能追加事件（INV-03）。投影回答「现在欠多少」，
 * 事件回答「发生过什么」——冲销只能作为新事件追加，历史永远不被覆盖。
 *
 * 余额读取仍以 `receivables` 的最新投影为准，不扫描事件累加作为权威。
 */
export const receivableEvents = pgTable(
  "receivable_events",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    tenantId: uuid("tenant_id").notNull(),
    /** 事件所属应收。建应收事件与应收行同事务写入，外键总是成立。 */
    receivableId: uuid("receivable_id")
      .notNull()
      .references(() => receivables.id, { onDelete: "restrict" }),
    /** 事件动作：建应收 / 登记回款；决定负载的字段集合。 */
    action: text("action").notNull(),
    /** 幂等作用域目标：建应收为订单 ID，登记回款为应收 ID。 */
    targetId: uuid("target_id").notNull(),
    /**
     * 本次事件产生的业务对象 ID：建应收为应收 ID，登记回款为回款流水 ID。
     *
     * 重放时靠它找回「首次那一行」——回款流水不按到账日排序，回查拿不到当时那笔。
     */
    entityId: uuid("entity_id").notNull(),
    /** 事件负载（字节协议 V1 的字段值）。 */
    payload: jsonb("payload").$type<ReceivableEventPayload>().notNull(),
    /** 参与哈希的字节序列：留档后可复核「同一事件重试得到同一字节序列」。 */
    canonical: text("canonical").notNull(),
    /** 指纹版本：字节协议版本号。 */
    fingerprintVersion: integer("fingerprint_version").notNull().default(1),
    /** 指纹哈希：SHA-256 小写十六进制。 */
    fingerprintHash: text("fingerprint_hash").notNull(),
    /** 投影版本：本次事件写入后，该应收投影的版本号（事件流序号，从 1 起）。 */
    projectionVersion: integer("projection_version").notNull(),
    /** 首次确认时间：事件首次落库的时刻，重放时原样返回。 */
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    // 同一应收的事件序号唯一：投影版本是事件流的单调计数，不是可随意回填的整数。
    uniqueIndex("receivable_events_tenant_receivable_projection_idx").on(
      table.tenantId,
      table.receivableId,
      table.projectionVersion,
    ),
    index("receivable_events_tenant_target_idx").on(table.tenantId, table.action, table.targetId),
    check("receivable_events_action_check", sql`${table.action} in ('create', 'record_payment')`),
    check(
      "receivable_events_fingerprint_hash_check",
      sql`${table.fingerprintHash} ~ '^[0-9a-f]{64}$'`,
    ),
    check("receivable_events_projection_version_check", sql`${table.projectionVersion} > 0`),
  ],
);

/**
 * 幂等回执：一次事件写入的凭据。
 *
 * 键取 C-003 约定的 `(tenant_id, receivable_id, event_id, idempotency_key)`；
 * 另有一条唯一索引把幂等键收敛到「租户 + 动作 + 目标」的作用域里——
 * 这正是 `receivableEventNamespaceV1` 编码的四元组，重放判定与落库作用域用同一口径。
 *
 * 同键同指纹 → 返回首次回执；同键不同指纹 → 409 且不写任何行。
 */
export const receivableEventKeys = pgTable(
  "receivable_event_keys",
  {
    tenantId: uuid("tenant_id").notNull(),
    /** 事件所属应收。与事件行同事务写入。 */
    receivableId: uuid("receivable_id")
      .notNull()
      .references(() => receivables.id, { onDelete: "restrict" }),
    /** 本次回执所证明的事件。 */
    eventId: uuid("event_id")
      .notNull()
      .references(() => receivableEvents.id, { onDelete: "restrict" }),
    /** 幂等键：客户端提供或服务端生成。 */
    idempotencyKey: text("idempotency_key").notNull(),
    /** 事件动作：建应收 / 登记回款。 */
    action: text("action").notNull(),
    /** 幂等作用域目标：建应收为订单 ID，登记回款为应收 ID。 */
    targetId: uuid("target_id").notNull(),
    /** 指纹版本：字节协议版本号。 */
    fingerprintVersion: integer("fingerprint_version").notNull(),
    /** 指纹哈希：SHA-256 小写十六进制。与首次写入时一致即为重放。 */
    fingerprintHash: text("fingerprint_hash").notNull(),
    /** 回执 ID：首次写入时铸造，重放时原样返回。 */
    receiptId: uuid("receipt_id").notNull(),
    /** 首次确认时间。 */
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    primaryKey({
      columns: [table.tenantId, table.receivableId, table.eventId, table.idempotencyKey],
    }),
    // 幂等作用域唯一：同一租户内「同一动作 + 同一目标 + 同一幂等键」只能有一条回执。
    uniqueIndex("receivable_event_keys_scope_idx").on(
      table.tenantId,
      table.action,
      table.targetId,
      table.idempotencyKey,
    ),
    index("receivable_event_keys_tenant_receivable_idx").on(table.tenantId, table.receivableId),
    check(
      "receivable_event_keys_action_check",
      sql`${table.action} in ('create', 'record_payment')`,
    ),
    check(
      "receivable_event_keys_fingerprint_hash_check",
      sql`${table.fingerprintHash} ~ '^[0-9a-f]{64}$'`,
    ),
  ],
);
