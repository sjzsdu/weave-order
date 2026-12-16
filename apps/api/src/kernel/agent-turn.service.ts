import { TOOL_INDEX } from "@weave-order/schema";
import type { AgentSessionContext, LlmCallReceipt, ToolDescriptor } from "@weave-order/schema";
import type { KernelContext } from "./audit";
import type { AgentSessionService } from "./agent-sessions.service";
import type { AgentToolService } from "./agent-tools.service";
import { KernelError } from "./errors";
import { humanizeAgentTurnError, isTransientLlmError } from "../platform/llm";
import type {
  AgentTurnObservation,
  AgentTurnPlanningInput,
  AgentTurnToolSpec,
  LlmProvider,
} from "../platform/llm";

const MAX_STEPS = 4;
const MAX_MOUNTED_TOOLS = 20;
const META_TOOL_KEYS = ["agent.searchTools", "agent.describeTool", "agent.explainError"];

/**
 * 模型服务不可用（网关报错、超时、未配置等）时写回会话的失败文案。
 *
 * 旧实现把 `humanizeLlmError` 的「模型服务暂时不可用」直接写成助手消息正文，
 * 既没说影响范围也没给下一步，看起来像一条正常回复（WAN-401）。
 * 这里把「现状 + 影响范围 + 怎么恢复」一次说清；消息仍以 FAILED 落库，
 * 读侧据此渲染失败卡与「重试」，不会混进普通对话气泡。
 */
/**
 * 把回合异常收成用户可见的失败原因（纯函数，便于无数据库单测）。
 *
 * 旧实现把所有非额度错误压成同一句「连不上模型服务」，超时、鉴权、模型不存在
 * 看起来一模一样，用户和运维都无从下手。这里保留分类后的原因；
 * 消息仍以 FAILED 落库，读侧据此渲染失败卡与「重试」。
 */
export function agentTurnFailureNotice(error: unknown): {
  notice: string;
  quotaDenied: boolean;
} {
  const reason = humanizeAgentTurnError(error);
  const quotaDenied = /预算|额度|quota|credit/i.test(reason);
  return {
    notice: quotaDenied
      ? `这次没能完成：${reason}。你的原话已保留，补充额度后可以重试。`
      : `这次没能完成：${reason}。你的原话已保留，可以点下方「重试」重新发送。`,
    quotaDenied,
  };
}

/**
 * 单步规划失败时最多再试一次：超时/限流/5xx 往往换个渠道就过了，
 * 但鉴权、参数、解析错误重试没有意义，直接交给失败文案。
 */
async function planWithRetry(
  llm: LlmProvider,
  input: AgentTurnPlanningInput,
): Promise<Awaited<ReturnType<LlmProvider["planAgentTurn"]>>> {
  for (let attempt = 0; ; attempt += 1) {
    try {
      return await llm.planAgentTurn(input);
    } catch (error) {
      if (attempt >= 1 || !isTransientLlmError(error)) throw error;
      await new Promise((resolve) => setTimeout(resolve, 500));
    }
  }
}

/** 领域组的关键词：只影响本轮挂载，不改变授权。 */
const GROUP_KEYWORDS: { group: string; pattern: RegExp }[] = [
  { group: "customer", pattern: /客户|联系人|建档|合并|联系人|contact|customer/i },
  { group: "sample", pattern: /样品|面料|找样|色卡|克重|门幅|成分|sample|fabric/i },
  { group: "quote", pattern: /报价|价格|单价|寄样|quot|price/i },
  { group: "item", pattern: /事项|任务|待办|工作台|item|task/i },
  { group: "order", pattern: /订单|发货|箱单|扫码|物流|order|shipment/i },
  { group: "receivable", pattern: /应收|回款|对账|收款|receivable|payment/i },
  { group: "print", pattern: /打印|模板|标签|print/i },
  { group: "resource", pattern: /导入|识别|回复|草稿|字段|import|reply|resource/i },
  { group: "settings", pattern: /设置|成员|权限|字典|额度|审计|setting|member|audit/i },
];

/** 会话上下文默认挂载的领域组：按绑定单据给出最相关的一组。 */
const CONTEXT_GROUPS: { key: keyof AgentSessionContext; groups: string[] }[] = [
  { key: "customerId", groups: ["customer", "quote", "receivable"] },
  { key: "sampleId", groups: ["sample", "quote"] },
  { key: "quoteId", groups: ["quote", "sample", "customer"] },
  { key: "orderId", groups: ["order", "receivable"] },
  { key: "itemId", groups: ["item"] },
];

const DEFAULT_GROUPS = ["customer", "sample", "quote", "item"];

/** 与用量页同口径：每千 tokens 计 1 积分。 */
function creditsOf(usage: LlmCallReceipt | null): number {
  if (!usage) return 0;
  return Math.round((usage.promptTokens + usage.completionTokens) / 1000);
}

export interface AgentTurnInput {
  sessionId: string;
  /** 触发本轮的 user 消息 ID；工具调用与助手消息都以它做幂等锚点。 */
  messageId: string;
  text: string;
  /** 本轮用户消息携带的图片（已签发 URL）。 */
  attachments?: { url: string; mimeType: string }[];
  ctx: KernelContext;
  llm: LlmProvider;
}

export interface AgentTurnResult {
  status: "REPLIED" | "NEEDS_CONFIRMATION" | "FAILED" | "SKIPPED";
  assistantText: string | null;
  toolCalls: number;
  errorCode: string | null;
}

function toSpec(descriptor: ToolDescriptor): AgentTurnToolSpec {
  return {
    toolKey: descriptor.toolKey,
    label: descriptor.label,
    description: descriptor.description,
    writeLevel: descriptor.writeLevel,
    requiredCapability: descriptor.requiredCapability,
    inputSchema: descriptor.inputSchema,
    outputSchema: descriptor.outputSchema,
  };
}

/**
 * 会话回合编排（C-004 §工具注册 / 09-agents §2）。
 *
 * 职责只有三件事：
 * 1. 把当前成员有权使用的工具按上下文裁剪成 10–20 个挂载给模型；
 * 2. 让模型在「调用一个工具」与「直接回复」之间做选择；
 * 3. 通过 `AgentToolService.invoke` 执行，并把结果回灌下一轮。
 *
 * 授权、数据范围、确认卡与审计全部在工具运行时内完成，本服务不绕过它。
 */
export class AgentTurnService {
  constructor(
    private readonly sessions: AgentSessionService,
    private readonly tools: AgentToolService,
  ) {}

  async run(input: AgentTurnInput): Promise<AgentTurnResult> {
    const turnKey = `turn:${input.messageId}`;
    try {
      const session = await this.sessions.requireOwnedSession(input.sessionId, input.ctx);
      if (session.status === "ARCHIVED") {
        throw new KernelError("KERNEL_REJECTED", "会话已归档，只读", {
          reason: "SESSION_ARCHIVED",
        });
      }
      if (await this.sessions.hasTurnOutcome(input.sessionId, turnKey)) {
        return { status: "SKIPPED", assistantText: null, toolCalls: 0, errorCode: null };
      }

      const history = (await this.sessions.history(input.sessionId, input.ctx)).filter(
        (item, index, list) =>
          !(index === list.length - 1 && item.role === "user" && item.content === input.text),
      );
      const mounted = this.mountTools(input.ctx, session.context, input.text);
      const observations: AgentTurnObservation[] = [];
      let searched = false;
      let toolCalls = 0;
      let credits = 0;
      const flushCredits = async () => {
        if (credits <= 0) return;
        await this.sessions.addCredits(input.sessionId, credits);
        credits = 0;
      };

      for (let step = 0; step < MAX_STEPS; step += 1) {
        const plan = await planWithRetry(input.llm, {
          message: input.text,
          context: (session.context ?? null) as Record<string, unknown> | null,
          history,
          tools: mounted.map(toSpec),
          observations,
          ...(input.attachments && input.attachments.length > 0
            ? { attachments: input.attachments }
            : {}),
        } satisfies AgentTurnPlanningInput);
        credits += creditsOf(input.llm.lastUsage);

        if (plan.kind === "reply") {
          await flushCredits();
          await this.sessions.appendAssistantMessage(
            input.sessionId,
            plan.text,
            turnKey,
            input.ctx,
          );
          return {
            status: "REPLIED",
            assistantText: plan.text,
            toolCalls,
            errorCode: null,
          };
        }

        const descriptor = mounted.find((tool) => tool.toolKey === plan.toolKey);
        if (!descriptor) {
          // 跨组动作按 09-agents §2.7：先检索再临时挂载；未检索时把原因回灌给模型。
          if (searched && TOOL_INDEX.has(plan.toolKey)) {
            const dynamic = this.visibleTool(input.ctx, plan.toolKey);
            if (dynamic) {
              mounted.push(dynamic);
            }
          } else {
            observations.push({
              toolKey: plan.toolKey,
              status: "REJECTED",
              errorCode: "INVALID_INPUT",
              outputSummary: { reason: "工具未挂载，请先调用 agent.searchTools 检索后再用" },
            });
            continue;
          }
        }

        const call = await this.tools.invoke(input.ctx, {
          sessionId: input.sessionId,
          messageId: input.messageId,
          toolKey: plan.toolKey,
          input: plan.input,
          idempotencyKey: `${turnKey}:${step}:${plan.toolKey}`,
          ...(plan.confirmation
            ? {
                confirmation: {
                  targetType: plan.confirmation.targetType,
                  targetId: plan.confirmation.targetId ?? null,
                  payload: plan.confirmation.payload ?? plan.input,
                },
              }
            : {}),
        });
        toolCalls += 1;
        if (plan.toolKey === "agent.searchTools" || plan.toolKey === "agent.describeTool") {
          searched = true;
        }

        observations.push({
          toolKey: call.toolCall.toolKey,
          status: call.toolCall.status,
          errorCode: call.toolCall.errorCode,
          outputSummary: call.result,
        });

        if (call.confirmation) {
          const text = `已生成确认卡：${call.confirmation.action}。需要具备 ${call.confirmation.requiredCapability} 的待办人确认后才会执行。`;
          await flushCredits();
          await this.sessions.appendAssistantMessage(input.sessionId, text, turnKey, input.ctx);
          return {
            status: "NEEDS_CONFIRMATION",
            assistantText: text,
            toolCalls,
            errorCode: null,
          };
        }
      }

      const exhausted =
        "这轮尝试了多步仍未得到结论，工具轨迹已保留。你可以补充更具体的信息，或把请求拆成更小的步骤。";
      await flushCredits();
      await this.sessions.appendAssistantMessage(
        input.sessionId,
        exhausted,
        turnKey,
        input.ctx,
        "FAILED",
      );
      return {
        status: "FAILED",
        assistantText: exhausted,
        toolCalls,
        errorCode: "INTERNAL",
      };
    } catch (error) {
      const { notice, quotaDenied } = agentTurnFailureNotice(error);
      if (quotaDenied) {
        await this.sessions
          .auditForbidden(input.sessionId, input.ctx, "QUOTA_EXCEEDED")
          .catch(() => {
            // 会话不可写时审计也可能失败；不遮住原始原因。
          });
      }
      await this.sessions
        .appendAssistantMessage(input.sessionId, notice, turnKey, input.ctx, "FAILED")
        .catch(() => {
          // 会话本身不可写时不再二次抛错；HTTP 层已经返回 202。
        });
      return {
        status: "FAILED",
        assistantText: notice,
        toolCalls: 0,
        errorCode: quotaDenied ? "QUOTA_EXCEEDED" : "INTERNAL",
      };
    }
  }

  /** 当前成员可见工具里按上下文裁剪出本轮挂载清单（元工具恒在）。 */
  private mountTools(
    ctx: KernelContext,
    context: AgentSessionContext | null,
    text: string,
  ): ToolDescriptor[] {
    const visible = this.tools.catalog(ctx);
    const byGroup = new Map<string, ToolDescriptor[]>();
    for (const descriptor of visible) {
      const list = byGroup.get(descriptor.group) ?? [];
      list.push(descriptor);
      byGroup.set(descriptor.group, list);
    }

    const groups: string[] = [];
    const addGroups = (items: string[]) => {
      for (const group of items) {
        if (!groups.includes(group) && byGroup.has(group)) groups.push(group);
      }
    };
    for (const entry of CONTEXT_GROUPS) {
      if (context?.[entry.key]) addGroups(entry.groups);
    }
    for (const entry of GROUP_KEYWORDS) {
      if (entry.pattern.test(text)) addGroups([entry.group]);
    }
    if (groups.length === 0) addGroups(DEFAULT_GROUPS);
    // 核心销售链路始终有客户与事项的读工具，避免跨组追问时完全无工具可用。
    addGroups(DEFAULT_GROUPS);

    const picked: ToolDescriptor[] = [];
    const seen = new Set<string>();
    const push = (descriptor: ToolDescriptor | undefined) => {
      if (!descriptor || seen.has(descriptor.toolKey)) return;
      seen.add(descriptor.toolKey);
      picked.push(descriptor);
    };
    for (const key of META_TOOL_KEYS) push(visible.find((tool) => tool.toolKey === key));
    for (const group of groups) {
      for (const tool of byGroup.get(group) ?? []) {
        if (picked.length >= MAX_MOUNTED_TOOLS) break;
        push(tool);
      }
      if (picked.length >= MAX_MOUNTED_TOOLS) break;
    }
    return picked.slice(0, MAX_MOUNTED_TOOLS);
  }

  private visibleTool(ctx: KernelContext, toolKey: string): ToolDescriptor | null {
    return this.tools.catalog(ctx).find((tool) => tool.toolKey === toolKey) ?? null;
  }
}
