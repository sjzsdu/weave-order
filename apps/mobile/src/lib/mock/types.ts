import type {
  Currency,
  Money,
  Order,
  OrderBox,
  QuoteLineItem,
  QuoteShare,
  QuoteStatus,
  RevisionRequest,
  Shipment,
  ShipmentScanEvent,
} from "@weave-order/schema";

/** mock 服务端的报价存储行（比契约多一个 version，模拟并发基线）。 */
export interface QuoteRecord {
  id: string;
  tenantId: string;
  customerId: string;
  status: QuoteStatus;
  currency: Currency;
  items: QuoteLineItem[];
  subtotal: Money;
  total: Money;
  amountsComputedByKernel: true;
  validityDays: number;
  expiresAt: string;
  createdAt: string;
  remarks: string | null;
  version: number;
}

export interface MockShareRecord {
  share: QuoteShare;
  events: Array<{ type: string; at: string }>;
}

/**
 * mock 的发货单记录：契约实体（列表用）+ 箱 + 扫码事件（详情视图用）。
 * 与真实内核同构：`GET /api/orders/:id/shipments` 只回实体，箱与扫码只在详情里出现。
 */
export interface MockShipmentRecord {
  shipment: Shipment;
  boxes: OrderBox[];
  scans: ShipmentScanEvent[];
}

export interface MockState {
  quotes: QuoteRecord[];
  approvals: import("@weave-order/schema").ApprovalItem[];
  revisions: RevisionRequest[];
  shares: MockShareRecord[];
  orders: Order[];
  shipments: MockShipmentRecord[];
  audit: import("@weave-order/schema").AuditLogEntry[];
  seq: number;
  offline: boolean;
}

export interface MockStorage {
  load(): MockState | null;
  save(state: MockState): void;
  clear(): void;
}
