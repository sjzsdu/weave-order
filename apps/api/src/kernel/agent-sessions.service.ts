import {
  agentConfirmations,
  agentMessages,
  agentSessions,
  agentToolCalls,
  sources,
  tenants,
} from "@weave-order/db";
import type { Db } from "@weave-order/db";
import {
  AgentAttachmentUploadResult,
  AgentSessionDetail,
  AgentSessionListResponse,
  AgentSessionSettings,
  CreateAgentSessionInput,
  ListAgentSessionsQuery,
  RegisterAgentAttachmentsInput,
  SendAgentMessageInput,
  UpdateAgentSessionInput,
} from "@weave-order/schema";
import type {
  AgentAttachmentUploadResult as AgentAttachmentUploadResultType,
  AgentRoundView,
  AgentSessionDetail as AgentSessionDetailType,
  AgentSessionListResponse as AgentSessionListResponseType,
  AgentSessionSettings as AgentSessionSettingsType,
  AgentSessionView,
  CreateAgentSessionInput as CreateAgentSessionInputType,
  JsonValue,
  SendAgentMessageResult,
  UpdateAgentSessionInput as UpdateAgentSessionInputType,
} from "@weave-order/schema";
import { and, asc, desc, eq, inArray, lt, lte, sql } from "drizzle-orm";
import { appendAudit } from "./audit";
import type { KernelContext } from "./audit";
import {
  mapAgentConfirmation,
  mapAgentMessage,
  mapAgentSession,
  mapAgentToolCall,
} from "./agent-mappers";
import { requireHumanWithCapability } from "./capability-gate";
import { KernelError } from "./errors";
import type { IntentService } from "./intents.service";

const DEFAULT_LIMIT = 20;
const MAX_LIMIT = 50;
const DEFAULT_TITLE = "新会话";
const AUTO_TITLE_LENGTH = 30;
/** 租户级会话保留天数，写在 `tenants.settings` 里；缺省回落 180。 */
const AGENT_SESSION_RETENTION_SETTING = "agentSessionRetentionDays";
const MIN_RETENTION_DAYS = 30;
const MAX_RETENTION_DAYS = 365;

/** `tenants.settings` 是 JSONB，读之前先确认是普通对象而不是数组 / null。 */
function settingsRecord(value: JsonValue | null | undefined): Record<string, JsonValue> {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return {};
  return value;
}
const DETAIL_MESSAGE_LIMIT = 200;

/** 保留期清理报告：先给将要清空的量，再动手（--dry-run 可预览）。 */
export interface AgentRetentionReport {
  tenantId: string;
  dryRun: boolean;
  scanned: number;
  clearedSessions: number;
  clearedMessages: number;
  clearedAttachments: number;
}

const DRAFT_KIND_LABEL: Record<"quote" | "sample" | "customer", string> = {
  quote: "报价草稿",
  sample: "样品草稿",
  customer: "客户草稿",
};

const DRAFT_TOOL_KEY: Record<"quote" | "sample" | "customer", string> = {
  quote: "quote.createDraft",
  sample: "sample.createDraft",
  customer: "customer.createDraft",
};

function draftKindLabel(kind: "quote" | "sample" | "customer"): string {
  return DRAFT_KIND_LABEL[kind];
}

function draftToolKey(kind: "quote" | "sample" | "customer"): string {
  return DRAFT_TOOL_KEY[kind];
}

/**
 * 专属会话内核服务：`agent_sessions` 与 `agent_messages` 的唯一写入者。
 *
 * 不变量：
 * - 会话只属于创建人；任何查询都强制 `created_by = actor`。
 * - 归档不删除，归档后只读。
 * - 发消息按 `(tenant, session, clientRequestId)` 幂等，重复请求返回同一条消息。
 * - 发消息可创建意图（C-004 兼容旧意图通道），但不由本服务擅自执行。
 */
export class AgentSessionService {
  constructor(
    private readonly db: Db,
    private readonly tenantId: string,
    private readonly intents: IntentService,
    private readonly retentionDays = 180,
  ) {}

  async create(raw: unknown, ctx: KernelContext): Promise<AgentSessionView> {
    const input: CreateAgentSessionInputType = CreateAgentSessionInput.parse(raw);
    const title = input.title ?? DEFAULT_TITLE;
    const [row] = await this.db
      .insert(agentSessions)
      .values({
        tenantId: this.tenantId,
        title,
        context: input.context ?? null,
        createdBy: ctx.actor.id,
        retentionUntil: await this.retentionDeadline(),
      })
      .returning();
    if (!row) {
      throw new KernelError("KERNEL_REJECTED", "会话创建失败", { reason: "STORAGE_FAILURE" });
    }
    await appendAudit(
      this.db,
      ctx,
      {
        action: "AGENT_SESSION_CREATED",
        entityType: "agent_session",
        entityId: row.id,
        after: { title, context: input.context ?? null },
      },
      this.tenantId,
    );
    return mapAgentSession(row);
  }

  async list(raw: unknown, ctx: KernelContext): Promise<AgentSessionListResponseType> {
    const query = ListAgentSessionsQuery.parse(raw ?? {});
    const limit = Math.min(query.limit ?? DEFAULT_LIMIT, MAX_LIMIT);
    const conditions = [
      eq(agentSessions.tenantId, this.tenantId),
      eq(agentSessions.createdBy, ctx.actor.id),
    ];
    if (query.status) conditions.push(eq(agentSessions.status, query.status));
    if (query.cursor) conditions.push(lt(agentSessions.lastActivityAt, new Date(query.cursor)));

    const rows = await this.db
      .select()
      .from(agentSessions)
      .where(and(...conditions))
      .orderBy(desc(agentSessions.lastActivityAt), desc(agentSessions.createdAt))
      .limit(limit + 1);
    const page = rows.slice(0, limit);
    const last = page[page.length - 1];
    const nextCursor = rows.length > limit && last ? mapAgentSession(last).lastActivityAt : null;
    return AgentSessionListResponse.parse({
      sessions: page.map(mapAgentSession),
      nextCursor,
    });
  }

  async get(sessionId: string, ctx: KernelContext): Promise<AgentSessionDetailType> {
    const session = await this.requireOwnedSession(sessionId, ctx);
    const [messages, toolCalls, confirmations] = await Promise.all([
      this.db
        .select()
        .from(agentMessages)
        .where(
          and(eq(agentMessages.tenantId, this.tenantId), eq(agentMessages.sessionId, sessionId)),
        )
        .orderBy(asc(agentMessages.createdAt))
        .limit(DETAIL_MESSAGE_LIMIT),
      this.db
        .select()
        .from(agentToolCalls)
        .where(
          and(eq(agentToolCalls.tenantId, this.tenantId), eq(agentToolCalls.sessionId, sessionId)),
        )
        .orderBy(asc(agentToolCalls.createdAt)),
      this.db
        .select()
        .from(agentConfirmations)
        .where(
          and(
            eq(agentConfirmations.tenantId, this.tenantId),
            eq(agentConfirmations.sessionId, sessionId),
          ),
        )
        .orderBy(asc(agentConfirmations.createdAt)),
    ]);
    const intentIds = [
      ...new Set(
        messages
          .map((message) => message.intentId)
          .filter((intentId): intentId is string => typeof intentId === "string"),
      ),
    ];
    const intents = (
      await Promise.all(
        intentIds.map((intentId) =>
          this.intents.get(intentId).catch(() => {
            // 意图被历史清理时仍要能打开会话；消息本身才是会话的事实。
            return null;
          }),
        ),
      )
    ).filter((intent) => intent !== null);
    return AgentSessionDetail.parse({
      session: mapAgentSession(session),
      messages: messages.map(mapAgentMessage),
      toolCalls: toolCalls.map(mapAgentToolCall),
      confirmations: confirmations.map(mapAgentConfirmation),
      intents,
    });
  }

  async update(sessionId: string, raw: unknown, ctx: KernelContext): Promise<AgentSessionView> {
    const input: UpdateAgentSessionInputType = UpdateAgentSessionInput.parse(raw);
    const before = await this.requireOwnedSession(sessionId, ctx);
    const now = new Date();
    const patch: Partial<typeof agentSessions.$inferInsert> = { updatedAt: now };
    if (input.title !== undefined) patch.title = input.title;
    if (input.context !== undefined) patch.context = input.context;
    if (input.archived !== undefined) {
      patch.status = input.archived ? "ARCHIVED" : "ACTIVE";
      patch.archivedAt = input.archived ? now : null;
    }
    const [row] = await this.db
      .update(agentSessions)
      .set(patch)
      .where(
        and(
          eq(agentSessions.id, sessionId),
          eq(agentSessions.tenantId, this.tenantId),
          eq(agentSessions.createdBy, ctx.actor.id),
        ),
      )
      .returning();
    if (!row) {
      throw new KernelError("KERNEL_REJECTED", "会话更新失败", { reason: "STORAGE_FAILURE" });
    }
    if (input.archived !== undefined) {
      await appendAudit(
        this.db,
        ctx,
        {
          action: input.archived ? "AGENT_SESSION_ARCHIVED" : "AGENT_SESSION_RESTORED",
          entityType: "agent_session",
          entityId: sessionId,
          before: { status: before.status },
          after: { status: row.status },
        },
        this.tenantId,
      );
    }
    return mapAgentSession(row);
  }

  /**
   * 发消息：落消息 + 可选创建意图（旧通道保留）。
   *
   * `createIntent=false` 由工具调度层使用：模型已经能直接选工具时，
   * 不再额外创建意图，避免同一句话被两条通道重复执行。
   */
  async sendMessage(
    sessionId: string,
    raw: unknown,
    ctx: KernelContext,
    options: { createIntent?: boolean } = {},
  ): Promise<SendAgentMessageResult> {
    const input = SendAgentMessageInput.parse(raw);
    const session = await this.requireOwnedSession(sessionId, ctx);
    if (session.status === "ARCHIVED") {
      throw new KernelError("KERNEL_REJECTED", "会话已归档，只读", {
        reason: "SESSION_ARCHIVED",
      });
    }

    const [inserted] = await this.db
      .insert(agentMessages)
      .values({
        tenantId: this.tenantId,
        sessionId,
        clientRequestId: input.clientRequestId,
        role: "user",
        content: input.text,
        attachmentIds: input.attachmentIds,
        status: "SENT",
      })
      .onConflictDoNothing({
        target: [agentMessages.tenantId, agentMessages.sessionId, agentMessages.clientRequestId],
      })
      .returning();

    let message = inserted;
    if (!message) {
      [message] = await this.db
        .select()
        .from(agentMessages)
        .where(
          and(
            eq(agentMessages.tenantId, this.tenantId),
            eq(agentMessages.sessionId, sessionId),
            eq(agentMessages.clientRequestId, input.clientRequestId),
          ),
        )
        .limit(1);
    }
    if (!message) {
      throw new KernelError("KERNEL_REJECTED", "消息写入失败", { reason: "STORAGE_FAILURE" });
    }

    if (inserted) {
      const title =
        session.title === DEFAULT_TITLE && session.messageCount === 0
          ? input.text.slice(0, AUTO_TITLE_LENGTH)
          : session.title;
      await this.db
        .update(agentSessions)
        .set({
          messageCount: session.messageCount + 1,
          lastActivityAt: new Date(),
          title,
          updatedAt: new Date(),
        })
        .where(and(eq(agentSessions.id, sessionId), eq(agentSessions.tenantId, this.tenantId)));
    }

    let intentId = message.intentId ?? null;
    if (!intentId && options.createIntent !== false) {
      const submitted = await this.intents.submit(
        {
          text: input.text,
          source: "command-bar",
          clientRequestId: `agent:${message.id}`,
          context: {
            sessionId,
            ...(session.context ?? {}),
          },
          attachmentIds: input.attachmentIds,
        },
        ctx,
      );
      intentId = submitted.intentId;
      await this.db
        .update(agentMessages)
        .set({ intentId })
        .where(and(eq(agentMessages.id, message.id), eq(agentMessages.tenantId, this.tenantId)));
    }

    const round: AgentRoundView = {
      messageId: message.id,
      status: message.status,
      intentId,
    };
    return { message: mapAgentMessage({ ...message, intentId }), round };
  }

  /**
   * 把意图执行结果写回会话（C-004 §2.3 / §3.3 / §3.4）。
   *
   * 执行器仍走原意图通道：会话只负责「发起 → 观察 → 留轨迹」，不复制报价内核。
   * 写回按 `intentId` 幂等：重复回调不会产生第二条助手消息或工具调用。
   */
  async recordIntentOutcome(
    sessionId: string,
    intentId: string,
    ctx: KernelContext,
  ): Promise<void> {
    const session = await this.requireOwnedSession(sessionId, ctx);
    const intent = await this.intents.get(intentId).catch(() => null);
    if (!intent) return;

    const draft = intent.draft;
    const assistantText = draft
      ? `已生成${draftKindLabel(draft.kind)}：${draft.title}。金额与状态由内核计算，确认入口见下方卡片。`
      : intent.status === "NEEDS_INPUT"
        ? (intent.notice ?? intent.statusLabel)
        : intent.status === "FAILED"
          ? `这次没整理出来：${intent.failureReason ?? intent.statusLabel}`
          : intent.statusLabel;

    const [assistant] = await this.db
      .insert(agentMessages)
      .values({
        tenantId: this.tenantId,
        sessionId,
        clientRequestId: `turn:${intentId}`,
        role: "assistant",
        content: assistantText.slice(0, 4000),
        attachmentIds: [],
        intentId,
        status: "SENT",
      })
      .onConflictDoNothing({
        target: [agentMessages.tenantId, agentMessages.sessionId, agentMessages.clientRequestId],
      })
      .returning();
    if (!assistant) return;

    const toolKey = draft ? draftToolKey(draft.kind) : "quote.createDraft";
    const messageCreatedAt = assistant.createdAt ?? new Date();
    const [toolCall] = await this.db
      .insert(agentToolCalls)
      .values({
        tenantId: this.tenantId,
        sessionId,
        messageId: assistant.id,
        toolKey,
        writeLevel: "DRAFT",
        input: { intentId } as JsonValue,
        outputSummary: {
          status: intent.status,
          draft: draft ?? null,
          notice: intent.notice ?? null,
        } as JsonValue,
        status: draft ? "SUCCEEDED" : "FAILED",
        errorCode: draft ? null : intent.status === "NEEDS_INPUT" ? "INVALID_INPUT" : "INTERNAL",
        durationMs: Math.max(
          0,
          new Date(intent.finishedAt ?? intent.updatedAt).getTime() - messageCreatedAt.getTime(),
        ),
        draftRef: draft ? { kind: draft.kind, id: draft.id } : null,
        idempotencyKey: `turn:${intentId}:${toolKey}`,
      })
      .onConflictDoNothing({
        target: [agentToolCalls.tenantId, agentToolCalls.idempotencyKey],
      })
      .returning();

    if (toolCall) {
      await appendAudit(this.db, ctx, {
        action: "AGENT_TOOL_CALLED",
        entityType: "agent_tool_call",
        entityId: toolCall.id,
        after: {
          sessionId,
          intentId,
          toolKey,
          writeLevel: "DRAFT",
          status: toolCall.status,
          errorCode: toolCall.errorCode,
          draft: draft ?? null,
        },
      });
    }

    await this.db
      .update(agentSessions)
      .set({
        messageCount: session.messageCount + 1,
        lastActivityAt: new Date(),
        updatedAt: new Date(),
      })
      .where(and(eq(agentSessions.id, sessionId), eq(agentSessions.tenantId, this.tenantId)));
  }

  /** 最近对话（仅 user/assistant），供工具调度模型理解指代。 */
  async history(
    sessionId: string,
    ctx: KernelContext,
    limit = 10,
  ): Promise<{ role: "user" | "assistant"; content: string }[]> {
    await this.requireOwnedSession(sessionId, ctx);
    const rows = await this.db
      .select({ role: agentMessages.role, content: agentMessages.content })
      .from(agentMessages)
      .where(and(eq(agentMessages.tenantId, this.tenantId), eq(agentMessages.sessionId, sessionId)))
      .orderBy(desc(agentMessages.createdAt))
      .limit(limit * 2);
    return rows
      .filter(
        (row): row is { role: "user" | "assistant"; content: string } =>
          row.role === "user" || row.role === "assistant",
      )
      .slice(0, limit)
      .reverse();
  }

  /** 该用户消息是否已有回合产出（助手消息），用于避免重放时重复执行工具。 */
  async hasTurnOutcome(sessionId: string, clientRequestId: string): Promise<boolean> {
    const [row] = await this.db
      .select({ id: agentMessages.id })
      .from(agentMessages)
      .where(
        and(
          eq(agentMessages.tenantId, this.tenantId),
          eq(agentMessages.sessionId, sessionId),
          eq(agentMessages.clientRequestId, clientRequestId),
        ),
      )
      .limit(1);
    return Boolean(row);
  }

  /**
   * 登记会话附件：客户端先直传对象存储，再把原件登记成 `sources`。
   *
   * 只接受当前租户 `inbound/` 目录的 key（移动端拍照走 purpose=inbound），
   * 不接受外链或别家租户的 key；消息本身只保存 source ID。
   */
  async registerAttachments(
    sessionId: string,
    raw: unknown,
    ctx: KernelContext,
  ): Promise<AgentAttachmentUploadResultType> {
    const input = RegisterAgentAttachmentsInput.parse(raw);
    await this.requireOwnedSession(sessionId, ctx);
    const prefix = `tenant/${this.tenantId}/inbound/`;
    for (const attachment of input.attachments) {
      if (!attachment.objectKey.startsWith(prefix)) {
        throw new KernelError("PERMISSION_DENIED", "附件不属于当前租户的上传目录", {
          reason: "AGENT_ATTACHMENT_INVALID",
        });
      }
    }
    const attachmentIds: string[] = [];
    for (const attachment of input.attachments) {
      const [row] = await this.db
        .insert(sources)
        .values({
          tenantId: this.tenantId,
          kind: attachment.mimeType === "application/pdf" ? "PDF" : "IMAGE",
          objectKey: attachment.objectKey,
          textContent: null,
          mimeType: attachment.mimeType,
          byteSize: attachment.byteSize ?? null,
        })
        .returning();
      if (!row) {
        throw new KernelError("KERNEL_REJECTED", "附件写入失败", { reason: "STORAGE_FAILURE" });
      }
      attachmentIds.push(row.id);
    }
    return AgentAttachmentUploadResult.parse({ attachmentIds });
  }

  /** 会话回合被拒时写审计（额度不足等），不能只返回一句人话。 */
  async auditForbidden(sessionId: string, ctx: KernelContext, reason: string): Promise<void> {
    await appendAudit(
      this.db,
      ctx,
      {
        action: "AGENT_FORBIDDEN",
        entityType: "agent_session",
        entityId: sessionId,
        after: { reason },
      },
      this.tenantId,
    );
  }

  /** 累计本会话消耗的 AI credits（按千 tokens 取整，与用量页口径一致）。 */
  async addCredits(sessionId: string, credits: number): Promise<void> {
    if (credits <= 0) return;
    await this.db
      .update(agentSessions)
      .set({
        creditsUsed: sql`${agentSessions.creditsUsed} + ${credits}`,
        updatedAt: new Date(),
      })
      .where(and(eq(agentSessions.id, sessionId), eq(agentSessions.tenantId, this.tenantId)));
  }

  /** 会话内所有附件原件（仅会话创建人可读，URL 由 HTTP 层签发）。 */
  async listAttachmentKeys(
    sessionId: string,
    ctx: KernelContext,
  ): Promise<{ id: string; objectKey: string | null; mimeType: string | null }[]> {
    await this.requireOwnedSession(sessionId, ctx);
    const rows = await this.db
      .select({ attachmentIds: agentMessages.attachmentIds })
      .from(agentMessages)
      .where(
        and(eq(agentMessages.tenantId, this.tenantId), eq(agentMessages.sessionId, sessionId)),
      );
    const ids = [...new Set(rows.flatMap((row) => row.attachmentIds))];
    if (ids.length === 0) return [];
    return this.db
      .select({ id: sources.id, objectKey: sources.objectKey, mimeType: sources.mimeType })
      .from(sources)
      .where(and(eq(sources.tenantId, this.tenantId), inArray(sources.id, ids)));
  }

  /**
   * 保留期清理：到期会话清空消息正文与附件引用，保留工具调用与确认卡摘要。
   *
   * 依据 C-004「保留期到期清空正文」；归档不删除会话，重复执行幂等。
   */
  async purgeExpiredSessions(
    options: { dryRun?: boolean; limit?: number; now?: Date } = {},
  ): Promise<AgentRetentionReport> {
    const dryRun = options.dryRun ?? false;
    const now = options.now ?? new Date();
    const limit = Math.max(1, options.limit ?? 200);
    const due = await this.db
      .select({ id: agentSessions.id })
      .from(agentSessions)
      .where(and(eq(agentSessions.tenantId, this.tenantId), lte(agentSessions.retentionUntil, now)))
      .orderBy(asc(agentSessions.retentionUntil))
      .limit(limit);

    const report: AgentRetentionReport = {
      tenantId: this.tenantId,
      dryRun,
      scanned: due.length,
      clearedSessions: 0,
      clearedMessages: 0,
      clearedAttachments: 0,
    };

    for (const session of due) {
      const rows = await this.db
        .select({
          id: agentMessages.id,
          content: agentMessages.content,
          attachmentIds: agentMessages.attachmentIds,
        })
        .from(agentMessages)
        .where(
          and(eq(agentMessages.tenantId, this.tenantId), eq(agentMessages.sessionId, session.id)),
        );
      const dirty = rows.filter(
        (row) => row.content.trim().length > 0 || row.attachmentIds.length > 0,
      );
      const attachments = new Set(dirty.flatMap((row) => row.attachmentIds));
      if (dirty.length > 0) {
        report.clearedSessions += 1;
        report.clearedMessages += dirty.length;
        report.clearedAttachments += attachments.size;
      }
      if (dryRun) continue;
      if (dirty.length > 0) {
        await this.db
          .update(agentMessages)
          .set({ content: "", attachmentIds: [] })
          .where(
            and(eq(agentMessages.tenantId, this.tenantId), eq(agentMessages.sessionId, session.id)),
          );
      }
      await this.db
        .update(agentSessions)
        .set({ status: "ARCHIVED", archivedAt: now, updatedAt: now })
        .where(and(eq(agentSessions.id, session.id), eq(agentSessions.tenantId, this.tenantId)));
    }
    return report;
  }

  /** 工具调度层写回助手消息；按 clientRequestId 幂等，不重复计数。 */
  async appendAssistantMessage(
    sessionId: string,
    content: string,
    clientRequestId: string,
    ctx: KernelContext,
    /**
     * 失败回合写 FAILED：读侧据此显示「这次没成功 + 重试」，
     * 而不是把一句「模型服务暂时不可用」当成普通回复（WAN-383）。
     */
    status: "SENT" | "FAILED" = "SENT",
  ): Promise<void> {
    const session = await this.requireOwnedSession(sessionId, ctx);
    const [row] = await this.db
      .insert(agentMessages)
      .values({
        tenantId: this.tenantId,
        sessionId,
        clientRequestId,
        role: "assistant",
        content: content.slice(0, 4000),
        attachmentIds: [],
        status,
      })
      .onConflictDoNothing({
        target: [agentMessages.tenantId, agentMessages.sessionId, agentMessages.clientRequestId],
      })
      .returning();
    if (!row) return;
    await this.db
      .update(agentSessions)
      .set({
        messageCount: session.messageCount + 1,
        lastActivityAt: new Date(),
        updatedAt: new Date(),
      })
      .where(and(eq(agentSessions.id, sessionId), eq(agentSessions.tenantId, this.tenantId)));
  }

  async requireOwnedSession(
    sessionId: string,
    ctx: KernelContext,
  ): Promise<typeof agentSessions.$inferSelect> {
    const [row] = await this.db
      .select()
      .from(agentSessions)
      .where(
        and(
          eq(agentSessions.id, sessionId),
          eq(agentSessions.tenantId, this.tenantId),
          eq(agentSessions.createdBy, ctx.actor.id),
        ),
      )
      .limit(1);
    if (!row) {
      throw new KernelError("RESOURCE_NOT_FOUND", "会话不存在或无权访问", {
        resourceType: "agent_session",
        resourceId: sessionId,
      });
    }
    return row;
  }

  /** 读取租户级会话设置；没有写过的存量租户按默认 180 天。 */
  async getSettings(ctx: KernelContext): Promise<AgentSessionSettingsType> {
    requireHumanWithCapability(ctx, "settings.edit", "当前角色不能修改公司设置");
    return AgentSessionSettings.parse({ retentionDays: await this.tenantRetentionDays() });
  }

  /**
   * 写入会话保留天数。只合并这一个键，避免把销售名片、报价分享开关等设置一起抹掉；
   * 行锁 + 事务内审计保证两个人同时改设置时不会后写覆盖前写而丢记录。
   */
  async updateSettings(input: unknown, ctx: KernelContext): Promise<AgentSessionSettingsType> {
    const parsed = AgentSessionSettings.parse(input);
    requireHumanWithCapability(ctx, "settings.edit", "当前角色不能修改公司设置");
    return this.db.transaction(async (tx) => {
      const rows = await tx
        .select({ settings: tenants.settings })
        .from(tenants)
        .where(eq(tenants.id, this.tenantId))
        .for("update")
        .limit(1);
      const row = rows[0];
      if (!row) {
        throw new KernelError("RESOURCE_NOT_FOUND", "租户不存在", {
          resourceType: "tenant",
          resourceId: this.tenantId,
        });
      }
      const current = settingsRecord(row.settings);
      const before = this.resolveRetentionDays(current);
      if (before === parsed.retentionDays) return parsed;
      await tx
        .update(tenants)
        .set({
          settings: { ...current, [AGENT_SESSION_RETENTION_SETTING]: parsed.retentionDays },
          updatedAt: new Date(),
        })
        .where(eq(tenants.id, this.tenantId));
      await appendAudit(
        tx,
        ctx,
        {
          action: "AGENT_SESSION_SETTINGS_UPDATED",
          entityType: "tenant",
          entityId: this.tenantId,
          before: { retentionDays: before },
          after: { retentionDays: parsed.retentionDays },
        },
        this.tenantId,
      );
      return parsed;
    });
  }

  private resolveRetentionDays(settings: Record<string, JsonValue>): number {
    const raw = settings[AGENT_SESSION_RETENTION_SETTING];
    if (
      typeof raw === "number" &&
      Number.isInteger(raw) &&
      raw >= MIN_RETENTION_DAYS &&
      raw <= MAX_RETENTION_DAYS
    ) {
      return raw;
    }
    return this.retentionDays;
  }

  private async tenantRetentionDays(): Promise<number> {
    const rows = await this.db
      .select({ settings: tenants.settings })
      .from(tenants)
      .where(eq(tenants.id, this.tenantId))
      .limit(1);
    return this.resolveRetentionDays(settingsRecord(rows[0]?.settings));
  }

  private async retentionDeadline(): Promise<Date> {
    return new Date(Date.now() + (await this.tenantRetentionDays()) * 24 * 60 * 60 * 1000);
  }
}
