import { z } from "zod";
import { EntityId, JsonValueSchema, Timestamp } from "./domain";

/**
 * 报价分享契约（E3 客户报价链接页，T0 冻结）。
 *
 * 安全铁律：数据库只存 `tokenHash`，明文 token 只在创建那一刻返回；
 * 客户视图绝不包含成本 / 毛利 / 内部备注 / 其他客户。
 */

/**
 * 分享事实事件类型。
 *
 * `GENERATED` / `COPIED` / `SENT` 是 C-001 冻结后追加的三类事实，**只追加**：
 * 既有 5 类不改名、不删除，历史行不回填——事实缺失即不计（契约「兼容与迁移」）。
 *
 * - `GENERATED`：生成链接成功时与 `quote_shares` 同事务写入，每链接一条；
 * - `COPIED` / `SENT`：仍为计划态，接口与前端入口待 ui 增量后启用，先占枚举位。
 *
 * 三类都不计入访问次数与独立访客（统计口径见 C-001「统计口径」）。
 */
export const QuoteShareEventType = z.enum([
  "GENERATED",
  "COPIED",
  "SENT",
  "VIEWED",
  "PDF_DOWNLOADED",
  "ACCEPTED",
  "QUESTION_ASKED",
  "REVOKED",
]);
export type QuoteShareEventType = z.infer<typeof QuoteShareEventType>;

/**
 * 客户留言投递状态（`quote_share_message_outbox.status`）。
 *
 * `PENDING` → `DELIVERED` 成功；重试耗尽转 `DEAD` 并告警。
 * 投递失败**不删**事件与投递行，只退避重试（契约「客户留言投递」）。
 */
export const QuoteShareMessageDeliveryStatus = z.enum(["PENDING", "DELIVERED", "DEAD"]);
export type QuoteShareMessageDeliveryStatus = z.infer<typeof QuoteShareMessageDeliveryStatus>;

/**
 * 留言投递行的只读读模型（`quote_share_message_outbox`）。
 *
 * 刻意**不含**留言正文：正文是 `QUESTION_ASKED` 事件 `meta.message` 的唯一归属，
 * 投递表只存路由与投递状态，复制正文会让两处事实漂移。
 */
export const QuoteShareMessageDelivery = z
  .object({
    id: EntityId,
    tenantId: EntityId,
    /** 投递对应的留言事实；一条留言一条投递行。 */
    eventId: EntityId,
    shareId: EntityId,
    customerId: EntityId,
    /** 收件业务员，取 `quote_shares.created_by`。 */
    assigneeId: z.string().min(1).max(128),
    /** 按行提问的行号；整单提问时为 null。 */
    lineIndex: z.number().int().nonnegative().nullable(),
    status: QuoteShareMessageDeliveryStatus,
    /** 失败次数，≥0。 */
    attempts: z.number().int().nonnegative(),
    nextAttemptAt: Timestamp,
    /** 机器可读失败码；未失败时为 null。 */
    lastError: z.string().max(500).nullable(),
    deliveredAt: Timestamp.nullable(),
    createdAt: Timestamp,
  })
  .strict();
export type QuoteShareMessageDelivery = z.infer<typeof QuoteShareMessageDelivery>;

/**
 * 发送时的联系人快照：联系人后来改名 / 归档，时间线仍能显示「发给 周敏（采购）」。
 * 只存姓名与邮箱，不存手机 —— 分享链接本身不需要手机，快照也不该扩大 PII 面。
 */
export const QuoteShareContactSnapshot = z
  .object({
    name: z.string().min(1).max(255),
    email: z.string().max(255).nullable(),
  })
  .strict();
export type QuoteShareContactSnapshot = z.infer<typeof QuoteShareContactSnapshot>;

export const QuoteShare = z
  .object({
    id: EntityId,
    tenantId: EntityId,
    quoteId: EntityId,
    /** 分享给哪位联系人；历史行 / 未指定时为 null，此时看快照。 */
    contactId: EntityId.nullable().default(null),
    contactSnapshot: QuoteShareContactSnapshot.nullable().default(null),
    /** 分享时锁定的报价版本号。 */
    version: z.number().int().positive(),
    tokenHash: z.string().min(32).max(128),
    expiresAt: Timestamp,
    requirePhoneTail: z.boolean(),
    allowPdf: z.boolean(),
    revokedAt: Timestamp.nullable(),
    createdBy: z.string().min(1).max(128),
    createdAt: Timestamp,
  })
  .strict();
export type QuoteShare = z.infer<typeof QuoteShare>;

export const QuoteShareEvent = z
  .object({
    id: EntityId,
    tenantId: EntityId,
    shareId: EntityId,
    event: QuoteShareEventType,
    meta: JsonValueSchema.nullable(),
    ipHash: z.string().max(128).nullable(),
    uaHash: z.string().max(128).nullable(),
    createdAt: Timestamp,
  })
  .strict();
export type QuoteShareEvent = z.infer<typeof QuoteShareEvent>;

export const CreateQuoteShareInput = z
  .object({
    quoteId: EntityId,
    /** 1–90 天；缺省跟随报价有效期（桌面默认），移动端仍可显式传 14。 */
    expiresInDays: z.number().int().min(1).max(90).optional(),
    requirePhoneTail: z.boolean().default(false),
    allowPdf: z.boolean().default(true),
    /** 收件联系人（必须属于这张报价的客户）；不给则由服务端按采购→主联系人推导。 */
    contactId: EntityId.optional(),
  })
  .strict();
export type CreateQuoteShareInput = z.infer<typeof CreateQuoteShareInput>;

/** 创建分享的返回：明文 token 只出现这一次。 */
export const CreatedQuoteShare = z
  .object({
    share: QuoteShare,
    token: z.string().min(32).max(256),
    url: z.string().url(),
  })
  .strict();
export type CreatedQuoteShare = z.infer<typeof CreatedQuoteShare>;

export const RevokeQuoteShareInput = z.object({ shareId: EntityId }).strict();
export type RevokeQuoteShareInput = z.infer<typeof RevokeQuoteShareInput>;

/**
 * 租户级报价链接开关（`tenants.settings.quoteSharingEnabled`）。
 *
 * 未写入时视为开启：存量租户不需要迁移，只有显式关闭才会让公开面立刻失效。
 * 关闭后已生成的链接也立即失效 —— 开关必须参与每次公开请求的判定，不能只挡新建。
 */
export const QuoteSharingSettings = z
  .object({
    enabled: z.boolean(),
  })
  .strict();
export type QuoteSharingSettings = z.infer<typeof QuoteSharingSettings>;

export const UpdateQuoteSharingSettingsInput = z
  .object({
    enabled: z.boolean(),
  })
  .strict();
export type UpdateQuoteSharingSettingsInput = z.infer<typeof UpdateQuoteSharingSettingsInput>;

/** 客户视图（公开路由）——刻意只含客户可见字段。 */
export const CustomerQuoteView = z
  .object({
    quoteNumber: z.string().min(1).max(64),
    tenantName: z.string().min(1).max(255),
    customerName: z.string().min(1).max(255),
    currency: z.enum(["CNY", "USD", "EUR", "HKD"]),
    lines: z.array(
      z
        .object({
          description: z.string().min(1).max(255),
          quantity: z.number().positive(),
          unit: z.enum(["meter", "kilogram", "yard", "piece"]),
          unitPriceAmount: z.number().int().nonnegative(),
          lineTotalAmount: z.number().int().nonnegative(),
        })
        .strict(),
    ),
    subtotalAmount: z.number().int().nonnegative(),
    totalAmount: z.number().int().nonnegative(),
    expiresAt: Timestamp,
    allowPdf: z.boolean(),
  })
  .strict();
export type CustomerQuoteView = z.infer<typeof CustomerQuoteView>;

/**
 * 客户页的销售名片：实名 + 脱敏电话 + 微信二维码（可选）。
 * 来源于租户配置 `tenants.settings.salesContact`，只输出脱敏后的电话。
 */
export const CustomerSalesContact = z
  .object({
    name: z.string().min(1).max(255),
    phoneMasked: z.string().max(64).nullable(),
    wechatQrUrl: z.string().url().nullable(),
  })
  .strict();
export type CustomerSalesContact = z.infer<typeof CustomerSalesContact>;

/**
 * 客户页的完整读取模型：客户视图 + 页面级元数据。
 * `view` 之外的字段都只描述「这条链接」本身，不携带任何内部业务数据。
 */
export const CustomerQuotePage = z
  .object({
    view: CustomerQuoteView,
    acceptedAt: Timestamp.nullable(),
    remainingDays: z.number().int().nonnegative(),
    requirePhoneTail: z.boolean(),
    salesContact: CustomerSalesContact.nullable(),
    terms: z.string().max(2000).nullable(),
  })
  .strict();
export type CustomerQuotePage = z.infer<typeof CustomerQuotePage>;

/** 客户接受报价：只产生成交意向，不改账本。手机尾号按分享设置可选校验。 */
export const CustomerAcceptQuoteInput = z
  .object({
    phoneTail: z
      .string()
      .regex(/^\d{4}$/, "手机尾号必须是 4 位数字")
      .optional(),
  })
  .strict();
export type CustomerAcceptQuoteInput = z.infer<typeof CustomerAcceptQuoteInput>;

export const CustomerAcceptQuoteResult = z
  .object({
    acceptedAt: Timestamp,
    alreadyAccepted: z.boolean(),
    /** 接受 ≠ 合同：前端必须原样展示这句提示。 */
    nextStep: z.string().min(1).max(255),
  })
  .strict();
export type CustomerAcceptQuoteResult = z.infer<typeof CustomerAcceptQuoteResult>;

/** 客户在任意行留言提问（进入业务员/小织的消息队列）。 */
export const CustomerAskQuestionInput = z
  .object({
    message: z.string().trim().min(1).max(1000),
    lineIndex: z.number().int().nonnegative().nullable().optional(),
  })
  .strict();
export type CustomerAskQuestionInput = z.infer<typeof CustomerAskQuestionInput>;

export const CustomerAskQuestionResult = z
  .object({
    eventId: EntityId,
    createdAt: Timestamp,
  })
  .strict();
export type CustomerAskQuestionResult = z.infer<typeof CustomerAskQuestionResult>;

/**
 * 客户侧可读的失败原因。
 *
 * HTTP 状态由控制器按错误码固定映射，与 `apps/api/src/http/shares.controllers.ts`
 * 的 `STATUS_BY_CODE` 逐条一致；权威口径见 `contracts/C-001.md` 的「公开错误码」表：
 *
 * - `INVALID_LINK` → 404：token 不匹配、分享不存在、开关关闭、报价非 `SENT`
 * - `EXPIRED` / `REVOKED` → 410：曾存在且已失效
 * - `PHONE_TAIL_REQUIRED` / `PHONE_TAIL_MISMATCH` → 400：尾号校验属入参错误，不是权限拒绝
 * - `INVALID_INPUT` → 400：入参未通过 schema 校验
 * - `PDF_DISABLED` → 403：链接未开放 PDF 下载
 */
export const QuoteLinkErrorCode = z.enum([
  "INVALID_LINK",
  "INVALID_INPUT",
  "EXPIRED",
  "REVOKED",
  "PHONE_TAIL_REQUIRED",
  "PHONE_TAIL_MISMATCH",
  "PDF_DISABLED",
]);
export type QuoteLinkErrorCode = z.infer<typeof QuoteLinkErrorCode>;

export const QuoteLinkError = z
  .object({
    ok: z.literal(false),
    error: z
      .object({
        code: QuoteLinkErrorCode,
        message: z.string().min(1).max(500),
      })
      .strict(),
  })
  .strict();
export type QuoteLinkError = z.infer<typeof QuoteLinkError>;

/** 业务员看到的单条分享访问数据：谁看了、看几次、接受没有、问了什么。 */
export const QuoteShareQuestion = z
  .object({
    eventId: EntityId,
    message: z.string().min(1).max(1000),
    lineIndex: z.number().int().nonnegative().nullable(),
    createdAt: Timestamp,
  })
  .strict();
export type QuoteShareQuestion = z.infer<typeof QuoteShareQuestion>;

export const QuoteShareStats = z
  .object({
    shareId: EntityId,
    quoteId: EntityId,
    version: z.number().int().positive(),
    /** 明文 token 只在创建时返回一次，事后无法还原，因此这里通常为 null。 */
    url: z.string().url().nullable(),
    createdAt: Timestamp,
    expiresAt: Timestamp,
    revokedAt: Timestamp.nullable(),
    requirePhoneTail: z.boolean(),
    allowPdf: z.boolean(),
    viewCount: z.number().int().nonnegative(),
    uniqueVisitors: z.number().int().nonnegative(),
    pdfDownloadCount: z.number().int().nonnegative(),
    questionCount: z.number().int().nonnegative(),
    acceptedAt: Timestamp.nullable(),
    lastViewedAt: Timestamp.nullable(),
    lastActivityAt: Timestamp.nullable(),
    questions: z.array(QuoteShareQuestion),
  })
  .strict();
export type QuoteShareStats = z.infer<typeof QuoteShareStats>;

export const QuoteShareStatsList = z
  .object({
    quoteId: EntityId,
    shares: z.array(QuoteShareStats),
  })
  .strict();
export type QuoteShareStatsList = z.infer<typeof QuoteShareStatsList>;

/**
 * 事项时间线投影的来源标记（`item_timeline_events.source`）。
 *
 * 当前只有「客户留言」一种；用枚举钉住，而不是自由文本——
 * 来源列是未来区分时间线事件种类的依据，值域放开就再也收不回来了。
 */
export const ItemTimelineSource = z.enum(["QUOTE_SHARE_QUESTION"]);
export type ItemTimelineSource = z.infer<typeof ItemTimelineSource>;

/**
 * 事项时间线投影行（`item_timeline_events`）。
 *
 * 小织收件箱读的是**同一批行**：按 `(tenant_id, event_id)` JOIN 投递队列且
 * `status='DELIVERED'`。所以字段集与投影行一致，只是「哪一行入选」由投递状态决定，
 * 投递中 / 失败的行不进收件箱。
 *
 * 刻意不含留言正文：正文唯一归属是 `QUESTION_ASKED` 事件 `meta.message`。
 */
export const ItemTimelineEvent = z
  .object({
    id: EntityId,
    tenantId: EntityId,
    /** 留言事实幂等键；租户内唯一。 */
    eventId: EntityId,
    /** 挂载到事项；报价无 itemId 时为 null，此时只在收件箱可见。 */
    itemId: EntityId.nullable(),
    /** 来源分享链接。 */
    shareId: EntityId,
    /** 留言客户。 */
    customerId: EntityId,
    /** 收件业务员（成员 ID 快照）。 */
    assigneeId: z.string().min(1).max(128),
    /** 按行提问的行号；整单提问时为 null。 */
    lineIndex: z.number().int().nonnegative().nullable(),
    source: ItemTimelineSource,
    /** 事实时间（`QUESTION_ASKED` 的发生时间），不是投影落库时间。 */
    createdAt: Timestamp,
    /** 标记已处理的时间；null 即未读 / 未处理。 */
    handledAt: Timestamp.nullable(),
    /** 标记人；与 `handledAt` 同一动作写入。 */
    handledBy: z.string().max(128).nullable(),
  })
  .strict();
export type ItemTimelineEvent = z.infer<typeof ItemTimelineEvent>;

/**
 * 标记已处理（`POST /api/messages/:eventId/handle`）的响应载荷（C-001 v7）。
 *
 * 字段名与收件箱行完全一致 —— 直接复用 `ItemTimelineEvent`，不另造一套名字；
 * 只把两列收紧为非空：标记动作返回时一定有 `handledAt` / `handledBy`，
 * 幂等重放返回的是**首次**值，不是本次请求时间。
 */
export const MessageHandledResult = z
  .object({
    ok: z.literal(true),
    data: ItemTimelineEvent.extend({
      handledAt: Timestamp,
      handledBy: z.string().min(1).max(128),
    }),
  })
  .strict();
export type MessageHandledResult = z.infer<typeof MessageHandledResult>;

/**
 * 收件箱读模型的一行（`GET /api/messages/inbox`，C-001「小织收件箱」）。
 *
 * 不是 `ItemTimelineEvent` 的别名：收件箱要把「客户问了什么、谁问的、跳到哪」
 * 一次给全，前端才不用为每行再打三次接口。正文不落在投影行里，服务端按
 * `(tenant_id, event_id)` JOIN 留言事件取出 `meta.message`——只读，不复制。
 *
 * `canHandle` 由服务端判定（收件人本人 + `quote.write`），前端不推角色：
 * 数据范围内能被读到但不可代标的行只读展示，不给一个点了必 403 的按钮。
 */
export const InboxMessage = z
  .object({
    /** 投影行 id，列表 key。 */
    id: EntityId,
    /** 留言事实幂等键；标记已处理用它。 */
    eventId: EntityId,
    customerId: EntityId,
    /** 客户名称，用于「谁问的」与跳转文案。 */
    customerName: z.string().min(1).max(255),
    /** 挂载事项；报价无 itemId 时为 null，此时行只能停留在收件箱。 */
    itemId: EntityId.nullable(),
    /** 事项当前阶段文案；`itemId` 为空时为 null，仅作跳转标签。 */
    itemStage: z.string().max(64).nullable(),
    /** 按行提问的行号；整单提问时为 null。 */
    lineIndex: z.number().int().nonnegative().nullable(),
    /** 客户留言正文（≤1000 字）；界面折叠为摘要，展开看全文。 */
    message: z.string().max(1000),
    /** 事实时间（`QUESTION_ASKED` 发生时间），不是投影落库时间。 */
    createdAt: Timestamp,
    /** 未处理列表里恒为 null；保留字段让「已处理」复用同一形状。 */
    handledAt: Timestamp.nullable(),
    /** 当前 actor 是否能标记这一行（收件人本人 + `quote.write`）。 */
    canHandle: z.boolean(),
  })
  .strict();
export type InboxMessage = z.infer<typeof InboxMessage>;

/** `GET /api/messages/inbox` 的响应：只含当前 actor 的未处理行，按事实时间倒序。 */
export const InboxMessageList = z
  .object({
    messages: z.array(InboxMessage),
  })
  .strict();
export type InboxMessageList = z.infer<typeof InboxMessageList>;
