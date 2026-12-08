import { sql } from "drizzle-orm";
import {
  index,
  integer,
  jsonb,
  pgEnum,
  pgTable,
  text,
  timestamp,
  uniqueIndex,
  uuid,
  varchar,
} from "drizzle-orm/pg-core";
import type {
  AgentConfirmationStatus as AgentConfirmationStatusType,
  AgentDraftRef,
  AgentErrorCode,
  AgentMessageRole as AgentMessageRoleType,
  AgentMessageStatus as AgentMessageStatusType,
  AgentSessionContext,
  AgentSessionStatus as AgentSessionStatusType,
  AgentToolCallStatus as AgentToolCallStatusType,
  AgentToolWriteLevel as AgentToolWriteLevelType,
  JsonValue,
} from "@weave-order/schema";

export const agentSessionStatusEnum = pgEnum("agent_session_status", ["ACTIVE", "ARCHIVED"]);
export const agentMessageRoleEnum = pgEnum("agent_message_role", [
  "user",
  "assistant",
  "tool",
  "system",
]);
export const agentMessageStatusEnum = pgEnum("agent_message_status", ["SENDING", "SENT", "FAILED"]);
export const agentToolWriteLevelEnum = pgEnum("agent_tool_write_level", [
  "READ",
  "DRAFT",
  "ACTION",
  "TERMINAL",
]);
export const agentToolCallStatusEnum = pgEnum("agent_tool_call_status", [
  "RUNNING",
  "SUCCEEDED",
  "FAILED",
  "NEEDS_CONFIRMATION",
  "REJECTED",
]);
export const agentConfirmationStatusEnum = pgEnum("agent_confirmation_status", [
  "PENDING",
  "APPROVED",
  "REJECTED",
  "EXPIRED",
  "CANCELLED",
]);

/**
 * 专属会话：仅创建人可见，只归档不删除。
 * 保留期到期由维护任务清空消息正文与附件引用（见 C-004）。
 */
export const agentSessions = pgTable(
  "agent_sessions",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    tenantId: uuid("tenant_id").notNull(),
    title: varchar("title", { length: 80 }).notNull(),
    status: agentSessionStatusEnum("status")
      .$type<AgentSessionStatusType>()
      .notNull()
      .default("ACTIVE"),
    context: jsonb("context").$type<AgentSessionContext>(),
    /** 会话所有者；不可转移。 */
    createdBy: varchar("created_by", { length: 128 }).notNull(),
    lastActivityAt: timestamp("last_activity_at", { withTimezone: true }).notNull().defaultNow(),
    messageCount: integer("message_count").notNull().default(0),
    creditsUsed: integer("credits_used").notNull().default(0),
    /** 默认 180 天；到期清空正文与附件，保留工具调用与确认摘要。 */
    retentionUntil: timestamp("retention_until", { withTimezone: true })
      .notNull()
      .default(sql`now() + interval '180 days'`),
    archivedAt: timestamp("archived_at", { withTimezone: true }),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    index("agent_sessions_owner_activity_idx").on(
      table.tenantId,
      table.createdBy,
      table.status,
      table.lastActivityAt,
    ),
  ],
);

/**
 * 会话消息：只追加；`(tenant, session, clientRequestId)` 唯一保证发消息幂等。
 */
export const agentMessages = pgTable(
  "agent_messages",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    tenantId: uuid("tenant_id").notNull(),
    sessionId: uuid("session_id").notNull(),
    clientRequestId: varchar("client_request_id", { length: 128 }).notNull(),
    role: agentMessageRoleEnum("role").$type<AgentMessageRoleType>().notNull(),
    content: text("content").notNull().default(""),
    attachmentIds: uuid("attachment_ids")
      .array()
      .notNull()
      .default(sql`'{}'::uuid[]`),
    intentId: uuid("intent_id"),
    status: agentMessageStatusEnum("status")
      .$type<AgentMessageStatusType>()
      .notNull()
      .default("SENT"),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    uniqueIndex("agent_messages_client_request_idx").on(
      table.tenantId,
      table.sessionId,
      table.clientRequestId,
    ),
    index("agent_messages_session_created_idx").on(
      table.tenantId,
      table.sessionId,
      table.createdAt,
    ),
  ],
);

/** 工具调用轨迹：只追加，不存大对象；入参与结果只留摘要。 */
export const agentToolCalls = pgTable(
  "agent_tool_calls",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    tenantId: uuid("tenant_id").notNull(),
    sessionId: uuid("session_id").notNull(),
    messageId: uuid("message_id"),
    toolKey: varchar("tool_key", { length: 128 }).notNull(),
    writeLevel: agentToolWriteLevelEnum("write_level").$type<AgentToolWriteLevelType>().notNull(),
    input: jsonb("input").$type<JsonValue>(),
    outputSummary: jsonb("output_summary").$type<JsonValue>(),
    status: agentToolCallStatusEnum("status")
      .$type<AgentToolCallStatusType>()
      .notNull()
      .default("RUNNING"),
    errorCode: varchar("error_code", { length: 64 }).$type<AgentErrorCode>(),
    durationMs: integer("duration_ms"),
    draftRef: jsonb("draft_ref").$type<AgentDraftRef>(),
    confirmationId: uuid("confirmation_id"),
    idempotencyKey: varchar("idempotency_key", { length: 128 }),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    uniqueIndex("agent_tool_calls_idempotency_idx").on(table.tenantId, table.idempotencyKey),
    index("agent_tool_calls_session_created_idx").on(
      table.tenantId,
      table.sessionId,
      table.createdAt,
    ),
  ],
);

/**
 * 确认卡：同一工具调用最多一张；默认 24 小时过期；转交只改 assignee。
 */
export const agentConfirmations = pgTable(
  "agent_confirmations",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    tenantId: uuid("tenant_id").notNull(),
    sessionId: uuid("session_id").notNull(),
    toolCallId: uuid("tool_call_id").notNull(),
    action: varchar("action", { length: 128 }).notNull(),
    targetType: varchar("target_type", { length: 32 }).notNull(),
    targetId: uuid("target_id"),
    payload: jsonb("payload").$type<JsonValue>(),
    requiredCapability: varchar("required_capability", { length: 64 }).notNull(),
    requestedBy: varchar("requested_by", { length: 128 }).notNull(),
    /** 当前待办人，默认发起人，可转交。 */
    assigneeId: varchar("assignee_id", { length: 128 }).notNull(),
    status: agentConfirmationStatusEnum("status")
      .$type<AgentConfirmationStatusType>()
      .notNull()
      .default("PENDING"),
    decidedBy: varchar("decided_by", { length: 128 }),
    decidedAt: timestamp("decided_at", { withTimezone: true }),
    expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
    idempotencyKey: varchar("idempotency_key", { length: 128 }),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    // 同一工具调用只生成一张卡，重复请求返回同一张。
    uniqueIndex("agent_confirmations_tool_call_idx").on(table.tenantId, table.toolCallId),
    uniqueIndex("agent_confirmations_idempotency_idx").on(table.tenantId, table.idempotencyKey),
    index("agent_confirmations_assignee_idx").on(
      table.tenantId,
      table.assigneeId,
      table.status,
      table.expiresAt,
    ),
  ],
);
