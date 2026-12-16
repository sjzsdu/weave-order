import { z } from "zod";
import { TOOL_IO_SCHEMAS } from "./agent-tool-schemas";
import { Capability } from "./capabilities";
import { EntityId, JsonValueSchema, Timestamp } from "./domain";
import { IntentView } from "./intents";
import { AuditAction } from "./kernel";

/**
 * 智能体会话（C-004）。
 *
 * 会话、消息、工具调用、确认卡四张表只由内核服务写入；工具层只能拿内核对象。
 * 会话仅创建人可见，归档不删除，保留期到期清空消息正文与附件引用。
 */

export const AgentSessionStatus = z.enum(["ACTIVE", "ARCHIVED"]);
export type AgentSessionStatus = z.infer<typeof AgentSessionStatus>;

export const AgentMessageRole = z.enum(["user", "assistant", "tool", "system"]);
export type AgentMessageRole = z.infer<typeof AgentMessageRole>;

export const AgentMessageStatus = z.enum(["SENDING", "SENT", "FAILED"]);
export type AgentMessageStatus = z.infer<typeof AgentMessageStatus>;

export const AgentToolWriteLevel = z.enum(["READ", "DRAFT", "ACTION", "TERMINAL"]);
export type AgentToolWriteLevel = z.infer<typeof AgentToolWriteLevel>;

export const AgentToolCallStatus = z.enum([
  "RUNNING",
  "SUCCEEDED",
  "FAILED",
  "NEEDS_CONFIRMATION",
  "REJECTED",
]);
export type AgentToolCallStatus = z.infer<typeof AgentToolCallStatus>;

export const AgentConfirmationStatus = z.enum([
  "PENDING",
  "APPROVED",
  "REJECTED",
  "EXPIRED",
  "CANCELLED",
]);
export type AgentConfirmationStatus = z.infer<typeof AgentConfirmationStatus>;

/** 机器可读错误码：与 09-agents §2.3 一一对应。 */
export const AgentErrorCode = z.enum([
  "FORBIDDEN",
  "NOT_FOUND",
  "VERSION_CONFLICT",
  "INVALID_INPUT",
  "NEEDS_CONFIRMATION",
  "CONFIRM_EXPIRED",
  "CONFIRM_REJECTED",
  "TIMEOUT",
  "EXECUTOR_NOT_CONNECTED",
  "QUOTA_EXCEEDED",
  "RATE_LIMITED",
  "INTERNAL",
]);
export type AgentErrorCode = z.infer<typeof AgentErrorCode>;

/** 会话上下文：只提供默认参数，不放大数据范围。 */
export const AgentSessionContext = z
  .object({
    customerId: EntityId.optional(),
    sampleId: EntityId.optional(),
    quoteId: EntityId.optional(),
    orderId: EntityId.optional(),
    itemId: EntityId.optional(),
  })
  .strict();
export type AgentSessionContext = z.infer<typeof AgentSessionContext>;

export const AgentSessionView = z
  .object({
    id: EntityId,
    title: z.string().min(1).max(80),
    status: AgentSessionStatus,
    context: AgentSessionContext.nullable(),
    createdBy: z.string().min(1).max(128),
    lastActivityAt: Timestamp,
    messageCount: z.number().int().nonnegative(),
    creditsUsed: z.number().int().nonnegative(),
    retentionUntil: Timestamp,
    archivedAt: Timestamp.nullable(),
    createdAt: Timestamp,
    updatedAt: Timestamp,
  })
  .strict();
export type AgentSessionView = z.infer<typeof AgentSessionView>;

export const AgentMessageView = z
  .object({
    id: EntityId,
    sessionId: EntityId,
    role: AgentMessageRole,
    content: z.string().max(4000),
    attachmentIds: z.array(EntityId).max(20),
    intentId: EntityId.nullable(),
    status: AgentMessageStatus,
    createdAt: Timestamp,
  })
  .strict();
export type AgentMessageView = z.infer<typeof AgentMessageView>;

export const AgentDraftRef = z
  .object({
    kind: z.enum(["quote", "sampleShipment", "sample", "customer", "statement", "shipment"]),
    id: EntityId,
  })
  .strict();
export type AgentDraftRef = z.infer<typeof AgentDraftRef>;

export const AgentToolCallView = z
  .object({
    id: EntityId,
    sessionId: EntityId,
    messageId: EntityId.nullable(),
    toolKey: z.string().min(1).max(128),
    writeLevel: AgentToolWriteLevel,
    input: JsonValueSchema.nullable(),
    outputSummary: JsonValueSchema.nullable(),
    status: AgentToolCallStatus,
    errorCode: AgentErrorCode.nullable(),
    durationMs: z.number().int().nonnegative().nullable(),
    draftRef: AgentDraftRef.nullable(),
    confirmationId: EntityId.nullable(),
    idempotencyKey: z.string().max(128).nullable(),
    createdAt: Timestamp,
    updatedAt: Timestamp,
  })
  .strict();
export type AgentToolCallView = z.infer<typeof AgentToolCallView>;

/** 卡面：动作、对象、关键变更前后、金额影响、所需能力与有效期。 */
export const AgentConfirmationView = z
  .object({
    id: EntityId,
    sessionId: EntityId,
    toolCallId: EntityId,
    action: z.string().min(1).max(128),
    targetType: z.string().min(1).max(32),
    targetId: EntityId.nullable(),
    payload: JsonValueSchema.nullable(),
    requiredCapability: Capability,
    requestedBy: z.string().min(1).max(128),
    assigneeId: z.string().min(1).max(128),
    status: AgentConfirmationStatus,
    decidedBy: z.string().max(128).nullable(),
    decidedAt: Timestamp.nullable(),
    expiresAt: Timestamp,
    idempotencyKey: z.string().max(128).nullable(),
    createdAt: Timestamp,
    updatedAt: Timestamp,
  })
  .strict();
export type AgentConfirmationView = z.infer<typeof AgentConfirmationView>;

/** 确认卡待办列表：只返回指派给当前成员、尚未过期的卡，不带会话正文。 */
export const AgentConfirmationListResponse = z
  .object({
    confirmations: z.array(AgentConfirmationView),
  })
  .strict();
export type AgentConfirmationListResponse = z.infer<typeof AgentConfirmationListResponse>;

export const CreateAgentSessionInput = z
  .object({
    title: z.string().trim().min(1).max(80).optional(),
    context: AgentSessionContext.nullable().optional(),
  })
  .strict();
export type CreateAgentSessionInput = z.infer<typeof CreateAgentSessionInput>;

export const UpdateAgentSessionInput = z
  .object({
    title: z.string().trim().min(1).max(80).optional(),
    context: AgentSessionContext.nullable().optional(),
    archived: z.boolean().optional(),
  })
  .strict()
  .refine(
    (input) =>
      input.title !== undefined || input.context !== undefined || input.archived !== undefined,
    { message: "至少提供一个要修改的字段" },
  );
export type UpdateAgentSessionInput = z.infer<typeof UpdateAgentSessionInput>;

/**
 * 发送消息：文本与附件至少有一项。
 *
 * 消息流允许「纯附件」：移动端拍完照可以直接发图让模型看，
 * 不必为了通过校验编一句没有信息量的占位文字。
 */
export const SendAgentMessageInput = z
  .object({
    text: z.string().trim().max(4000).default(""),
    attachmentIds: z.array(EntityId).max(20).default([]),
    clientRequestId: z.string().trim().min(1).max(128),
  })
  .strict()
  .refine((input) => input.text.length > 0 || input.attachmentIds.length > 0, {
    message: "文本与附件至少提供一项",
    path: ["text"],
  });
export type SendAgentMessageInput = z.infer<typeof SendAgentMessageInput>;

/** 会话附件：先直传对象存储，再把原件登记为 `sources` 行。 */
export const AgentAttachmentInput = z
  .object({
    objectKey: z.string().trim().min(1).max(512),
    mimeType: z.enum(["image/jpeg", "image/png", "image/webp", "application/pdf"]),
    byteSize: z
      .number()
      .int()
      .positive()
      .max(20 * 1024 * 1024)
      .nullable()
      .optional(),
  })
  .strict();
export type AgentAttachmentInput = z.infer<typeof AgentAttachmentInput>;

export const RegisterAgentAttachmentsInput = z
  .object({ attachments: z.array(AgentAttachmentInput).min(1).max(20) })
  .strict();
export type RegisterAgentAttachmentsInput = z.infer<typeof RegisterAgentAttachmentsInput>;

export const AgentAttachmentUploadResult = z.object({ attachmentIds: z.array(EntityId) }).strict();
export type AgentAttachmentUploadResult = z.infer<typeof AgentAttachmentUploadResult>;

/** 会话附件读模型：只给当前会话创建人，URL 由服务端签发。 */
export const AgentSessionAttachmentView = z
  .object({
    id: EntityId,
    mimeType: z.string().min(1).max(128),
    url: z.string().min(1),
  })
  .strict();
export type AgentSessionAttachmentView = z.infer<typeof AgentSessionAttachmentView>;

export const AgentSessionAttachmentList = z
  .object({ attachments: z.array(AgentSessionAttachmentView) })
  .strict();
export type AgentSessionAttachmentList = z.infer<typeof AgentSessionAttachmentList>;

/**
 * 模型对一轮会话的决策（C-004 §工具注册）。
 *
 * 只有两种合法输出：调用一个已挂载的工具，或直接回复文本。
 * 模型不能自报租户、操作人或权限；这些由服务端注入并在执行前再校验。
 */
export const AgentTurnToolDecision = z
  .object({
    kind: z.literal("tool"),
    toolKey: z.string().min(1).max(128),
    input: JsonValueSchema.nullable(),
    confirmation: z
      .object({
        targetType: z.string().min(1).max(32),
        targetId: EntityId.nullable().optional(),
        payload: JsonValueSchema.nullable().optional(),
      })
      .strict()
      .nullable()
      .optional(),
  })
  .strict();
export type AgentTurnToolDecision = z.infer<typeof AgentTurnToolDecision>;

export const AgentTurnReplyDecision = z
  .object({
    kind: z.literal("reply"),
    text: z.string().trim().min(1).max(4000),
  })
  .strict();
export type AgentTurnReplyDecision = z.infer<typeof AgentTurnReplyDecision>;

export const AgentTurnPlan = z.discriminatedUnion("kind", [
  AgentTurnToolDecision,
  AgentTurnReplyDecision,
]);
export type AgentTurnPlan = z.infer<typeof AgentTurnPlan>;

export const ListAgentSessionsQuery = z
  .object({
    status: AgentSessionStatus.optional(),
    cursor: Timestamp.optional(),
    limit: z.coerce.number().int().min(1).max(50).optional(),
  })
  .strict();
export type ListAgentSessionsQuery = z.infer<typeof ListAgentSessionsQuery>;

export const AgentSessionListResponse = z
  .object({
    sessions: z.array(AgentSessionView),
    nextCursor: Timestamp.nullable(),
  })
  .strict();
export type AgentSessionListResponse = z.infer<typeof AgentSessionListResponse>;

export const AgentSessionDetail = z
  .object({
    session: AgentSessionView,
    messages: z.array(AgentMessageView),
    toolCalls: z.array(AgentToolCallView),
    confirmations: z.array(AgentConfirmationView),
    /**
     * 消息关联的意图（理解卡、产物卡、撤销截止）。
     *
     * 会话是意图通道的入口之一；没有这份视图，前端只能显示一句话，
     * 看不到逐字段出处与执行状态，等于把 C-004 的「理解卡」丢掉。
     */
    intents: z.array(IntentView),
  })
  .strict();
export type AgentSessionDetail = z.infer<typeof AgentSessionDetail>;

export const AgentRoundView = z
  .object({
    messageId: EntityId,
    status: AgentMessageStatus,
    intentId: EntityId.nullable(),
  })
  .strict();
export type AgentRoundView = z.infer<typeof AgentRoundView>;

export const SendAgentMessageResult = z
  .object({
    message: AgentMessageView,
    round: AgentRoundView,
  })
  .strict();
export type SendAgentMessageResult = z.infer<typeof SendAgentMessageResult>;

export const ApproveAgentConfirmationInput = z
  .object({ idempotencyKey: z.string().trim().min(1).max(128) })
  .strict();
export type ApproveAgentConfirmationInput = z.infer<typeof ApproveAgentConfirmationInput>;

export const RejectAgentConfirmationInput = z
  .object({ reason: z.string().trim().min(1).max(500) })
  .strict();
export type RejectAgentConfirmationInput = z.infer<typeof RejectAgentConfirmationInput>;

export const TransferAgentConfirmationInput = z
  .object({ assigneeId: z.string().trim().min(1).max(128) })
  .strict();
export type TransferAgentConfirmationInput = z.infer<typeof TransferAgentConfirmationInput>;

/** 撤回确认卡：发起人或会话所有者可在执行前撤回，原因可选。 */
export const CancelAgentConfirmationInput = z
  .object({ reason: z.string().trim().max(500).optional() })
  .strict();
export type CancelAgentConfirmationInput = z.infer<typeof CancelAgentConfirmationInput>;

/** 租户级会话设置（09-agents §8）：保留天数默认 180，范围 30–365。 */
export const AgentSessionSettings = z
  .object({ retentionDays: z.number().int().min(30).max(365) })
  .strict();
export type AgentSessionSettings = z.infer<typeof AgentSessionSettings>;

export const AgentApprovalResult = z
  .object({
    confirmation: AgentConfirmationView,
    toolCall: AgentToolCallView,
    result: JsonValueSchema.nullable(),
  })
  .strict();
export type AgentApprovalResult = z.infer<typeof AgentApprovalResult>;

// ---------------------------------------------------------------------------
// 工具目录：工具是能力的投影，未登记的动作不允许在会话中执行。
// ---------------------------------------------------------------------------

export const ToolDescriptor = z
  .object({
    toolKey: z
      .string()
      .regex(
        /^[a-z][A-Za-z0-9]*(\.[a-z][A-Za-z0-9]*)+$/,
        "工具键必须形如 domain.action（允许 camelCase 段）",
      ),
    group: z.string().min(1).max(32),
    label: z.string().min(1).max(80),
    writeLevel: AgentToolWriteLevel,
    requiredCapability: Capability.nullable(),
    auditAction: AuditAction.nullable(),
    timeoutMs: z.number().int().positive(),
    description: z.string().min(1).max(200),
    /** 入参 JSON Schema：模型决定参数、前端展示契约都读它。 */
    inputSchema: JsonValueSchema,
    /** 出参 JSON Schema：约定工具会返回什么。 */
    outputSchema: JsonValueSchema,
  })
  .strict();
export type ToolDescriptor = z.infer<typeof ToolDescriptor>;

const DEFAULT_TIMEOUT_MS: Record<z.infer<typeof AgentToolWriteLevel>, number> = {
  READ: 30_000,
  DRAFT: 60_000,
  ACTION: 120_000,
  TERMINAL: 120_000,
};

function tool(
  toolKey: string,
  group: string,
  writeLevel: z.infer<typeof AgentToolWriteLevel>,
  requiredCapability: z.infer<typeof Capability> | null,
  label: string,
  description: string,
  auditAction: z.infer<typeof AuditAction> | null = null,
): ToolDescriptor {
  const io = TOOL_IO_SCHEMAS[toolKey];
  if (!io) {
    // 登记工具却没有入参/出参契约属于装配错误，必须在这里暴露，不能静默放行。
    throw new Error(`工具 ${toolKey} 缺少 input/output schema，请在 agent-tool-schemas.ts 补齐`);
  }
  return ToolDescriptor.parse({
    toolKey,
    group,
    label,
    writeLevel,
    requiredCapability,
    auditAction,
    timeoutMs: DEFAULT_TIMEOUT_MS[writeLevel],
    description,
    inputSchema: io.input,
    outputSchema: io.output,
  });
}

/**
 * 工具目录（09-agents §2.2）。读工具要求登录；写工具要求对应能力，
 * ACTION / TERMINAL 必须先生成确认卡。新增动作必须在这里登记。
 */
export const TOOL_CATALOG: readonly ToolDescriptor[] = [
  // 元工具
  tool(
    "agent.searchTools",
    "agent",
    "READ",
    null,
    "检索工具",
    "按自然语言检索当前成员可用的工具。",
  ),
  tool(
    "agent.describeTool",
    "agent",
    "READ",
    null,
    "查看工具契约",
    "返回入参、出参、写级别与所需能力。",
  ),
  tool("agent.explainError", "agent", "READ", null, "解释错误", "把错误码翻译为原因与下一步。"),

  // 客户与联系人
  tool(
    "customer.search",
    "customer",
    "READ",
    null,
    "搜索客户",
    "按名称、编号或联系人搜索数据范围内客户。query 只放关键词；不传 query 返回最近客户，问数量或列全部时不要传「客户」这类词。",
  ),
  tool(
    "customer.get360",
    "customer",
    "READ",
    null,
    "客户 360",
    "读取客户档案、联系人、报价与应收概览。",
  ),
  tool("customer.timeline", "customer", "READ", null, "客户动态", "读取客户相关业务事件时间线。"),
  tool("contact.list", "customer", "READ", null, "联系人列表", "列出客户联系人，按 PII 能力裁剪。"),
  tool(
    "customer.mergePreview",
    "customer",
    "READ",
    null,
    "合并预览",
    "预览客户合并影响，不执行合并。",
  ),
  tool(
    "customer.createDraft",
    "customer",
    "DRAFT",
    "customer.write",
    "新建客户草稿",
    "生成待确认的客户草稿。",
  ),
  tool(
    "customer.updateDraft",
    "customer",
    "DRAFT",
    "customer.write",
    "修改客户草稿",
    "修改尚未确认的客户草稿。",
  ),
  tool(
    "contact.add",
    "customer",
    "DRAFT",
    "customer.write",
    "添加联系人",
    "为客户新增联系人草稿。",
  ),
  tool(
    "contact.update",
    "customer",
    "DRAFT",
    "customer.write",
    "修改联系人",
    "修改客户联系人信息。",
  ),
  tool(
    "customer.merge",
    "customer",
    "TERMINAL",
    "resource.merge",
    "合并客户",
    "把重复客户合并到主档，不可逆。",
    "CUSTOMER_MERGED",
  ),

  // 样品
  tool(
    "sample.search",
    "sample",
    "READ",
    null,
    "搜索样品",
    "按编号、名称、品类、成分或颜色搜索在售样品。query 只放关键词（如「针织」「黑色」「55% 棉」）；不传 query 返回全部在售样品，问数量或列全部时不要传「样品」「在售」这类词。",
  ),
  tool("sample.get", "sample", "READ", null, "样品详情", "读取样品档案与价格档位。"),
  tool("sample.findByImage", "sample", "READ", null, "以图找样", "按图片相似度检索样品。"),
  tool("sample.findBySpec", "sample", "READ", null, "按规格找样", "按克重、门幅、成分等规格检索。"),
  tool("sample.priceTiers", "sample", "READ", null, "价格档位", "读取样品多档起订量与单价。"),
  tool("sample.shipmentHistory", "sample", "READ", null, "寄样历史", "读取样品的寄样记录。"),
  tool(
    "sample.createDraft",
    "sample",
    "DRAFT",
    "sample.write",
    "新建样品草稿",
    "生成待确认的样品草稿。",
  ),
  tool(
    "sample.updateDraft",
    "sample",
    "DRAFT",
    "sample.write",
    "修改样品草稿",
    "修改尚未确认的样品草稿。",
  ),
  tool(
    "sample.addImage",
    "sample",
    "DRAFT",
    "sample.write",
    "添加样品图片",
    "为样品挂载图片原件。",
  ),
  tool("sample.setPrimaryImage", "sample", "DRAFT", "sample.write", "设置主图", "指定样品主图。"),
  tool(
    "sample.archive",
    "sample",
    "ACTION",
    "sample.write",
    "归档样品",
    "归档样品，保留历史引用。",
    "SAMPLE_ARCHIVED",
  ),

  // 报价与寄样
  tool("quote.list", "quote", "READ", null, "报价列表", "列出数据范围内报价。"),
  tool("quote.get", "quote", "READ", null, "报价详情", "读取报价明细与状态。"),
  tool("quote.history", "quote", "READ", null, "报价历史", "读取报价改稿与确认记录。"),
  tool("quote.shareStats", "quote", "READ", null, "分享统计", "读取客户报价链接访问统计。"),
  tool("pricing.history", "quote", "READ", null, "定价历史", "读取定价策略与历史价格。"),
  tool(
    "pricing.crossPerson",
    "quote",
    "READ",
    "pricing.cross_person.read",
    "他人定价",
    "查看其他业务员的定价。",
  ),
  tool(
    "quote.createDraft",
    "quote",
    "DRAFT",
    "quote.write",
    "生成报价草稿",
    "由内核计算金额并生成报价草稿。",
  ),
  tool(
    "quote.updateDraft",
    "quote",
    "DRAFT",
    "quote.write",
    "修改报价草稿",
    "修改尚未确认的报价草稿。",
  ),
  tool("quote.addLines", "quote", "DRAFT", "quote.write", "追加报价行", "向报价草稿追加行。"),
  tool("quote.setExpiry", "quote", "DRAFT", "quote.write", "设置有效期", "设置报价有效期。"),
  tool("quote.setRemarks", "quote", "DRAFT", "quote.write", "设置备注", "设置报价备注。"),
  tool("quote.suggestPrice", "quote", "DRAFT", "quote.write", "建议价格", "给出带依据的价格建议。"),
  tool(
    "sampleShipment.createDraft",
    "quote",
    "DRAFT",
    "quote.write",
    "生成寄样草稿",
    "生成寄样单草稿。",
  ),
  tool(
    "sampleShipment.updateDraft",
    "quote",
    "DRAFT",
    "quote.write",
    "修改寄样草稿",
    "修改尚未确认的寄样单草稿。",
  ),
  tool(
    "quote.confirm",
    "quote",
    "TERMINAL",
    "quote.confirm",
    "确认报价",
    "确认报价定稿，必须由人批准。",
    "QUOTE_CONFIRMED",
  ),
  tool(
    "sampleShipment.confirm",
    "quote",
    "TERMINAL",
    "sampleShipment.confirm",
    "确认寄样",
    "确认寄样单，必须由人批准。",
    "SAMPLE_SHIPMENT_CONFIRMED",
  ),
  tool(
    "quote.share.create",
    "quote",
    "ACTION",
    "quote.write",
    "生成报价链接",
    "生成客户报价分享链接。",
    "QUOTE_SHARE_CREATED",
  ),
  tool(
    "quote.share.revoke",
    "quote",
    "ACTION",
    "quote.write",
    "撤回报价链接",
    "撤回客户报价分享链接。",
    "QUOTE_SHARE_REVOKED",
  ),

  // 事项与工作台
  tool("item.list", "item", "READ", null, "事项列表", "列出数据范围内事项。"),
  tool("item.get", "item", "READ", null, "事项详情", "读取事项详情与关联单据。"),
  tool("item.timeline", "item", "READ", null, "事项动态", "读取事项状态变更时间线。"),
  tool("workbench.summary", "item", "READ", null, "工作台摘要", "读取今日工作台计数与待办。"),
  tool("item.create", "item", "DRAFT", "item.write", "新建事项", "新建事项草稿。"),
  tool("item.transition", "item", "DRAFT", "item.write", "流转事项", "推进事项状态。"),
  tool(
    "item.close",
    "item",
    "TERMINAL",
    "item.write",
    "关闭事项",
    "关闭事项，不可逆，必须由人批准。",
    "ITEM_COMPLETED",
  ),

  // 订单与发货
  tool("order.list", "order", "READ", null, "订单列表", "列出数据范围内订单。"),
  tool("order.get", "order", "READ", null, "订单详情", "读取订单与发货进度。"),
  tool("shipment.list", "order", "READ", null, "发货单列表", "列出订单发货单。"),
  tool("shipment.get", "order", "READ", null, "发货单详情", "读取发货单与装箱明细。"),
  tool("box.list", "order", "READ", null, "箱单列表", "列出发货单箱单。"),
  tool("scan.list", "order", "READ", null, "扫码记录", "列出拣货与复核扫码记录。"),
  tool(
    "shipment.createDraft",
    "order",
    "DRAFT",
    "shipment.write",
    "创建发货草稿",
    "创建发货单草稿。",
  ),
  tool("shipment.addBox", "order", "DRAFT", "shipment.write", "添加箱单", "向发货草稿添加箱单。"),
  tool(
    "shipment.setAddress",
    "order",
    "DRAFT",
    "shipment.write",
    "设置收货地址",
    "设置发货草稿的收货地址。",
  ),
  tool(
    "shipment.confirm",
    "order",
    "TERMINAL",
    "shipment.confirm",
    "确认发货",
    "确认发货，改订单履约终态。",
    "SHIPMENT_CONFIRMED",
  ),

  // 应收与回款
  tool(
    "receivable.list",
    "receivable",
    "READ",
    "receivable.read",
    "应收列表",
    "列出数据范围内应收。",
  ),
  tool(
    "receivable.get",
    "receivable",
    "READ",
    "receivable.read",
    "应收详情",
    "读取应收与回款流水。",
  ),
  tool("payment.list", "receivable", "READ", "receivable.read", "回款列表", "列出回款记录。"),
  tool(
    "statement.preview",
    "receivable",
    "READ",
    "receivable.read",
    "对账单预览",
    "读取对账单预览。",
  ),
  tool(
    "customer.receivableBalance",
    "receivable",
    "READ",
    "receivable.read",
    "客户应收余额",
    "读取客户应收余额。",
  ),
  tool(
    "statement.buildPreview",
    "receivable",
    "DRAFT",
    "receivable.read",
    "生成对账预览",
    "生成对账单预览草稿。",
  ),
  tool(
    "payment.record",
    "receivable",
    "TERMINAL",
    "payment.record",
    "登记回款",
    "登记回款入账，必须由人批准。",
    "RECEIVABLE_PAYMENT_RECORDED",
  ),

  // 打印
  tool("print.template.list", "print", "READ", null, "模板列表", "列出打印模板与版本。"),
  tool("print.job.list", "print", "READ", null, "打印任务", "列出打印队列。"),
  tool("print.device.status", "print", "READ", null, "设备状态", "读取代理与打印机状态。"),
  tool(
    "print.job.preview",
    "print",
    "DRAFT",
    "print.execute",
    "打印预览",
    "生成打印预览，不占用正式序号。",
  ),
  tool(
    "print.job.create",
    "print",
    "ACTION",
    "print.execute",
    "发起打印",
    "创建打印任务。",
    "PRINT_JOB_CREATED",
  ),
  tool(
    "print.template.publish",
    "print",
    "TERMINAL",
    "print.template.publish.html",
    "发布模板",
    "发布打印模板版本。",
    "PRINT_TEMPLATE_PUBLISHED",
  ),

  // 资源与识别
  tool("resource.listDrafts", "resource", "READ", null, "待确认草稿", "列出待确认的资源草稿。"),
  tool("resource.fieldSources", "resource", "READ", null, "字段出处", "读取字段来源与置信度。"),
  tool("reply.list", "resource", "READ", null, "客户回复", "列出客户回复。"),
  tool("import.preview", "resource", "READ", null, "导入预览", "预览数据导入结果。"),
  tool(
    "resource.proposeField",
    "resource",
    "DRAFT",
    "data.import",
    "建议字段",
    "把识别结果写为待确认字段。",
  ),
  tool("reply.ingest", "resource", "DRAFT", "data.import", "录入回复", "把客户回复录入并去重。"),
  tool(
    "resource.confirmAvailable",
    "resource",
    "TERMINAL",
    "data.import",
    "确认资源可用",
    "把草稿确认为可用资源。",
  ),
  tool(
    "import.commit",
    "resource",
    "ACTION",
    "data.import",
    "提交导入",
    "提交数据导入。",
    "IMPORT_COMPLETED",
  ),

  // 设置与成员
  tool("fieldOption.list", "settings", "READ", null, "字段选项列表", "读取公司共享字典。"),
  tool("member.list", "settings", "READ", null, "成员列表", "列出在职成员。"),
  tool(
    "audit.search",
    "settings",
    "READ",
    "audit.read.own",
    "查询审计",
    "按审计范围查询操作日志。",
  ),
  tool("settings.get", "settings", "READ", null, "读取设置", "读取租户设置。"),
  tool("usage.credits", "settings", "READ", "billing.view", "查看额度", "读取 AI credits 用量。"),
  tool(
    "fieldOption.create",
    "settings",
    "ACTION",
    "field_options.manage",
    "新建字段选项",
    "新增字典项。",
    "FIELD_OPTION_CREATED",
  ),
  tool(
    "fieldOption.rename",
    "settings",
    "ACTION",
    "field_options.manage",
    "重命名字段选项",
    "修改字典项名称。",
    "FIELD_OPTION_UPDATED",
  ),
  tool(
    "fieldOption.disable",
    "settings",
    "ACTION",
    "field_options.manage",
    "停用字段选项",
    "停用字典项。",
    "FIELD_OPTION_DELETED",
  ),
  tool(
    "fieldOption.restore",
    "settings",
    "ACTION",
    "field_options.manage",
    "恢复字段选项",
    "恢复已停用字典项。",
    "FIELD_OPTION_UPDATED",
  ),
  tool(
    "fieldOption.reorder",
    "settings",
    "ACTION",
    "field_options.manage",
    "排序字段选项",
    "调整字典项顺序。",
    "FIELD_OPTION_REORDERED",
  ),
  tool(
    "fieldOption.merge",
    "settings",
    "ACTION",
    "field_options.manage",
    "合并字段选项",
    "合并重复字典项。",
    "FIELD_OPTION_MERGED",
  ),
  tool(
    "codeRule.update",
    "settings",
    "ACTION",
    "settings.edit",
    "修改编号规则",
    "修改业务编号规则。",
    "CODE_RULE_SAVED",
  ),
  tool(
    "measureUnit.setDefault",
    "settings",
    "ACTION",
    "settings.edit",
    "设置默认单位",
    "设置租户默认计量单位。",
    "TENANT_MEASURE_UNITS_UPDATED",
  ),
  tool(
    "settings.updateSalesContact",
    "settings",
    "ACTION",
    "settings.edit",
    "更新业务员联系方式",
    "更新报价分享页名片。",
    "SALES_CONTACT_UPDATED",
  ),
  tool(
    "member.invite",
    "settings",
    "TERMINAL",
    "member.invite",
    "邀请成员",
    "邀请新成员，必须由人批准。",
    "MEMBERSHIP_INVITED",
  ),
  tool(
    "member.updateRole",
    "settings",
    "TERMINAL",
    "member.invite",
    "调整成员角色",
    "调整成员角色，必须由人批准。",
    "MEMBERSHIP_ROLE_CHANGED",
  ),
  tool(
    "member.updateDataScope",
    "settings",
    "TERMINAL",
    "member.invite",
    "调整数据范围",
    "调整成员数据范围，必须由人批准。",
    "MEMBERSHIP_SCOPE_CHANGED",
  ),
  tool(
    "member.disable",
    "settings",
    "TERMINAL",
    "member.invite",
    "停用成员",
    "停用成员，必须由人批准。",
  ),
];

export const AgentToolCatalogResponse = z.object({ tools: z.array(ToolDescriptor) }).strict();
export type AgentToolCatalogResponse = z.infer<typeof AgentToolCatalogResponse>;

export const TOOL_INDEX: ReadonlyMap<string, ToolDescriptor> = new Map(
  TOOL_CATALOG.map((descriptor) => [descriptor.toolKey, descriptor]),
);

/** 是否需要确认卡：ACTION 与 TERMINAL 必须先建卡。 */
export function requiresConfirmation(descriptor: ToolDescriptor): boolean {
  return descriptor.writeLevel === "ACTION" || descriptor.writeLevel === "TERMINAL";
}
