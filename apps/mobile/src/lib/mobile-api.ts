import { z } from "zod";
import { ApiError, createApiClient } from "@weave-order/core";
import type { ApiClient } from "@weave-order/core";
import {
  AsrTranscription,
  CreateBoxesInput,
  CreateRevisionRequestInput,
  CreateShipmentInput,
  DecideRevisionRequestInput,
  PickScanInput,
  QuoteDetail,
  QuoteShare,
  RevisionRequest,
  ScanResult,
  ShipmentView,
  T006SuggestLinePriceInput,
  T006SuggestLinePriceResult,
  TranscribeAudioInput,
  VerifyScanInput,
  Customer,
  Order,
  Shipment,
} from "@weave-order/schema";
import type { CreatedQuoteShare, PrintJobBatchResult } from "@weave-order/schema";
import type { CustomerListItem, CustomerListOptions } from "@weave-order/schema";

/**
 * 移动端 API 面 = `packages/core` 的契约客户端 + 三个尚未进 core 的动作。
 *
 * 未冻结的 HTTP 形状集中在这里（revisions / presign / proof），
 * Track A/E 落地后只需改这一个文件；页面永远不裸 fetch。
 */

export interface PresignInput {
  mimeType: "image/jpeg" | "image/png" | "image/webp" | "application/pdf";
  byteSize: number;
  /** 统一输入的附件：key 落在 inbound/，不走 sample_images。 */
  purpose?: "inbound";
}

export interface PresignResult {
  uploadUrl: string;
  publicUrl: string;
  objectKey: string;
  method: "PUT" | "POST";
  headers: Record<string, string>;
  formData?: Record<string, string>;
}

export interface ProofInput {
  kind: "SIGNATURE" | "CARGO" | "SAMPLE" | "RECEIPT";
  imageUrl: string;
  trackingNumber?: string;
  note?: string;
}

export interface ProofReceipt {
  id: string;
  recordedAt: string;
}

export interface ShareSummary {
  share: QuoteShare;
  url: string;
  viewCount: number;
  lastViewedAt: string | null;
}

/**
 * S-003 读模型的一次取数：订单（含行）与客户，以及订单的全部发货单。
 *
 * 两个接口各司其职，端上不拼假单据：行与订购量来自 `GET /api/orders/:id/workbench`，
 * 发货单列表来自 `GET /api/orders/:id/shipments`（C-002 HTTP 面）。
 */
export interface OrderShippingSnapshot {
  order: Order;
  customer: Customer;
  shipments: Shipment[];
}

const OrderShippingSnapshotSchema = z
  .object({ order: Order, customer: Customer, shipments: z.array(Shipment) })
  .strict();

export interface MobileApi extends ApiClient {
  getQuote(quoteId: string): Promise<QuoteDetail>;
  /** 客户列表：`sort` 原样透传给服务端，移动端不二次排序。 */
  customerList(options?: CustomerListOptions): Promise<CustomerListItem[]>;
  /**
   * 建议单价（T-006）：内核按成本底线 + 默认毛利算出建议价，只读不落库。
   * 手机端拿不到成本底线，只能通过这个接口给业务员一个合规起点。
   */
  suggestLinePrice(
    input: z.input<typeof T006SuggestLinePriceInput>,
  ): Promise<z.infer<typeof T006SuggestLinePriceResult>>;
  createRevision(input: z.input<typeof CreateRevisionRequestInput>): Promise<RevisionRequest>;
  decideRevision(input: z.input<typeof DecideRevisionRequestInput>): Promise<RevisionRequest>;
  listQuoteShares(quoteId: string): Promise<ShareSummary[]>;
  presignMedia(input: PresignInput): Promise<PresignResult>;
  recordProof(input: ProofInput): Promise<ProofReceipt>;
  /** 语音转写：服务端未接 ASR 时显式失败（503），端上提示改用文字。 */
  transcribeAudio(input: z.input<typeof TranscribeAudioInput>): Promise<AsrTranscription>;
  /** 兼容 mock 的显式创建分享（core 已有同签名方法，这里只做类型收口）。 */
  createShare(input: Parameters<ApiClient["createQuoteShare"]>[0]): Promise<CreatedQuoteShare>;

  // ---- 发货域（S-003 / S-004）：全部消费 core 已冻结的契约与既有 HTTP 面 ----
  /** 订单行 + 全部发货单；发货进度按 C-002 读模型在端上换算，不新增后端字段。 */
  orderShippingSnapshot(orderId: string): Promise<OrderShippingSnapshot>;
  /** 发货单详情（箱 / 扫码记录 / 打印拦截原因）。 */
  shipmentDetail(shipmentId: string): Promise<ShipmentView>;
  /** 创建发货单：默认草稿，请求键与锁序由内核负责。 */
  createOrderShipment(
    orderId: string,
    input: Omit<z.input<typeof CreateShipmentInput>, "orderId">,
  ): Promise<ShipmentView>;
  addShipmentBoxes(
    shipmentId: string,
    input: Omit<z.input<typeof CreateBoxesInput>, "shipmentId">,
  ): Promise<ShipmentView>;
  pickShipmentCode(
    shipmentId: string,
    input: Omit<z.input<typeof PickScanInput>, "shipmentId">,
  ): Promise<ScanResult>;
  verifyShipmentCode(
    shipmentId: string,
    input: Omit<z.input<typeof VerifyScanInput>, "shipmentId">,
  ): Promise<ScanResult>;
  /** 确认发货：占用转实发，箱、数量、差异、地址的硬闸在内核。 */
  confirmShipment(shipmentId: string): Promise<ShipmentView>;
  /** 一键打印（拣货单 + 箱唛 + 发货单）：差异未核对时内核直接拒绝。 */
  printShipmentDocs(shipmentId: string): Promise<PrintJobBatchResult>;
}

export type RequestFn = (
  path: string,
  init?: RequestInit,
  call?: { toolFailure?: boolean },
) => Promise<unknown>;

const ShareSummarySchema = z
  .object({
    share: QuoteShare,
    url: z.string(),
    viewCount: z.number().int().nonnegative(),
    lastViewedAt: z.string().nullable(),
  })
  .passthrough();
const SharesResponse = z.object({ shares: z.array(ShareSummarySchema) }).strict();

const PresignResultSchema = z
  .object({
    uploadUrl: z.string(),
    publicUrl: z.string(),
    objectKey: z.string(),
    method: z.union([z.literal("PUT"), z.literal("POST")]),
    headers: z.record(z.string(), z.string()).default({}),
    formData: z.record(z.string(), z.string()).optional(),
  })
  .passthrough();

const ProofReceiptSchema = z.object({ id: z.string(), recordedAt: z.string() }).passthrough();

/**
 * 与 core 相同的失败解析：统一 `{ error: { code, message } }`。
 *
 * `toolFailure`：工具 / 审批面用 body 的 `{ok:false,error}` 表达业务失败，状态码
 * 同时回归 4xx。这类 4xx 不是传输错误，原样交回响应体，调用方的 `result.ok`
 * 判分支继续成立；只对工具路由的调用点打开，其余路由族保持原样。
 */
export function createRequester(
  baseUrl: string,
  fetchImpl: (
    input: string,
    init?: RequestInit,
  ) => Promise<{ ok: boolean; status: number; text(): Promise<string> }>,
  getToken?: () => string | null | Promise<string | null>,
): RequestFn {
  const base = baseUrl.replace(/\/$/, "");
  return async (path, init = {}, call = {}) => {
    const token = getToken ? await getToken() : null;
    const headers: Record<string, string> = { Accept: "application/json" };
    if (init.body !== undefined) headers["Content-Type"] = "application/json";
    if (token) headers.Authorization = `Bearer ${token}`;
    const response = await fetchImpl(`${base}${path}`, { ...init, headers });
    const text = await response.text();
    let json: unknown = null;
    try {
      json = text ? JSON.parse(text) : null;
    } catch {
      if (response.ok) throw new ApiError(response.status, "INTERNAL", "服务端返回非 JSON 响应");
      throw new ApiError(response.status, "INTERNAL", `请求失败（HTTP ${response.status}）`);
    }
    if (!response.ok) {
      if (call.toolFailure && response.status < 500) {
        const failure = z
          .object({
            ok: z.literal(false),
            error: z.object({ code: z.string(), message: z.string() }).passthrough(),
          })
          .safeParse(json);
        if (failure.success) return json;
      }
      const parsed = z
        .object({ error: z.object({ code: z.string(), message: z.string() }).passthrough() })
        .safeParse(json);
      if (parsed.success) {
        throw new ApiError(
          response.status,
          parsed.data.error.code,
          parsed.data.error.message,
          parsed.data.error,
        );
      }
      throw new ApiError(response.status, "INTERNAL", `请求失败（HTTP ${response.status}）`);
    }
    return json;
  };
}

export function createMobileApi(
  baseUrl: string,
  fetchImpl: (
    input: string,
    init?: RequestInit,
  ) => Promise<{ ok: boolean; status: number; text(): Promise<string> }>,
  getToken: () => string | null | Promise<string | null>,
): MobileApi {
  const request = createRequester(baseUrl, fetchImpl, getToken);
  const core = createApiClient({
    baseUrl,
    getToken,
    fetchImpl: fetchImpl as unknown as typeof fetch,
  });
  const post = (path: string, body: unknown) =>
    request(path, { method: "POST", body: JSON.stringify(body) });
  return {
    ...core,

    async getQuote(quoteId) {
      return QuoteDetail.parse(await request(`/api/quotes/${encodeURIComponent(quoteId)}`));
    },

    async customerList(options = {}) {
      return core.customerList(options);
    },

    async suggestLinePrice(input) {
      return T006SuggestLinePriceResult.parse(
        await request(
          "/api/tools/suggest-line-price",
          {
            method: "POST",
            body: JSON.stringify(T006SuggestLinePriceInput.parse(input)),
          },
          { toolFailure: true },
        ),
      );
    },

    async createRevision(input) {
      return RevisionRequest.parse(
        await post("/api/revisions", CreateRevisionRequestInput.parse(input)),
      );
    },

    async decideRevision(input) {
      return RevisionRequest.parse(
        await post("/api/revisions/decide", DecideRevisionRequestInput.parse(input)),
      );
    },

    async listQuoteShares(quoteId) {
      return SharesResponse.parse(
        await request(`/api/quote-shares?quoteId=${encodeURIComponent(quoteId)}`),
      ).shares;
    },

    async presignMedia(input) {
      return PresignResultSchema.parse(await post("/api/media/presign", input));
    },

    async recordProof(input) {
      return ProofReceiptSchema.parse(await post("/api/shipments/proof", input));
    },

    async transcribeAudio(input) {
      return AsrTranscription.parse(
        await post("/api/asr/transcriptions", TranscribeAudioInput.parse(input)),
      );
    },

    async createShare(input) {
      return core.createQuoteShare(input);
    },

    async orderShippingSnapshot(orderId) {
      const [workbench, shipments] = await Promise.all([
        core.orderWorkbench(orderId),
        core.orderShipments(orderId),
      ]);
      return OrderShippingSnapshotSchema.parse({
        order: workbench.order,
        customer: workbench.customer,
        shipments,
      });
    },

    async shipmentDetail(shipmentId) {
      return ShipmentView.parse(await core.shipment(shipmentId));
    },

    async createOrderShipment(orderId, input) {
      const result = await core.createShipment(orderId, input);
      return ShipmentView.parse(result.view);
    },

    async addShipmentBoxes(shipmentId, input) {
      const result = await core.createBoxes(shipmentId, input);
      return ShipmentView.parse(result.shipment);
    },

    async pickShipmentCode(shipmentId, input) {
      return ScanResult.parse(await core.pickScan(shipmentId, input));
    },

    async verifyShipmentCode(shipmentId, input) {
      return ScanResult.parse(await core.verifyScan(shipmentId, input));
    },

    async confirmShipment(shipmentId) {
      const result = await core.shipShipment(shipmentId);
      return ShipmentView.parse(result.view);
    },

    async printShipmentDocs(shipmentId) {
      return core.printShipmentBundle({
        shipmentId,
        pickingListCopies: 1,
        deliveryNoteCopies: 1,
        boxLabelCopies: 1,
      });
    },
  };
}
