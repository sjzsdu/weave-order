import type { Order, OrderBox, Shipment, ShipmentScanEvent } from "@weave-order/schema";
import type { MockShipmentRecord } from "./types";
import { MOCK_CUSTOMERS, MOCK_SAMPLES, MOCK_TENANT_ID } from "./seed";

/**
 * 演示用的订单与发货单。
 *
 * 形状与 C-002 的读模型对齐，专门覆盖移动端要看的四种状态：
 *
 * 1. `SO-251128-0003` 部分发货：L1 发完且另有占用、L2 还有可建量、L3 超发（负值保留）、
 *    L4 是另一单位（件）—— 证明不跨单位合计；
 * 2. 同一订单里有已发货 / 已封箱 / 草稿 / 已取消四张发货单，草稿那张箱与扫码已完成，
 *    用来演示「可以直接确认发货」的准备中态；
 * 3. `SO-251203-0011` 的草稿发货单有一箱差异未核对 —— 打印与确认都必须被挡住；
 * 4. `SO-251203-0011` 另有一行没有任何发货单 —— 演示「新建发货单」。
 *
 * 超发的 L3 只存在于种子数据：内核写入路径不接受超过订购量的发货（WAN 的既有约束），
 * 但历史数据可能超发，界面必须原样显示负值而不是截零。
 */

const ORDER_ONE_ID = "55555555-5555-4555-8555-000000000001";
const ORDER_TWO_ID = "55555555-5555-4555-8555-000000000002";

const LINE = {
  twill: "44444444-4444-4444-8444-000000000011",
  tencel: "44444444-4444-4444-8444-000000000012",
  linen: "44444444-4444-4444-8444-000000000013",
  webbing: "44444444-4444-4444-8444-000000000014",
  polyester: "44444444-4444-4444-8444-000000000021",
  cotton21: "44444444-4444-4444-8444-000000000022",
} as const;

const SHIPMENT = {
  shipped: "66666666-6666-4666-8666-000000000001",
  packed: "66666666-6666-4666-8666-000000000002",
  draft: "66666666-6666-4666-8666-000000000003",
  cancelled: "66666666-6666-4666-8666-000000000004",
  discrepancy: "66666666-6666-4666-8666-000000000005",
} as const;

const SAMPLE = {
  cotton32: MOCK_SAMPLES[0]!.id,
  polyester40: MOCK_SAMPLES[1]!.id,
  linen: MOCK_SAMPLES[2]!.id,
  cotton21: MOCK_SAMPLES[3]!.id,
} as const;

function money(cents: number) {
  return { amount: cents, currency: "CNY" as const };
}

export function initialOrders(now: Date): Order[] {
  const createdAt = new Date(now.getTime() - 7 * 24 * 3600_000).toISOString();
  const updatedAt = now.toISOString();
  return [
    {
      id: ORDER_ONE_ID,
      tenantId: MOCK_TENANT_ID,
      customerId: MOCK_CUSTOMERS[0]!.id,
      quoteId: null,
      code: "SO-251128-0003",
      status: "IN_PRODUCTION",
      currency: "CNY",
      items: [
        {
          id: LINE.twill,
          sampleId: SAMPLE.cotton32,
          position: 1,
          description: "全棉斜纹 40S",
          quantity: { value: 600, unit: "meter" },
          unitPrice: money(1500),
          lineTotal: money(900_000),
        },
        {
          id: LINE.tencel,
          sampleId: SAMPLE.polyester40,
          position: 2,
          description: "天丝混纺 60S",
          quantity: { value: 400, unit: "meter" },
          unitPrice: money(1780),
          lineTotal: money(712_000),
        },
        {
          id: LINE.linen,
          sampleId: SAMPLE.linen,
          position: 3,
          description: "亚麻 55S",
          quantity: { value: 120, unit: "meter" },
          unitPrice: money(2100),
          lineTotal: money(252_000),
        },
        {
          id: LINE.webbing,
          sampleId: SAMPLE.cotton21,
          position: 4,
          description: "全棉织带 25mm",
          quantity: { value: 2000, unit: "piece" },
          unitPrice: money(320),
          lineTotal: money(640_000),
        },
      ],
      total: money(2_504_000),
      dueDate: new Date(now.getTime() + 12 * 24 * 3600_000).toISOString(),
      progressPct: 45,
      createdAt,
      updatedAt,
    },
    {
      id: ORDER_TWO_ID,
      tenantId: MOCK_TENANT_ID,
      customerId: MOCK_CUSTOMERS[1]!.id,
      quoteId: null,
      code: "SO-251203-0011",
      status: "CONFIRMED",
      currency: "CNY",
      items: [
        {
          id: LINE.polyester,
          sampleId: SAMPLE.polyester40,
          position: 1,
          description: "涤棉 40S 190g",
          quantity: { value: 300, unit: "meter" },
          unitPrice: money(960),
          lineTotal: money(288_000),
        },
        {
          id: LINE.cotton21,
          sampleId: SAMPLE.cotton21,
          position: 2,
          description: "21S 普梳棉 260g",
          quantity: { value: 500, unit: "meter" },
          unitPrice: money(1120),
          lineTotal: money(560_000),
        },
      ],
      total: money(848_000),
      dueDate: new Date(now.getTime() + 20 * 24 * 3600_000).toISOString(),
      progressPct: 0,
      createdAt,
      updatedAt,
    },
  ];
}

function box(input: {
  id: string;
  shipmentId: string;
  orderId: string;
  boxNo: string;
  seq: number;
  quantity: number;
  status: OrderBox["status"];
  description: string;
  orderItemId: string;
  shipmentItemId: string;
  hasDiscrepancy?: boolean;
  verifiedAt?: string | null;
  unit: OrderBox["items"][number]["unit"];
  createdAt: string;
}): OrderBox {
  return {
    id: input.id,
    shipmentId: input.shipmentId,
    boxNo: input.boxNo,
    seq: input.seq,
    // 与内核 `buildBoxQr` 同一形状：tenant/order/box/seq（不含价格）。
    qr: `${MOCK_TENANT_ID}/${input.orderId}/${input.boxNo}/${input.seq}`,
    status: input.status,
    quantity: input.quantity,
    items: [
      {
        shipmentItemId: input.shipmentItemId,
        orderItemId: input.orderItemId,
        description: input.description,
        quantity: input.quantity,
        unit: input.unit,
      },
    ],
    grossWeightKg: null,
    size: null,
    note: null,
    hasDiscrepancy: input.hasDiscrepancy ?? false,
    verifiedAt: input.verifiedAt ?? null,
    printedAt: input.verifiedAt ?? null,
    printCount: input.verifiedAt ? 1 : 0,
    createdAt: input.createdAt,
  };
}

export function initialShipmentRecords(now: Date): MockShipmentRecord[] {
  const base = now.getTime();
  const at = (days: number) => new Date(base - days * 24 * 3600_000).toISOString();

  const shipped: Shipment = {
    id: SHIPMENT.shipped,
    tenantId: MOCK_TENANT_ID,
    orderId: ORDER_ONE_ID,
    status: "SHIPPED",
    carrier: "顺丰",
    trackingNumber: "SF7788123400",
    address: "江苏省苏州市吴江区盛泽镇纺织路 88 号",
    items: [
      {
        id: "77777777-7777-4777-8777-000000000011",
        orderItemId: LINE.twill,
        quantity: { value: 450, unit: "meter" },
      },
      {
        id: "77777777-7777-4777-8777-000000000012",
        orderItemId: LINE.linen,
        quantity: { value: 130, unit: "meter" },
      },
    ],
    shippedAt: at(5),
    deliveredAt: at(3),
    createdAt: at(6),
  };

  const packed: Shipment = {
    id: SHIPMENT.packed,
    tenantId: MOCK_TENANT_ID,
    orderId: ORDER_ONE_ID,
    status: "PACKED",
    carrier: "顺丰",
    trackingNumber: null,
    address: "江苏省苏州市吴江区盛泽镇纺织路 88 号",
    items: [
      {
        id: "77777777-7777-4777-8777-000000000021",
        orderItemId: LINE.twill,
        quantity: { value: 50, unit: "meter" },
      },
      // 天丝这行的占用：PACKED 未发，因此该行仍有可建量（S-003 的「安排发货」）。
      {
        id: "77777777-7777-4777-8777-000000000022",
        orderItemId: LINE.tencel,
        quantity: { value: 100, unit: "meter" },
      },
    ],
    shippedAt: null,
    deliveredAt: null,
    createdAt: at(2),
  };

  const draft: Shipment = {
    id: SHIPMENT.draft,
    tenantId: MOCK_TENANT_ID,
    orderId: ORDER_ONE_ID,
    status: "DRAFT",
    carrier: "顺丰",
    trackingNumber: null,
    address: "江苏省苏州市吴江区盛泽镇纺织路 88 号 · 王师傅 138-0000-0000",
    items: [
      {
        id: "77777777-7777-4777-8777-000000000031",
        orderItemId: LINE.twill,
        quantity: { value: 100, unit: "meter" },
      },
    ],
    shippedAt: null,
    deliveredAt: null,
    createdAt: at(1),
  };

  const cancelled: Shipment = {
    id: SHIPMENT.cancelled,
    tenantId: MOCK_TENANT_ID,
    orderId: ORDER_ONE_ID,
    status: "CANCELLED",
    carrier: null,
    trackingNumber: null,
    address: null,
    items: [
      {
        id: "77777777-7777-4777-8777-000000000041",
        orderItemId: LINE.tencel,
        quantity: { value: 80, unit: "meter" },
      },
    ],
    shippedAt: null,
    deliveredAt: null,
    createdAt: at(4),
  };

  const discrepancy: Shipment = {
    id: SHIPMENT.discrepancy,
    tenantId: MOCK_TENANT_ID,
    orderId: ORDER_TWO_ID,
    status: "DRAFT",
    carrier: null,
    trackingNumber: null,
    address: null,
    items: [
      {
        id: "77777777-7777-4777-8777-000000000051",
        orderItemId: LINE.polyester,
        quantity: { value: 200, unit: "meter" },
      },
    ],
    shippedAt: null,
    deliveredAt: null,
    createdAt: at(1),
  };

  const scans: ShipmentScanEvent[] = [
    {
      id: "88888888-8888-4888-8888-000000000001",
      type: "PICK",
      result: "OK",
      qrPayload: "S-2201",
      orderItemId: LINE.twill,
      quantity: 100,
      unit: "meter",
      message: "拣货 100 米",
      scannedBy: "孙巨中",
      createdAt: at(1),
    },
    {
      id: "88888888-8888-4888-8888-000000000002",
      type: "VERIFY",
      result: "OK",
      qrPayload: `${MOCK_TENANT_ID}/${ORDER_ONE_ID}/BOX-01/1`,
      orderItemId: LINE.twill,
      quantity: 40,
      unit: "meter",
      message: "箱 BOX-01 复核通过",
      scannedBy: "孙巨中",
      createdAt: at(1),
    },
  ];

  return [
    {
      shipment: shipped,
      boxes: [
        box({
          id: "99999999-9999-4999-8999-000000000011",
          shipmentId: SHIPMENT.shipped,
          orderId: ORDER_ONE_ID,
          boxNo: "BOX-01",
          seq: 1,
          quantity: 450,
          status: "PACKED",
          description: "全棉斜纹 40S",
          orderItemId: LINE.twill,
          shipmentItemId: shipped.items[0]!.id,
          unit: "meter",
          verifiedAt: at(6),
          createdAt: at(6),
        }),
        box({
          id: "99999999-9999-4999-8999-000000000012",
          shipmentId: SHIPMENT.shipped,
          orderId: ORDER_ONE_ID,
          boxNo: "BOX-02",
          seq: 2,
          quantity: 130,
          status: "PACKED",
          description: "亚麻 55S",
          orderItemId: LINE.linen,
          shipmentItemId: shipped.items[1]!.id,
          unit: "meter",
          verifiedAt: at(6),
          createdAt: at(6),
        }),
      ],
      scans,
    },
    {
      shipment: packed,
      boxes: [
        box({
          id: "99999999-9999-4999-8999-000000000021",
          shipmentId: SHIPMENT.packed,
          orderId: ORDER_ONE_ID,
          boxNo: "BOX-01",
          seq: 1,
          quantity: 50,
          status: "PACKED",
          description: "全棉斜纹 40S",
          orderItemId: LINE.twill,
          shipmentItemId: packed.items[0]!.id,
          unit: "meter",
          verifiedAt: at(2),
          createdAt: at(2),
        }),
        box({
          id: "99999999-9999-4999-8999-000000000022",
          shipmentId: SHIPMENT.packed,
          orderId: ORDER_ONE_ID,
          boxNo: "BOX-02",
          seq: 2,
          quantity: 100,
          status: "PACKED",
          description: "天丝混纺 60S",
          orderItemId: LINE.tencel,
          shipmentItemId: packed.items[1]!.id,
          unit: "meter",
          verifiedAt: at(2),
          createdAt: at(2),
        }),
      ],
      scans: [],
    },
    {
      shipment: draft,
      boxes: [
        box({
          id: "99999999-9999-4999-8999-000000000001",
          shipmentId: SHIPMENT.draft,
          orderId: ORDER_ONE_ID,
          boxNo: "BOX-01",
          seq: 1,
          quantity: 40,
          status: "PACKED",
          description: "全棉斜纹 40S",
          orderItemId: LINE.twill,
          shipmentItemId: draft.items[0]!.id,
          unit: "meter",
          verifiedAt: at(1),
          createdAt: at(1),
        }),
        box({
          id: "99999999-9999-4999-8999-000000000002",
          shipmentId: SHIPMENT.draft,
          orderId: ORDER_ONE_ID,
          boxNo: "BOX-02",
          seq: 2,
          quantity: 35,
          status: "PACKED",
          description: "全棉斜纹 40S",
          orderItemId: LINE.twill,
          shipmentItemId: draft.items[0]!.id,
          unit: "meter",
          verifiedAt: at(1),
          createdAt: at(1),
        }),
        box({
          id: "99999999-9999-4999-8999-000000000003",
          shipmentId: SHIPMENT.draft,
          orderId: ORDER_ONE_ID,
          boxNo: "BOX-03",
          seq: 3,
          quantity: 25,
          status: "PACKED",
          description: "全棉斜纹 40S",
          orderItemId: LINE.twill,
          shipmentItemId: draft.items[0]!.id,
          unit: "meter",
          verifiedAt: at(1),
          createdAt: at(1),
        }),
      ],
      scans,
    },
    { shipment: cancelled, boxes: [], scans: [] },
    {
      shipment: discrepancy,
      boxes: [
        box({
          id: "99999999-9999-4999-8999-000000000051",
          shipmentId: SHIPMENT.discrepancy,
          orderId: ORDER_TWO_ID,
          boxNo: "BOX-01",
          seq: 1,
          quantity: 150,
          status: "PACKED",
          description: "涤棉 40S 190g",
          orderItemId: LINE.polyester,
          shipmentItemId: discrepancy.items[0]!.id,
          unit: "meter",
          verifiedAt: at(1),
          createdAt: at(1),
        }),
        box({
          id: "99999999-9999-4999-8999-000000000052",
          shipmentId: SHIPMENT.discrepancy,
          orderId: ORDER_TWO_ID,
          boxNo: "BOX-02",
          seq: 2,
          quantity: 50,
          status: "OPEN",
          description: "涤棉 40S 190g",
          orderItemId: LINE.polyester,
          shipmentItemId: discrepancy.items[0]!.id,
          unit: "meter",
          hasDiscrepancy: true,
          createdAt: at(1),
        }),
      ],
      scans: [],
    },
  ];
}

export const MOCK_ORDER_IDS = { orderOne: ORDER_ONE_ID, orderTwo: ORDER_TWO_ID } as const;
export const MOCK_SHIPMENT_IDS = SHIPMENT;
