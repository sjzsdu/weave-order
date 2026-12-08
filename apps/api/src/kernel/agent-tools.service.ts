import { agentConfirmations, agentSessions, agentToolCalls } from "@weave-order/db";
import type { Db } from "@weave-order/db";
import { ContractZodError, requiresConfirmation, TOOL_INDEX } from "@weave-order/schema";
import type {
  AgentConfirmationView,
  AgentDraftRef,
  AgentErrorCode,
  AgentToolCallView,
  AgentToolWriteLevel,
  JsonValue,
  ToolDescriptor,
} from "@weave-order/schema";
import { and, eq } from "drizzle-orm";
import { appendAudit } from "./audit";
import type { KernelContext } from "./audit";
import { actorHasCapability, requireHumanActor } from "./capability-gate";
import { mapAgentConfirmation, mapAgentToolCall } from "./agent-mappers";
import { isKernelError, KernelError } from "./errors";
import type { AgentConfirmationService } from "./agent-confirmations.service";

/**
 * 工具执行器（C-004 §2）。
 *
 * 执行器只调用领域内核服务：不碰业务表、不复制金额公式、不绕过数据范围。
 * 返回 `draftRef` 时，工具调用轨迹会带上产出的草稿类型与 ID。
 */
export interface AgentToolExecutorOutput {
  result: unknown;
  draftRef?: AgentDraftRef | null;
}

export type AgentToolExecutor = (
  input: JsonValue | null,
  ctx: KernelContext,
) => Promise<AgentToolExecutorOutput>;

export type AgentToolExecutors = Record<string, AgentToolExecutor>;

export interface AgentToolConfirmationInput {
  targetType: string;
  targetId?: string | null;
  payload?: JsonValue | null;
  assigneeId?: string;
  expiresInMs?: number;
}

export interface AgentToolInvokeInput {
  sessionId: string;
  messageId?: string | null;
  toolKey: string;
  input?: JsonValue | null;
  idempotencyKey: string;
  /** ACTION / TERMINAL 必填卡面；READ / DRAFT 忽略。 */
  confirmation?: AgentToolConfirmationInput;
}

export interface AgentToolInvokeResult {
  toolCall: AgentToolCallView;
  confirmation: AgentConfirmationView | null;
  /** READ / DRAFT 的执行结果；建卡时为 null。 */
  result: JsonValue | null;
}

const MAX_SUMMARY_BYTES = 8000;

function toJsonValue(value: unknown): JsonValue {
  if (value === undefined) return null;
  try {
    return JSON.parse(JSON.stringify(value)) as JsonValue;
  } catch {
    return null;
  }
}

/** 轨迹只存摘要：大对象截断，避免把附件或整页列表塞进工具调用表。 */
function summarize(value: unknown): JsonValue {
  const json = toJsonValue(value);
  const text = JSON.stringify(json);
  if (text.length <= MAX_SUMMARY_BYTES) return json;
  return { truncated: true, preview: text.slice(0, MAX_SUMMARY_BYTES) };
}

function errorCodeOf(error: unknown): AgentErrorCode {
  if (error instanceof ContractZodError) return "INVALID_INPUT";
  if (isKernelError(error)) {
    switch (error.code) {
      case "PERMISSION_DENIED":
        return "FORBIDDEN";
      case "CUSTOMER_NOT_FOUND":
      case "RESOURCE_NOT_FOUND":
        return "NOT_FOUND";
      case "KERNEL_REJECTED":
        if (error.details.reason === "VERSION_CONFLICT") return "VERSION_CONFLICT";
        if (error.details.reason === "INVALID_INPUT") return "INVALID_INPUT";
        if (error.details.reason === "TIMEOUT") return "TIMEOUT";
        if (error.details.reason === "QUOTA_EXCEEDED") return "QUOTA_EXCEEDED";
        return "INTERNAL";
    }
  }
  return "INTERNAL";
}

async function withTimeout<T>(promise: Promise<T>, timeoutMs: number): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      promise,
      new Promise<T>((_resolve, reject) => {
        timer = setTimeout(
          () =>
            reject(
              new KernelError("KERNEL_REJECTED", "工具执行超时", {
                reason: "TIMEOUT",
              }),
            ),
          timeoutMs,
        );
      }),
    ]);
  } finally {
    if (timer) clearTimeout(timer);
  }
}

/**
 * 工具运行时（C-004 §2.3）。
 *
 * 这是会话工具通道的唯一执行入口：
 * - 未登记的工具直接拒绝，不落草稿；
 * - 每次调用实时校验能力，角色或数据范围变更立即生效；
 * - `ACTION` / `TERMINAL` 先建确认卡，工具调用进入 `NEEDS_CONFIRMATION`；
 * - 没有执行器的动作显式返回 `EXECUTOR_NOT_CONNECTED`，不伪造结果；
 * - 幂等键命中时回放首次轨迹，不重复执行。
 */
export class AgentToolService {
  constructor(
    private readonly db: Db,
    private readonly tenantId: string,
    private readonly confirmations: AgentConfirmationService,
    private readonly executors: AgentToolExecutors,
  ) {}

  async invoke(ctx: KernelContext, input: AgentToolInvokeInput): Promise<AgentToolInvokeResult> {
    await this.requireOwnedActiveSession(input.sessionId, ctx);

    const descriptor = await this.requireTool(ctx, input.toolKey, input.sessionId);

    // 幂等：同一请求键直接回放首次结果，不重复执行或出卡。
    const replay = await this.findByKey(input.idempotencyKey);
    if (replay) return this.replayResult(replay);

    const [toolCall] = await this.db
      .insert(agentToolCalls)
      .values({
        tenantId: this.tenantId,
        sessionId: input.sessionId,
        messageId: input.messageId ?? null,
        toolKey: descriptor.toolKey,
        writeLevel: descriptor.writeLevel,
        input: toJsonValue(input.input ?? null),
        status: "RUNNING",
        idempotencyKey: input.idempotencyKey,
      })
      .onConflictDoNothing({
        target: [agentToolCalls.tenantId, agentToolCalls.idempotencyKey],
      })
      .returning();
    if (!toolCall) {
      const existing = await this.findByKey(input.idempotencyKey);
      if (!existing) {
        throw new KernelError("KERNEL_REJECTED", "工具调用写入失败", {
          reason: "STORAGE_FAILURE",
        });
      }
      return this.replayResult(existing);
    }

    if (requiresConfirmation(descriptor)) {
      return this.openConfirmation(descriptor, toolCall, input, ctx);
    }
    return this.execute(descriptor, toolCall, input, ctx);
  }

  /** 当前成员可见的工具目录（只返回有权使用的工具）。 */
  catalog(ctx: KernelContext, keyword?: string): readonly ToolDescriptor[] {
    requireHumanActor(ctx, "工具只对已登录成员开放");
    const needle = keyword?.trim().toLowerCase() ?? "";
    return [...TOOL_INDEX.values()].filter((descriptor) => {
      if (!this.canUse(ctx, descriptor)) return false;
      if (!needle) return true;
      return [descriptor.toolKey, descriptor.label, descriptor.description, descriptor.group]
        .join(" ")
        .toLowerCase()
        .includes(needle);
    });
  }

  private async execute(
    descriptor: ToolDescriptor,
    toolCall: typeof agentToolCalls.$inferSelect,
    input: AgentToolInvokeInput,
    ctx: KernelContext,
  ): Promise<AgentToolInvokeResult> {
    const executor = this.executors[descriptor.toolKey];
    if (!executor) {
      return this.fail(toolCall, "EXECUTOR_NOT_CONNECTED", ctx, descriptor.writeLevel);
    }
    const startedAt = Date.now();
    try {
      const output = await withTimeout(executor(input.input ?? null, ctx), descriptor.timeoutMs);
      const durationMs = Date.now() - startedAt;
      const summary = summarize(output.result);
      const [updated] = await this.db
        .update(agentToolCalls)
        .set({
          status: "SUCCEEDED",
          outputSummary: summary,
          durationMs,
          draftRef: output.draftRef ?? null,
          updatedAt: new Date(),
        })
        .where(and(eq(agentToolCalls.id, toolCall.id), eq(agentToolCalls.tenantId, this.tenantId)))
        .returning();
      if (!updated) {
        throw new KernelError("KERNEL_REJECTED", "工具调用状态写入失败", {
          reason: "STORAGE_FAILURE",
        });
      }
      await appendAudit(
        this.db,
        ctx,
        {
          action: "AGENT_TOOL_CALLED",
          entityType: "agent_tool_call",
          entityId: updated.id,
          after: {
            sessionId: updated.sessionId,
            toolKey: updated.toolKey,
            writeLevel: updated.writeLevel,
            status: updated.status,
            durationMs,
            draftRef: updated.draftRef ?? null,
          },
        },
        this.tenantId,
      );
      return {
        toolCall: mapAgentToolCall(updated),
        confirmation: null,
        result: summary,
      };
    } catch (error) {
      const durationMs = Date.now() - startedAt;
      const code = errorCodeOf(error);
      const [updated] = await this.db
        .update(agentToolCalls)
        .set({
          status: "FAILED",
          errorCode: code,
          durationMs,
          updatedAt: new Date(),
        })
        .where(and(eq(agentToolCalls.id, toolCall.id), eq(agentToolCalls.tenantId, this.tenantId)))
        .returning();
      await appendAudit(
        this.db,
        ctx,
        {
          action: "AGENT_TOOL_CALLED",
          entityType: "agent_tool_call",
          entityId: updated?.id ?? toolCall.id,
          after: {
            sessionId: toolCall.sessionId,
            toolKey: toolCall.toolKey,
            writeLevel: toolCall.writeLevel,
            status: "FAILED",
            errorCode: code,
            durationMs,
          },
        },
        this.tenantId,
      );
      return {
        toolCall: updated ? mapAgentToolCall(updated) : mapAgentToolCall(toolCall),
        confirmation: null,
        result: null,
      };
    }
  }

  private async openConfirmation(
    descriptor: ToolDescriptor,
    toolCall: typeof agentToolCalls.$inferSelect,
    input: AgentToolInvokeInput,
    ctx: KernelContext,
  ): Promise<AgentToolInvokeResult> {
    const action = descriptor.toolKey;
    const capability = descriptor.requiredCapability;
    if (!capability) {
      return this.fail(toolCall, "INTERNAL", ctx, descriptor.writeLevel);
    }
    if (!this.confirmations.hasHandler(action)) {
      return this.fail(toolCall, "EXECUTOR_NOT_CONNECTED", ctx, descriptor.writeLevel);
    }
    if (!input.confirmation?.targetType) {
      return this.fail(toolCall, "INVALID_INPUT", ctx, descriptor.writeLevel);
    }

    const card = await this.confirmations.create(
      {
        sessionId: input.sessionId,
        toolCallId: toolCall.id,
        action,
        targetType: input.confirmation.targetType,
        targetId: input.confirmation.targetId ?? null,
        payload: input.confirmation.payload ?? toJsonValue(input.input ?? null),
        requiredCapability: capability,
        requestedBy: ctx.actor.id,
        ...(input.confirmation.assigneeId ? { assigneeId: input.confirmation.assigneeId } : {}),
        ...(input.confirmation.expiresInMs ? { expiresInMs: input.confirmation.expiresInMs } : {}),
      },
      ctx,
    );

    const [updated] = await this.db
      .update(agentToolCalls)
      .set({
        status: "NEEDS_CONFIRMATION",
        confirmationId: card.id,
        outputSummary: {
          confirmationId: card.id,
          action,
          targetType: input.confirmation.targetType,
          targetId: input.confirmation.targetId ?? null,
        },
        updatedAt: new Date(),
      })
      .where(and(eq(agentToolCalls.id, toolCall.id), eq(agentToolCalls.tenantId, this.tenantId)))
      .returning();
    if (!updated) {
      throw new KernelError("KERNEL_REJECTED", "工具调用状态写入失败", {
        reason: "STORAGE_FAILURE",
      });
    }
    await appendAudit(
      this.db,
      ctx,
      {
        action: "AGENT_TOOL_CALLED",
        entityType: "agent_tool_call",
        entityId: updated.id,
        after: {
          sessionId: updated.sessionId,
          toolKey: updated.toolKey,
          writeLevel: updated.writeLevel,
          status: updated.status,
          confirmationId: card.id,
        },
      },
      this.tenantId,
    );
    return {
      toolCall: mapAgentToolCall(updated),
      confirmation: card,
      result: null,
    };
  }

  private async fail(
    toolCall: typeof agentToolCalls.$inferSelect,
    errorCode: AgentErrorCode,
    ctx: KernelContext,
    writeLevel: AgentToolWriteLevel,
  ): Promise<AgentToolInvokeResult> {
    const [updated] = await this.db
      .update(agentToolCalls)
      .set({ status: "FAILED", errorCode, updatedAt: new Date() })
      .where(and(eq(agentToolCalls.id, toolCall.id), eq(agentToolCalls.tenantId, this.tenantId)))
      .returning();
    await appendAudit(
      this.db,
      ctx,
      {
        action: "AGENT_TOOL_CALLED",
        entityType: "agent_tool_call",
        entityId: updated?.id ?? toolCall.id,
        after: {
          sessionId: toolCall.sessionId,
          toolKey: toolCall.toolKey,
          writeLevel,
          status: "FAILED",
          errorCode,
        },
      },
      this.tenantId,
    );
    return {
      toolCall: updated ? mapAgentToolCall(updated) : mapAgentToolCall(toolCall),
      confirmation: null,
      result: null,
    };
  }

  private async replayResult(
    toolCall: typeof agentToolCalls.$inferSelect,
  ): Promise<AgentToolInvokeResult> {
    let confirmation: AgentConfirmationView | null = null;
    if (toolCall.confirmationId) {
      const [row] = await this.db
        .select()
        .from(agentConfirmations)
        .where(
          and(
            eq(agentConfirmations.id, toolCall.confirmationId),
            eq(agentConfirmations.tenantId, this.tenantId),
          ),
        )
        .limit(1);
      if (row) confirmation = mapAgentConfirmation(row);
    }
    return {
      toolCall: mapAgentToolCall(toolCall),
      confirmation,
      result: toolCall.outputSummary ?? null,
    };
  }

  private async requireTool(
    ctx: KernelContext,
    toolKey: string,
    sessionId: string,
  ): Promise<ToolDescriptor> {
    const descriptor = TOOL_INDEX.get(toolKey);
    if (!descriptor) {
      throw new KernelError("KERNEL_REJECTED", `动作 ${toolKey} 未登记，不能执行`, {
        reason: "TOOL_NOT_REGISTERED",
      });
    }
    const role = this.requireHumanRole(ctx);
    if (!this.canUse(ctx, descriptor)) {
      await appendAudit(
        this.db,
        ctx,
        {
          action: "AGENT_FORBIDDEN",
          entityType: "agent_session",
          entityId: sessionId,
          after: {
            toolKey,
            requiredCapability: descriptor.requiredCapability,
            role,
          },
        },
        this.tenantId,
      );
      throw new KernelError(
        "PERMISSION_DENIED",
        `当前角色没有 ${descriptor.requiredCapability ?? toolKey} 能力`,
      );
    }
    return descriptor;
  }

  private requireHumanRole(ctx: KernelContext) {
    requireHumanActor(ctx, "工具只对已登录成员开放");
    return ctx.actor.role!;
  }

  private canUse(ctx: KernelContext, descriptor: ToolDescriptor) {
    if (!descriptor.requiredCapability) return true;
    return actorHasCapability(ctx, descriptor.requiredCapability);
  }

  private async requireOwnedActiveSession(sessionId: string, ctx: KernelContext): Promise<void> {
    const [row] = await this.db
      .select({ status: agentSessions.status })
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
    if (row.status === "ARCHIVED") {
      throw new KernelError("KERNEL_REJECTED", "会话已归档，只读", {
        reason: "SESSION_ARCHIVED",
      });
    }
  }

  private async findByKey(idempotencyKey: string) {
    const [row] = await this.db
      .select()
      .from(agentToolCalls)
      .where(
        and(
          eq(agentToolCalls.tenantId, this.tenantId),
          eq(agentToolCalls.idempotencyKey, idempotencyKey),
        ),
      )
      .limit(1);
    return row;
  }
}
