import type {
  agentConfirmations,
  agentMessages,
  agentSessions,
  agentToolCalls,
} from "@weave-order/db";
import type {
  AgentConfirmationView,
  AgentMessageView,
  AgentSessionView,
  AgentToolCallView,
} from "@weave-order/schema";
import { toIso, toIsoOrNull } from "./mappers";

export type AgentSessionRow = typeof agentSessions.$inferSelect;
export type AgentMessageRow = typeof agentMessages.$inferSelect;
export type AgentToolCallRow = typeof agentToolCalls.$inferSelect;
export type AgentConfirmationRow = typeof agentConfirmations.$inferSelect;

export function mapAgentSession(row: AgentSessionRow): AgentSessionView {
  return {
    id: row.id,
    title: row.title,
    status: row.status,
    context: row.context ?? null,
    createdBy: row.createdBy,
    lastActivityAt: toIso(row.lastActivityAt),
    messageCount: row.messageCount,
    creditsUsed: row.creditsUsed,
    retentionUntil: toIso(row.retentionUntil),
    archivedAt: toIsoOrNull(row.archivedAt),
    createdAt: toIso(row.createdAt),
    updatedAt: toIso(row.updatedAt),
  };
}

export function mapAgentMessage(row: AgentMessageRow): AgentMessageView {
  return {
    id: row.id,
    sessionId: row.sessionId,
    role: row.role,
    content: row.content,
    attachmentIds: row.attachmentIds,
    intentId: row.intentId ?? null,
    status: row.status,
    createdAt: toIso(row.createdAt),
  };
}

export function mapAgentToolCall(row: AgentToolCallRow): AgentToolCallView {
  return {
    id: row.id,
    sessionId: row.sessionId,
    messageId: row.messageId ?? null,
    toolKey: row.toolKey,
    writeLevel: row.writeLevel,
    input: row.input ?? null,
    outputSummary: row.outputSummary ?? null,
    status: row.status,
    errorCode: row.errorCode ?? null,
    durationMs: row.durationMs ?? null,
    draftRef: row.draftRef ?? null,
    confirmationId: row.confirmationId ?? null,
    idempotencyKey: row.idempotencyKey ?? null,
    createdAt: toIso(row.createdAt),
    updatedAt: toIso(row.updatedAt),
  };
}

export function mapAgentConfirmation(row: AgentConfirmationRow): AgentConfirmationView {
  return {
    id: row.id,
    sessionId: row.sessionId,
    toolCallId: row.toolCallId,
    action: row.action,
    targetType: row.targetType,
    targetId: row.targetId ?? null,
    payload: row.payload ?? null,
    requiredCapability: row.requiredCapability as AgentConfirmationView["requiredCapability"],
    requestedBy: row.requestedBy,
    assigneeId: row.assigneeId,
    status: row.status,
    decidedBy: row.decidedBy ?? null,
    decidedAt: toIsoOrNull(row.decidedAt),
    expiresAt: toIso(row.expiresAt),
    idempotencyKey: row.idempotencyKey ?? null,
    createdAt: toIso(row.createdAt),
    updatedAt: toIso(row.updatedAt),
  };
}
