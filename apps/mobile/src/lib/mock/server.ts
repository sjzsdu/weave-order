import {
  ApprovalDecisionInput,
  CreateBoxesInput,
  CreateShipmentInput,
  Customer360,
  CustomerListItem,
  CustomerTimelinePage,
  CreateQuoteShareInput,
  CreateRevisionRequestInput,
  DEFAULT_MEASURE_UNITS,
  DecideRevisionRequestInput,
  PickScanInput,
  ScanResult,
  ShipmentView,
  T002SearchFabricBySpecInput,
  T004GenerateQuoteDraftInput,
  T006SuggestLinePriceInput,
  VerifyScanInput,
  roleCapabilities,
  weightGsmOf,
  weightSearchText,
  statusForToolFailure,
} from "@weave-order/schema";
import type {
  ApprovalItem,
  AuditLogEntry,
  CreatedQuoteShare,
  DraftRevision,
  JsonValue,
  Order,
  OrderBox,
  RevisionRequest,
  Shipment,
  ShipmentScanEvent,
  ToolResult,
  T002SearchFabricBySpecResult,
  T004GenerateQuoteDraftResult,
  T006SuggestLinePriceResult,
  T001SearchFabricByImageResult,
} from "@weave-order/schema";
import {
  MOCK_CUSTOMERS,
  MOCK_SAMPLES,
  MOCK_TENANT_ID,
  initialApprovals,
  initialAudit,
  initialQuotes,
} from "./seed";
import { initialOrders, initialShipmentRecords } from "./shipment-seed";
import type {
  MockShareRecord,
  MockShipmentRecord,
  MockState,
  MockStorage,
  QuoteRecord,
} from "./types";

/** mock 只有 OWNER 一个身份：能力清单也走同一张表，避免 mock 里手抄一份角色规则。 */
const MOCK_CAPABILITIES = roleCapabilities({
  role: "OWNER",
  dataScope: "ALL",
  approvalLimitAmount: null,
});

/** 演示客户的微信号（列表「微信」动作用；真实数据来自主联系人）。 */
const MOCK_WECHAT: Record<string, string> = {
  "11111111-1111-4111-8111-111111111111": "chenqing_qinghe",
  "11111111-1111-4111-8111-222222222222": "wangrui_huarui",
  "11111111-1111-4111-8111-333333333333": "lijin_jincheng",
};

/**
 * 与真实内核同口径的最低可报单价：成本底线 × (1 + 最低毛利)。
 * mock 之前把「单价 0」当成「请助手报价」静默放行，所以前端缺单价的问题
 * 在 mock 里跑得通、到了真后端才 422 —— 这里必须与 `priceFloorOf` 保持一致。
 */
const MOCK_MIN_MARGIN_PCT = 20;

function mockCostFloor(sample: (typeof MOCK_SAMPLES)[number]): number {
  return sample.costFloor?.currency === "CNY" ? (sample.costFloor.amount ?? 0) : 0;
}

function mockPriceFloor(sample: (typeof MOCK_SAMPLES)[number]): number {
  const base = mockCostFloor(sample);
  if (base <= 0) return 0;
  return Math.floor((base * (100 + MOCK_MIN_MARGIN_PCT) * 100 + 9999) / 10_000);
}

/**
 * 本地 mock 服务端：实现移动端 P0 会用到的契约端点。
 *
 * 它不是「假数据散落在页面里」，而是与真实后端同一套 Zod 契约的
 * 一个内存实现 —— 页面代码只依赖 `MobileApi`，切到真后端时不用改 UI。
 * 端点形状与 Track A 的 HTTP 面一致；尚未冻结的端点（revisions / presign /
 * proof）在 README 里标注为待联调契约。
 */

export interface MockServerOptions {
  storage: MockStorage;
  latencyMs?: number;
  now?: () => Date;
}

export interface MockServer {
  fetch: (input: string, init?: RequestInit) => Promise<MockResponse>;
  setOffline(offline: boolean): void;
  isOffline(): boolean;
  /** 模拟另一端已经改了报价，用来演练离线冲突。 */
  simulateRemoteEdit(quoteId?: string): { version: number; total: number };
  reset(): void;
}

interface MockResponse {
  ok: boolean;
  status: number;
  text(): Promise<string>;
}

type Body = Record<string, unknown>;

function jsonResponse(status: number, body: unknown): MockResponse {
  const text = JSON.stringify(body);
  return {
    ok: status >= 200 && status < 300,
    status,
    text: () => Promise.resolve(text),
  };
}

function isMockResponse(value: unknown): value is MockResponse {
  return (
    typeof value === "object" &&
    value !== null &&
    "ok" in value &&
    "status" in value &&
    typeof (value as { text?: unknown }).text === "function"
  );
}

function fail(status: number, code: string, message: string, details?: unknown): MockResponse {
  return jsonResponse(status, { error: { code, message, ...(details ? { details } : {}) } });
}

/**
 * 工具 / 审批面：body 是 `{ok:false,error}` 的业务失败同时落到对应 4xx/5xx，
 * 与真实服务端的 ToolStatusInterceptor 同源（`statusForToolFailure`）。
 */
function toolResponse<T>(result: ToolResult<T>): MockResponse {
  return jsonResponse(result.ok ? 200 : statusForToolFailure(result.error), result);
}

function uuid(): string {
  const hex = "0123456789abcdef";
  let out = "";
  for (let i = 0; i < 32; i += 1) out += hex[Math.floor(Math.random() * 16)];
  return `${out.slice(0, 8)}-${out.slice(8, 12)}-4${out.slice(13, 16)}-8${out.slice(17, 20)}-${out.slice(20, 32)}`;
}

function token(): string {
  const alphabet = "abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789-_";
  let out = "";
  for (let i = 0; i < 48; i += 1) out += alphabet[Math.floor(Math.random() * alphabet.length)];
  return out;
}

function hash32(value: string): string {
  let hash = 2166136261;
  for (let i = 0; i < value.length; i += 1) {
    hash ^= value.charCodeAt(i);
    hash = Math.imul(hash, 16777619);
  }
  return (hash >>> 0).toString(16).padStart(8, "0").repeat(8);
}

function stateFromSeed(now: Date): MockState {
  const quotes = initialQuotes(now);
  return {
    quotes,
    approvals: initialApprovals(quotes, now),
    revisions: [],
    shares: [],
    orders: initialOrders(now),
    shipments: initialShipmentRecords(now),
    audit: initialAudit(now),
    seq: 4,
    offline: false,
  };
}

/**
 * 旧版本 mock 状态（存在浏览器里的）没有订单与发货单：补种子数据，
 * 否则打开发货页会看到空订单 —— 演示环境不该因为一次版本升级变成空白。
 */
function withShipmentSeed(state: MockState, now: Date): MockState {
  if (state.orders.length > 0) return state;
  return { ...state, orders: initialOrders(now), shipments: initialShipmentRecords(now) };
}

function readBody(init?: RequestInit): Body {
  if (!init?.body || typeof init.body !== "string") return {};
  try {
    const parsed: unknown = JSON.parse(init.body);
    return typeof parsed === "object" && parsed !== null ? (parsed as Body) : {};
  } catch {
    return {};
  }
}

function recalc(quote: QuoteRecord): void {
  const subtotal = quote.items.reduce((sum, item) => sum + item.lineTotal.amount, 0);
  quote.subtotal = { amount: subtotal, currency: quote.currency };
  quote.total = { amount: subtotal, currency: quote.currency };
}

function summaryFor(quote: QuoteRecord): string {
  const first = quote.items[0];
  if (!first) return "空报价";
  return `${first.quantity.value} ${first.quantity.unit === "meter" ? "米" : first.quantity.unit} × ${(
    first.unitPrice.amount / 100
  ).toFixed(
    2,
  )} 元/${first.quantity.unit === "meter" ? "米" : "单位"} · 有效期 ${quote.validityDays} 天`;
}

function draftView(quote: QuoteRecord): T004GenerateQuoteDraftResult {
  return {
    ok: true,
    data: {
      draft: {
        id: quote.id,
        tenantId: quote.tenantId,
        customerId: quote.customerId,
        status: "DRAFT",
        version: quote.version,
        currency: quote.currency,
        items: quote.items,
        subtotal: quote.subtotal,
        total: quote.total,
        amountsComputedByKernel: true,
        validityDays: quote.validityDays,
        expiresAt: quote.expiresAt,
        createdAt: quote.createdAt,
        remarks: quote.remarks,
      },
    },
  };
}

export function createMockServer(options: MockServerOptions): MockServer {
  const latency = options.latencyMs ?? 140;
  const now = options.now ?? (() => new Date());
  let state = withShipmentSeed(options.storage.load() ?? stateFromSeed(now()), now());
  const persist = () => options.storage.save(state);

  const audit = (entry: Omit<AuditLogEntry, "id" | "tenantId" | "seq" | "createdAt">): void => {
    state.seq += 1;
    state.audit = [
      {
        ...entry,
        id: uuid(),
        tenantId: MOCK_TENANT_ID,
        seq: state.seq,
        createdAt: now().toISOString(),
      },
      ...state.audit,
    ];
  };

  const quoteById = (id: string) => state.quotes.find((quote) => quote.id === id);
  const customerById = (id: string) => MOCK_CUSTOMERS.find((customer) => customer.id === id);

  // ---- 发货域：与内核 `PrintViewService` / `OrderShipmentService` 同口径的内存实现 ----

  const roundQuantity = (milli: number): number => Math.round(milli) / 1000;
  const milliOf = (value: number): number => Math.round(value * 1000);

  const orderById = (id: string): Order | undefined =>
    state.orders.find((order) => order.id === id);
  const shipmentRecordById = (id: string): MockShipmentRecord | undefined =>
    state.shipments.find((record) => record.shipment.id === id);

  const recordsOfOrder = (orderId: string): MockShipmentRecord[] =>
    state.shipments.filter((record) => record.shipment.orderId === orderId);

  /**
   * 订单行可新建量 = Q − S − R（C-002 读模型）：实发看 SHIPPED / DELIVERED，
   * 占用看 DRAFT / PACKED，已取消两列都不计。与端上 `domain/shipment/progress.ts`
   * 同一口径，创建发货单时用它做锁外预校验（锁内仍由内核裁决）。
   */
  const availableMilliByLine = (order: Order): Map<string, number> => {
    const shipped = shippedMilliByLine(order.id);
    const occupied = new Map<string, number>();
    for (const record of recordsOfOrder(order.id)) {
      if (record.shipment.status !== "DRAFT" && record.shipment.status !== "PACKED") continue;
      for (const item of record.shipment.items) {
        occupied.set(
          item.orderItemId,
          (occupied.get(item.orderItemId) ?? 0) + milliOf(item.quantity.value),
        );
      }
    }
    const available = new Map<string, number>();
    for (const line of order.items) {
      available.set(
        line.id,
        milliOf(line.quantity.value) - (shipped.get(line.id) ?? 0) - (occupied.get(line.id) ?? 0),
      );
    }
    return available;
  };

  /** 同一订单行的累计发货量：与内核一样排除已取消的发货单。 */
  const shippedMilliByLine = (orderId: string): Map<string, number> => {
    const totals = new Map<string, number>();
    for (const record of state.shipments) {
      if (record.shipment.orderId !== orderId || record.shipment.status === "CANCELLED") continue;
      for (const item of record.shipment.items) {
        totals.set(
          item.orderItemId,
          (totals.get(item.orderItemId) ?? 0) + milliOf(item.quantity.value),
        );
      }
    }
    return totals;
  };

  /**
   * 发货单只读视图：明细 + 箱 + 扫码 + 打印拦截原因。
   * 拦截原因的判定顺序与内核一致：差异 → 无箱 → 数量不符（作废箱不参与）。
   */
  const shipmentViewOf = (record: MockShipmentRecord): ShipmentView => {
    const order = orderById(record.shipment.orderId);
    if (!order) throw new Error(`订单不存在：${record.shipment.orderId}`);
    const customer = customerById(order.customerId);
    const shipped = shippedMilliByLine(order.id);
    const items = record.shipment.items.map((item) => {
      const orderItem = order.items.find((candidate) => candidate.id === item.orderItemId);
      if (!orderItem) throw new Error(`订单行不存在：${item.orderItemId}`);
      const sample = MOCK_SAMPLES.find((candidate) => candidate.id === orderItem.sampleId);
      return {
        shipmentItemId: item.id,
        orderItemId: item.orderItemId,
        sampleId: orderItem.sampleId,
        sampleCode: sample?.code ?? "",
        description: orderItem.description,
        orderedQuantity: orderItem.quantity.value,
        shippedQuantity: roundQuantity(shipped.get(item.orderItemId) ?? 0),
        quantity: item.quantity.value,
        unit: item.quantity.unit,
        unitPriceCents: orderItem.unitPrice.amount,
        location: null,
      };
    });
    const liveBoxes = record.boxes.filter((box) => box.status !== "VOIDED");
    const totalQuantity = roundQuantity(
      record.shipment.items.reduce((sum, item) => sum + milliOf(item.quantity.value), 0),
    );
    const boxQuantity = roundQuantity(
      liveBoxes.reduce((sum, box) => sum + milliOf(box.quantity), 0),
    );
    const hasDiscrepancy = liveBoxes.some((box) => box.hasDiscrepancy);
    const printBlockedReason = hasDiscrepancy
      ? ("DISCREPANCY" as const)
      : liveBoxes.length === 0
        ? ("NO_BOXES" as const)
        : Math.abs(boxQuantity - totalQuantity) > 0.0005
          ? ("QUANTITY_MISMATCH" as const)
          : null;
    return ShipmentView.parse({
      id: record.shipment.id,
      orderId: order.id,
      orderNo: order.code,
      customerId: order.customerId,
      customerName: customer?.name ?? "",
      status: record.shipment.status,
      currency: order.currency,
      carrier: record.shipment.carrier,
      trackingNumber: record.shipment.trackingNumber,
      address: record.shipment.address,
      items,
      boxes: record.boxes,
      scans: record.scans,
      totalQuantity,
      boxQuantity,
      printBlockedReason,
      createdAt: record.shipment.createdAt,
      shippedAt: record.shipment.shippedAt,
    });
  };

  const auditShipment = (
    action: "SHIPMENT_CREATED" | "SHIPMENT_CONFIRMED" | "PRINT_BOX_CREATED" | "PRINT_JOB_CREATED",
    entityId: string,
    after: JsonValue,
  ): void => {
    audit({
      actorType: "HUMAN",
      actorId: "mobile-user",
      action,
      entityType: "order_shipment",
      entityId,
      before: null,
      after,
      correlationId: null,
    });
  };

  /**
   * 客户列表读模型：与后端同口径（未决 = DRAFT 报价），演示模式才有「待跟进」可看。
   * 排序同样在服务端做，页面拿到的顺序就是最终顺序。
   */
  const customerListItems = (): CustomerListItem[] =>
    MOCK_CUSTOMERS.map((customer) => {
      const quotes = state.quotes.filter((quote) => quote.customerId === customer.id);
      const drafts = quotes.filter((quote) => quote.status === "DRAFT");
      const amountByCurrency = new Map<string, number>();
      for (const draft of drafts) {
        amountByCurrency.set(
          draft.currency,
          (amountByCurrency.get(draft.currency) ?? 0) + draft.total.amount,
        );
      }
      const lastContactAt =
        quotes
          .map((quote) => quote.createdAt)
          .sort((left, right) => right.localeCompare(left))[0] ?? null;
      return CustomerListItem.parse({
        ...customer,
        ownerId: null,
        ownerName: "孙巨中",
        pendingQuoteCount: drafts.length,
        pendingQuoteAmount: [...amountByCurrency].map(([currency, amount]) => ({
          amount,
          currency,
        })),
        inTransitSampleCount: 0,
        activeOrderCount: 0,
        receivableBalance: [],
        overdueReceivableCount: 0,
        lastContactAt,
        contactWechat: MOCK_WECHAT[customer.id] ?? null,
      });
    });

  const CUSTOMER_TIER_RANK: Record<string, number> = {
    VIP: 3,
    REGULAR: 2,
    NEW: 1,
    COLD: 0,
  };

  const followupSorted = (items: CustomerListItem[]): CustomerListItem[] => {
    const group = (item: CustomerListItem) =>
      item.pendingQuoteCount > 0 || item.overdueReceivableCount > 0 ? 1 : 0;
    return [...items].sort((left, right) => {
      const byGroup = group(right) - group(left);
      if (byGroup !== 0) return byGroup;
      const leftAt = left.lastContactAt ? Date.parse(left.lastContactAt) : -Infinity;
      const rightAt = right.lastContactAt ? Date.parse(right.lastContactAt) : -Infinity;
      if (rightAt !== leftAt) return rightAt - leftAt;
      return (CUSTOMER_TIER_RANK[right.tier] ?? 0) - (CUSTOMER_TIER_RANK[left.tier] ?? 0);
    });
  };

  const touchApproval = (quote: QuoteRecord): void => {
    state.approvals = state.approvals.map((item) =>
      item.id === quote.id
        ? {
            ...item,
            summary: summaryFor(quote),
            amountCents: quote.total.amount,
            currency: quote.currency,
          }
        : item,
    );
  };

  const searchSpec = (body: Body): T002SearchFabricBySpecResult => {
    const parsed = T002SearchFabricBySpecInput.safeParse(body);
    if (!parsed.success) {
      return { ok: false, error: { code: "INVALID_INPUT", message: "检索词不合法", issues: [] } };
    }
    const query = parsed.data.query.toLowerCase();
    const tokens = query.split(/\s+/).filter(Boolean);
    const matches = MOCK_SAMPLES.map((sample) => {
      const fields: Array<["code" | "name" | "composition" | "weight", string]> = [
        ["code", sample.code],
        ["name", sample.name],
        ["composition", sample.composition ?? ""],
        ["weight", sample.weight ? weightSearchText(sample.weight) : ""],
      ];
      const matchedOn: Array<"code" | "name" | "composition" | "weight"> = [];
      for (const [field, value] of fields) {
        if (tokens.some((tokenPart) => value.toLowerCase().includes(tokenPart)))
          matchedOn.push(field);
      }
      const score = matchedOn.length / fields.length;
      return { sample, score, matchedOn };
    })
      .filter((match) => match.score > 0)
      .sort((a, b) => b.score - a.score)
      .slice(0, parsed.data.limit);
    return { ok: true, data: { matches } };
  };

  const generateDraft = (body: Body): T004GenerateQuoteDraftResult => {
    const parsed = T004GenerateQuoteDraftInput.safeParse(body);
    if (!parsed.success) {
      return {
        ok: false,
        error: {
          code: "INVALID_INPUT",
          message: "报价入参未通过校验",
          issues: parsed.error.issues.map((issue) => ({
            path: issue.path.map((segment) =>
              typeof segment === "number" ? segment : String(segment),
            ),
            code: issue.code,
            message: issue.message,
          })),
        },
      };
    }
    if (!customerById(parsed.data.customerId)) {
      return {
        ok: false,
        error: {
          code: "CUSTOMER_NOT_FOUND",
          message: "客户不存在",
          customerId: parsed.data.customerId,
        },
      };
    }
    const items = [];
    for (const [index, input] of parsed.data.items.entries()) {
      const sample = MOCK_SAMPLES.find((entry) => entry.id === input.fabricSampleId);
      if (!sample) {
        return {
          ok: false,
          error: {
            code: "RESOURCE_NOT_FOUND",
            message: "样品不存在",
            resourceType: "fabric_sample",
            resourceId: input.fabricSampleId,
          },
        };
      }
      if (input.quantity.unit !== sample.unit) {
        return {
          ok: false,
          error: {
            code: "KERNEL_REJECTED",
            message: `第 ${index + 1} 行数量单位 ${input.quantity.unit} 与样品 ${sample.code} 的单位 ${sample.unit} 不一致`,
            reason: "UNIT_MISMATCH",
          },
        };
      }
      const floor = mockPriceFloor(sample);
      if (mockCostFloor(sample) <= 0) {
        return {
          ok: false,
          error: {
            code: "KERNEL_REJECTED",
            message: `样品 ${sample.code} 未维护成本底线，无法判定价格是否合规`,
            reason: "COST_FLOOR_MISSING",
          },
        };
      }
      // 低于成本底线 / 最低毛利必须和真后端一样拒绝：静默补价会掩盖前端缺单价的问题。
      if (input.unitPrice.amount < floor) {
        return {
          ok: false,
          error: {
            code: "KERNEL_REJECTED",
            message: `第 ${index + 1} 行单价低于成本底线/最低毛利：${input.unitPrice.amount} < ${floor}（分）`,
            reason: "PRICE_BELOW_COST_FLOOR",
          },
        };
      }
      const base = input.unitPrice.amount;
      const lineTotal = Math.round(base * input.quantity.value);
      items.push({
        fabricSampleId: sample.id,
        description: sample.name,
        quantity: input.quantity,
        unitPrice: { amount: base, currency: parsed.data.currency },
        lineTotal: { amount: lineTotal, currency: parsed.data.currency },
      });
    }
    const subtotal = items.reduce((sum, item) => sum + item.lineTotal.amount, 0);
    const createdAt = now();
    const quote: QuoteRecord = {
      id: uuid(),
      tenantId: MOCK_TENANT_ID,
      customerId: parsed.data.customerId,
      status: "DRAFT",
      currency: parsed.data.currency,
      items,
      subtotal: { amount: subtotal, currency: parsed.data.currency },
      total: { amount: subtotal, currency: parsed.data.currency },
      amountsComputedByKernel: true,
      validityDays: parsed.data.validityDays,
      expiresAt: new Date(
        createdAt.getTime() + parsed.data.validityDays * 24 * 3600_000,
      ).toISOString(),
      createdAt: createdAt.toISOString(),
      remarks: parsed.data.remarks ?? null,
      version: 1,
    };
    state.quotes.push(quote);
    const customer = customerById(quote.customerId);
    const approval: ApprovalItem = {
      id: quote.id,
      kind: "quote",
      title: `报价 · ${customer?.name ?? "客户"}`,
      summary: summaryFor(quote),
      status: "DRAFT",
      pending: true,
      amountCents: quote.total.amount,
      currency: quote.currency,
      customerId: quote.customerId,
      createdAt: quote.createdAt,
      confirmedBy: null,
    };
    state.approvals = [approval, ...state.approvals];
    audit({
      actorType: "AGENT",
      actorId: "小织",
      action: "QUOTE_DRAFT_GENERATED",
      entityType: "quote",
      entityId: quote.id,
      before: null,
      after: { total: quote.total.amount, items: quote.items.length },
      correlationId: null,
    });
    persist();
    return draftView(quote);
  };

  /** T-006：成本底线 + 默认毛利，向上取整到整元；与真后端同样的计算顺序。 */
  const suggestLinePrice = (body: Body): T006SuggestLinePriceResult => {
    const parsed = T006SuggestLinePriceInput.safeParse(body);
    if (!parsed.success) {
      return {
        ok: false,
        error: { code: "INVALID_INPUT", message: "定价入参未通过校验", issues: [] },
      };
    }
    if (!customerById(parsed.data.customerId)) {
      return {
        ok: false,
        error: {
          code: "CUSTOMER_NOT_FOUND",
          message: "客户不存在",
          customerId: parsed.data.customerId,
        },
      };
    }
    const sample = MOCK_SAMPLES.find((entry) => entry.id === parsed.data.fabricSampleId);
    if (!sample) {
      return {
        ok: false,
        error: {
          code: "RESOURCE_NOT_FOUND",
          message: "样品不存在",
          resourceType: "fabric_sample",
          resourceId: parsed.data.fabricSampleId,
        },
      };
    }
    if (parsed.data.quantity.unit !== sample.unit) {
      return {
        ok: false,
        error: {
          code: "KERNEL_REJECTED",
          message: `数量单位 ${parsed.data.quantity.unit} 与样品 ${sample.code} 的单位 ${sample.unit} 不一致`,
          reason: "UNIT_MISMATCH",
        },
      };
    }
    const costFloor = mockCostFloor(sample);
    if (costFloor <= 0) {
      return {
        ok: false,
        error: {
          code: "KERNEL_REJECTED",
          message: `样品 ${sample.code} 未维护成本底线，无法判定价格是否合规`,
          reason: "COST_FLOOR_MISSING",
        },
      };
    }
    const markupAmount = Math.round((costFloor * MOCK_MIN_MARGIN_PCT) / 100);
    const suggestedAmount = Math.max(costFloor, Math.ceil((costFloor + markupAmount) / 100) * 100);
    return {
      ok: true,
      data: {
        pricing: {
          customerId: parsed.data.customerId,
          fabricSampleId: sample.id,
          currency: parsed.data.currency,
          quantity: parsed.data.quantity,
          costFloor: { amount: costFloor, currency: parsed.data.currency },
          markupRateBps: MOCK_MIN_MARGIN_PCT * 100,
          suggestedUnitPrice: { amount: suggestedAmount, currency: parsed.data.currency },
          components: [
            {
              kind: "COST_FLOOR",
              label: "成本底线",
              amount: { amount: costFloor, currency: parsed.data.currency },
              rateBps: null,
              source: `samples.cost_floor（${sample.code}）`,
              note: "低于该价格的报价会被内核拒绝",
            },
            {
              kind: "POLICY",
              label: `默认毛利（${MOCK_MIN_MARGIN_PCT}%）`,
              amount: { amount: markupAmount, currency: parsed.data.currency },
              rateBps: MOCK_MIN_MARGIN_PCT * 100,
              source: "pricing_policies: pricing.default_margin_pct",
              note: null,
            },
            {
              kind: "ROUNDING",
              label: "单价整元取整",
              amount: {
                amount: suggestedAmount - costFloor - markupAmount,
                currency: parsed.data.currency,
              },
              rateBps: null,
              source: "kernel.quotePricing.rounding",
              note: "向上取整到 1 元（100 分）",
            },
          ],
          computedBy: "KERNEL",
        },
      },
    };
  };

  const createRevision = (body: Body): RevisionRequest | MockResponse => {
    const parsed = CreateRevisionRequestInput.safeParse(body);
    if (!parsed.success) return fail(400, "INVALID_INPUT", "改稿入参未通过校验");
    const quote = quoteById(parsed.data.entityId);
    if (!quote) return fail(404, "NOT_FOUND", "报价不存在");
    if (quote.version !== parsed.data.baseVersion || quote.status !== "DRAFT") {
      return fail(409, "CONFLICT", "报价已在其他端更新，请确认服务端版本", {
        serverVersion: quote.version,
        serverSnapshot: { total: quote.total.amount, items: quote.items },
      });
    }
    const before = quote.items;
    const patch = parsed.data.patch as {
      items?: Array<{ fabricSampleId?: string; unitPrice?: { amount?: number } }>;
    };
    if (Array.isArray(patch.items)) {
      for (const patchItem of patch.items) {
        const line = quote.items.find((item) => item.fabricSampleId === patchItem.fabricSampleId);
        const amount = patchItem.unitPrice?.amount;
        if (!line || typeof amount !== "number" || !Number.isInteger(amount) || amount <= 0) {
          return fail(400, "INVALID_INPUT", "改价补丁不合法");
        }
        line.unitPrice = { amount, currency: quote.currency };
        line.lineTotal = {
          amount: Math.round(amount * line.quantity.value),
          currency: quote.currency,
        };
      }
    }
    recalc(quote);
    quote.version += 1;
    touchApproval(quote);

    const revision: RevisionRequest = {
      id: uuid(),
      tenantId: quote.tenantId,
      entityType: "quote",
      entityId: quote.id,
      source: parsed.data.source,
      instruction: parsed.data.instruction,
      patch: parsed.data.patch,
      status: "PENDING",
      decision: null,
      reasonId: parsed.data.reasonId ?? null,
      baseVersion: parsed.data.baseVersion,
      requestedByType: "HUMAN",
      requestedById: "mobile-user",
      resolvedBy: null,
      resolvedAt: null,
      createdAt: now().toISOString(),
    };
    state.revisions.push(revision);
    const draftRevision: DraftRevision = {
      id: uuid(),
      tenantId: quote.tenantId,
      revisionRequestId: revision.id,
      entityType: "quote",
      entityId: quote.id,
      version: quote.version,
      patch: parsed.data.patch,
      before: before as unknown as JsonValue,
      after: quote.items as unknown as JsonValue,
      provenance: {
        source: parsed.data.source,
        instruction: parsed.data.instruction ?? null,
      },
      actorType: "HUMAN",
      actorId: "mobile-user",
      createdAt: now().toISOString(),
    };
    void draftRevision;
    audit({
      actorType: "HUMAN",
      actorId: "mobile-user",
      action: "REVISION_REQUESTED",
      entityType: "quote",
      entityId: quote.id,
      before: { total: before.reduce((sum, item) => sum + item.lineTotal.amount, 0) },
      after: { total: quote.total.amount, version: quote.version },
      correlationId: null,
    });
    persist();
    return revision;
  };

  const decideRevision = (body: Body): RevisionRequest | MockResponse => {
    const parsed = DecideRevisionRequestInput.safeParse(body);
    if (!parsed.success) return fail(400, "INVALID_INPUT", "裁决入参未通过校验");
    const revision = state.revisions.find((entry) => entry.id === parsed.data.revisionRequestId);
    if (!revision) return fail(404, "NOT_FOUND", "改稿请求不存在");
    revision.status = parsed.data.decision === "APPROVE" ? "APPROVED" : "REJECTED";
    revision.decision = parsed.data.decision;
    revision.resolvedBy = "mobile-user";
    revision.resolvedAt = now().toISOString();
    audit({
      actorType: "HUMAN",
      actorId: "mobile-user",
      action: "REVISION_RESOLVED",
      entityType: revision.entityType,
      entityId: revision.entityId,
      before: { status: "PENDING" },
      after: { status: revision.status },
      correlationId: null,
    });
    persist();
    return revision;
  };

  const decideApproval = (body: Body): MockResponse => {
    const parsed = ApprovalDecisionInput.safeParse(body);
    if (!parsed.success) {
      return toolResponse({
        ok: false,
        error: { code: "INVALID_INPUT", message: "审批决策入参未通过校验", issues: [] },
      });
    }
    const notFound = (resourceType: string, resourceId: string): MockResponse =>
      toolResponse({
        ok: false,
        error: {
          code: "RESOURCE_NOT_FOUND",
          message: `${resourceType} 不存在`,
          resourceType,
          resourceId,
        },
      });
    const approval = state.approvals.find((item) => item.id === parsed.data.id);
    if (!approval) return notFound("approval_request", parsed.data.id);
    if (approval.kind !== parsed.data.kind) {
      return toolResponse({
        ok: false,
        error: { code: "INVALID_INPUT", message: "单据类型不匹配", issues: [] },
      });
    }

    let status: ApprovalItem["status"];
    if (approval.kind === "quote") {
      const quote = quoteById(approval.id);
      if (!quote) return notFound("quote", approval.id);
      if (quote.status !== "DRAFT") {
        return toolResponse({
          ok: false,
          error: { code: "KERNEL_REJECTED", message: "报价已被处理", reason: "VERSION_CONFLICT" },
        });
      }
      status = parsed.data.decision === "APPROVE" ? "SENT" : "REJECTED";
      quote.status = status;
      quote.version += 1;
    } else {
      status = parsed.data.decision === "APPROVE" ? "CONFIRMED" : "CANCELLED";
    }
    state.approvals = state.approvals.filter((item) => item.id !== approval.id);
    audit({
      actorType: "HUMAN",
      actorId: "mobile-user",
      action:
        approval.kind === "quote"
          ? parsed.data.decision === "APPROVE"
            ? "QUOTE_CONFIRMED"
            : "QUOTE_REJECTED"
          : parsed.data.decision === "APPROVE"
            ? "SAMPLE_SHIPMENT_CONFIRMED"
            : "SAMPLE_SHIPMENT_REJECTED",
      entityType: approval.kind,
      entityId: approval.id,
      before: { status: "DRAFT" },
      after: { status, note: parsed.data.note ?? null },
      correlationId: null,
    });
    persist();
    return jsonResponse(200, {
      ok: true,
      data: {
        id: approval.id,
        kind: approval.kind,
        decision: parsed.data.decision,
        status,
        actorType: "HUMAN",
        decidedAt: now().toISOString(),
      },
    });
  };

  const createShare = (body: Body): CreatedQuoteShare | MockResponse => {
    const parsed = CreateQuoteShareInput.safeParse(body);
    if (!parsed.success) return fail(400, "INVALID_INPUT", "分享入参未通过校验");
    const quote = quoteById(parsed.data.quoteId);
    if (!quote) return fail(404, "NOT_FOUND", "报价不存在");
    if (quote.status === "DRAFT") return fail(400, "INVALID_INPUT", "草稿报价不能分享，请先批准");
    const plain = token();
    const shareId = uuid();
    const record: MockShareRecord = {
      share: {
        id: shareId,
        tenantId: quote.tenantId,
        quoteId: quote.id,
        contactId: null,
        contactSnapshot: null,
        version: quote.version,
        tokenHash: hash32(plain),
        expiresAt: new Date(
          now().getTime() + (parsed.data.expiresInDays ?? 14) * 24 * 3600_000,
        ).toISOString(),
        requirePhoneTail: parsed.data.requirePhoneTail,
        allowPdf: parsed.data.allowPdf,
        revokedAt: null,
        createdBy: "mobile-user",
        createdAt: now().toISOString(),
      },
      events: [{ type: "CREATED", at: now().toISOString() }],
    };
    state.shares.push(record);
    audit({
      actorType: "HUMAN",
      actorId: "mobile-user",
      action: "QUOTE_SHARE_CREATED",
      entityType: "quote",
      entityId: quote.id,
      before: null,
      after: { shareId, version: quote.version, expiresAt: record.share.expiresAt },
      correlationId: null,
    });
    persist();
    // 明文 token / URL 只在创建这一刻返回，不写进 mock 的“服务端”存储。
    return { share: record.share, token: plain, url: `https://app.weaveorder.cn/s/${plain}` };
  };

  const handle = (
    method: string,
    path: string,
    search: URLSearchParams,
    body: Body,
  ): MockResponse => {
    if (method === "GET" && path === "/api/health")
      return jsonResponse(200, { ok: true, database: "mock" });

    if (method === "GET" && path === "/api/auth/me") {
      return jsonResponse(200, {
        subject: "mock-user",
        name: "孙巨中",
        email: "122828837@qq.com",
        tenant: {
          id: MOCK_TENANT_ID,
          slug: "weave-demo",
          name: "织序演示公司",
          brand: "织序",
          bank: null,
          currency: "CNY",
          settings: {},
          status: "ACTIVE",
          isolationMode: "SHARED_RLS",
          createdAt: "2026-01-01T00:00:00.000Z",
          updatedAt: "2026-01-01T00:00:00.000Z",
        },
        membership: {
          id: "99999999-9999-4999-8999-111111111111",
          tenantId: MOCK_TENANT_ID,
          subject: "mock-user",
          casdoorOrg: "weave-demo",
          role: "OWNER",
          dataScope: "ALL",
          teamId: null,
          approvalLimitAmount: null,
          status: "ACTIVE",
          createdAt: "2026-01-01T00:00:00.000Z",
          updatedAt: "2026-01-01T00:00:00.000Z",
        },
        capabilities: MOCK_CAPABILITIES,
      });
    }

    // 租户选择器契约（mock 只有一家公司，因此 UI 不会出现切换入口，
    // 但端点形状与真实网关一致，切真后端时页面代码不用改）。
    if (method === "GET" && path === "/api/auth/tenants") {
      return jsonResponse(200, {
        status: "MULTI_TENANT",
        subject: "mock-user",
        name: "孙巨中",
        email: "122828837@qq.com",
        tenants: [
          {
            tenantId: MOCK_TENANT_ID,
            slug: "weave-demo",
            name: "织序演示公司",
            brand: "织序",
            role: "OWNER",
            tenantStatus: "ACTIVE",
            membershipStatus: "ACTIVE",
            available: true,
          },
        ],
      });
    }

    if (method === "POST" && path === "/api/auth/switch") {
      const tenantId = typeof body.tenantId === "string" ? body.tenantId : "";
      if (tenantId !== MOCK_TENANT_ID) {
        return jsonResponse(403, {
          error: { code: "TENANT_UNAVAILABLE", message: "你没有这家公司的权限" },
        });
      }
      return jsonResponse(200, {
        subject: "mock-user",
        name: "孙巨中",
        email: "122828837@qq.com",
        tenant: {
          id: MOCK_TENANT_ID,
          slug: "weave-demo",
          name: "织序演示公司",
          brand: "织序",
          bank: null,
          currency: "CNY",
          settings: {},
          status: "ACTIVE",
          isolationMode: "SHARED_RLS",
          createdAt: "2026-01-01T00:00:00.000Z",
          updatedAt: "2026-01-01T00:00:00.000Z",
        },
        membership: {
          id: "99999999-9999-4999-8999-111111111111",
          tenantId: MOCK_TENANT_ID,
          subject: "mock-user",
          casdoorOrg: "weave-demo",
          role: "OWNER",
          dataScope: "ALL",
          teamId: null,
          approvalLimitAmount: null,
          status: "ACTIVE",
          createdAt: "2026-01-01T00:00:00.000Z",
          updatedAt: "2026-01-01T00:00:00.000Z",
        },
        capabilities: MOCK_CAPABILITIES,
      });
    }

    if (method === "DELETE" && path === "/api/auth/session") {
      return jsonResponse(204, {});
    }

    if (method === "GET" && path === "/api/customers") {
      const limit = Number(search.get("limit") ?? 20);
      const items = customerListItems();
      const sorted = search.get("sort") === "followup" ? followupSorted(items) : items;
      return jsonResponse(200, {
        customers: sorted.slice(0, Number.isFinite(limit) ? limit : 20),
      });
    }

    if (method === "GET" && path.startsWith("/api/customers/") && path.endsWith("/timeline")) {
      const customerId = decodeURIComponent(
        path.slice("/api/customers/".length, -"/timeline".length),
      );
      // 时间线里补订单事件：客户 360 靠它进入 S-003 发货进度（与真实后端的 UNION 同形状）。
      const events = state.orders
        .filter((order) => order.customerId === customerId)
        .map((order) => ({
          id: `order-${order.id}`,
          kind: "order" as const,
          refId: order.id,
          sourceId: order.id,
          code: order.code,
          status: order.status,
          amount: order.total,
          occurredAt: order.updatedAt,
        }));
      return jsonResponse(
        200,
        CustomerTimelinePage.parse({ events, hasMore: false, nextCursor: null }),
      );
    }

    if (method === "GET" && path.startsWith("/api/customers/")) {
      const id = decodeURIComponent(path.slice("/api/customers/".length));
      const item = customerListItems().find((entry) => entry.id === id);
      if (!item) return fail(404, "CUSTOMER_NOT_FOUND", "客户不存在");
      return jsonResponse(
        200,
        Customer360.parse({
          customer: {
            id: item.id,
            tenantId: item.tenantId,
            code: item.code,
            name: item.name,
            // 生命周期状态必填：缺它会让整份 360 响应解析失败，页面直接变「暂时不可用」。
            status: MOCK_CUSTOMERS.find((entry) => entry.id === item.id)?.status ?? "AVAILABLE",
            tier: item.tier,
            contactName: item.contactName,
            contactPhone: item.contactPhone,
            contactEmail: item.contactEmail,
          },
          ownerId: item.ownerId,
          ownerName: item.ownerName,
          contacts: [],
          context: {
            customerId: item.id,
            preferenceNotes: ["只做本白与浅色，不接受荧光增白。", "样布一次寄三色，附成分单。"],
            pricingBehavior: {
              sensitivity: "HIGH",
              counterofferAcceptanceRate: 0.62,
              typicalAcceptanceWindowDays: 3,
              notes: [],
            },
            paymentPattern: {
              preferredTerms: "TT_30D",
              onTimeRate: 0.86,
              averageDelayDays: 4,
              notes: [],
            },
            followupPreference: {
              preferredChannel: "WECHAT",
              preferredTimeWindow: "09:00-11:00",
              avoidDays: [],
              notes: [],
            },
            decisionDeltas: [],
            updatedAt: now().toISOString(),
          },
          summary: {
            customerId: item.id,
            pendingQuoteCount: item.pendingQuoteCount,
            inTransitSampleCount: item.inTransitSampleCount,
            activeOrderCount: item.activeOrderCount,
            receivableBalance: item.receivableBalance,
            overdueReceivableCount: item.overdueReceivableCount,
            latestShareableQuoteId: null,
            lastContactAt: item.lastContactAt,
          },
        }),
      );
    }

    // 演示模式没有应收数据：登记回款弹层给出空态，而不是 404。
    if (method === "GET" && path === "/api/receivables") {
      return jsonResponse(200, {
        receivables: [],
        hasMore: false,
        nextCursor: null,
        summary: { overdue: 0, dueSoon: 0, settled: 0, balanceByCurrency: [] },
      });
    }

    if (method === "GET" && path === "/api/samples") {
      const limit = Number(search.get("limit") ?? 50);
      const size = Number.isFinite(limit) && limit > 0 ? Math.min(50, Math.round(limit)) : 50;
      // 图墙（listSamplesPage）会带 status / cursor 等参数并期望分页字段；
      // 老调用点（listSamples，只带 limit）仍返回 `{ samples }`，两份契约都不放宽。
      const wantsPage =
        search.has("status") ||
        search.has("cursor") ||
        search.has("query") ||
        search.has("category") ||
        search.has("composition") ||
        search.has("weights") ||
        search.has("colors") ||
        search.has("weightGsmMin") ||
        search.has("weightGsmMax");
      if (!wantsPage) return jsonResponse(200, { samples: MOCK_SAMPLES.slice(0, size) });
      const status = search.get("status") ?? "ACTIVE";
      const scope = MOCK_SAMPLES.filter((sample) => sample.status === status);
      // 档位只来自 status 范围，不跟随已选条件（WAN-187：选中一个 chip 不能让它自己消失）。
      const facet = (values: Array<string | null | undefined>) =>
        [
          ...values
            .reduce((counts, value) => {
              if (!value) return counts;
              counts.set(value, (counts.get(value) ?? 0) + 1);
              return counts;
            }, new Map<string, number>())
            .entries(),
        ]
          .sort((left, right) => right[1] - left[1] || left[0].localeCompare(right[0]))
          .slice(0, 24)
          .map(([value]) => value);
      const compositions = facet(scope.map((sample) => sample.composition));
      const weights = facet(
        scope.map((sample) => (sample.weight ? weightSearchText(sample.weight) : null)),
      );
      const colors = facet(scope.map((sample) => sample.color));
      const gsmValues = scope
        .map((sample) => sample.weightGsm ?? (sample.weight ? weightGsmOf(sample.weight) : null))
        .filter((value): value is number => typeof value === "number");
      const query = (search.get("query") ?? "").trim().toLowerCase();
      const category = search.get("category");
      const composition = (search.get("composition") ?? "").trim().toLowerCase();
      const weightFilters = (search.get("weights") ?? "")
        .split(",")
        .map((value) => value.trim())
        .filter((value) => value.length > 0);
      const colorFilters = (search.get("colors") ?? "")
        .split(",")
        .map((value) => value.trim())
        .filter((value) => value.length > 0);
      const gsmMin = search.get("weightGsmMin") ? Number(search.get("weightGsmMin")) : null;
      const gsmMax = search.get("weightGsmMax") ? Number(search.get("weightGsmMax")) : null;
      const matched = scope.filter((sample) => {
        if (
          query &&
          !sample.name.toLowerCase().includes(query) &&
          !sample.code.toLowerCase().includes(query)
        ) {
          return false;
        }
        if (category && sample.category !== category) return false;
        if (composition && !(sample.composition ?? "").toLowerCase().includes(composition)) {
          return false;
        }
        if (
          weightFilters.length > 0 &&
          !weightFilters.includes(sample.weight ? weightSearchText(sample.weight) : "")
        ) {
          return false;
        }
        if (colorFilters.length > 0 && !colorFilters.includes(sample.color ?? "")) return false;
        const gsm = sample.weightGsm ?? (sample.weight ? weightGsmOf(sample.weight) : null);
        if (gsmMin !== null && (gsm === null || gsm < gsmMin)) return false;
        if (gsmMax !== null && (gsm === null || gsm > gsmMax)) return false;
        return true;
      });
      const cursor = Number(search.get("cursor") ?? 0);
      const offset = Number.isFinite(cursor) && cursor > 0 ? Math.round(cursor) : 0;
      const page = matched.slice(offset, offset + size);
      const hasMore = offset + size < matched.length;
      return jsonResponse(200, {
        samples: page,
        nextCursor: hasMore ? String(offset + size) : null,
        hasMore,
        total: matched.length,
        remaining: Math.max(0, matched.length - offset - page.length),
        categories: [...new Set(matched.map((sample) => sample.category ?? ""))]
          .filter((category) => category.length > 0)
          .sort(),
        compositions,
        weights,
        colors,
        weightGsmRange:
          gsmValues.length > 0
            ? { min: Math.min(...gsmValues), max: Math.max(...gsmValues) }
            : null,
      });
    }

    if (method === "GET" && path === "/api/settings/measure-units") {
      // 演示模式给行业默认单位；录入面的单位下拉读的就是它。
      return jsonResponse(200, { ok: true, data: { ...DEFAULT_MEASURE_UNITS } });
    }

    if (method === "GET" && path === "/api/audit") {
      const limit = Number(search.get("limit") ?? 20);
      return jsonResponse(200, {
        entries: state.audit.slice(0, Number.isFinite(limit) ? limit : 20),
      });
    }

    if (method === "GET" && path === "/api/approvals")
      return jsonResponse(200, { items: state.approvals });

    if (method === "GET" && path.startsWith("/api/quotes/")) {
      const id = path.slice("/api/quotes/".length);
      const quote = quoteById(id);
      if (!quote) return fail(404, "NOT_FOUND", "报价不存在");
      const view = draftView(quote);
      if (!view.ok) return fail(500, "INTERNAL", "报价读取失败");
      return jsonResponse(200, {
        draft: view.data.draft,
        version: quote.version,
        status: quote.status,
      });
    }

    if (method === "GET" && path === "/api/panorama") {
      const quoteItems: ApprovalItem[] = state.quotes.map((quote) => ({
        id: quote.id,
        kind: "quote",
        title: `报价 · ${customerById(quote.customerId)?.name ?? "客户"}`,
        summary: summaryFor(quote),
        status: quote.status,
        pending: quote.status === "DRAFT",
        amountCents: quote.total.amount,
        currency: quote.currency,
        customerId: quote.customerId,
        createdAt: quote.createdAt,
        confirmedBy: null,
      }));
      const shipmentItems = state.approvals.filter((item) => item.kind === "sample_shipment");
      const items = [...quoteItems, ...shipmentItems].sort((a, b) =>
        b.createdAt.localeCompare(a.createdAt),
      );
      const pending = items.filter((item) => item.pending).length;
      return jsonResponse(200, {
        generatedAt: now().toISOString(),
        customers: MOCK_CUSTOMERS,
        samples: MOCK_SAMPLES,
        items,
        audit: state.audit,
        stats: {
          customerCount: MOCK_CUSTOMERS.length,
          sampleCount: MOCK_SAMPLES.length,
          quoteCount: state.quotes.length,
          shipmentCount: shipmentItems.length,
          pendingCount: pending,
          sentQuoteCount: state.quotes.filter((quote) => quote.status === "SENT").length,
          confirmedShipmentCount: 0,
          rejectedCount: state.quotes.filter((quote) => quote.status === "REJECTED").length,
          auditCount: state.audit.length,
        },
      });
    }

    if (method === "POST" && path === "/api/tools/search-by-spec")
      return toolResponse(searchSpec(body));
    if (method === "POST" && path === "/api/tools/search-by-image") {
      const invalidInput = (message: string): MockResponse =>
        toolResponse({ ok: false, error: { code: "INVALID_INPUT", message, issues: [] } });
      if (typeof body.base64 === "string" || typeof body.image === "object") {
        return invalidInput("移动端禁止 base64 JSON，请先直传对象存储并传 imageUrl");
      }
      if (typeof body.imageUrl !== "string") {
        return invalidInput("缺少 imageUrl");
      }
      const result: T001SearchFabricByImageResult = {
        ok: true,
        data: {
          embeddingModel: "mock-perceptual",
          dimension: 8,
          matches: MOCK_SAMPLES.slice(0, 4)
            .map((sample, index) => ({
              sample,
              score: Math.round((0.92 - index * 0.11) * 100) / 100,
            }))
            .filter((match) => match.score > 0),
        },
      };
      return toolResponse(result);
    }
    if (method === "POST" && path === "/api/tools/generate-quote-draft")
      return toolResponse(generateDraft(body));
    if (method === "POST" && path === "/api/tools/suggest-line-price")
      return toolResponse(suggestLinePrice(body));

    if (method === "POST" && path === "/api/approvals/decide") return decideApproval(body);

    if (method === "POST" && path === "/api/revisions") {
      const result = createRevision(body);
      return isMockResponse(result) ? result : jsonResponse(200, result);
    }
    if (method === "POST" && path === "/api/revisions/decide") {
      const result = decideRevision(body);
      return isMockResponse(result) ? result : jsonResponse(200, result);
    }

    if (method === "POST" && path === "/api/quote-shares") {
      const result = createShare(body);
      return isMockResponse(result) ? result : jsonResponse(200, result);
    }
    if (method === "GET" && path === "/api/quote-shares") {
      const quoteId = search.get("quoteId");
      const shares = state.shares
        .filter((entry) => !quoteId || entry.share.quoteId === quoteId)
        .map((entry) => ({
          share: entry.share,
          url: "",
          viewCount: entry.events.filter((event) => event.type === "VIEWED").length,
          lastViewedAt: entry.events.filter((event) => event.type === "VIEWED").at(-1)?.at ?? null,
        }));
      return jsonResponse(200, { shares });
    }

    if (method === "POST" && path === "/api/media/presign") {
      const mime = typeof body.mimeType === "string" ? body.mimeType : "image/jpeg";
      const id = uuid();
      return jsonResponse(200, {
        uploadUrl: `mock://upload/${id}`,
        publicUrl: `mock://media/${id}.${mime.split("/")[1] ?? "jpg"}`,
        method: "PUT",
        headers: { "Content-Type": mime },
      });
    }

    if (method === "POST" && path === "/api/shipments/proof") {
      const id = uuid();
      audit({
        actorType: "HUMAN",
        actorId: "mobile-user",
        action: "SHIPMENT_CONFIRMED",
        entityType: "shipment",
        entityId: id,
        before: null,
        after: {
          imageUrl: typeof body.imageUrl === "string" ? body.imageUrl : null,
          trackingNumber: typeof body.trackingNumber === "string" ? body.trackingNumber : null,
        },
        correlationId: null,
      });
      persist();
      return jsonResponse(200, { id, recordedAt: now().toISOString() });
    }

    // ---- 订单发货（C-002）：形状与真实 HTTP 面一致，写失败按 409 / 422 / 403 分开 ----

    if (method === "GET" && path === "/api/orders") {
      return jsonResponse(200, {
        orders: state.orders.map((order) => ({
          id: order.id,
          code: order.code,
          customerId: order.customerId,
          customerName: customerById(order.customerId)?.name ?? "",
          customerCode: customerById(order.customerId)?.code ?? "",
          status: order.status,
          currency: order.currency,
          total: order.total,
          dueDate: order.dueDate,
          itemCount: order.items.length,
          shippedLineCount: 0,
          overdue: false,
          lastAction: null,
          createdAt: order.createdAt,
          updatedAt: order.updatedAt,
        })),
        total: state.orders.length,
        hasMore: false,
        nextCursor: null,
      });
    }

    if (method === "GET" && path.startsWith("/api/orders/") && path.endsWith("/workbench")) {
      const orderId = path.slice("/api/orders/".length, -"/workbench".length);
      const order = orderById(orderId);
      if (!order) return fail(404, "RESOURCE_NOT_FOUND", `订单不存在：${orderId}`);
      const customer = customerById(order.customerId);
      if (!customer) return fail(404, "RESOURCE_NOT_FOUND", `客户不存在：${order.customerId}`);
      return jsonResponse(200, {
        order,
        customer,
        quote: null,
        shipments: recordsOfOrder(order.id).map((record) => record.shipment),
        sampleShipments: [],
      });
    }

    if (method === "GET" && path.startsWith("/api/orders/") && path.endsWith("/shipments")) {
      const orderId = path.slice("/api/orders/".length, -"/shipments".length);
      if (!orderById(orderId)) return fail(404, "RESOURCE_NOT_FOUND", `订单不存在：${orderId}`);
      return jsonResponse(200, {
        shipments: recordsOfOrder(orderId).map((record) => record.shipment),
      });
    }

    if (method === "POST" && path.startsWith("/api/orders/") && path.endsWith("/shipments")) {
      const orderId = path.slice("/api/orders/".length, -"/shipments".length);
      const order = orderById(orderId);
      if (!order) return fail(404, "RESOURCE_NOT_FOUND", `订单不存在：${orderId}`);
      const parsed = CreateShipmentInput.safeParse({ ...body, orderId });
      if (!parsed.success) return fail(400, "INVALID_INPUT", "发货单入参未通过校验");
      if (order.status === "DRAFT" || order.status === "CANCELLED") {
        // 状态冲突与内核同口径落 409：重试前必须先读最新状态。
        return jsonResponse(409, {
          error: {
            code: "KERNEL_REJECTED",
            message: `订单状态不允许发货：${order.status}`,
            reason: "INVALID_STATE_TRANSITION",
          },
        });
      }
      const requested = new Map<string, number>();
      for (const item of parsed.data.items) {
        const line = order.items.find((candidate) => candidate.id === item.orderItemId);
        if (!line) return fail(404, "RESOURCE_NOT_FOUND", `订单行不存在：${item.orderItemId}`);
        if (line.quantity.unit !== item.quantity.unit) {
          return fail(400, "INVALID_INPUT", `数量单位与订单行不一致：${line.description}`);
        }
        requested.set(
          item.orderItemId,
          (requested.get(item.orderItemId) ?? 0) + milliOf(item.quantity.value),
        );
      }
      const available = availableMilliByLine(order);
      for (const [orderItemId, add] of requested) {
        const line = order.items.find((candidate) => candidate.id === orderItemId)!;
        const room = available.get(orderItemId) ?? milliOf(line.quantity.value);
        if (add > room) {
          // 超可建量是「业务规则不接受」（422），不是状态冲突：读最新数字即可重试。
          return jsonResponse(422, {
            error: {
              code: "KERNEL_REJECTED",
              message:
                `发货数量超过可建量：${line.description} 订购 ${line.quantity.value}，` +
                `可建 ${roundQuantity(room)}，本次 ${roundQuantity(add)}`,
              reason: "QUANTITY_EXCEEDED",
            },
          });
        }
      }
      const shipment: Shipment = {
        id: uuid(),
        tenantId: MOCK_TENANT_ID,
        orderId: order.id,
        status: "DRAFT",
        carrier: parsed.data.carrier ?? null,
        trackingNumber: parsed.data.trackingNumber ?? null,
        address: parsed.data.address ?? null,
        items: parsed.data.items.map((item) => ({
          id: uuid(),
          orderItemId: item.orderItemId,
          quantity: item.quantity,
        })),
        shippedAt: null,
        deliveredAt: null,
        createdAt: now().toISOString(),
      };
      const record: MockShipmentRecord = { shipment, boxes: [], scans: [] };
      state.shipments = [...state.shipments, record];
      auditShipment("SHIPMENT_CREATED", shipment.id, {
        orderId: order.id,
        orderNo: order.code,
        itemCount: shipment.items.length,
      });
      persist();
      return jsonResponse(200, { shipment, view: shipmentViewOf(record) });
    }

    if (method === "GET" && path.startsWith("/api/shipments/")) {
      const shipmentId = path.slice("/api/shipments/".length);
      const record = shipmentRecordById(shipmentId);
      if (!record) return fail(404, "RESOURCE_NOT_FOUND", `发货单不存在：${shipmentId}`);
      return jsonResponse(200, shipmentViewOf(record));
    }

    if (method === "POST" && path.startsWith("/api/shipments/") && path.endsWith("/ship")) {
      const shipmentId = path.slice("/api/shipments/".length, -"/ship".length);
      const record = shipmentRecordById(shipmentId);
      if (!record) return fail(404, "RESOURCE_NOT_FOUND", `发货单不存在：${shipmentId}`);
      const view = shipmentViewOf(record);
      if (view.status !== "DRAFT" && view.status !== "PACKED") {
        return jsonResponse(409, {
          error: {
            code: "KERNEL_REJECTED",
            message: `发货单状态不允许确认发货：${view.status}`,
            reason: "INVALID_STATE_TRANSITION",
          },
        });
      }
      // 硬闸与内核 assertShippable 同序：箱 → 差异 → 数量 → 送达信息。
      const liveBoxes = record.boxes.filter((box) => box.status !== "VOIDED");
      if (liveBoxes.length === 0) {
        return jsonResponse(422, {
          error: {
            code: "KERNEL_REJECTED",
            message: "还没有装箱，先装箱再确认发货",
            reason: "SHIPMENT_NO_BOXES",
          },
        });
      }
      if (liveBoxes.some((box) => box.hasDiscrepancy)) {
        return jsonResponse(422, {
          error: {
            code: "KERNEL_REJECTED",
            message: "箱唛与明细不一致，先核对差异",
            reason: "SHIPMENT_DISCREPANCY_UNRESOLVED",
          },
        });
      }
      if (view.printBlockedReason === "QUANTITY_MISMATCH") {
        return jsonResponse(422, {
          error: {
            code: "KERNEL_REJECTED",
            message: `箱内数量 ${view.boxQuantity} 与发货数量 ${view.totalQuantity} 不一致：先核对差异`,
            reason: "SHIPMENT_QUANTITY_MISMATCH",
          },
        });
      }
      const order = orderById(record.shipment.orderId)!;
      const customer = customerById(order.customerId);
      // 与内核 hasDeliveryContact 同口径：地址或客户联系电话有一个即可。
      if (!record.shipment.address?.trim() && !customer?.contactPhone?.trim()) {
        return jsonResponse(422, {
          error: {
            code: "KERNEL_REJECTED",
            message: "缺少收货地址与联系电话，无法确认发货",
            reason: "SHIPMENT_ADDRESS_MISSING",
          },
        });
      }
      record.shipment.status = "SHIPPED";
      record.shipment.shippedAt = now().toISOString();
      const orderIndex = state.orders.findIndex((candidate) => candidate.id === order.id);
      if (orderIndex >= 0) {
        state.orders[orderIndex] = {
          ...order,
          status: "SHIPPED",
          progressPct: 100,
          updatedAt: now().toISOString(),
        };
      }
      auditShipment("SHIPMENT_CONFIRMED", shipmentId, { status: "SHIPPED" });
      persist();
      return jsonResponse(200, { shipment: record.shipment, view: shipmentViewOf(record) });
    }

    if (method === "POST" && path.startsWith("/api/shipments/") && path.endsWith("/boxes")) {
      const shipmentId = path.slice("/api/shipments/".length, -"/boxes".length);
      const record = shipmentRecordById(shipmentId);
      if (!record) return fail(404, "RESOURCE_NOT_FOUND", `发货单不存在：${shipmentId}`);
      if (record.boxes.length > 0) {
        return jsonResponse(422, {
          error: {
            code: "KERNEL_REJECTED",
            message: "该发货单已有箱号，请先作废旧箱再重建",
            reason: "BOXES_ALREADY_EXIST",
          },
        });
      }
      const parsed = CreateBoxesInput.safeParse({ ...body, shipmentId });
      if (!parsed.success) return fail(400, "INVALID_INPUT", "建箱入参未通过校验");
      if (!parsed.data.autoAssign) {
        return fail(400, "INVALID_INPUT", "mock 只支持自动均分建箱（autoAssign）");
      }
      const order = orderById(record.shipment.orderId)!;
      // 与内核同算法：每条明细按箱数均分，余数从前往后各加 1 毫单位。
      const perBox: number[][] = Array.from({ length: parsed.data.count }, () => []);
      record.shipment.items.forEach((item, itemIndex) => {
        const total = milliOf(item.quantity.value);
        const base = Math.floor(total / parsed.data.count);
        const remainder = total - base * parsed.data.count;
        for (let index = 0; index < parsed.data.count; index += 1) {
          const quantityMilli = base + (index < remainder ? 1 : 0);
          if (quantityMilli <= 0) continue;
          perBox[index]![itemIndex] = quantityMilli;
        }
      });
      const createdAt = now().toISOString();
      const created: OrderBox[] = perBox.map((quantities, index) => {
        const boxNo = `BOX-${String(index + 1).padStart(2, "0")}`;
        const items = quantities
          .map((quantityMilli, itemIndex) => {
            const item = record.shipment.items[itemIndex];
            if (!item || !quantityMilli) return null;
            const orderItem = order.items.find((candidate) => candidate.id === item.orderItemId);
            return {
              shipmentItemId: item.id,
              orderItemId: item.orderItemId,
              description: orderItem?.description ?? "",
              quantity: roundQuantity(quantityMilli),
              unit: item.quantity.unit,
            };
          })
          .filter((item): item is NonNullable<typeof item> => item !== null);
        return {
          id: uuid(),
          shipmentId,
          boxNo,
          seq: index + 1,
          // 与内核 buildBoxQr 同一形状：tenant/order/box/seq。
          qr: `${MOCK_TENANT_ID}/${order.id}/${boxNo}/${index + 1}`,
          status: "OPEN" as const,
          quantity: roundQuantity(quantities.reduce((sum, value) => sum + (value ?? 0), 0)),
          items,
          grossWeightKg: null,
          size: null,
          note: null,
          hasDiscrepancy: false,
          verifiedAt: null,
          printedAt: null,
          printCount: 0,
          createdAt,
        };
      });
      record.boxes = created;
      auditShipment("PRINT_BOX_CREATED", shipmentId, { boxCount: created.length });
      persist();
      return jsonResponse(200, { boxes: created, shipment: shipmentViewOf(record) });
    }

    if (method === "POST" && path.startsWith("/api/shipments/") && path.endsWith("/pick-scan")) {
      const shipmentId = path.slice("/api/shipments/".length, -"/pick-scan".length);
      const record = shipmentRecordById(shipmentId);
      if (!record) return fail(404, "RESOURCE_NOT_FOUND", `发货单不存在：${shipmentId}`);
      const parsed = PickScanInput.safeParse({ ...body, shipmentId });
      if (!parsed.success) return fail(400, "INVALID_INPUT", "拣货扫码入参未通过校验");
      const order = orderById(record.shipment.orderId)!;
      const sample = MOCK_SAMPLES.find((candidate) => candidate.code === parsed.data.code.trim());
      const orderItem = sample
        ? order.items.find((candidate) => candidate.sampleId === sample.id)
        : undefined;
      const shipmentItem = orderItem
        ? record.shipment.items.find((candidate) => candidate.orderItemId === orderItem.id)
        : undefined;
      const quantity = parsed.data.quantity ?? 1;
      const ok = Boolean(shipmentItem);
      const scan: ShipmentScanEvent = {
        id: uuid(),
        type: "PICK",
        result: ok ? "OK" : "UNKNOWN_CODE",
        qrPayload: parsed.data.code,
        orderItemId: shipmentItem?.orderItemId ?? null,
        quantity: ok ? quantity : null,
        unit: shipmentItem?.quantity.unit ?? null,
        message: ok ? `已记拣货 ${quantity}` : `商品码 ${parsed.data.code} 不在本单`,
        scannedBy: "mobile-user",
        createdAt: now().toISOString(),
      };
      record.scans = [...record.scans, scan];
      persist();
      return jsonResponse(
        200,
        ScanResult.parse({
          ok,
          result: scan.result,
          message: scan.message,
          box: null,
          expected: null,
          actual: null,
          shipment: shipmentViewOf(record),
        }),
      );
    }

    if (method === "POST" && path.startsWith("/api/shipments/") && path.endsWith("/verify-scan")) {
      const shipmentId = path.slice("/api/shipments/".length, -"/verify-scan".length);
      const record = shipmentRecordById(shipmentId);
      if (!record) return fail(404, "RESOURCE_NOT_FOUND", `发货单不存在：${shipmentId}`);
      const parsed = VerifyScanInput.safeParse({ ...body, shipmentId });
      if (!parsed.success) return fail(400, "INVALID_INPUT", "扫码复核入参未通过校验");
      const order = orderById(record.shipment.orderId)!;
      const box = record.boxes.find(
        (candidate) => candidate.qr === parsed.data.boxQr.trim() && candidate.status !== "VOIDED",
      );
      if (!box) {
        return jsonResponse(
          200,
          ScanResult.parse({
            ok: false,
            result: "WRONG_BOX",
            message: "箱唛已作废或不属于本发货单",
            box: null,
            expected: null,
            actual: null,
            shipment: shipmentViewOf(record),
          }),
        );
      }
      const sample = MOCK_SAMPLES.find(
        (candidate) => candidate.code === parsed.data.itemCode.trim(),
      );
      const orderItem = sample
        ? order.items.find((candidate) => candidate.sampleId === sample.id)
        : undefined;
      const boxItem = orderItem
        ? box.items.find((candidate) => candidate.orderItemId === orderItem.id)
        : undefined;
      const expectedMilli = boxItem ? milliOf(boxItem.quantity) : 0;
      const scannedMilli = milliOf(parsed.data.quantity);
      // mock 不做累计：一次扫满箱内应有量即通过。真实内核按 OK 事件累计，
      // 逐次扫的场景由 API 侧保证，这里只保证「相等才通过」这条闸门同口径。
      const ok = expectedMilli > 0 && scannedMilli === expectedMilli;
      const message = ok
        ? `箱 ${box.boxNo} 复核通过`
        : boxItem
          ? `箱 ${box.boxNo} 应有 ${boxItem.quantity} ${boxItem.unit}，实扫 ${parsed.data.quantity}`
          : `箱 ${box.boxNo} 不应包含该商品`;
      record.scans = [
        ...record.scans,
        {
          id: uuid(),
          type: "VERIFY",
          result: ok ? "OK" : "MISMATCH",
          qrPayload: parsed.data.boxQr,
          orderItemId: boxItem?.orderItemId ?? null,
          quantity: parsed.data.quantity,
          unit: boxItem?.unit ?? null,
          message,
          scannedBy: "mobile-user",
          createdAt: now().toISOString(),
        },
      ];
      if (ok) {
        box.status = "PACKED";
        box.verifiedAt = now().toISOString();
      } else {
        box.hasDiscrepancy = true;
      }
      persist();
      return jsonResponse(
        200,
        ScanResult.parse({
          ok,
          result: ok ? "OK" : "MISMATCH",
          message,
          box,
          expected: boxItem
            ? { quantity: boxItem.quantity, unit: boxItem.unit, description: boxItem.description }
            : null,
          actual: { quantity: parsed.data.quantity, unit: boxItem?.unit ?? "piece" },
          shipment: shipmentViewOf(record),
        }),
      );
    }

    if (method === "POST" && path === "/api/print/jobs/bundle") {
      const shipmentId = typeof body.shipmentId === "string" ? body.shipmentId : "";
      const record = shipmentRecordById(shipmentId);
      if (!record) return fail(404, "RESOURCE_NOT_FOUND", `发货单不存在：${shipmentId}`);
      const view = shipmentViewOf(record);
      if (view.printBlockedReason !== null) {
        // 与内核 enqueueBundle 同口径：差异 / 无箱 / 数量不符一律不排队。
        return jsonResponse(422, {
          error: {
            code: "KERNEL_REJECTED",
            message:
              view.printBlockedReason === "DISCREPANCY"
                ? "箱唛与明细不一致：先核对差异"
                : view.printBlockedReason === "NO_BOXES"
                  ? "还没有箱号：请先生成箱唛"
                  : `箱内数量 ${view.boxQuantity} 与发货数量 ${view.totalQuantity} 不一致：先核对差异`,
            reason:
              view.printBlockedReason === "DISCREPANCY"
                ? "PRINT_DISCREPANCY_UNRESOLVED"
                : "PRINT_QUANTITY_MISMATCH",
          },
        });
      }
      const createdAt = now().toISOString();
      const jobs = (["PICKING_LIST", "DELIVERY_NOTE", "BOX_LABEL"] as const).map((kind, index) => ({
        id: uuid(),
        kind,
        orderId: view.orderId,
        shipmentId,
        boxId: null,
        labelSeq: null,
        templateVersion: 1,
        format: "HTML" as const,
        copies: 1,
        priority: index,
        status: "QUEUED" as const,
        isTest: false,
        idempotencyKey: `mock-${shipmentId}-${kind}`,
        reprintReason: null,
        requestedBy: "mobile-user",
        attempts: 0,
        lastError: null,
        printerId: null,
        agentId: null,
        snapshotId: null,
        createdAt,
        completedAt: null,
      }));
      auditShipment("PRINT_JOB_CREATED", shipmentId, { jobCount: jobs.length });
      persist();
      return jsonResponse(200, { jobs, deduplicated: [] });
    }

    return fail(404, "NOT_FOUND", `mock 未实现 ${method} ${path}`);
  };

  return {
    async fetch(input, init) {
      if (latency > 0) await new Promise((resolve) => setTimeout(resolve, latency));
      if (state.offline) throw new TypeError("网络已断开（模拟）");
      const url = new URL(input, "http://mock.local");
      const method = (init?.method ?? "GET").toUpperCase();
      try {
        return handle(method, url.pathname, url.searchParams, readBody(init));
      } catch (error) {
        return fail(500, "INTERNAL", error instanceof Error ? error.message : "mock 内部错误");
      }
    },
    setOffline(offline) {
      state.offline = offline;
      persist();
    },
    isOffline() {
      return state.offline;
    },
    simulateRemoteEdit(quoteId) {
      const quote = quoteId
        ? quoteById(quoteId)
        : state.quotes.find((entry) => entry.status === "DRAFT");
      if (!quote) throw new Error("没有可模拟的草稿报价");
      const first = quote.items[0];
      if (first) {
        first.unitPrice = { amount: first.unitPrice.amount + 100, currency: quote.currency };
        first.lineTotal = {
          amount: Math.round(first.unitPrice.amount * first.quantity.value),
          currency: quote.currency,
        };
      }
      recalc(quote);
      quote.version += 1;
      touchApproval(quote);
      persist();
      return { version: quote.version, total: quote.total.amount };
    },
    reset() {
      state = stateFromSeed(now());
      options.storage.clear();
      persist();
    },
  };
}
