import {
  customers as customersTable,
  DEFAULT_TENANT_ID,
  items as itemsTable,
  orderShipments as orderShipmentsTable,
  orders as ordersTable,
  quoteShares as quoteSharesTable,
  quotes as quotesTable,
  receivables as receivablesTable,
  sampleShipments as sampleShipmentsTable,
} from "@weave-order/db";
import type { Db } from "@weave-order/db";
import type { AuditAction, AuditLogEntry } from "@weave-order/schema";
import { and, eq } from "drizzle-orm";
import {
  createEmbeddingProviderFromEnv,
  createImageEmbeddingProviderFromEnv,
} from "../platform/embedding";
import type { EmbeddingProvider, ImageEmbeddingProvider } from "../platform/embedding";
import { createCaptionerFromEnv } from "../platform/caption";
import { loadEnv } from "../platform/env";
import { createPrintCenter } from "./print";
import type { PrintCenter } from "./print";
import { createOcrGatewayFromEnv } from "../platform/ocr";
import type { OcrGateway } from "../platform/ocr";
import { createObjectStorageFromEnv } from "../platform/storage";
import type { ObjectStorage } from "../platform/storage";
import { objectUrl } from "../platform/thumbnail";
import { AccessService } from "./access.service";
import { AgentConfirmationService } from "./agent-confirmations.service";
import type { AgentConfirmationScopeCheck } from "./agent-confirmations.service";
import { AgentSessionService } from "./agent-sessions.service";
import { AgentToolService } from "./agent-tools.service";
import { AgentTurnService } from "./agent-turn.service";
import { createAgentExecutors } from "../tools/agent-executors";
import { countAuditLog, listAuditLog, listBusinessAuditLog } from "./audit";
import { AuditLogService } from "./audit-log.service";
import type { AuditCountFilter } from "./audit";
import { KernelError } from "./errors";
import { isOwnerInScope } from "./data-scope";
import { LlmSettingsService } from "./llm-settings.service";
import { QuotePricingService } from "./quote-pricing.service";
import { UsageService } from "./usage.service";
import { ContactService } from "./contacts.service";
import { CustomerService } from "./customers.service";
import { CodeNumberService } from "./code-number.service";
import { CompositionService } from "./composition.service";
import { FieldOptionsService } from "./field-options.service";
import { ImportService } from "./import.service";
import { InboundRepliesService } from "./inbound-replies.service";
import { InboundService } from "./inbound.service";
import { IntentService } from "./intents.service";
import { ItemService } from "./items.service";
import { MeasureUnitsService } from "./measure-units.service";
import { OrderService } from "./orders.service";
import { OrderShipmentService } from "./order-shipments.service";
import { OnboardingStateService } from "./onboarding-state.service";
import { PricingService } from "./pricing.service";
import { QuoteService } from "./quotes.service";
import { ReceivableService } from "./receivables.service";
import { OpportunityService } from "./opportunities.service";
import { RevisionService } from "./revisions.service";
import { ResourceFieldService } from "./resource-fields.service";
import { ImageIndexService } from "./image-index.service";
import { MediaMaintenanceService } from "./media-maintenance.service";
import { SampleImageService } from "./sample-images.service";
import { SampleIndexService } from "./sample-index.service";
import { SampleThumbService } from "./sample-thumbs.service";
import { SampleService } from "./samples.service";
import { SearchService } from "./search.service";
import { ShareDeliveryService } from "./share-delivery.service";
import { ShareService } from "./shares.service";
import { ShipmentService } from "./shipments.service";
import { TenancyService } from "./tenancy.service";
import { WorkbenchService } from "./workbench.service";

export interface KernelOptions {
  /**
   * 内核绑定的租户。网关为每个已认证请求创建一个绑定了 tenantId 的内核；
   * 未传时退回默认演示租户（仅本地演示 / 单租户脚本）。
   */
  tenantId?: string;
  /** 客户报价链接签名密钥；缺省读 `QUOTE_SHARE_SECRET`。 */
  shareSecret?: string;
  /** 客户报价页站点根地址；缺省读 `PUBLIC_APP_URL`。 */
  publicAppUrl?: string;
  /** 对象存储；缺省按环境变量创建。测试可注入假实现，避免真实网络。 */
  storage?: ObjectStorage;
  /** 合并预览 / 撤销票据的签名密钥；缺省回落到 QUOTE_SHARE_SECRET 或本地固定值。 */
  mergeSecret?: string;
  /** 图像 embedding provider；缺省按环境变量创建（默认 local-stub，无 key 可跑）。 */
  imageEmbedder?: ImageEmbeddingProvider;
  /** OCR 网关；缺省按环境变量创建（未配 key 时显式不可用，不返回假字段）。 */
  ocrGateway?: OcrGateway;
  /** 送模型前的缩图长边（0 = 关闭）。单测用假图片时需要关掉。 */
  imageEmbeddingMaxEdge?: number;
}

/**
 * 确定性内核的对外形状。
 *
 * 显式列出，避免 `ReturnType<typeof createKernel>` 在装配工具运行时时形成
 * 自引用类型推断；领域服务仍然是业务表的唯一写入者。
 */
export interface Kernel {
  tenantId: string;
  access: AccessService;
  fieldOptions: FieldOptionsService;
  resourceFields: ResourceFieldService;
  codeNumber: CodeNumberService;
  customers: CustomerService;
  contacts: ContactService;
  samples: SampleService;
  sampleIndex: SampleIndexService;
  sampleImages: SampleImageService;
  thumbs: SampleThumbService;
  mediaMaintenance: MediaMaintenanceService;
  imageIndex: ImageIndexService;
  pricing: PricingService;
  shipments: ShipmentService;
  quotes: QuoteService;
  orders: OrderService;
  orderShipments: OrderShipmentService;
  receivables: ReceivableService;
  opportunities: OpportunityService;
  workbench: WorkbenchService;
  revisions: RevisionService;
  search: SearchService;
  importing: ImportService;
  tenancy: TenancyService;
  quotePricing: QuotePricingService;
  llmSettings: LlmSettingsService;
  usage: UsageService;
  intent: IntentService;
  agentSessions: AgentSessionService;
  agentConfirmations: AgentConfirmationService;
  agentTools: AgentToolService;
  agentTurns: AgentTurnService;
  items: ItemService;
  inbound: InboundService;
  onboardingState: OnboardingStateService;
  inboundReplies: InboundRepliesService;
  shares: ShareService;
  shareDelivery: ShareDeliveryService;
  print: PrintCenter;
  measureUnits: MeasureUnitsService;
  auditLog: AuditLogService;
  audit: {
    list: (limit?: number, entityId?: string) => Promise<AuditLogEntry[]>;
    businessEvents: (limit: number, actions: AuditAction[]) => Promise<AuditLogEntry[]>;
    count: (filter: AuditCountFilter) => Promise<number>;
  };
}

/**
 * 确定性内核的唯一装配入口。
 *
 * 这里的每个 service 都是业务表的唯一写入者；工具层只能拿到这个对象，
 * 拿不到 Db / 连接池，因此不存在「绕过内核改账本」的编码路径。
 *
 * 多租户：`db` 必须是已设置 `app.tenant_id` 的会话连接（生产），
 * 或 owner 连接（迁移 / 平台控制面）。绑定租户用于写 tenant_id 与审计。
 */
export function createKernel(
  db: Db,
  embedder?: EmbeddingProvider,
  options: KernelOptions = {},
): Kernel {
  const tenantId = options.tenantId ?? DEFAULT_TENANT_ID;
  const env = loadEnv();
  // 默认 provider 由环境变量决定；显式注入（测试/演示）优先。
  const activeEmbedder =
    embedder ?? createEmbeddingProviderFromEnv(env, process.env.DASHSCOPE_API_KEY);
  // 图像向量与文本向量是两套模型：不同空间、不同表、不同阈值。
  const activeImageEmbedder =
    options.imageEmbedder ??
    createImageEmbeddingProviderFromEnv(env, process.env.DASHSCOPE_API_KEY);
  const fieldOptions = new FieldOptionsService(db, tenantId);
  // 成分解析要查原料字典，所以排在 fieldOptions 之后。
  const composition = new CompositionService(fieldOptions);
  const resourceFields = new ResourceFieldService(db, tenantId, composition);
  const codeNumber = new CodeNumberService(db, tenantId);
  const mergeSecret =
    options.mergeSecret ??
    process.env.MERGE_UNDO_SECRET ??
    env.QUOTE_SHARE_SECRET ??
    "weave-order-local-merge-secret";
  const customers = new CustomerService(
    db,
    tenantId,
    fieldOptions,
    resourceFields,
    mergeSecret,
    codeNumber,
  );
  const contacts = new ContactService(db, tenantId, customers);
  const storage = options.storage ?? createObjectStorageFromEnv(env);
  const sampleImages = new SampleImageService(db, tenantId, storage, env);
  const thumbs = new SampleThumbService(db, tenantId, storage);
  const mediaMaintenance = new MediaMaintenanceService(db, tenantId, storage, thumbs);
  const sampleIndex = new SampleIndexService(db, activeEmbedder, tenantId);
  const imageMaxEdge = options.imageEmbeddingMaxEdge ?? env.IMAGE_EMBEDDING_MAX_EDGE;
  const imageIndex = new ImageIndexService(db, activeImageEmbedder, tenantId, storage, {
    maxEdge: imageMaxEdge,
  });
  const samples = new SampleService(
    db,
    activeEmbedder,
    tenantId,
    sampleImages,
    sampleIndex,
    imageIndex,
    thumbs,
    resourceFields,
    codeNumber,
    composition,
  );
  const pricing = new PricingService(db, tenantId);
  const shipments = new ShipmentService(db, customers, tenantId, codeNumber);
  const quotePricing = new QuotePricingService(customers, samples, pricing);
  const quotes = new QuoteService(
    db,
    customers,
    samples,
    pricing,
    quotePricing,
    tenantId,
    codeNumber,
  );
  const orders = new OrderService(db, customers, pricing, tenantId, codeNumber);
  const orderShipments = new OrderShipmentService(db, tenantId);
  const receivables = new ReceivableService(db, tenantId);
  const opportunities = new OpportunityService(db, tenantId);
  const workbench = new WorkbenchService(
    db,
    orders,
    customers,
    orderShipments,
    shipments,
    receivables,
    tenantId,
  );
  const revisions = new RevisionService(db, tenantId);
  const captioner = createCaptionerFromEnv(
    env,
    env.CAPTION_FALLBACK,
    env.IMAGE_EMBEDDING_API_KEY ?? process.env.DASHSCOPE_API_KEY,
  );
  const search = new SearchService(
    db,
    activeEmbedder,
    tenantId,
    sampleImages,
    env.SEARCH_SEMANTIC_MIN_SCORE,
    {
      index: imageIndex,
      embedder: activeImageEmbedder,
      captioner,
      minSimilarity: env.SEARCH_IMAGE_MIN_SIMILARITY,
      textMinSimilarity: env.SEARCH_IMAGE_TEXT_MIN_SIMILARITY,
      maxEdge: imageMaxEdge,
    },
  );
  const importing = new ImportService(db, customers, samples, sampleIndex, tenantId);
  const tenancy = new TenancyService(db);
  const access = new AccessService(db);
  const llmSettings = new LlmSettingsService(db, tenantId);
  const usage = new UsageService(db, tenantId);
  const intents = new IntentService(db, tenantId);
  // C-004：专属会话只属于创建人；保留期默认 180 天。
  const agentSessions = new AgentSessionService(db, tenantId, intents, 180);
  const items = new ItemService(db, tenantId, mergeSecret);
  const inbound = new InboundService(db, tenantId, {
    ocr: options.ocrGateway ?? createOcrGatewayFromEnv(env),
    storage,
    intents,
    customers,
    samples,
    items,
  });
  const onboardingState = new OnboardingStateService(db, tenantId);
  const inboundReplies = new InboundRepliesService(db, tenantId, {
    retentionDays: env.INBOUND_RAW_RETENTION_DAYS,
    resolveImageUrl: async (objectKey) => {
      const url = await objectUrl(env, storage, objectKey);
      if (!url) {
        throw new KernelError("KERNEL_REJECTED", "对象存储未配置，无法读取截图", {
          reason: "MEDIA_STORAGE_UNAVAILABLE",
        });
      }
      return url;
    },
  });
  const shares = new ShareService(db, tenantId, {
    secret: options.shareSecret ?? env.QUOTE_SHARE_SECRET,
    publicAppUrl: options.publicAppUrl ?? env.PUBLIC_APP_URL,
  });
  // 留言投递的消费端 + 收件箱读模型；worker 与读路径共用同一套口径。
  const shareDelivery = new ShareDeliveryService(db, tenantId);
  const print = createPrintCenter(db, tenantId, {
    shareSecret: options.shareSecret ?? env.QUOTE_SHARE_SECRET,
    publicAppUrl: options.publicAppUrl ?? env.PUBLIC_APP_URL,
  });
  const auditLogRead = new AuditLogService(db, tenantId, storage);
  const measureUnits = new MeasureUnitsService(db, tenantId);

  // C-004：批准前按目标单据的客户归属复核一次数据范围。
  // 人类审批人的 OWN/TEAM 范围不能因为卡是指派给他的就被放大；越权时整笔拒绝，
  // 卡片保持 PENDING（校验发生在标记 APPROVED 之前）。
  const confirmationScopeCheck: AgentConfirmationScopeCheck = async (card, ctx, tx) => {
    if (ctx.actor.type !== "HUMAN" || !card.targetId) return;
    const targetId = card.targetId;
    let customerId: string | null = null;

    switch (card.action) {
      case "quote.confirm": {
        const rows = await tx
          .select({ customerId: quotesTable.customerId })
          .from(quotesTable)
          .where(and(eq(quotesTable.id, targetId), eq(quotesTable.tenantId, tenantId)))
          .limit(1);
        customerId = rows[0]?.customerId ?? null;
        break;
      }
      case "sampleShipment.confirm": {
        const rows = await tx
          .select({ customerId: sampleShipmentsTable.customerId })
          .from(sampleShipmentsTable)
          .where(
            and(eq(sampleShipmentsTable.id, targetId), eq(sampleShipmentsTable.tenantId, tenantId)),
          )
          .limit(1);
        customerId = rows[0]?.customerId ?? null;
        break;
      }
      case "shipment.confirm": {
        const rows = await tx
          .select({ orderId: orderShipmentsTable.orderId })
          .from(orderShipmentsTable)
          .where(
            and(eq(orderShipmentsTable.id, targetId), eq(orderShipmentsTable.tenantId, tenantId)),
          )
          .limit(1);
        const orderId = rows[0]?.orderId;
        if (orderId) {
          const orderRows = await tx
            .select({ customerId: ordersTable.customerId })
            .from(ordersTable)
            .where(and(eq(ordersTable.id, orderId), eq(ordersTable.tenantId, tenantId)))
            .limit(1);
          customerId = orderRows[0]?.customerId ?? null;
        }
        break;
      }
      case "item.close": {
        const rows = await tx
          .select({ customerId: itemsTable.customerId })
          .from(itemsTable)
          .where(and(eq(itemsTable.id, targetId), eq(itemsTable.tenantId, tenantId)))
          .limit(1);
        customerId = rows[0]?.customerId ?? null;
        break;
      }
      case "payment.record": {
        const rows = await tx
          .select({ customerId: receivablesTable.customerId })
          .from(receivablesTable)
          .where(and(eq(receivablesTable.id, targetId), eq(receivablesTable.tenantId, tenantId)))
          .limit(1);
        customerId = rows[0]?.customerId ?? null;
        break;
      }
      case "quote.share.create": {
        // 目标可能是报价单，也可能没填 targetId；卡面 payload 里的 quoteId 同样可信。
        const payloadQuoteId = (card.payload as { quoteId?: unknown } | null)?.quoteId;
        const quoteId =
          targetId ?? (typeof payloadQuoteId === "string" ? payloadQuoteId : undefined);
        if (!quoteId) return;
        const rows = await tx
          .select({ customerId: quotesTable.customerId })
          .from(quotesTable)
          .where(and(eq(quotesTable.id, quoteId), eq(quotesTable.tenantId, tenantId)))
          .limit(1);
        customerId = rows[0]?.customerId ?? null;
        break;
      }
      case "quote.share.revoke": {
        const shareRows = await tx
          .select({ quoteId: quoteSharesTable.quoteId })
          .from(quoteSharesTable)
          .where(and(eq(quoteSharesTable.id, targetId), eq(quoteSharesTable.tenantId, tenantId)))
          .limit(1);
        const quoteId = shareRows[0]?.quoteId;
        if (!quoteId) return;
        const rows = await tx
          .select({ customerId: quotesTable.customerId })
          .from(quotesTable)
          .where(and(eq(quotesTable.id, quoteId), eq(quotesTable.tenantId, tenantId)))
          .limit(1);
        customerId = rows[0]?.customerId ?? null;
        break;
      }
      default:
        return;
    }

    // 单据已不存在时交给执行器报错，这里不抢先给「不在范围内」。
    if (!customerId) return;
    const owners = await tx
      .select({ ownerId: customersTable.ownerId })
      .from(customersTable)
      .where(and(eq(customersTable.id, customerId), eq(customersTable.tenantId, tenantId)))
      .limit(1);
    if (!(await isOwnerInScope(tx, ctx, tenantId, owners[0]?.ownerId ?? null))) {
      throw new KernelError("RESOURCE_NOT_FOUND", "确认卡指向的单据不在你的数据范围内");
    }
  };

  // C-004：确认卡批准后回到原内核契约。未登记执行器的动作显式 EXECUTOR_NOT_CONNECTED。
  const agentConfirmations = new AgentConfirmationService(
    db,
    tenantId,
    {
      "quote.confirm": async (card, ctx) => {
        const payload = (card.payload ?? {}) as unknown as { baseVersion?: unknown };
        return quotes.confirmDraft(
          requireConfirmationTarget(card.targetId),
          ctx,
          typeof payload.baseVersion === "number" ? payload.baseVersion : undefined,
          card.idempotencyKey ?? undefined,
        );
      },
      "sampleShipment.confirm": async (card, ctx) =>
        shipments.confirm(requireConfirmationTarget(card.targetId), ctx),
      "shipment.confirm": async (card, ctx) =>
        orderShipments.markShipped(requireConfirmationTarget(card.targetId), ctx),
      "item.close": async (card, ctx) =>
        items.complete(requireConfirmationTarget(card.targetId), ctx),
      "payment.record": async (card, ctx) => {
        const payload = (card.payload ?? {}) as unknown as Record<string, unknown>;
        return receivables.recordPayment(
          {
            ...payload,
            receivableId: requireConfirmationTarget(card.targetId),
            idempotencyKey: card.idempotencyKey ?? undefined,
          },
          ctx,
        );
      },
      "customer.merge": async (card, ctx) =>
        customers.merge(requireConfirmationTarget(card.targetId), card.payload ?? {}, ctx),
      "quote.share.create": async (card, ctx) => shares.createFromInput(card.payload ?? {}, ctx),
      "quote.share.revoke": async (card, ctx) =>
        shares.revoke(requireConfirmationTarget(card.targetId), ctx),
      "sample.archive": async (card, ctx) =>
        samples.archive(requireConfirmationTarget(card.targetId), ctx),
      "fieldOption.create": async (card, ctx) => fieldOptions.create(card.payload ?? {}, ctx),
      "fieldOption.rename": async (card, ctx) =>
        fieldOptions.rename(requireConfirmationTarget(card.targetId), card.payload ?? {}, ctx),
      "fieldOption.disable": async (card, ctx) =>
        fieldOptions.remove(requireConfirmationTarget(card.targetId), ctx),
      "fieldOption.restore": async (card, ctx) =>
        fieldOptions.restore(requireConfirmationTarget(card.targetId), ctx),
      "fieldOption.reorder": async (card, ctx) => fieldOptions.reorder(card.payload ?? {}, ctx),
      "fieldOption.merge": async (card, ctx) => fieldOptions.merge(card.payload ?? {}, ctx),
      "member.invite": async (card, ctx) => {
        const payload = (card.payload ?? {}) as unknown as Record<string, unknown>;
        const email = typeof payload.email === "string" ? payload.email : "";
        return tenancy.inviteMember(
          {
            tenantId,
            email,
            role: payload.role as never,
          },
          ctx,
        );
      },
      "member.updateRole": async (card, ctx) => {
        const payload = (card.payload ?? {}) as unknown as Record<string, unknown>;
        return tenancy.updateMembership(
          {
            tenantId,
            membershipId: requireConfirmationTarget(card.targetId),
            role: payload.role as never,
          },
          ctx,
        );
      },
      "member.updateDataScope": async (card, ctx) => {
        const payload = (card.payload ?? {}) as unknown as Record<string, unknown>;
        return tenancy.updateMembership(
          {
            tenantId,
            membershipId: requireConfirmationTarget(card.targetId),
            dataScope: payload.dataScope as never,
          },
          ctx,
        );
      },
      "member.disable": async (card, ctx) =>
        tenancy.setMembershipStatus(
          {
            tenantId,
            membershipId: requireConfirmationTarget(card.targetId),
            status: "DISABLED",
          },
          ctx,
        ),
      "member.restore": async (card, ctx) =>
        tenancy.setMembershipStatus(
          {
            tenantId,
            membershipId: requireConfirmationTarget(card.targetId),
            status: "ACTIVE",
          },
          ctx,
        ),
      "codeRule.update": async (card, ctx) => codeNumber.save(card.payload as never, ctx),
      "measureUnit.setDefault": async (card, ctx) => measureUnits.update(card.payload ?? {}, ctx),
      "settings.updateSalesContact": async (card, ctx) =>
        shares.updateSalesContact(card.payload ?? {}, ctx),
      "import.commit": async (card, ctx) => importing.execute(card.payload ?? {}, ctx),
      "print.job.create": async (card, ctx) =>
        (await print.jobs.enqueue(card.payload ?? {}, ctx)).job,
      "print.template.publish": async (card, ctx) =>
        print.templates.publishVersion(card.payload ?? {}, ctx),
      "resource.confirmAvailable": async (card, ctx) => {
        const payload = (card.payload ?? {}) as unknown as Record<string, unknown>;
        const resourceType = payload.resourceType === "sample" ? "sample" : "customer";
        return resourceFields.updateFields(
          resourceType,
          requireConfirmationTarget(card.targetId),
          { fields: payload.fields ?? [] },
          ctx,
        );
      },
    },
    confirmationScopeCheck,
  );

  // C-004：工具运行时。执行器只拿到内核对象，读写都回到领域服务；
  // 用惰性引用避免「内核 → 执行器 → 内核」的装配循环。
  let kernelRef: Kernel | null = null;
  const agentTools = new AgentToolService(
    db,
    tenantId,
    agentConfirmations,
    createAgentExecutors(() => {
      if (!kernelRef) {
        throw new KernelError("KERNEL_REJECTED", "内核尚未装配完成", {
          reason: "KERNEL_NOT_READY",
        });
      }
      return kernelRef;
    }),
  );
  const agentTurns = new AgentTurnService(agentSessions, agentTools);

  const kernel = {
    tenantId,
    access,
    fieldOptions,
    resourceFields,
    codeNumber,
    customers,
    contacts,
    samples,
    sampleIndex,
    sampleImages,
    thumbs,
    mediaMaintenance,
    imageIndex,
    pricing,
    shipments,
    quotes,
    orders,
    orderShipments,
    receivables,
    opportunities,
    workbench,
    revisions,
    search,
    importing,
    tenancy,
    quotePricing,
    llmSettings,
    usage,
    intent: intents,
    agentSessions,
    agentConfirmations,
    agentTools,
    agentTurns,
    items,
    inbound,
    onboardingState,
    inboundReplies,
    shares,
    shareDelivery,
    print,
    measureUnits,
    auditLog: auditLogRead,
    audit: {
      list: (limit?: number, entityId?: string) => listAuditLog(db, limit, tenantId, entityId),
      businessEvents: (limit: number, actions: AuditAction[]) =>
        listBusinessAuditLog(db, limit, tenantId, actions),
      count: (filter: AuditCountFilter) => countAuditLog(db, tenantId, filter),
    },
  };
  kernelRef = kernel;
  return kernel;
}

function requireConfirmationTarget(targetId: string | null): string {
  if (!targetId) {
    throw new KernelError("KERNEL_REJECTED", "确认卡缺少目标对象", {
      reason: "TARGET_MISSING",
    });
  }
  return targetId;
}

export { DEFAULT_TENANT_ID };
export { KernelError, isKernelError, errorChainMessage } from "./errors";
export { QuoteLinkError } from "./shares.service";
export { parseShareToken } from "./share-token";
export type { KernelContext } from "./audit";
export { mayViewCost } from "./mappers";
export { ownerScopeFilter, scopeWindowOf } from "./data-scope";
export type { EmbeddingProvider } from "../platform/embedding";
export { formatMoney } from "./money";
