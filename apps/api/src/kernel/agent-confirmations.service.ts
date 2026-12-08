import {
  agentConfirmations,
  agentMessages,
  agentSessions,
  agentToolCalls,
  memberships,
} from "@weave-order/db";
import type { Db, Tx } from "@weave-order/db";
import {
  AgentApprovalResult,
  AgentConfirmationListResponse,
  ApproveAgentConfirmationInput,
  CancelAgentConfirmationInput,
  Capability,
  RejectAgentConfirmationInput,
  TransferAgentConfirmationInput,
} from "@weave-order/schema";
import type {
  AgentApprovalResult as AgentApprovalResultType,
  AgentConfirmationListResponse as AgentConfirmationListResponseType,
  AgentConfirmationView,
  AgentErrorCode,
  JsonValue,
} from "@weave-order/schema";
import { hasCapability } from "@weave-order/schema";
import { and, eq, gt, lt, sql } from "drizzle-orm";
import { appendAudit } from "./audit";
import type { KernelContext } from "./audit";
import {
  mapAgentConfirmation,
  mapAgentToolCall,
  type AgentConfirmationRow,
  type AgentToolCallRow,
} from "./agent-mappers";
import { isKernelError, isUniqueViolation, KernelError } from "./errors";
import { ContractZodError } from "@weave-order/schema";

export type AgentConfirmationHandler = (
  card: AgentConfirmationRow,
  ctx: KernelContext,
) => Promise<unknown>;

export type AgentConfirmationHandlers = Record<string, AgentConfirmationHandler>;

/**
 * 批准前的目标数据范围校验（C-004「实时具备卡片声明的能力与数据范围」）。
 *
 * 在锁定卡片的事务里、标记 APPROVED 之前执行：越权时不消耗卡片，
 * 审批人换成有权限的人后仍可继续处理。
 */
export type AgentConfirmationScopeCheck = (
  card: AgentConfirmationRow,
  ctx: KernelContext,
  tx: Tx,
) => Promise<void>;

const DEFAULT_EXPIRY_MS = 24 * 60 * 60 * 1000;
const SWEEP_LIMIT = 100;

const SYSTEM_CTX: KernelContext = {
  actor: { type: "SYSTEM", id: "agent-confirmation-sweeper" },
};

function toJsonValue(value: unknown): JsonValue {
  if (value === undefined) return null;
  try {
    return JSON.parse(JSON.stringify(value)) as JsonValue;
  } catch {
    return null;
  }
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
        return "INTERNAL";
    }
  }
  return "INTERNAL";
}

/**
 * 确认卡内核服务：`agent_confirmations` 与 `agent_tool_calls` 状态迁移的唯一写入者。
 *
 * 规则（C-004）：
 * - 只有当前待办人、且实时具备卡片声明的能力与数据范围，才能批准/拒绝。
 * - 同一工具调用只生成一张卡；同卡同幂等键返回首次结果，同键不同卡 409。
 * - 批准只记录决策；实际业务执行交给原内核服务，失败时卡片仍 APPROVED、工具调用 FAILED。
 */
export class AgentConfirmationService {
  constructor(
    private readonly db: Db,
    private readonly tenantId: string,
    private readonly handlers: AgentConfirmationHandlers,
    private readonly scopeCheck?: AgentConfirmationScopeCheck,
  ) {}

  async create(
    input: {
      sessionId: string;
      toolCallId: string;
      action: string;
      targetType: string;
      targetId: string | null;
      payload: JsonValue | null;
      requiredCapability: string;
      requestedBy: string;
      assigneeId?: string;
      expiresInMs?: number;
    },
    ctx?: KernelContext,
  ): Promise<AgentConfirmationView> {
    const [row] = await this.db
      .insert(agentConfirmations)
      .values({
        tenantId: this.tenantId,
        sessionId: input.sessionId,
        toolCallId: input.toolCallId,
        action: input.action,
        targetType: input.targetType,
        targetId: input.targetId,
        payload: input.payload,
        requiredCapability: input.requiredCapability,
        requestedBy: input.requestedBy,
        assigneeId: input.assigneeId ?? input.requestedBy,
        expiresAt: new Date(Date.now() + (input.expiresInMs ?? DEFAULT_EXPIRY_MS)),
      })
      .onConflictDoNothing({
        target: [agentConfirmations.tenantId, agentConfirmations.toolCallId],
      })
      .returning();
    const card = row ?? (await this.findByToolCall(input.toolCallId));
    if (row && ctx) {
      await appendAudit(
        this.db,
        ctx,
        {
          action: "AGENT_CONFIRMATION_CREATED",
          entityType: "agent_confirmation",
          entityId: row.id,
          after: {
            sessionId: input.sessionId,
            toolCallId: input.toolCallId,
            action: input.action,
            targetType: input.targetType,
            targetId: input.targetId,
            requiredCapability: input.requiredCapability,
            assigneeId: row.assigneeId,
          },
        },
        this.tenantId,
      );
    }
    return mapAgentConfirmation(card);
  }

  /** 是否有已接入的执行器；没有时调用方应显式返回 EXECUTOR_NOT_CONNECTED。 */
  hasHandler(action: string): boolean {
    return Boolean(this.handlers[action]);
  }

  /**
   * 当前成员的确认卡待办。
   *
   * 会话是私有的，但卡按指派人独立鉴权：审批人不需要成为会话主人，
   * 这里只返回卡面，不返回会话消息正文。
   */
  async listForAssignee(ctx: KernelContext): Promise<AgentConfirmationListResponseType> {
    await this.expireDue();
    const rows = await this.db
      .select()
      .from(agentConfirmations)
      .where(
        and(
          eq(agentConfirmations.tenantId, this.tenantId),
          eq(agentConfirmations.assigneeId, ctx.actor.id),
          eq(agentConfirmations.status, "PENDING"),
          gt(agentConfirmations.expiresAt, new Date()),
        ),
      )
      .orderBy(agentConfirmations.createdAt)
      .limit(50);
    return AgentConfirmationListResponse.parse({
      confirmations: rows.map(mapAgentConfirmation),
    });
  }

  async approve(
    confirmationId: string,
    raw: unknown,
    ctx: KernelContext,
  ): Promise<AgentApprovalResultType> {
    const input = ApproveAgentConfirmationInput.parse(raw);
    await this.expireIfDue(confirmationId, ctx);

    const prepared = await this.db.transaction(
      async (
        tx,
      ): Promise<
        | { kind: "replay"; card: AgentConfirmationRow }
        | { kind: "execute"; card: AgentConfirmationRow; handler: AgentConfirmationHandler }
      > => {
        const [card] = await tx
          .select()
          .from(agentConfirmations)
          .where(
            and(
              eq(agentConfirmations.id, confirmationId),
              eq(agentConfirmations.tenantId, this.tenantId),
            ),
          )
          .for("update")
          .limit(1);
        if (!card) {
          throw new KernelError("RESOURCE_NOT_FOUND", "确认卡不存在", {
            resourceType: "agent_confirmation",
            resourceId: confirmationId,
          });
        }
        if (card.status === "APPROVED") {
          if (card.idempotencyKey !== input.idempotencyKey) {
            throw new KernelError("KERNEL_REJECTED", "同一确认卡已用其他幂等键处理", {
              reason: "IDEMPOTENCY_KEY_CONFLICT",
            });
          }
          return { kind: "replay", card };
        }
        if (card.status === "EXPIRED") {
          throw new KernelError("KERNEL_REJECTED", "确认卡已过期，请重新发起", {
            reason: "CONFIRM_EXPIRED",
          });
        }
        if (card.status === "REJECTED") {
          throw new KernelError("KERNEL_REJECTED", "确认卡已被拒绝", {
            reason: "CONFIRM_REJECTED",
          });
        }
        if (card.status === "CANCELLED") {
          throw new KernelError("KERNEL_REJECTED", "确认卡已撤回", {
            reason: "CONFIRM_CANCELLED",
          });
        }
        if (card.assigneeId !== ctx.actor.id) {
          throw new KernelError("PERMISSION_DENIED", "只有当前待办人可以批准这张卡");
        }
        this.assertApproverCapability(card, ctx);
        const handler = this.handlers[card.action];
        if (!handler) {
          throw new KernelError("KERNEL_REJECTED", `动作 ${card.action} 的执行器尚未接入`, {
            reason: "EXECUTOR_NOT_CONNECTED",
          });
        }
        await this.scopeCheck?.(card, ctx, tx);
        let updated: AgentConfirmationRow | undefined;
        try {
          [updated] = await tx
            .update(agentConfirmations)
            .set({
              status: "APPROVED",
              decidedBy: ctx.actor.id,
              decidedAt: new Date(),
              idempotencyKey: input.idempotencyKey,
              updatedAt: new Date(),
            })
            .where(
              and(
                eq(agentConfirmations.id, confirmationId),
                eq(agentConfirmations.tenantId, this.tenantId),
              ),
            )
            .returning();
          if (!updated) {
            throw new KernelError("KERNEL_REJECTED", "确认卡批准失败", {
              reason: "STORAGE_FAILURE",
            });
          }
        } catch (error) {
          if (isUniqueViolation(error)) {
            throw new KernelError("KERNEL_REJECTED", "该幂等键已被其他确认卡使用", {
              reason: "IDEMPOTENCY_KEY_CONFLICT",
            });
          }
          throw error;
        }
        await appendAudit(
          tx,
          ctx,
          {
            action: "AGENT_CONFIRMATION_APPROVED",
            entityType: "agent_confirmation",
            entityId: confirmationId,
            before: { status: card.status },
            after: {
              status: "APPROVED",
              action: card.action,
              requiredCapability: card.requiredCapability,
              targetId: card.targetId,
            },
          },
          this.tenantId,
        );
        return { kind: "execute", card: updated, handler };
      },
    );

    if (prepared.kind === "replay") {
      const toolCall = await this.requireToolCall(prepared.card.toolCallId);
      return AgentApprovalResult.parse({
        confirmation: mapAgentConfirmation(prepared.card),
        toolCall: mapAgentToolCall(toolCall),
        result: toolCall.outputSummary ?? null,
      });
    }

    const startedAt = Date.now();
    try {
      const result = await prepared.handler(prepared.card, ctx);
      const toolCall = await this.finishToolCall(
        prepared.card.toolCallId,
        "SUCCEEDED",
        toJsonValue(result),
        null,
        Date.now() - startedAt,
        ctx,
      );
      await this.appendSessionSystemMessage(
        this.db,
        prepared.card.sessionId,
        `approve:${prepared.card.id}:ok`,
        `确认卡「${prepared.card.action}」已批准并执行成功。`,
      );
      return AgentApprovalResult.parse({
        confirmation: mapAgentConfirmation(prepared.card),
        toolCall: mapAgentToolCall(toolCall),
        result: toJsonValue(result),
      });
    } catch (error) {
      const errorCode = errorCodeOf(error);
      await this.finishToolCall(
        prepared.card.toolCallId,
        "FAILED",
        null,
        errorCode,
        Date.now() - startedAt,
        ctx,
      );
      await this.appendSessionSystemMessage(
        this.db,
        prepared.card.sessionId,
        `approve:${prepared.card.id}:failed`,
        `确认卡「${prepared.card.action}」已批准，但执行失败（${errorCode}）；请修正后重新发起。`,
      );
      throw error;
    }
  }

  async reject(
    confirmationId: string,
    raw: unknown,
    ctx: KernelContext,
  ): Promise<AgentConfirmationView> {
    RejectAgentConfirmationInput.parse(raw);
    await this.expireIfDue(confirmationId, ctx);
    return this.db.transaction(async (tx) => {
      const [card] = await tx
        .select()
        .from(agentConfirmations)
        .where(
          and(
            eq(agentConfirmations.id, confirmationId),
            eq(agentConfirmations.tenantId, this.tenantId),
          ),
        )
        .for("update")
        .limit(1);
      if (!card) {
        throw new KernelError("RESOURCE_NOT_FOUND", "确认卡不存在", {
          resourceType: "agent_confirmation",
          resourceId: confirmationId,
        });
      }
      if (card.status !== "PENDING") {
        throw new KernelError("KERNEL_REJECTED", this.statusMessage(card.status), {
          reason: card.status === "EXPIRED" ? "CONFIRM_EXPIRED" : "CONFIRM_ALREADY_DECIDED",
        });
      }
      if (card.assigneeId !== ctx.actor.id) {
        throw new KernelError("PERMISSION_DENIED", "只有当前待办人可以拒绝这张卡");
      }
      const [updated] = await tx
        .update(agentConfirmations)
        .set({
          status: "REJECTED",
          decidedBy: ctx.actor.id,
          decidedAt: new Date(),
          updatedAt: new Date(),
        })
        .where(eq(agentConfirmations.id, confirmationId))
        .returning();
      if (!updated) {
        throw new KernelError("KERNEL_REJECTED", "确认卡拒绝失败", { reason: "STORAGE_FAILURE" });
      }
      await tx
        .update(agentToolCalls)
        .set({ status: "REJECTED", updatedAt: new Date() })
        .where(eq(agentToolCalls.id, card.toolCallId));
      await appendAudit(
        tx,
        ctx,
        {
          action: "AGENT_CONFIRMATION_REJECTED",
          entityType: "agent_confirmation",
          entityId: confirmationId,
          before: { status: card.status },
          after: { status: "REJECTED", action: card.action },
        },
        this.tenantId,
      );
      await this.appendSessionSystemMessage(
        tx,
        card.sessionId,
        `reject:${card.id}`,
        `确认卡「${card.action}」已被拒绝，未执行。`,
      );
      return mapAgentConfirmation(updated);
    });
  }

  /**
   * 撤回确认卡（09-agents §6.3：`PENDING` → `CANCELLED`）。
   *
   * 只有发起人或会话所有者能撤回，且必须在执行前；撤回后对应工具调用标记失败，
   * 避免「卡没了但工具调用还挂在待确认」的半截状态。撤回不执行任何业务动作。
   */
  async cancel(
    confirmationId: string,
    raw: unknown,
    ctx: KernelContext,
  ): Promise<AgentConfirmationView> {
    const input = CancelAgentConfirmationInput.parse(raw ?? {});
    await this.expireIfDue(confirmationId, ctx);
    return this.db.transaction(async (tx) => {
      const [card] = await tx
        .select()
        .from(agentConfirmations)
        .where(
          and(
            eq(agentConfirmations.id, confirmationId),
            eq(agentConfirmations.tenantId, this.tenantId),
          ),
        )
        .for("update")
        .limit(1);
      if (!card) {
        throw new KernelError("RESOURCE_NOT_FOUND", "确认卡不存在", {
          resourceType: "agent_confirmation",
          resourceId: confirmationId,
        });
      }
      if (card.status !== "PENDING") {
        throw new KernelError("KERNEL_REJECTED", this.statusMessage(card.status), {
          reason: card.status === "EXPIRED" ? "CONFIRM_EXPIRED" : "CONFIRM_ALREADY_DECIDED",
        });
      }
      const [session] = await tx
        .select({ createdBy: agentSessions.createdBy })
        .from(agentSessions)
        .where(eq(agentSessions.id, card.sessionId))
        .limit(1);
      if (ctx.actor.id !== card.requestedBy && ctx.actor.id !== session?.createdBy) {
        throw new KernelError("PERMISSION_DENIED", "只有发起人或会话所有者可以撤回这张卡");
      }
      const [updated] = await tx
        .update(agentConfirmations)
        .set({
          status: "CANCELLED",
          decidedBy: ctx.actor.id,
          decidedAt: new Date(),
          updatedAt: new Date(),
        })
        .where(eq(agentConfirmations.id, confirmationId))
        .returning();
      if (!updated) {
        throw new KernelError("KERNEL_REJECTED", "确认卡撤回失败", { reason: "STORAGE_FAILURE" });
      }
      await tx
        .update(agentToolCalls)
        // 工具调用没有单独的「撤回」终态；按人工终止处理为 REJECTED，
        // 卡片本身保留 CANCELLED，审计里能区分撤回与拒绝。
        .set({ status: "REJECTED", errorCode: "CONFIRM_REJECTED", updatedAt: new Date() })
        .where(eq(agentToolCalls.id, card.toolCallId));
      await appendAudit(
        tx,
        ctx,
        {
          action: "AGENT_CONFIRMATION_CANCELLED",
          entityType: "agent_confirmation",
          entityId: confirmationId,
          before: { status: card.status },
          after: { status: "CANCELLED", action: card.action, reason: input.reason ?? null },
        },
        this.tenantId,
      );
      await this.appendSessionSystemMessage(
        tx,
        card.sessionId,
        `cancel:${card.id}`,
        `确认卡「${card.action}」已被撤回，未执行。`,
      );
      return mapAgentConfirmation(updated);
    });
  }

  async transfer(
    confirmationId: string,
    raw: unknown,
    ctx: KernelContext,
  ): Promise<AgentConfirmationView> {
    const input = TransferAgentConfirmationInput.parse(raw);
    return this.db.transaction(async (tx) => {
      const [card] = await tx
        .select()
        .from(agentConfirmations)
        .where(
          and(
            eq(agentConfirmations.id, confirmationId),
            eq(agentConfirmations.tenantId, this.tenantId),
          ),
        )
        .for("update")
        .limit(1);
      if (!card) {
        throw new KernelError("RESOURCE_NOT_FOUND", "确认卡不存在", {
          resourceType: "agent_confirmation",
          resourceId: confirmationId,
        });
      }
      if (card.status !== "PENDING") {
        throw new KernelError("KERNEL_REJECTED", this.statusMessage(card.status), {
          reason: card.status === "EXPIRED" ? "CONFIRM_EXPIRED" : "CONFIRM_ALREADY_DECIDED",
        });
      }
      const [session] = await tx
        .select({ createdBy: agentSessions.createdBy })
        .from(agentSessions)
        .where(eq(agentSessions.id, card.sessionId))
        .limit(1);
      if (ctx.actor.id !== card.assigneeId && ctx.actor.id !== session?.createdBy) {
        throw new KernelError("PERMISSION_DENIED", "只有当前待办人或会话所有者可以转交");
      }
      const [target] = await tx
        .select({ id: memberships.id })
        .from(memberships)
        .where(
          and(
            eq(memberships.tenantId, this.tenantId),
            eq(memberships.subject, input.assigneeId),
            eq(memberships.status, "ACTIVE"),
          ),
        )
        .limit(1);
      if (!target) {
        throw new KernelError("KERNEL_REJECTED", "只能转交给在职成员", {
          reason: "MEMBER_NOT_FOUND",
        });
      }
      const [updated] = await tx
        .update(agentConfirmations)
        .set({ assigneeId: input.assigneeId, updatedAt: new Date() })
        .where(eq(agentConfirmations.id, confirmationId))
        .returning();
      if (!updated) {
        throw new KernelError("KERNEL_REJECTED", "确认卡转交失败", { reason: "STORAGE_FAILURE" });
      }
      await appendAudit(
        tx,
        ctx,
        {
          action: "AGENT_CONFIRMATION_TRANSFERRED",
          entityType: "agent_confirmation",
          entityId: confirmationId,
          before: { assigneeId: card.assigneeId },
          after: { assigneeId: input.assigneeId },
        },
        this.tenantId,
      );
      await this.appendSessionSystemMessage(
        tx,
        card.sessionId,
        `transfer:${card.id}:${updated.updatedAt?.getTime() ?? Date.now()}`,
        `确认卡「${card.action}」已转交，等待对方处理。`,
      );
      return mapAgentConfirmation(updated);
    });
  }

  /** 维护任务：把到期未处理的卡置 EXPIRED，并失败对应工具调用。 */
  async expireDue(): Promise<number> {
    const rows = await this.db
      .select({ id: agentConfirmations.id })
      .from(agentConfirmations)
      .where(
        and(
          eq(agentConfirmations.tenantId, this.tenantId),
          eq(agentConfirmations.status, "PENDING"),
          lt(agentConfirmations.expiresAt, new Date()),
        ),
      )
      .limit(SWEEP_LIMIT);
    for (const row of rows) {
      await this.expireOne(row.id, SYSTEM_CTX);
    }
    return rows.length;
  }

  private async expireIfDue(confirmationId: string, ctx: KernelContext): Promise<void> {
    const [card] = await this.db
      .select({
        status: agentConfirmations.status,
        expiresAt: agentConfirmations.expiresAt,
      })
      .from(agentConfirmations)
      .where(
        and(
          eq(agentConfirmations.id, confirmationId),
          eq(agentConfirmations.tenantId, this.tenantId),
        ),
      )
      .limit(1);
    if (card?.status === "PENDING" && card.expiresAt <= new Date()) {
      await this.expireOne(confirmationId, ctx);
      throw new KernelError("KERNEL_REJECTED", "确认卡已过期，请重新发起", {
        reason: "CONFIRM_EXPIRED",
      });
    }
  }

  private async expireOne(confirmationId: string, ctx: KernelContext): Promise<void> {
    await this.db.transaction(async (tx) => {
      const [card] = await tx
        .update(agentConfirmations)
        .set({ status: "EXPIRED", updatedAt: new Date() })
        .where(
          and(
            eq(agentConfirmations.id, confirmationId),
            eq(agentConfirmations.tenantId, this.tenantId),
            eq(agentConfirmations.status, "PENDING"),
          ),
        )
        .returning();
      if (!card) return;
      await tx
        .update(agentToolCalls)
        .set({ status: "FAILED", errorCode: "CONFIRM_EXPIRED", updatedAt: new Date() })
        .where(eq(agentToolCalls.id, card.toolCallId));
      await appendAudit(
        tx,
        ctx,
        {
          action: "AGENT_CONFIRMATION_EXPIRED",
          entityType: "agent_confirmation",
          entityId: confirmationId,
          before: { status: "PENDING" },
          after: { status: "EXPIRED", action: card.action },
        },
        this.tenantId,
      );
      await this.appendSessionSystemMessage(
        tx,
        card.sessionId,
        `expire:${card.id}`,
        `确认卡「${card.action}」超过有效期未处理，已过期；请重新发起。`,
      );
    });
  }

  private assertApproverCapability(card: AgentConfirmationRow, ctx: KernelContext): void {
    if (ctx.actor.type !== "HUMAN" || !ctx.actor.role) {
      throw new KernelError("PERMISSION_DENIED", "确认卡必须由具备对应能力的人批准");
    }
    const capability = Capability.safeParse(card.requiredCapability);
    if (!capability.success) {
      throw new KernelError("KERNEL_REJECTED", "确认卡声明的能力不在能力表中", {
        reason: "CAPABILITY_UNKNOWN",
      });
    }
    if (!hasCapability(ctx.actor.role, capability.data)) {
      throw new KernelError(
        "PERMISSION_DENIED",
        `当前角色没有 ${card.requiredCapability} 能力，只能转交`,
      );
    }
  }

  private async requireToolCall(toolCallId: string): Promise<AgentToolCallRow> {
    const [row] = await this.db
      .select()
      .from(agentToolCalls)
      .where(and(eq(agentToolCalls.id, toolCallId), eq(agentToolCalls.tenantId, this.tenantId)))
      .limit(1);
    if (!row) {
      throw new KernelError("RESOURCE_NOT_FOUND", "工具调用不存在", {
        resourceType: "agent_tool_call",
        resourceId: toolCallId,
      });
    }
    return row;
  }

  private async finishToolCall(
    toolCallId: string,
    status: "SUCCEEDED" | "FAILED",
    outputSummary: JsonValue | null,
    errorCode: AgentErrorCode | null,
    durationMs: number,
    ctx: KernelContext,
  ): Promise<AgentToolCallRow> {
    const [row] = await this.db
      .update(agentToolCalls)
      .set({
        status,
        outputSummary,
        errorCode,
        durationMs,
        updatedAt: new Date(),
      })
      .where(and(eq(agentToolCalls.id, toolCallId), eq(agentToolCalls.tenantId, this.tenantId)))
      .returning();
    if (!row) {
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
        entityId: toolCallId,
        after: {
          toolKey: row.toolKey,
          writeLevel: row.writeLevel,
          status,
          errorCode,
          durationMs,
        },
      },
      this.tenantId,
    );
    return row;
  }

  /**
   * 确认结果写回原会话（09-agents §3.4 规则 4、8）。
   *
   * 卡片决策不复制业务逻辑，只在会话里留一条系统消息，让桌面的小织和移动端
   * 都能看到「谁批了/拒了/转交给了谁」。`key` 按事件生成，重复写会被唯一索引吞掉，
   * 不会因为客户端重放而出现两条相同状态。
   */
  private async appendSessionSystemMessage(
    executor: Db | Tx,
    sessionId: string,
    key: string,
    content: string,
  ): Promise<void> {
    const [message] = await executor
      .insert(agentMessages)
      .values({
        tenantId: this.tenantId,
        sessionId,
        clientRequestId: `confirmation:${key}`.slice(0, 128),
        role: "system",
        content: content.slice(0, 4000),
        attachmentIds: [],
        status: "SENT",
      })
      .onConflictDoNothing({
        target: [agentMessages.tenantId, agentMessages.sessionId, agentMessages.clientRequestId],
      })
      .returning({ id: agentMessages.id });
    if (!message) return;
    await executor
      .update(agentSessions)
      .set({
        messageCount: sql`${agentSessions.messageCount} + 1`,
        lastActivityAt: new Date(),
        updatedAt: new Date(),
      })
      .where(and(eq(agentSessions.id, sessionId), eq(agentSessions.tenantId, this.tenantId)));
  }

  private async findByToolCall(toolCallId: string): Promise<AgentConfirmationRow> {
    const [row] = await this.db
      .select()
      .from(agentConfirmations)
      .where(
        and(
          eq(agentConfirmations.tenantId, this.tenantId),
          eq(agentConfirmations.toolCallId, toolCallId),
        ),
      )
      .limit(1);
    if (!row) {
      throw new KernelError("RESOURCE_NOT_FOUND", "确认卡不存在", {
        resourceType: "agent_confirmation",
        resourceId: toolCallId,
      });
    }
    return row;
  }

  private statusMessage(status: AgentConfirmationRow["status"]): string {
    switch (status) {
      case "EXPIRED":
        return "确认卡已过期，请重新发起";
      case "REJECTED":
        return "确认卡已被拒绝";
      case "APPROVED":
        return "确认卡已批准";
      case "CANCELLED":
        return "确认卡已撤回";
      case "PENDING":
        return "确认卡仍待处理";
      default:
        return "确认卡状态未知";
    }
  }
}
