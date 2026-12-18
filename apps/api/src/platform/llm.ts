import { createHash, randomUUID } from "node:crypto";
import {
  AgentTurnPlan,
  FollowupSuggestion,
  MiningLead,
  QuoteIntentExtraction,
  ReplyClassification,
} from "@weave-order/schema";
import type {
  AgentToolWriteLevel,
  AgentTurnPlan as AgentTurnPlanType,
  FollowupChannel,
  JsonValue,
  LlmBudgetStatus,
  LlmCallReceipt,
  LlmTask,
  MiningLead as MiningLeadType,
  MiningSearchPage as MiningSearchPageType,
  QuoteIntentSlots,
  ResolvedLlmSettings,
  SampleShipment,
  TrackingSnapshot,
} from "@weave-order/schema";
import { DEV_LLM_API_KEY, isPlaceholderLlmKey } from "./env";
import { redactSensitiveText } from "./privacy";
import { isProductionLike } from "./runtime-mode";

/** 调用前的预算预留（原子检查 + 占额）；`allowed=false` 时不得发出外网请求。 */
export interface LlmReservationInput {
  requestId: string;
  task: LlmTask;
  model: string;
  provider: string;
  promptHash: string;
  reservedTokens: number;
  dailyBudget: number | null;
  monthlyBudget: number | null;
  at: string;
}

export interface LlmReservationResult {
  allowed: boolean;
  status: LlmBudgetStatus;
}

export interface LlmSettlementInput {
  requestId: string;
  model: string;
  promptTokens: number;
  completionTokens: number;
  cachedTokens: number;
  at: string;
}

export interface LlmFailureInput {
  requestId: string;
  promptTokens?: number;
  completionTokens?: number;
  cachedTokens?: number;
  at: string;
}

/**
 * 用量写入端口：由 kernel.usage 实现，platform 不直接碰数据库。
 *
 * 「预留—结算」拆成三步，是因为预算判断与扣减必须原子：
 * 先 `reserve` 占额（并发下由实现方加锁），成功后 `settle` 按实际用量结算，
 * 超时 / 非 2xx / 空回复走 `fail` 留痕，不让上游费用在库里归零。
 */
export interface LlmUsageSink {
  reserve(input: LlmReservationInput): Promise<LlmReservationResult>;
  settle(input: LlmSettlementInput): Promise<void>;
  fail(input: LlmFailureInput): Promise<void>;
  budgetStatus(dailyBudget: number | null, monthlyBudget: number | null): Promise<LlmBudgetStatus>;
}

/** 一轮会话中挂载给模型的工具摘要（不含实现，只含决策需要的契约信息）。 */
export interface AgentTurnToolSpec {
  toolKey: string;
  label: string;
  description: string;
  writeLevel: AgentToolWriteLevel;
  requiredCapability: string | null;
  /** 入参 JSON Schema：随工具一起挂给模型，避免它猜字段名与类型。 */
  inputSchema: JsonValue;
  /** 出参 JSON Schema：让模型知道拿到结果后可以读哪些字段。 */
  outputSchema: JsonValue;
}

/** 已执行工具的回灌结果；模型据此决定下一步或收尾回复。 */
export interface AgentTurnObservation {
  toolKey: string;
  status: string;
  errorCode: string | null;
  outputSummary: JsonValue | null;
}

export interface AgentTurnPlanningInput {
  /** 本轮用户输入。 */
  message: string;
  /** 会话绑定的上下文（只提供默认参数，不放大数据范围）。 */
  context: Record<string, unknown> | null;
  /** 最近若干条消息，用于理解指代。 */
  history: { role: "user" | "assistant"; content: string }[];
  /** 本轮挂载的工具（权限与数据范围已由服务端裁剪）。 */
  tools: AgentTurnToolSpec[];
  /** 本轮已执行工具的结果。 */
  observations: AgentTurnObservation[];
  /** 本轮用户消息携带的图片（已签发 URL），供多模态模型直接看图。 */
  attachments?: { url: string; mimeType: string }[];
}

export interface LlmProvider {
  readonly name: string;
  /**
   * 会话回合规划：模型只能从挂载工具中选择一个调用，或直接回复文本。
   * 模型不可用时必须显式失败，不能返回空成功。
   */
  planAgentTurn(input: AgentTurnPlanningInput): Promise<AgentTurnPlanType>;
  suggestFollowup(input: {
    customerId: string;
    shipment: SampleShipment;
    tracking: TrackingSnapshot;
  }): Promise<FollowupSuggestion>;
  classifyReply(input: { text: string }): Promise<ReplyClassification>;
  /** 报价 agent 的槽位抽取。 */
  extractQuoteIntent(input: { text: string }): Promise<QuoteIntentExtraction>;
  /**
   * 截图识别：用多模态模型抽取对话文本（一次调用完成 OCR + 理解）。
   * 只返回抽取出的文本，意图判断仍走 classifyReply，避免把两个任务混在一个 prompt。
   */
  extractReplyFromImage(input: { imageUrl: string }): Promise<{ text: string }>;
  /**
   * 商机挖掘（s-020）：从公开页面摘要里抽出候选线索（公司名 / 来源 / 推荐理由）。
   * 没有本地规则可替代——本地实现显式失败，不假装「本轮没挖到」。
   */
  extractOpportunityLeads(input: {
    keyword: string;
    pages: MiningSearchPageType[];
  }): Promise<MiningLeadType[]>;
  /** 最近一次真实模型调用的用量回执；本地规则实现为 null。 */
  readonly lastUsage: LlmCallReceipt | null;
  /**
   * 最近一次「主 provider 失败、已回退本地规则」的记录。
   * 只有 `FallbackLlmProvider` 会设置它；本地规则实现恒为 undefined。
   */
  readonly lastFallback?: LlmFallbackNotice | null;
}

/** 一次降级的事实：哪个任务失败了、给人看的原因（绝不含网关原文 / request id）。 */
export interface LlmFallbackNotice {
  task: LlmTask;
  reason: string;
}

/**
 * 把上游模型错误收成人话。
 *
 * 网关的 4xx 响应体里带 request id 与内部模型名，直接透给前端既是噪音也是信息泄漏；
 * 这里只保留「哪个环节出了问题」，具体排查靠服务端日志与用量表。
 */
export function humanizeLlmError(error: unknown): string {
  const raw = error instanceof Error ? error.message : typeof error === "string" ? error : "";
  const http = /企业模型网关调用失败：HTTP (\d{3})/.exec(raw);
  if (http) {
    const status = Number(http[1]);
    if (status === 401 || status === 403) {
      return "模型服务鉴权未通过，本次已切换本地规则；如需恢复请联系管理员";
    }
    if (status === 429) return "模型服务当前繁忙，稍后会自动重试";
    if (status >= 500) return "模型服务当前无法响应，本次请求未完成，请稍后重试";
    return "这次请求没能被正确处理，原话还在，可以重试";
  }
  if (/abort|timed?\s*out|timeout|fetch failed|ECONN|EAI_AGAIN|ENOTFOUND/i.test(raw)) {
    return "模型服务响应超时或网络不可达";
  }
  if (
    raw.includes("不在租户白名单") ||
    raw.includes("未配置") ||
    raw.includes("预算已用尽") ||
    raw.includes("缺少 LLM") ||
    raw.includes("不受支持")
  ) {
    // 这些错误本身就是写给人看的配置提示，不含密钥与请求 id。
    return raw.slice(0, 200);
  }
  // Zod / 上游 SDK 的 JSON 报错：原样透出只会是噪音，统一收成一句实话。
  if (/^\s*[[{]/.test(raw) || raw.includes('"path"')) {
    return "这次请求没能被正确处理，原话还在，可以重试";
  }
  return "这次请求没能被正确处理，原话还在，可以重试";
}

/**
 * 会话回合没有本地规则可回退，失败原因必须说清是哪一环：
 * 鉴权、过载、模型不存在还是超时，用户和运维才知道下一步该做什么。
 */
export function humanizeAgentTurnError(error: unknown): string {
  const raw = error instanceof Error ? error.message : typeof error === "string" ? error : "";
  const http = /企业模型网关调用失败：HTTP (\d{3})/.exec(raw);
  if (http) {
    const status = Number(http[1]);
    if (status === 401 || status === 403) {
      return "模型渠道鉴权未通过，需要管理员更新模型渠道的 Key";
    }
    if (status === 429) return "模型服务当前繁忙";
    if (status >= 500) return "模型服务当前无法响应";
    if (status === 404) return "模型或接口地址不可用，需要管理员检查模型配置";
    return "模型服务未能处理本次请求";
  }
  if (
    /abort|timed?\s*out|timeout|fetch failed|ECONN|EAI_AGAIN|ENOTFOUND|socket hang up/i.test(raw)
  ) {
    return "模型服务响应超时或网络不可达";
  }
  if (
    raw.includes("不在租户白名单") ||
    raw.includes("未配置") ||
    raw.includes("预算已用尽") ||
    raw.includes("缺少 LLM") ||
    raw.includes("不受支持")
  ) {
    return raw.slice(0, 200);
  }
  return "模型没有返回可用的结果";
}

/** 超时、限流、5xx 这类错误换个渠道/稍后重试可能就好了；鉴权与参数错误重试没有意义。 */
export function isTransientLlmError(error: unknown): boolean {
  const raw = error instanceof Error ? error.message : typeof error === "string" ? error : "";
  if (/企业模型网关调用失败：HTTP (429|5\d\d)/.test(raw)) return true;
  return /abort|timed?\s*out|timeout|fetch failed|ECONN|EAI_AGAIN|ENOTFOUND|socket hang up/i.test(
    raw,
  );
}

/**
 * 主 provider 失败即回退本地规则，保证「模型坏了也不影响出结果」。
 *
 * 报价格式抽取、客户回复分类、跟进建议都有确定性实现；只有截图 OCR 没有本地替代，
 * 回退后仍会失败，但至少错误已经是人话且原文保留。
 */
export class FallbackLlmProvider implements LlmProvider {
  readonly name: string;
  private fallbackNotice: LlmFallbackNotice | null = null;
  private readonly initialReason: string | null;

  constructor(
    private readonly primary: LlmProvider | null,
    private readonly fallback: LlmProvider = new LocalRuleLlmProvider(),
    initialReason?: string,
  ) {
    this.name = primary?.name ?? fallback.name;
    this.initialReason = initialReason ?? null;
  }

  get lastUsage(): LlmCallReceipt | null {
    return this.primary?.lastUsage ?? null;
  }

  get lastFallback(): LlmFallbackNotice | null {
    return this.fallbackNotice;
  }

  /**
   * 会话工具调度没有本地规则替代：回退实现会显式拒绝。
   * 因此这里直接透出主 provider 的错误（已收成人话），不伪装成本地成功。
   */
  async planAgentTurn(input: AgentTurnPlanningInput): Promise<AgentTurnPlanType> {
    if (!this.primary) {
      throw new Error(this.initialReason ?? "会话工具调度需要真实模型：请配置企业模型网关后重试。");
    }
    try {
      return await this.primary.planAgentTurn(input);
    } catch (error) {
      this.fallbackNotice = { task: "AGENT_TURN", reason: humanizeLlmError(error) };
      throw error;
    }
  }

  /**
   * 线索抽取同样没有本地规则替代：主 provider 失败要如实透出失败原因，
   * 不能让管道把「模型坏了」结算成「本轮没挖到新线索」。
   */
  async extractOpportunityLeads(input: {
    keyword: string;
    pages: MiningSearchPageType[];
  }): Promise<MiningLeadType[]> {
    if (!this.primary) {
      throw new Error(this.initialReason ?? "挖掘线索抽取需要真实模型：请配置企业模型网关后重试。");
    }
    try {
      return await this.primary.extractOpportunityLeads(input);
    } catch (error) {
      this.fallbackNotice = { task: "OPPORTUNITY_LEADS", reason: humanizeLlmError(error) };
      throw error;
    }
  }

  suggestFollowup(input: {
    customerId: string;
    shipment: SampleShipment;
    tracking: TrackingSnapshot;
  }): Promise<FollowupSuggestion> {
    return this.attempt(
      "FOLLOWUP_SUGGESTION",
      () => this.primary!.suggestFollowup(input),
      () => this.fallback.suggestFollowup(input),
    );
  }

  classifyReply(input: { text: string }): Promise<ReplyClassification> {
    return this.attempt(
      "REPLY_CLASSIFICATION",
      () => this.primary!.classifyReply(input),
      () => this.fallback.classifyReply(input),
    );
  }

  extractQuoteIntent(input: { text: string }): Promise<QuoteIntentExtraction> {
    return this.attempt(
      "QUOTE_INTENT",
      () => this.primary!.extractQuoteIntent(input),
      () => this.fallback.extractQuoteIntent(input),
    );
  }

  extractReplyFromImage(input: { imageUrl: string }): Promise<{ text: string }> {
    return this.attempt(
      "SCREENSHOT_OCR",
      () => this.primary!.extractReplyFromImage(input),
      () => this.fallback.extractReplyFromImage(input),
    );
  }

  private async attempt<T>(
    task: LlmTask,
    runPrimary: () => Promise<T>,
    runFallback: () => Promise<T>,
  ): Promise<T> {
    if (!this.primary) {
      this.fallbackNotice = { task, reason: this.initialReason ?? "模型服务未配置" };
      return runFallback();
    }
    try {
      return await runPrimary();
    } catch (error) {
      // 记下第一次失败原因；同一次请求里后续任务继续用主 provider，仍是同一套降级策略。
      this.fallbackNotice ??= { task, reason: humanizeLlmError(error) };
      return runFallback();
    }
  }
}

/** 多模态消息内容：文本或图片（OpenAI 兼容 image_url 协议）。 */
export type ChatContentPart =
  { type: "text"; text: string } | { type: "image_url"; image_url: { url: string } };

export type ChatMessage = {
  role: "system" | "user";
  content: string | ChatContentPart[];
};

const DAY_MS = 24 * 60 * 60 * 1000;

interface ClassificationRule {
  pattern: RegExp;
  intent: ReplyClassification["intent"];
  confidence: number;
  summary: string;
  quoteRequested: boolean;
}

/** 规则顺序即优先级：先判价格，再判明确拒绝，再判反馈/确认。 */
const CLASSIFICATION_RULES: ClassificationRule[] = [
  {
    pattern: /报价|价格|多少钱|单价|quot(e|ation)|price/i,
    intent: "PRICE_REQUEST",
    confidence: 0.92,
    summary: "客户在询问价格，建议生成报价草稿交人类审批",
    quoteRequested: true,
  },
  {
    pattern: /不感兴趣|不需要|暂不|算了|不考虑|not interested/i,
    intent: "NOT_INTERESTED",
    confidence: 0.9,
    summary: "客户明确表示暂不需要，建议停止跟进",
    quoteRequested: false,
  },
  {
    pattern: /手感|颜色|色差|质地|面料|品质|quality|feel|texture|color/i,
    intent: "SAMPLE_FEEDBACK",
    confidence: 0.78,
    summary: "客户在反馈样品手感/颜色，建议记录到客户上下文",
    quoteRequested: false,
  },
  {
    pattern: /收到|已收到|好的|谢谢|可以|ok|okay|received|thanks/i,
    intent: "ACK",
    confidence: 0.72,
    summary: "客户已确认收到样品，建议按偏好节奏继续跟进",
    quoteRequested: false,
  },
];

const COMPOSITION_WORDS = [
  "棉",
  "涤纶",
  "聚酯",
  "亚麻",
  "羊毛",
  "真丝",
  "丝绸",
  "尼龙",
  "锦纶",
  "粘胶",
  "莫代尔",
  "天丝",
  "cotton",
  "polyester",
  "linen",
  "wool",
  "silk",
  "nylon",
  "viscose",
  "modal",
  "tencel",
];

const UNIT_ALIASES: { pattern: RegExp; unit: "meter" | "kilogram" | "yard" | "piece" }[] = [
  { pattern: /(米|m\b|meters?|metres?)/i, unit: "meter" },
  { pattern: /(公斤|千克|kg|kilograms?)/i, unit: "kilogram" },
  { pattern: /(码|yards?|yd\b)/i, unit: "yard" },
  { pattern: /(件|条|个|pcs|pieces?)/i, unit: "piece" },
];

function parseQuantity(text: string): QuoteIntentSlots["quantity"] {
  const match =
    /(\d+(?:\.\d+)?)\s*(米|m\b|meters?|metres?|公斤|千克|kg|kilograms?|码|yards?|yd\b|件|条|个|pcs|pieces?)/i.exec(
      text,
    );
  if (!match) return null;
  const value = Number(match[1]);
  // 超出契约上界（Quantity max = 1e9）时视为没听懂数量，交给「缺数量」提示，
  // 而不是让 ZodError 变成用户可见的失败文案（WAN-172 本地复现发现）。
  if (!Number.isFinite(value) || value <= 0 || value > 1_000_000_000) return null;
  const rawUnit = match[2] ?? "";
  const unit = UNIT_ALIASES.find((entry) => entry.pattern.test(rawUnit))?.unit ?? "meter";
  return { value, unit };
}

/**
 * 克重槽位：认出「数值 + 单位」，返回能命中样品的检索词。
 * 单位不止 g/m²：出口客户说 oz/yd²，词要能对上库里的检索文本。
 */
function parseWeight(text: string): string | null {
  const match =
    /(\d+(?:\.\d+)?)\s*(?:g\s*\/\s*m\s*2|gsm|g|克|oz\s*\/\s*yd\s*2|oz|kg\s*\/\s*m\s*2|kg)/i.exec(
      text,
    );
  if (!match) return null;
  const raw = match[0].toLowerCase();
  if (raw.includes("oz")) return `${match[1]}oz`;
  if (raw.includes("kg")) return `${match[1]}kg`;
  return `${match[1]}g`;
}

function parseComposition(text: string): string | null {
  const hits = COMPOSITION_WORDS.filter((word) => text.toLowerCase().includes(word.toLowerCase()));
  return hits.length === 0 ? null : Array.from(new Set(hits)).join("+");
}

function parseKeywords(text: string): string[] {
  const cleaned = text
    .replace(/\d+(?:\.\d+)?\s*(米|m|公斤|千克|kg|码|件|条|个|pcs|g|克)/gi, " ")
    .replace(/报价|价格|多少钱|单价|什么价|怎么卖|quote|price/gi, " ")
    .replace(/[，。,.!?！？、；;：:]/g, " ")
    .replace(/\s+/g, " ")
    .trim();
  const words = cleaned.split(" ").filter((word) => word.length >= 1 && word.length <= 32);
  const unique = Array.from(new Set(words));
  return unique.slice(0, 8);
}

function localIntent(text: string): QuoteIntentExtraction {
  const slots: QuoteIntentSlots = {
    productKeywords: parseKeywords(text),
    composition: parseComposition(text),
    weight: parseWeight(text),
    quantity: parseQuantity(text),
    priceRequested: /报价|价格|多少钱|单价|什么价|怎么卖|quot(e|ation)|price/i.test(text),
    deliveryDate: /(\d{1,2}\s*月\s*\d{1,2}\s*[日号]|下周|本月|月底)/.exec(text)?.[0] ?? null,
  };
  return { slots, confidence: 0.68, provider: "local-rule-v1" };
}

/** 本地确定性实现：同样的状态输入，永远产出同样的建议。 */
export class LocalRuleLlmProvider implements LlmProvider {
  readonly name = "local-rule-v1";
  readonly lastUsage = null;

  constructor(private readonly now: () => Date = () => new Date()) {}

  planAgentTurn(_input: AgentTurnPlanningInput): Promise<AgentTurnPlanType> {
    return Promise.reject(
      new Error(
        "会话工具调度需要真实模型：请配置 openai-compatible 企业模型网关与模型 ID 后重试。",
      ),
    );
  }

  suggestFollowup(input: {
    customerId: string;
    shipment: SampleShipment;
    tracking: TrackingSnapshot;
  }): Promise<FollowupSuggestion> {
    const latest = input.tracking.events[input.tracking.events.length - 1];
    const basedOnDelivery = input.tracking.status === "DELIVERED";
    const channel: FollowupChannel = "WECHAT";

    const message = basedOnDelivery
      ? `您好，样品已于 ${latest?.at.slice(0, 10) ?? "近期"} 签收，想确认一下手感和颜色是否符合预期？如有需要可以安排寄送更多色卡。`
      : `您好，样品目前物流状态为「${input.tracking.status}」（${latest?.description ?? "运输中"}），预计很快送达，收到后麻烦给个反馈。`;

    return Promise.resolve(
      FollowupSuggestion.parse({
        shipmentId: input.shipment.id,
        channel,
        suggestedAt: new Date(this.now().getTime() + 2 * DAY_MS).toISOString(),
        message,
        rationale: basedOnDelivery
          ? "物流已签收且尚无客户反馈，按签收后 2 天节奏跟进"
          : "物流在途，按到货前提醒节奏跟进",
        provider: this.name,
      }),
    );
  }

  classifyReply(input: { text: string }): Promise<ReplyClassification> {
    const text = input.text.trim();
    for (const rule of CLASSIFICATION_RULES) {
      if (rule.pattern.test(text)) {
        return Promise.resolve(
          ReplyClassification.parse({
            intent: rule.intent,
            confidence: rule.confidence,
            summary: rule.summary,
            quoteRequested: rule.quoteRequested,
            provider: this.name,
          }),
        );
      }
    }
    return Promise.resolve(
      ReplyClassification.parse({
        intent: "OTHER",
        confidence: 0.35,
        summary: "未匹配到明确意图，建议转人工查看原文",
        quoteRequested: false,
        provider: this.name,
      }),
    );
  }

  extractQuoteIntent(input: { text: string }): Promise<QuoteIntentExtraction> {
    return Promise.resolve(QuoteIntentExtraction.parse(localIntent(input.text)));
  }

  extractReplyFromImage(_input: { imageUrl: string }): Promise<{ text: string }> {
    return Promise.reject(
      new Error(
        "截图识别需要真实视觉模型：请配置 openai-compatible 企业模型网关与 LLM_VISION_MODEL 后重试。",
      ),
    );
  }

  extractOpportunityLeads(_input: {
    keyword: string;
    pages: MiningSearchPageType[];
  }): Promise<MiningLeadType[]> {
    return Promise.reject(
      new Error(
        "挖掘线索抽取需要真实模型：请配置 openai-compatible 企业模型网关与模型 ID 后重试。",
      ),
    );
  }
}

interface ChatUsage {
  prompt_tokens?: number;
  completion_tokens?: number;
  prompt_tokens_details?: { cached_tokens?: number };
}

interface ChatResponse {
  id?: string;
  model?: string;
  choices?: { message?: { content?: string | null } }[];
  usage?: ChatUsage;
}

/**
 * `llm_settings.params` 允许透传到 `/chat/completions` 的键：只留采样类参数。
 *
 * `model` / `messages` / `stream` / `max_tokens` / `response_format` 等协议控制字段
 * 必须由服务端决定——params 曾展开在它们之后，配置里带 `model` 即可覆盖模型白名单（WAN-94）。
 */
const ALLOWED_CHAT_PARAMS = new Set([
  "temperature",
  "top_p",
  "presence_penalty",
  "frequency_penalty",
  "stop",
  "seed",
]);

function sanitizeChatParams(params: Record<string, unknown>): Record<string, unknown> {
  const allowed: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(params)) {
    if (ALLOWED_CHAT_PARAMS.has(key)) allowed[key] = value;
  }
  return allowed;
}

export interface OpenAiCompatibleOptions {
  settings: ResolvedLlmSettings;
  usage: LlmUsageSink;
  apiKey: string;
  timeoutMs: number;
  /** 截图识别专用视觉模型 ID，来自 LLM_VISION_MODEL；不在 provider 内固定。 */
  visionModel: string;
  fetchImpl?: typeof fetch;
  now?: () => Date;
}

/**
 * 通用 OpenAI 兼容企业网关 provider。
 *
 * - 只请求 `${settings.baseUrl}/chat/completions`，不直连任何上游模型厂商。
 * - 网关令牌由 `settings.keyRef` 指向的受控环境变量解析；Key 不进日志、不落库。
 * - `request_id` 随请求头下发，响应 usage 幂等写 `token_usage`。
 * - 出网前统一脱敏；prompt 只落 SHA-256。
 */
export class OpenAiCompatibleProvider implements LlmProvider {
  readonly name = "openai-compatible";
  private usage: LlmCallReceipt | null = null;
  private readonly fetchImpl: typeof fetch;
  private readonly now: () => Date;

  constructor(private readonly options: OpenAiCompatibleOptions) {
    this.fetchImpl = options.fetchImpl ?? fetch;
    this.now = options.now ?? (() => new Date());
  }

  get lastUsage(): LlmCallReceipt | null {
    return this.usage;
  }

  async planAgentTurn(input: AgentTurnPlanningInput): Promise<AgentTurnPlanType> {
    const toolLines = input.tools
      .map((tool) => {
        const capability = tool.requiredCapability ? `；需要能力 ${tool.requiredCapability}` : "";
        // 入参契约必须给模型：否则它只能按工具名猜字段，失败率远高于多花这点 token。
        const inputSchema = JSON.stringify(tool.inputSchema).slice(0, 600);
        const outputSchema = JSON.stringify(tool.outputSchema).slice(0, 400);
        return (
          `- ${tool.toolKey}（${tool.writeLevel}，${tool.label}）：${tool.description}${capability}` +
          `\n  入参 schema：${inputSchema}\n  出参 schema：${outputSchema}`
        );
      })
      .join("\n");
    const observationText =
      input.observations.length === 0 ? "无" : JSON.stringify(input.observations).slice(0, 4000);
    const historyText =
      input.history.length === 0
        ? "无"
        : input.history
            .slice(-10)
            .map((item) => `${item.role}: ${item.content}`)
            .join("\n")
            .slice(0, 4000);
    const contextText = input.context ? JSON.stringify(input.context).slice(0, 1000) : "无";
    const pdfCount = (input.attachments ?? []).filter(
      (item) => item.mimeType === "application/pdf",
    ).length;
    // 当前多模态通道只收图片；PDF 不能静默丢弃，否则模型会假装看过文件。
    const pdfNotice =
      pdfCount > 0
        ? `\n附件说明：本轮有 ${pdfCount} 个 PDF，当前通道不能直接读取 PDF 正文。不要臆测其中内容；需要时请用户补充截图或关键文字。`
        : "";
    const prompt =
      `会话上下文：${contextText}\n最近消息：\n${historyText}\n` +
      `本轮用户输入：${input.message || "（仅附件，无文字）"}\n可用工具：\n${toolLines || "无"}\n` +
      `本轮已执行工具结果：${observationText}${pdfNotice}`;
    // 只把本轮图片带给模型；历史图片不重复上传，避免每轮 token 膨胀。
    const images = (input.attachments ?? [])
      .filter((item) => item.mimeType.startsWith("image/"))
      .slice(0, 4);
    const userContent: string | ChatContentPart[] =
      images.length === 0
        ? prompt
        : [
            { type: "text", text: prompt },
            ...images.map((item) => ({
              type: "image_url" as const,
              image_url: { url: item.url },
            })),
          ];

    const content = await this.chat(
      "AGENT_TURN",
      [
        {
          role: "system",
          content:
            "你是纺织贸易产品的会话助手“小织”。你只能从本轮挂载的工具里选择动作，或直接回复。只输出 JSON：" +
            '{"kind":"tool","toolKey":"...","input":{...},"confirmation":null} 或 {"kind":"reply","text":"..."}。' +
            "规则：1) 只能使用给定工具，不得编造 toolKey；2) 每次只调用一个工具，拿到结果后再决定下一步；" +
            "3) 参数不足时先向用户提问，不要猜测克重、门幅、数量、单位或金额；4) ACTION/TERMINAL 工具需要给出 confirmation.targetType 与目标 ID，" +
            "不能代替人做确认；5) 不编造业务数据、金额或结果；6) 纯咨询或无需工具时直接回复，语气简洁专业，不超过 400 字；" +
            "7) 检索工具按入参 schema 填参数：query 只放编号、名称、品类、成分等关键词，不要放「样品」「客户」「在售」这类对象名或状态词；要列全部或在售数量时省略 query，" +
            '例如「我有多少样品」→ sample.search 传 {}，「有哪些针织样品」→ sample.search 传 {"query":"针织"}，问数量时用工具返回的 total 回答；' +
            "8) 同一工具用相同或相近参数连续返回空结果时，停止重试，直接说明已查到的范围并给出下一步建议。",
        },
        { role: "user", content: userContent },
      ],
      this.options.settings.defaultModel,
    );
    return AgentTurnPlan.parse(parseJsonObject(content));
  }

  async suggestFollowup(input: {
    customerId: string;
    shipment: SampleShipment;
    tracking: TrackingSnapshot;
  }): Promise<FollowupSuggestion> {
    const latest = input.tracking.events[input.tracking.events.length - 1];
    const content = await this.chat(
      "FOLLOWUP_SUGGESTION",
      [
        {
          role: "system",
          content:
            "你是纺织贸易的寄样跟进助手。只输出 JSON：{message, rationale}。message 用中文、礼貌、不超过 200 字；rationale 说明为什么现在跟进。",
        },
        {
          role: "user",
          content: `物流状态（脱敏）：${input.tracking.status}；最近轨迹：${latest?.description ?? "无"}。请生成跟进话术。`,
        },
      ],
      this.options.settings.defaultModel,
    );
    const parsed = parseJsonObject(content);
    return FollowupSuggestion.parse({
      shipmentId: input.shipment.id,
      channel: "WECHAT",
      suggestedAt: new Date(this.now().getTime() + 2 * DAY_MS).toISOString(),
      message: asText(parsed.message, "您好，想确认一下样品是否符合预期？"),
      rationale: asText(parsed.rationale, "按物流状态生成跟进建议"),
      provider: this.name,
    });
  }

  async classifyReply(input: { text: string }): Promise<ReplyClassification> {
    const content = await this.chat(
      "REPLY_CLASSIFICATION",
      [
        {
          role: "system",
          content:
            "你是纺织贸易客户回复分类器。只输出 JSON：{intent, confidence, summary, quoteRequested}。intent 只能是 PRICE_REQUEST / SAMPLE_FEEDBACK / ACK / NOT_INTERESTED / OTHER。",
        },
        { role: "user", content: redactSensitiveText(input.text) },
      ],
      this.options.settings.defaultModel,
    );
    const parsed = parseJsonObject(content);
    return ReplyClassification.parse({
      intent: parsed.intent,
      confidence: parsed.confidence,
      summary: parsed.summary,
      quoteRequested: parsed.quoteRequested,
      provider: this.name,
    });
  }

  async extractQuoteIntent(input: { text: string }): Promise<QuoteIntentExtraction> {
    const content = await this.chat(
      "QUOTE_INTENT",
      [
        {
          role: "system",
          content:
            "你是纺织报价助手。从客户原话抽取槽位，只输出 JSON：{productKeywords:string[], composition:string|null, weight:string|null, quantity:{value:number,unit:'meter'|'kilogram'|'yard'|'piece'}|null, priceRequested:boolean, deliveryDate:string|null, confidence:number}。不要编造未出现的规格；unit 不确定时用 meter。",
        },
        { role: "user", content: redactSensitiveText(input.text) },
      ],
      this.options.settings.defaultModel,
    );
    const parsed = parseJsonObject(content);
    return QuoteIntentExtraction.parse({
      slots: {
        productKeywords: Array.isArray(parsed.productKeywords)
          ? parsed.productKeywords
              .filter((item): item is string => typeof item === "string")
              .slice(0, 20)
          : [],
        composition: parsed.composition ?? null,
        weight: parsed.weight ?? null,
        quantity: parsed.quantity ?? null,
        priceRequested: Boolean(parsed.priceRequested),
        deliveryDate: parsed.deliveryDate ?? null,
      },
      confidence: typeof parsed.confidence === "number" ? parsed.confidence : 0.5,
      provider: this.name,
    });
  }

  async extractReplyFromImage(input: { imageUrl: string }): Promise<{ text: string }> {
    const content = await this.chat(
      "SCREENSHOT_OCR",
      [
        {
          role: "system",
          content:
            "你是纺织贸易客户回复的截图识别助手。从聊天截图里抽取「客户本人发出的消息原文」，只输出 JSON：{text: string}。多段消息用换行连接；不要编造截图里没有的内容，也不要加入你自己的评论。",
        },
        {
          role: "user",
          content: [{ type: "image_url", image_url: { url: input.imageUrl } }],
        },
      ],
      this.options.visionModel,
    );
    const parsed = parseJsonObject(content);
    const text = typeof parsed.text === "string" ? parsed.text.trim() : "";
    return { text };
  }

  /**
   * 商机挖掘的线索抽取：输入是公开页面摘要（标题 / 链接 / 摘要），
   * 输出只留「可能在采购的公司」。模型多给的候选不在结果里就等于没抽到；
   * 每条都过 MiningLead 契约，缺字段 / 超长的整条丢弃，不落半行脏数据。
   */
  async extractOpportunityLeads(input: {
    keyword: string;
    pages: MiningSearchPageType[];
  }): Promise<MiningLeadType[]> {
    const pageText = input.pages
      .slice(0, 20)
      .map(
        (page, index) =>
          `${index + 1}. 标题：${page.title.slice(0, 200)}；链接：${page.url.slice(0, 300)}；摘要：${page.snippet.slice(0, 300)}`,
      )
      .join("\n");
    const content = await this.chat(
      "OPPORTUNITY_LEADS",
      [
        {
          role: "system",
          content:
            "你是纺织贸易的商机挖掘助手。根据给定关键词的公开搜索结果，找出「可能正在采购纺织面料的公司」。只输出 JSON：" +
            '{"leads":[{"companyName":"公司名","source":"渠道来源","reason":"推荐理由"}]}。' +
            "规则：1) 只抽真实出现的公司名，不确定就跳过，绝不编造公司；2) source 用简短渠道名（如 公开搜索、行业名录）；" +
            "3) reason 一句话说明为什么它可能采购（不超过 100 字）；4) 不要输出联系方式（邮箱 / 电话 / 社交账号）；" +
            '5) 没有合适候选时输出 {"leads":[]}。',
        },
        {
          role: "user",
          content: `挖掘关键词：${input.keyword}\n公开搜索结果：\n${pageText || "（无结果）"}`,
        },
      ],
      this.options.settings.defaultModel,
    );
    const parsed = parseJsonObject(content);
    const rawLeads = Array.isArray(parsed.leads) ? parsed.leads : [];
    return rawLeads
      .filter((item): item is Record<string, unknown> => typeof item === "object" && item !== null)
      .map((item) => MiningLead.safeParse(item))
      .filter((item): item is Extract<typeof item, { success: true }> => item.success)
      .map((item) => item.data);
  }

  private async chat(
    task: LlmTask,
    messages: ChatMessage[],
    fallbackModel: string,
  ): Promise<string> {
    const settings = this.options.settings;
    const baseUrl = settings.baseUrl.replace(/\/+$/, "");
    if (!baseUrl) {
      throw new Error("未配置 LLM_BASE_URL：请配置 openai-compatible 企业模型网关地址后重试。");
    }
    // 按任务路由：截图识别走 LLM_VISION_MODEL；复杂报价/对账走 reasoningModel。
    const promptChars = messageText(messages).length;
    const model =
      task === "SCREENSHOT_OCR"
        ? this.options.visionModel
        : task === "QUOTE_DRAFT" || (task === "QUOTE_INTENT" && promptChars > 1200)
          ? settings.reasoningModel
          : fallbackModel;
    if (!model) {
      throw new Error(
        task === "SCREENSHOT_OCR"
          ? "未配置 LLM_VISION_MODEL：请配置 openai-compatible 企业模型网关的视觉模型后重试。"
          : "未配置模型 ID：请配置 openai-compatible 企业模型网关的 LLM_DEFAULT_MODEL / LLM_REASONING_MODEL 后重试。",
      );
    }
    if (!settings.modelAllowlist.includes(model)) {
      throw new Error(
        task === "SCREENSHOT_OCR"
          ? `截图识别需要视觉模型 ${model}，但它不在当前模型白名单内；请把 LLM_VISION_MODEL 加入 LLM_MODEL_ALLOWLIST 后重试。`
          : `模型 ${model} 不在租户白名单内`,
      );
    }
    const requestId = randomUUID();
    const redactedMessages = messages.map((message) => ({
      ...message,
      content: redactMessageContent(message.content),
    }));
    const promptHash = createHash("sha256")
      .update(
        redactedMessages
          .map((message) => `${message.role}:${serializeContent(message.content)}`)
          .join("\n"),
      )
      .digest("hex");

    // 预留—结算：先原子占预算，再发请求。占不到额度的请求不出网（否则无法回收成本）。
    const reservation = await this.options.usage.reserve({
      requestId,
      task,
      model,
      provider: this.name,
      promptHash,
      reservedTokens: estimateChatTokens(redactedMessages),
      dailyBudget: settings.dailyTokenBudget,
      monthlyBudget: settings.monthlyTokenBudget,
      at: this.now().toISOString(),
    });
    if (!reservation.allowed) {
      const budget = reservation.status;
      throw new Error(
        `LLM 预算已用尽（daily=${budget.dailyTokens}/${budget.dailyBudget ?? "∞"}，monthly=${budget.monthlyTokens}/${budget.monthlyBudget ?? "∞"}）`,
      );
    }

    let response: Response;
    try {
      response = await this.fetchImpl(`${baseUrl}/chat/completions`, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          authorization: `Bearer ${this.options.apiKey}`,
          "x-request-id": requestId,
        },
        body: JSON.stringify({
          model,
          messages: redactedMessages,
          temperature: task === "QUOTE_INTENT" ? 0 : 0.2,
          response_format: { type: "json_object" },
          ...sanitizeChatParams(settings.params),
        }),
        signal: AbortSignal.timeout(this.options.timeoutMs),
      });
    } catch (error) {
      // 超时 / 网络错误：上游可能已经计费，预留额度保留下来计入预算。
      await this.markFailed(requestId);
      throw error;
    }

    if (!response.ok) {
      const body = await response.text().catch(() => "");
      await this.markFailed(requestId);
      throw new Error(`企业模型网关调用失败：HTTP ${response.status} ${body.slice(0, 300)}`);
    }

    let payload: ChatResponse;
    try {
      payload = (await response.json()) as ChatResponse;
    } catch (error) {
      await this.markFailed(requestId);
      throw error;
    }

    const promptTokens = payload.usage?.prompt_tokens ?? 0;
    const completionTokens = payload.usage?.completion_tokens ?? 0;
    const cachedTokens = payload.usage?.prompt_tokens_details?.cached_tokens ?? 0;
    const content = payload.choices?.[0]?.message?.content;
    if (!content) {
      // 200 但空回复：若带 usage，按已知 token 计入；否则仍保留预留额度。
      await this.markFailed(requestId, { promptTokens, completionTokens, cachedTokens });
      throw new Error("企业模型网关返回为空：缺少 choices[0].message.content");
    }

    await this.options.usage.settle({
      requestId,
      model: payload.model ?? model,
      promptTokens,
      completionTokens,
      cachedTokens,
      at: this.now().toISOString(),
    });
    this.usage = {
      requestId,
      task,
      model: payload.model ?? model,
      provider: this.name,
      promptTokens,
      completionTokens,
      cachedTokens,
    };
    return content;
  }

  /** 计量失败不能掩盖上游错误：写库异常只吞掉，原始错误继续抛。 */
  private async markFailed(
    requestId: string,
    known: { promptTokens?: number; completionTokens?: number; cachedTokens?: number } = {},
  ): Promise<void> {
    try {
      await this.options.usage.fail({
        requestId,
        ...known,
        at: this.now().toISOString(),
      });
    } catch {
      // 留痕失败时预算仍按预留额度保守计数（未结算的 RESERVED 行不会自动释放）。
    }
  }
}

/** 输出上限：协议未下发 max_tokens，按常见 JSON 回复上限保守预留。 */
const COMPLETION_TOKEN_ALLOWANCE = 1024;

/** 每张图保守预留（预算占额，非计费值）：取一张中等分辨率图的 token 上限。 */
const IMAGE_TOKEN_ALLOWANCE = 1105;

/** 拼接所有文本内容，用于字数估算与超长判断。 */
function messageText(messages: ChatMessage[]): string {
  return messages
    .map((message) => {
      if (typeof message.content === "string") return message.content;
      return message.content
        .filter((part): part is { type: "text"; text: string } => part.type === "text")
        .map((part) => part.text)
        .join("");
    })
    .join("\n");
}

function imageCount(messages: ChatMessage[]): number {
  return messages.reduce((count, message) => {
    if (typeof message.content === "string") return count;
    return count + message.content.filter((part) => part.type === "image_url").length;
  }, 0);
}

/** 出网前脱敏：文本替换敏感字段；图片无法脱敏，原样保留（OCR 抽取后再对文本脱敏）。 */
function redactMessageContent(content: string | ChatContentPart[]): string | ChatContentPart[] {
  if (typeof content === "string") return redactSensitiveText(content);
  return content.map((part) =>
    part.type === "text" ? { ...part, text: redactSensitiveText(part.text) } : part,
  );
}

/** 归一化序列化，用于 promptHash（图片以 url 内容参与散列，保证同图同 hash）。 */
function serializeContent(content: string | ChatContentPart[]): string {
  if (typeof content === "string") return content;
  return content
    .map((part) => (part.type === "text" ? `text:${part.text}` : `image_url:${part.image_url.url}`))
    .join("\n");
}

/**
 * 调用前的 token 上限估算（预算占额，不是计费值）。
 * CJK 约 1 字符 1 token、英文约 4 字符 1 token；按 1 字符 1 token 取高不取低；
 * 图片按每张固定 token 保守预留。
 */
export function estimateChatTokens(messages: ChatMessage[]): number {
  const chars = messageText(messages).length;
  const images = imageCount(messages) * IMAGE_TOKEN_ALLOWANCE;
  return chars + images + COMPLETION_TOKEN_ALLOWANCE;
}

function asText(value: unknown, fallback: string): string {
  return typeof value === "string" && value.trim().length > 0 ? value : fallback;
}

function parseJsonObject(content: string): Record<string, unknown> {
  const trimmed = content
    .trim()
    .replace(/^```(?:json)?/i, "")
    .replace(/```$/i, "")
    .trim();
  const parsed: unknown = JSON.parse(trimmed);
  if (parsed === null || typeof parsed !== "object" || Array.isArray(parsed)) {
    throw new Error("LLM 未返回 JSON 对象");
  }
  return parsed as Record<string, unknown>;
}

export interface CreateLlmOptions {
  settings: ResolvedLlmSettings;
  usage: LlmUsageSink;
  /**
   * 租户自带网关 Key（`llm_settings.api_key_ciphertext` 解密结果）。
   * 传了就用它，优先于环境变量里的平台统一 Key。
   */
  apiKey?: string | null;
  /** 直接透传 loadEnv() 的结果；字段可选，便于测试构造最小环境。 */
  env?: {
    NODE_ENV?: "development" | "test" | "production";
    AUTH_MODE?: "dev" | "oidc";
    LLM_BASE_URL?: string;
    LLM_API_KEY?: string;
    LLM_TIMEOUT_MS?: number;
    LLM_VISION_MODEL?: string;
  };
  fetchImpl?: typeof fetch;
  now?: () => Date;
}

/**
 * 网关连通性测试：只请求 `${baseUrl}/models`，验证地址、鉴权与模型列表。
 *
 * 不发业务数据、不回传网关响应体（里面常带 request id 与内部模型名）；
 * 调用方必须传入「已经服务端校验过的」地址与 Key，不接受前端任意输入。
 */
export async function testLlmGateway(input: {
  baseUrl: string;
  apiKey: string;
  timeoutMs?: number;
  fetchImpl?: typeof fetch;
}): Promise<{ ok: boolean; status: number | null; latencyMs: number; message: string }> {
  const started = Date.now();
  const base = input.baseUrl.replace(/\/+$/, "");
  if (!base) {
    return { ok: false, status: null, latencyMs: 0, message: "未配置网关地址" };
  }
  try {
    const response = await (input.fetchImpl ?? fetch)(`${base}/models`, {
      method: "GET",
      headers: { authorization: `Bearer ${input.apiKey}` },
      signal: AbortSignal.timeout(input.timeoutMs ?? 5_000),
    });
    const latencyMs = Date.now() - started;
    if (response.ok) {
      return { ok: true, status: response.status, latencyMs, message: "连接正常：网关鉴权通过" };
    }
    if (response.status === 401 || response.status === 403) {
      return {
        ok: false,
        status: response.status,
        latencyMs,
        message: "鉴权未通过：Key 无效或没有模型权限",
      };
    }
    if (response.status === 404) {
      return {
        ok: false,
        status: response.status,
        latencyMs,
        message: "地址可达，但 /models 不存在：请确认网关地址是否包含 /v1",
      };
    }
    return {
      ok: false,
      status: response.status,
      latencyMs,
      message: `网关返回 HTTP ${response.status}`,
    };
  } catch (error) {
    const raw = error instanceof Error ? error.message : String(error);
    const timeout = /abort|timed?\s*out|timeout/i.test(raw);
    return {
      ok: false,
      status: null,
      latencyMs: Date.now() - started,
      message: timeout ? "连接超时：网关没有在 5 秒内响应" : "无法连接网关：请检查地址与网络",
    };
  }
}

/**
 * 密钥引用白名单（与控制面 `apps/platform-api/src/control/settings.service.ts` 同规则）：
 * 只接受 `LLM_API_KEY` / `LLM_TENANT_KEY_<名称>`（名称可含下划线分段）。
 * 两包不共享源码，改这里必须同步控制面那份。
 */
const LLM_KEY_REF_PATTERN = /^LLM_(?:API_KEY|TENANT_KEY(?:_[A-Za-z0-9]+)+)$/;

export function isAllowedLlmKeyRef(name: string): boolean {
  return LLM_KEY_REF_PATTERN.test(name);
}

/** 按配置创建 LLM provider；未知实现显式报错，不静默降级。 */
export function createLlmProvider(
  provider = "local-rule",
  options?: CreateLlmOptions,
): LlmProvider {
  if (provider === "local-rule") return new LocalRuleLlmProvider();
  if (provider === "openai-compatible") {
    if (!options) {
      throw new Error("LLM_PROVIDER=openai-compatible 需要 settings / usage 配置");
    }
    // 生产态判定统一走 isProductionLike（NODE_ENV=production 或 AUTH_MODE=oidc），
    // 避免 OIDC 已接入但 NODE_ENV 不是 production 时 fail-open（WAN-94）。
    const productionLike = isProductionLike({ ...process.env, ...options.env });

    const baseUrl =
      options.settings.baseUrl || options.env?.LLM_BASE_URL || process.env.LLM_BASE_URL;
    if (!baseUrl) {
      throw new Error(
        "缺少 LLM_BASE_URL：请配置 openai-compatible 企业模型网关地址（含 /v1）后再调用模型。",
      );
    }

    const explicitKeyRef = options.settings.keyRef;
    const keyRef = explicitKeyRef ?? "LLM_API_KEY";
    // 租户自带 Key 已解密：它优先于平台统一 Key，租户消耗记在自己的网关账号上。
    const tenantKey = options.apiKey?.trim() ? options.apiKey.trim() : null;
    // 白名单外的引用名（如 DATABASE_URL）绝不读取：先判后读，禁止 process.env[用户输入]。
    if (!isAllowedLlmKeyRef(keyRef)) {
      if (productionLike) {
        throw new Error(
          `LLM keyRef "${keyRef}" 不在白名单内（只允许 LLM_API_KEY / LLM_TENANT_KEY_<名称>）；请配置 openai-compatible 企业模型网关的合法 Key 引用。`,
        );
      }
      // dev：白名单外的引用视为未配置，回退 LLM_API_KEY。
    }
    const resolvable = isAllowedLlmKeyRef(keyRef) ? keyRef : "LLM_API_KEY";
    const keyFromRef =
      resolvable === "LLM_API_KEY"
        ? (options.env?.LLM_API_KEY ?? process.env.LLM_API_KEY)
        : process.env[resolvable];
    if (!keyFromRef && !tenantKey && productionLike) {
      throw new Error(
        `LLM keyRef "${resolvable}" 未命中环境变量/KMS；请配置 openai-compatible 企业模型网关的令牌后再启动。`,
      );
    }
    const apiKey = tenantKey ?? keyFromRef ?? DEV_LLM_API_KEY;
    if (productionLike && isPlaceholderLlmKey(apiKey)) {
      throw new Error(
        "缺少有效的 LLM_API_KEY：占位 key 不能连接 openai-compatible 企业模型网关，请配置网关令牌。",
      );
    }

    return new OpenAiCompatibleProvider({
      settings: { ...options.settings, baseUrl },
      usage: options.usage,
      apiKey,
      timeoutMs: options.env?.LLM_TIMEOUT_MS ?? 30_000,
      visionModel: options.env?.LLM_VISION_MODEL ?? process.env.LLM_VISION_MODEL ?? "",
      fetchImpl: options.fetchImpl,
      now: options.now,
    });
  }
  throw new Error(
    `LLM_PROVIDER=${provider} 不受支持；当前支持：local-rule / openai-compatible。请配置 openai-compatible 企业模型网关。`,
  );
}

/**
 * 产品路径统一用这个工厂，而不是直接 `createLlmProvider`。
 *
 * - `local-rule`：零依赖，直接用。
 * - `openai-compatible`：包一层回退。构造失败（缺 baseUrl / key / 白名单）也**不让整个
 *   请求 500**：降级到本地规则，并把配置原因作为降级说明带回给用户。
 *
 * 这是 WAN-172 的直接修复：生产网关 403 时仍能出草稿，而不是把「模型坏了」变成
 * 「报价功能坏了」。
 */
export function createResilientLlmProvider(
  provider = "local-rule",
  options?: CreateLlmOptions,
): LlmProvider {
  const local = new LocalRuleLlmProvider();
  if (provider === "local-rule") return local;
  try {
    return new FallbackLlmProvider(createLlmProvider(provider, options), local);
  } catch (error) {
    return new FallbackLlmProvider(null, local, humanizeLlmError(error));
  }
}
