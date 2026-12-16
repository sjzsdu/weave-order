import {
  DraftFieldInput,
  FieldKey,
  PricingScopeType,
  ResourceStatus,
  ResourceType,
  UpdateResourceFieldInput,
} from "@weave-order/schema";
import type { AgentDraftRef, JsonValue } from "@weave-order/schema";
import { KernelError } from "../kernel/errors";
import type { AuditLogQuery } from "../kernel/audit-log.service";
import type { Kernel, KernelContext } from "../kernel";
import type { AgentToolExecutor, AgentToolExecutors } from "../kernel/agent-tools.service";

/**
 * 模型常把「样品」「客户」这类对象名原样塞进 query，工具按字面做 ILIKE 就会返回 0 条。
 * 这些词是对象名而不是检索词：当成空查询，让「我有多少样品」这类问题能列出全部。
 */
const GENERIC_SEARCH_TERMS = new Set([
  "样品",
  "样板",
  "面料",
  "色卡",
  "客户",
  "全部",
  "所有",
  "列表",
  "样品列表",
  "客户列表",
  "所有样品",
  "全部样品",
  "所有面料",
  "全部面料",
  "所有客户",
  "全部客户",
  "all",
  "sample",
  "samples",
  "fabric",
  "customer",
  "customers",
]);

function searchKeyword(input: JsonValue | null): string | undefined {
  const raw = text(input, "query")?.trim();
  if (!raw) return undefined;
  return GENERIC_SEARCH_TERMS.has(raw.toLowerCase()) ? undefined : raw;
}

/**
 * 工具执行器注册表（C-004 §2.2）。
 *
 * 一次装配、按工具键派发：每个执行器只调用领域内核服务，不碰数据库，
 * 不复制金额与状态公式。未登记执行器的工具在运行时返回 `EXECUTOR_NOT_CONNECTED`，
 * 由会话显式展示「尚未接入」，而不是返回空成功。
 */
export function createAgentExecutors(getKernel: () => Kernel): AgentToolExecutors {
  const k = () => getKernel();

  const executors: Record<string, AgentToolExecutor> = {
    // 元工具
    "agent.searchTools": (input, ctx) => {
      const query = text(input, "query") ?? "";
      return Promise.resolve({ result: { tools: k().agentTools.catalog(ctx, query) } });
    },
    "agent.describeTool": (input, ctx) => {
      const toolKey = requireId(input, "toolKey");
      const tools = k().agentTools.catalog(ctx, toolKey);
      return Promise.resolve({
        result: { tool: tools.find((tool) => tool.toolKey === toolKey) ?? null },
      });
    },
    "agent.explainError": (input) => {
      const code = text(input, "errorCode") ?? "INTERNAL";
      const explanation = ERROR_EXPLANATIONS[code] ?? ERROR_EXPLANATIONS.INTERNAL;
      return Promise.resolve({ result: explanation });
    },

    // 客户与联系人
    "customer.search": async (input, ctx) => ({
      result: await k().customers.list({ query: searchKeyword(input), limit: limitOf(input) }, ctx),
    }),
    "customer.get360": async (input, ctx) => ({
      result: await k().customers.customer360(requireId(input, "customerId"), ctx),
    }),
    "customer.timeline": async (input, ctx) => ({
      result: await k().customers.customerTimeline(
        requireId(input, "customerId"),
        { limit: limitOf(input) },
        ctx,
      ),
    }),
    "contact.list": async (input, ctx) => ({
      result: await k().contacts.list(requireId(input, "customerId"), ctx),
    }),
    "customer.mergePreview": async (input, ctx) => ({
      result: await k().customers.previewMerge(
        requireId(input, "sourceCustomerId"),
        requireId(input, "targetCustomerId"),
        ctx,
      ),
    }),
    "customer.receivableBalance": async (input, ctx) => ({
      result: (await k().customers.customer360(requireId(input, "customerId"), ctx)).summary
        .receivableBalance,
    }),
    "contact.add": async (input, ctx) => ({
      result: await k().contacts.create(
        requireId(input, "customerId"),
        omit(input, "customerId"),
        ctx,
      ),
    }),
    "contact.update": async (input, ctx) => ({
      result: await k().contacts.update(
        requireId(input, "contactId"),
        omit(input, "contactId"),
        ctx,
      ),
    }),

    "customer.updateDraft": async (input, ctx) => {
      const customerId = requireId(input, "customerId");
      const customer = await k().customers.getById(customerId, ctx);
      if (customer.status !== "DRAFT") {
        throw new KernelError("KERNEL_REJECTED", "只有草稿客户可以修改", {
          reason: "CUSTOMER_NOT_DRAFT",
        });
      }
      return {
        result: await k().resourceFields.updateFields(
          "customer",
          customerId,
          { fields: fieldUpdatesOf(input) },
          ctx,
        ),
      };
    },

    // 样品
    "sample.search": async (input, ctx) => ({
      result: await k().samples.listPage(
        { query: searchKeyword(input), limit: limitOf(input) },
        ctx,
      ),
    }),
    "sample.get": async (input, ctx) => ({
      result: await k().samples.getById(requireId(input, "sampleId"), ctx.actor.role),
    }),
    "sample.findBySpec": async (input) => ({
      result: await k().search.searchBySpec(input ?? {}),
    }),
    "sample.findByImage": async (input) => ({
      result: await k().search.searchByImage(
        {
          mimeType: requireId(input, "mimeType"),
          base64: requireId(input, "base64"),
        },
        limitOf(input, 10),
      ),
    }),
    "sample.priceTiers": async (input, ctx) => {
      const sample = await k().samples.getById(requireId(input, "sampleId"), ctx.actor.role);
      return { result: { sampleId: sample.id, priceTiers: sample.priceTiers } };
    },
    "sample.shipmentHistory": async (input, ctx) => ({
      result: await k().shipments.listBySampleIds([requireId(input, "sampleId")], ctx),
    }),
    "sample.createDraft": async (input, ctx) => {
      const draft = await k().samples.createDraft(input ?? {}, ctx);
      return {
        result: draft,
        draftRef: { kind: "sample", id: draft.sample.id } satisfies AgentDraftRef,
      };
    },
    "sample.updateDraft": async (input, ctx) => ({
      result: await k().samples.update(requireId(input, "sampleId"), omit(input, "sampleId"), ctx),
    }),
    "sample.addImage": async (input, ctx) => ({
      result: await k().sampleImages.attach(input as never, ctx),
    }),
    "sample.setPrimaryImage": async (input, ctx) => ({
      result: await k().samples.update(
        requireId(input, "sampleId"),
        { primaryImageId: requireId(input, "imageId") },
        ctx,
      ),
    }),

    // 报价与寄样
    "quote.list": async (input, ctx) => ({
      result: await k().quotes.list(limitOf(input), ctx, {}),
    }),
    "quote.get": async (input, ctx) => ({
      result: await k().quotes.get(requireId(input, "quoteId"), ctx),
    }),
    "quote.history": async (input, ctx) => ({
      result: await k().quotes.get(requireId(input, "quoteId"), ctx),
    }),
    "quote.shareStats": async (input) => ({
      result: await k().shares.listForQuote(requireId(input, "quoteId")),
    }),
    "quote.createDraft": async (input, ctx) => {
      const draft = await k().quotes.generateDraft(input ?? {}, ctx);
      return {
        result: draft,
        draftRef: { kind: "quote", id: draft.id } satisfies AgentDraftRef,
      };
    },
    "quote.updateDraft": async (input, ctx) => ({
      result: await k().quotes.reviseDraft(input ?? {}, ctx),
    }),
    "quote.addLines": async (input, ctx) => ({
      result: await k().quotes.reviseDraft(input ?? {}, ctx),
    }),
    "quote.setExpiry": async (input, ctx) => ({
      result: await k().quotes.reviseDraft(input ?? {}, ctx),
    }),
    "quote.setRemarks": async (input, ctx) => ({
      result: await k().quotes.reviseDraft(input ?? {}, ctx),
    }),
    "quote.suggestPrice": async (input) => ({
      result: await k().quotePricing.suggestLinePrice(input ?? {}),
    }),
    "pricing.history": async (input, ctx) => {
      const scopeType = text(input, "scopeType");
      const scopeId = text(input, "scopeId");
      const page = await k().pricing.listPage(
        {
          ...(scopeType ? { scopeType: PricingScopeType.parse(scopeType) } : {}),
          ...(scopeId ? { scopeId } : {}),
        },
        ctx,
        { limit: limitOf(input, 20) },
      );
      return { result: page.policies };
    },
    "pricing.crossPerson": async (input, ctx) => ({
      result: await k().pricing.listCrossPerson(text(input, "scopeId") ?? undefined, ctx),
    }),
    "sampleShipment.createDraft": async (input, ctx) => {
      const shipment = await k().shipments.createDraft(input ?? {}, ctx);
      return {
        result: shipment,
        draftRef: { kind: "sampleShipment", id: shipment.id } satisfies AgentDraftRef,
      };
    },
    "sampleShipment.updateDraft": async (input, ctx) => {
      const shipmentId = requireId(input, "shipmentId");
      return {
        result: await k().shipments.updateDraft(shipmentId, omit(input, "shipmentId"), ctx),
      };
    },

    // 事项与工作台
    "item.list": async (input, ctx) => ({ result: await k().items.list(input ?? {}, ctx) }),
    "item.get": async (input) => ({ result: await k().items.getById(requireId(input, "itemId")) }),
    "item.timeline": async (input, ctx) => ({
      result: await k().items.timeline(requireId(input, "itemId"), ctx, limitOf(input, 50)),
    }),
    "workbench.summary": async (_input, ctx) => ({
      result: {
        resources: await k().workbench.resourceOverview(ctx),
        items: await k().items.list({ filter: "mine", limit: 20 }, ctx),
      },
    }),
    "item.create": async (input, ctx) => ({ result: await k().items.create(input ?? {}, ctx) }),
    "item.transition": async (input, ctx) => ({
      result: await k().items.transition(requireId(input, "itemId"), omit(input, "itemId"), ctx),
    }),

    // 订单与发货
    "order.list": async (input, ctx) => ({ result: await k().orders.list(limitOf(input), ctx) }),
    "order.get": async (input, ctx) => ({
      result: await k().orders.getById(requireId(input, "orderId"), ctx),
    }),
    "shipment.list": async (input) => ({
      result: await k().orderShipments.listByOrder(requireId(input, "orderId")),
    }),
    "shipment.get": async (input) => ({
      result: await k().orderShipments.getById(requireId(input, "shipmentId")),
    }),
    "box.list": async (input) => ({
      result: await k().print.views.listBoxes(requireId(input, "shipmentId")),
    }),
    "scan.list": async (input) => ({
      result: await k().print.views.listScans(requireId(input, "shipmentId"), limitOf(input)),
    }),
    "shipment.createDraft": async (input, ctx) => {
      const shipment = await k().orderShipments.create(input ?? {}, ctx);
      return {
        result: shipment,
        draftRef: { kind: "shipment", id: shipment.id } satisfies AgentDraftRef,
      };
    },
    "shipment.setAddress": async (input, ctx) => {
      const shipmentId = requireId(input, "shipmentId");
      return {
        result: await k().orderShipments.updateDraft(shipmentId, omit(input, "shipmentId"), ctx),
      };
    },
    "shipment.addBox": async (input, ctx) => ({
      result: await k().print.jobs.createBoxes(input ?? {}, ctx),
    }),

    // 应收与回款
    "receivable.list": async (input, ctx) => ({
      result: await k().receivables.list(limitOf(input), ctx),
    }),
    "receivable.get": async (input, ctx) => ({
      result: await k().receivables.getById(requireId(input, "receivableId"), ctx),
    }),
    "payment.list": async (input, ctx) => ({
      result: await k().receivables.listPayments(requireId(input, "receivableId"), ctx),
    }),
    "statement.preview": async (input, ctx) => ({
      result: await buildStatement(k(), input, ctx),
    }),
    "statement.buildPreview": async (input, ctx) => ({
      result: await buildStatement(k(), input, ctx),
    }),

    // 打印
    "print.template.list": async () => ({ result: await k().print.templates.list() }),
    "print.job.list": async (input) => ({
      result: await k().print.jobs.list({ limit: limitOf(input) }),
    }),
    "print.device.status": async () => ({ result: await k().print.devices.list() }),
    "print.job.preview": async (input, ctx) => ({
      result: await k().print.jobs.previewSampleLabel(
        requireId(input, "sampleId"),
        omit(input, "sampleId"),
        ctx.actor.id,
      ),
    }),

    // 资源与识别
    "resource.fieldSources": async (input) => {
      const type = ResourceType.parse(text(input, "resourceType"));
      const status = ResourceStatus.parse(text(input, "resourceStatus") ?? "DRAFT");
      return {
        result: await k().resourceFields.list(type, requireId(input, "resourceId"), status),
      };
    },
    "import.preview": async (input, ctx) => ({
      result: await k().importing.execute(input ?? {}, ctx, { preview: true }),
    }),
    "resource.listDrafts": async (input, ctx) => {
      const limit = limitOf(input, 20);
      const [customerRows, samplePage] = await Promise.all([
        k().customers.list({ draftOnly: true, limit }, ctx),
        k().samples.listPage({ status: "DRAFT", limit }, ctx),
      ]);
      // 只回列表所需的定位字段：草稿列表不需要把联系人电话/邮箱带进模型上下文。
      return {
        result: {
          customers: customerRows.map((row) => ({
            id: row.id,
            code: row.code,
            name: row.name,
            status: row.status,
            tier: row.tier,
          })),
          samples: samplePage.samples.map((row) => ({
            id: row.id,
            code: row.code,
            name: row.name,
            status: row.status,
          })),
        },
      };
    },
    "resource.proposeField": async (input, ctx) => {
      const type = ResourceType.parse(text(input, "resourceType") ?? "customer");
      return {
        result: await k().resourceFields.proposeFields(
          type,
          requireId(input, "resourceId"),
          draftFieldsOf(input),
          ctx,
        ),
      };
    },
    "reply.list": async (input) => ({
      result: await k().inboundReplies.listByCustomer(
        requireId(input, "customerId"),
        limitOf(input),
      ),
    }),
    "reply.ingest": async (input) => ({ result: await k().inboundReplies.ingest(input ?? {}) }),

    // 设置与成员
    "fieldOption.list": async (input) => {
      const parsed = FieldKey.safeParse(text(input, "fieldKey"));
      if (!parsed.success) {
        throw new KernelError("KERNEL_REJECTED", "未知字段键", { reason: "INVALID_INPUT" });
      }
      return { result: await k().fieldOptions.list(parsed.data, false) };
    },
    "member.list": async () => ({ result: await k().tenancy.listMemberships(k().tenantId) }),
    "settings.get": async () => ({ result: await k().tenancy.getTenant(k().tenantId) }),
    "audit.search": async (input, ctx) => ({
      result: await k().auditLog.list(toAuditQuery(input), ctx),
    }),
    "usage.credits": async () => ({ result: await k().usage.budgetStatus(null, null) }),

    // 客户草稿
    "customer.createDraft": async (input, ctx) => {
      const draft = await k().customers.createDraft(input ?? {}, ctx);
      return {
        result: draft,
        draftRef: { kind: "customer", id: draft.customer.id } satisfies AgentDraftRef,
      };
    },
  };

  return executors;
}

const ERROR_EXPLANATIONS: Record<string, { reason: string; next: string }> = {
  FORBIDDEN: {
    reason: "当前角色没有这个动作需要的能力。",
    next: "请有权限的成员操作，或先把确认卡转交给他。",
  },
  NOT_FOUND: {
    reason: "目标对象不存在，或不在你的数据范围内。",
    next: "确认对象是否已被归档，或联系管理员调整数据范围。",
  },
  VERSION_CONFLICT: {
    reason: "对象已被其他人修改，本次没有覆盖。",
    next: "刷新后基于最新版本重新发起。",
  },
  INVALID_INPUT: { reason: "入参缺少必填字段或格式不正确。", next: "补齐字段后重试。" },
  NEEDS_CONFIRMATION: {
    reason: "这个动作需要人确认后才能执行。",
    next: "打开确认卡，核对变更后批准或拒绝。",
  },
  CONFIRM_EXPIRED: {
    reason: "确认卡已超过 24 小时未处理。",
    next: "重新发起一次，会生成新的确认卡。",
  },
  CONFIRM_REJECTED: { reason: "确认卡已被拒绝，动作没有执行。", next: "修改参数后重新发起。" },
  TIMEOUT: { reason: "执行超时，结果未确认。", next: "先刷新查看对象当前状态，再决定是否重试。" },
  EXECUTOR_NOT_CONNECTED: { reason: "这个动作的执行器尚未接入。", next: "请到对应业务页面完成。" },
  QUOTA_EXCEEDED: {
    reason: "本租户的 AI 额度已用完。",
    next: "已生成的草稿与确认卡不受影响；额度恢复后再发起新请求。",
  },
  RATE_LIMITED: { reason: "请求过于频繁。", next: "稍后再试。" },
  INTERNAL: { reason: "服务内部错误。", next: "可以重试；持续失败请联系管理员。" },
};

function asRecord(input: JsonValue | null): Record<string, unknown> {
  return input !== null && typeof input === "object" && !Array.isArray(input) ? input : {};
}

function text(input: JsonValue | null, key: string): string | undefined {
  const value = asRecord(input)[key];
  return typeof value === "string" && value.length > 0 ? value : undefined;
}

function omit(input: JsonValue | null, key: string): Record<string, unknown> {
  const copy = { ...asRecord(input) };
  delete copy[key];
  return copy;
}

function fieldUpdatesOf(input: JsonValue | null) {
  return UpdateResourceFieldInput.array().parse(asRecord(input).fields ?? []);
}

function draftFieldsOf(input: JsonValue | null): DraftFieldInput[] {
  return DraftFieldInput.array().parse(asRecord(input).fields ?? []);
}

function requireId(input: JsonValue | null, key: string): string {
  const value = text(input, key);
  if (!value) {
    throw new KernelError("KERNEL_REJECTED", `缺少必填字段 ${key}`, { reason: "INVALID_INPUT" });
  }
  return value;
}

function limitOf(input: JsonValue | null, fallback = 20): number {
  const value = asRecord(input).limit;
  if (typeof value !== "number" || !Number.isFinite(value)) return fallback;
  return Math.max(1, Math.min(50, Math.trunc(value)));
}

async function buildStatement(kernel: Kernel, input: JsonValue | null, ctx: KernelContext) {
  const record = asRecord(input);
  const from = typeof record.from === "string" ? new Date(record.from) : undefined;
  const to = typeof record.to === "string" ? new Date(record.to) : undefined;
  return kernel.workbench.customerStatement(
    requireId(input, "customerId"),
    {
      ...(from && !Number.isNaN(from.getTime()) ? { from } : {}),
      ...(to && !Number.isNaN(to.getTime()) ? { to } : {}),
    },
    () => Promise.resolve(null),
    ctx,
  );
}

function toAuditQuery(input: JsonValue | null): AuditLogQuery {
  const record = asRecord(input);
  const query: AuditLogQuery = {};
  const from = typeof record.from === "string" ? new Date(record.from) : undefined;
  const to = typeof record.to === "string" ? new Date(record.to) : undefined;
  if (from && !Number.isNaN(from.getTime())) query.from = from;
  if (to && !Number.isNaN(to.getTime())) query.to = to;
  if (typeof record.actorId === "string") query.actorId = record.actorId;
  if (typeof record.actor === "string") query.actor = record.actor;
  if (typeof record.entityType === "string") query.entityType = record.entityType;
  if (typeof record.keyword === "string") query.keyword = record.keyword;
  if (typeof record.highRisk === "boolean") query.highRisk = record.highRisk;
  if (Array.isArray(record.actions)) {
    const actions = record.actions.filter((action): action is string => typeof action === "string");
    query.actions = actions as unknown as AuditLogQuery["actions"];
  }
  query.limit = limitOf(input, 50);
  return query;
}
