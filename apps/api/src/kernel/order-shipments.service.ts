import {
  customers,
  orderBoxItems,
  orderBoxes,
  orderItems,
  orderShipmentItems,
  orderShipments,
  orders,
} from "@weave-order/db";
import type { Db, Tx } from "@weave-order/db";
import { CreateShipmentInput, UpdateShipmentDraftInput } from "@weave-order/schema";
import type { Shipment, ShipmentLineItem } from "@weave-order/schema";
import { and, asc, eq, inArray, ne } from "drizzle-orm";
import { appendAudit } from "./audit";
import type { KernelContext } from "./audit";
import { KernelError } from "./errors";
import { milliToQuantity, quantityToMilli } from "./money";
import { toIso, toIsoOrNull } from "./mappers";
import { compareShipmentQuantities } from "./shipment-quantities";

type ShipmentRow = typeof orderShipments.$inferSelect;
type ShipmentItemRow = typeof orderShipmentItems.$inferSelect;

/** 发货单号由 ID 派生：不需要额外序列，也不会因为并发插入而重复。 */
export function shipmentNo(shipmentId: string): string {
  return `SH-${shipmentId.slice(0, 8).toUpperCase()}`;
}

function mapShipment(row: ShipmentRow, items: ShipmentLineItem[]): Shipment {
  return {
    id: row.id,
    tenantId: row.tenantId,
    orderId: row.orderId,
    status: row.status,
    carrier: row.carrier,
    trackingNumber: row.trackingNumber,
    address: row.address,
    items,
    shippedAt: toIsoOrNull(row.shippedAt),
    deliveredAt: toIsoOrNull(row.deliveredAt),
    createdAt: toIso(row.createdAt),
  };
}

/**
 * 订单发货单内核服务（非寄样）。
 *
 * 关键约束：同一订单行的累计发货量不得超过订购量（取消的发货单不计），
 * 因此「先超发再对账」在数据层就不可能发生。
 */
export class OrderShipmentService {
  constructor(
    private readonly db: Db,
    private readonly tenantId: string,
  ) {}

  async create(input: unknown, ctx: KernelContext): Promise<Shipment> {
    const parsed = CreateShipmentInput.parse(input);
    // C-002 写模型：锁订单 → 校验租户/订单/请求键 → 状态与可建量 → 同事务写行。
    // 可建量是「已发 + 本次」的合计，只有锁住订单行之后再读，同一订单行的并发
    // 建单才会串行化；读事务外的快照会让两笔各自通过校验，终态超发（规则 5）。
    return this.db.transaction((tx) => this.createLocked(tx, parsed, ctx));
  }

  /** create 的事务体：调用方必须已开启事务，这里第一件事就是锁订单行。 */
  private async createLocked(
    tx: Tx,
    parsed: CreateShipmentInput,
    ctx: KernelContext,
  ): Promise<Shipment> {
    // 锁序按 C-002 规则 1：只取订单行锁，不再取发货单/箱锁。
    const orderRows = await tx
      .select()
      .from(orders)
      .where(and(eq(orders.id, parsed.orderId), eq(orders.tenantId, this.tenantId)))
      .limit(1)
      .for("update");
    const order = orderRows[0];
    if (!order) {
      throw new KernelError("RESOURCE_NOT_FOUND", `订单不存在：${parsed.orderId}`, {
        resourceType: "order",
        resourceId: parsed.orderId,
      });
    }
    if (order.status === "DRAFT" || order.status === "CANCELLED") {
      throw new KernelError("KERNEL_REJECTED", `订单状态不允许发货：${order.status}`, {
        reason: "INVALID_STATE_TRANSITION",
      });
    }

    const lineRows = await tx.select().from(orderItems).where(eq(orderItems.orderId, order.id));
    const linesById = new Map(lineRows.map((line) => [line.id, line]));
    const requested = new Map<string, number>();
    for (const item of parsed.items) {
      const line = linesById.get(item.orderItemId);
      if (!line) {
        throw new KernelError("RESOURCE_NOT_FOUND", `订单行不存在：${item.orderItemId}`, {
          resourceType: "order_item",
          resourceId: item.orderItemId,
        });
      }
      if (line.unit !== item.quantity.unit) {
        throw new KernelError(
          "KERNEL_REJECTED",
          `数量单位与订单行不一致：订单行 ${line.id} 为 ${line.unit}`,
          { reason: "UNIT_MISMATCH" },
        );
      }
      requested.set(
        item.orderItemId,
        (requested.get(item.orderItemId) ?? 0) + quantityToMilli(item.quantity.value),
      );
    }

    // 已发货量（不含取消/已删除）
    const existing = await tx
      .select({
        orderItemId: orderShipmentItems.orderItemId,
        quantityMilli: orderShipmentItems.quantityMilli,
      })
      .from(orderShipmentItems)
      .innerJoin(orderShipments, eq(orderShipments.id, orderShipmentItems.shipmentId))
      .where(
        and(
          eq(orderShipmentItems.tenantId, this.tenantId),
          eq(orderShipments.orderId, order.id),
          ne(orderShipments.status, "CANCELLED"),
        ),
      );
    const shipped = new Map<string, number>();
    for (const row of existing) {
      shipped.set(row.orderItemId, (shipped.get(row.orderItemId) ?? 0) + row.quantityMilli);
    }
    for (const [orderItemId, add] of requested) {
      const line = linesById.get(orderItemId)!;
      const next = (shipped.get(orderItemId) ?? 0) + add;
      if (next > line.quantityMilli) {
        throw new KernelError(
          "KERNEL_REJECTED",
          `发货数量超过订单数量：订单行 ${line.description} 订购 ${milliToQuantity(line.quantityMilli)}，` +
            `已发 ${milliToQuantity(shipped.get(orderItemId) ?? 0)}，本次 ${milliToQuantity(add)}`,
          { reason: "QUANTITY_EXCEEDED" },
        );
      }
    }

    const rows = await tx
      .insert(orderShipments)
      .values({
        tenantId: this.tenantId,
        orderId: order.id,
        status: "DRAFT",
        carrier: parsed.carrier ?? null,
        trackingNumber: parsed.trackingNumber ?? null,
        address: parsed.address ?? null,
      })
      .returning();
    const row = rows[0];
    if (!row) {
      throw new KernelError("KERNEL_REJECTED", "发货单写入未返回记录", {
        reason: "INSERT_RETURNED_NO_ROW",
      });
    }
    const inserted = await tx
      .insert(orderShipmentItems)
      .values(
        parsed.items.map((item) => ({
          tenantId: this.tenantId,
          shipmentId: row.id,
          orderItemId: item.orderItemId,
          quantityMilli: quantityToMilli(item.quantity.value),
          unit: item.quantity.unit,
        })),
      )
      .returning();

    await appendAudit(
      tx,
      ctx,
      {
        action: "SHIPMENT_CREATED",
        entityType: "order_shipment",
        entityId: row.id,
        before: null,
        after: {
          orderId: order.id,
          orderNo: order.code,
          itemCount: inserted.length,
        },
      },
      this.tenantId,
    );

    return mapShipment(
      row,
      inserted.map((item) => ({
        id: item.id,
        orderItemId: item.orderItemId,
        quantity: { value: milliToQuantity(item.quantityMilli), unit: item.unit },
      })),
    );
  }

  /**
   * 修改发货草稿的承运信息 / 收货地址。
   *
   * 只有 DRAFT 可改：确认后的地址再变，履约记录就和客户签收的对不上了。
   */
  async updateDraft(shipmentId: string, input: unknown, ctx: KernelContext): Promise<Shipment> {
    const parsed = UpdateShipmentDraftInput.parse(input);
    return this.db.transaction(async (tx) => {
      const rows = await tx
        .select()
        .from(orderShipments)
        .where(and(eq(orderShipments.id, shipmentId), eq(orderShipments.tenantId, this.tenantId)))
        .limit(1)
        .for("update");
      const row = rows[0];
      if (!row) {
        throw new KernelError("RESOURCE_NOT_FOUND", `发货单不存在：${shipmentId}`, {
          resourceType: "order_shipment",
          resourceId: shipmentId,
        });
      }
      if (row.status !== "DRAFT") {
        throw new KernelError("KERNEL_REJECTED", "只有草稿发货单可以修改", {
          reason: "SHIPMENT_NOT_DRAFT",
        });
      }

      const patch = {
        carrier: parsed.carrier !== undefined ? parsed.carrier : row.carrier,
        trackingNumber:
          parsed.trackingNumber !== undefined ? parsed.trackingNumber : row.trackingNumber,
        address: parsed.address !== undefined ? parsed.address : row.address,
      };
      await tx.update(orderShipments).set(patch).where(eq(orderShipments.id, shipmentId));
      await appendAudit(
        tx,
        ctx,
        {
          action: "SHIPMENT_UPDATED",
          entityType: "order_shipment",
          entityId: shipmentId,
          before: {
            carrier: row.carrier,
            trackingNumber: row.trackingNumber,
            address: row.address,
          },
          after: patch,
        },
        this.tenantId,
      );

      const items = await tx
        .select()
        .from(orderShipmentItems)
        .where(eq(orderShipmentItems.shipmentId, shipmentId))
        .orderBy(asc(orderShipmentItems.id));
      return mapShipment(
        { ...row, ...patch },
        items.map((item) => ({
          id: item.id,
          orderItemId: item.orderItemId,
          quantity: { value: milliToQuantity(item.quantityMilli), unit: item.unit },
        })),
      );
    });
  }

  async getById(shipmentId: string): Promise<Shipment> {
    const rows = await this.db
      .select()
      .from(orderShipments)
      .where(and(eq(orderShipments.id, shipmentId), eq(orderShipments.tenantId, this.tenantId)))
      .limit(1);
    const row = rows[0];
    if (!row) {
      throw new KernelError("RESOURCE_NOT_FOUND", `发货单不存在：${shipmentId}`, {
        resourceType: "order_shipment",
        resourceId: shipmentId,
      });
    }
    const items = await this.db
      .select()
      .from(orderShipmentItems)
      .where(eq(orderShipmentItems.shipmentId, shipmentId))
      .orderBy(asc(orderShipmentItems.id));
    return mapShipment(
      row,
      items.map((item) => ({
        id: item.id,
        orderItemId: item.orderItemId,
        quantity: { value: milliToQuantity(item.quantityMilli), unit: item.unit },
      })),
    );
  }

  async listByOrder(orderId: string): Promise<Shipment[]> {
    const rows = await this.db
      .select()
      .from(orderShipments)
      .where(and(eq(orderShipments.orderId, orderId), eq(orderShipments.tenantId, this.tenantId)));
    if (rows.length === 0) return [];
    const items = await this.db
      .select()
      .from(orderShipmentItems)
      .where(
        inArray(
          orderShipmentItems.shipmentId,
          rows.map((row) => row.id),
        ),
      );
    const byShipment = new Map<string, ShipmentItemRow[]>();
    for (const item of items) {
      const list = byShipment.get(item.shipmentId) ?? [];
      list.push(item);
      byShipment.set(item.shipmentId, list);
    }
    return rows.map((row) =>
      mapShipment(
        row,
        (byShipment.get(row.id) ?? []).map((item) => ({
          id: item.id,
          orderItemId: item.orderItemId,
          quantity: { value: milliToQuantity(item.quantityMilli), unit: item.unit },
        })),
      ),
    );
  }

  /** 确认发货：DRAFT/PACKED -> SHIPPED，同时把订单推进到 SHIPPED。 */
  async markShipped(shipmentId: string, ctx: KernelContext): Promise<Shipment> {
    if (ctx.actor.type !== "HUMAN") {
      throw new KernelError("PERMISSION_DENIED", "确认发货必须由人类执行");
    }
    const shippedAt = new Date();
    return this.db.transaction(async (tx) => {
      // 双击并发时两次调用都会看到 DRAFT；锁住发货单并带状态条件更新，
      // 保证只有一次确认、一条 SHIPMENT_CONFIRMED 审计。
      const lockedRows = await tx
        .select()
        .from(orderShipments)
        .where(and(eq(orderShipments.id, shipmentId), eq(orderShipments.tenantId, this.tenantId)))
        .limit(1)
        .for("update");
      const current = lockedRows[0];
      if (!current) {
        throw new KernelError("RESOURCE_NOT_FOUND", `发货单不存在：${shipmentId}`, {
          resourceType: "order_shipment",
          resourceId: shipmentId,
        });
      }
      if (current.status !== "DRAFT" && current.status !== "PACKED") {
        throw new KernelError("KERNEL_REJECTED", `发货单状态不允许确认发货：${current.status}`, {
          reason: "INVALID_STATE_TRANSITION",
        });
      }
      // 确认发货是内核动作：HTTP、智能体、工具都走这个入口，硬闸必须落在内核，
      // 否则换条路就能绕过「差异未核对禁止发货」（C-002）。
      const items = await tx
        .select()
        .from(orderShipmentItems)
        .where(eq(orderShipmentItems.shipmentId, shipmentId))
        .orderBy(asc(orderShipmentItems.id));
      await this.assertShippable(tx, current, items);
      const rows = await tx
        .update(orderShipments)
        .set({ status: "SHIPPED", shippedAt })
        .where(
          and(
            eq(orderShipments.id, shipmentId),
            eq(orderShipments.tenantId, this.tenantId),
            eq(orderShipments.status, current.status),
          ),
        )
        .returning();
      const row = rows[0];
      if (!row) {
        throw new KernelError("KERNEL_REJECTED", "发货单状态已变化，请刷新后重试", {
          reason: "VERSION_CONFLICT",
        });
      }
      await tx
        .update(orders)
        .set({ status: "SHIPPED", progressPct: 100, updatedAt: shippedAt })
        .where(and(eq(orders.id, row.orderId), eq(orders.tenantId, this.tenantId)));
      await appendAudit(
        tx,
        ctx,
        {
          action: "SHIPMENT_CONFIRMED",
          entityType: "order_shipment",
          entityId: shipmentId,
          before: { status: current.status },
          after: { status: "SHIPPED", shippedAt: shippedAt.toISOString() },
        },
        this.tenantId,
      );
      return mapShipment(
        row,
        items.map((item) => ({
          id: item.id,
          orderItemId: item.orderItemId,
          quantity: { value: milliToQuantity(item.quantityMilli), unit: item.unit },
        })),
      );
    });
  }

  /**
   * 确认发货前的硬闸：箱、差异、数量、收货地址。
   *
   * 命中任何一条都不是「参数写错」，而是「业务规则不接受」，统一 KERNEL_REJECTED
   * （HTTP 面落 422）。放在内核而不是 HTTP 层：智能体与工具面走同一个入口，
   * 规则只有一处。
   */
  private async assertShippable(
    tx: Tx,
    shipment: ShipmentRow,
    items: ShipmentItemRow[],
  ): Promise<void> {
    const boxes = await tx
      .select()
      .from(orderBoxes)
      .where(and(eq(orderBoxes.shipmentId, shipment.id), eq(orderBoxes.tenantId, this.tenantId)));
    // 作废箱不参与发货统计：数量闸与差异闸同口径，都只看活箱。
    // 差异闸若仍看全量箱，作废箱遗留的 has_discrepancy 会把发货永久挡住，
    // 用户只能去处理一个已经丢弃的箱（产品规则 11 / C-002）。
    const liveBoxes = boxes.filter((box) => box.status !== "VOIDED");
    if (liveBoxes.length === 0) {
      throw new KernelError("KERNEL_REJECTED", "还没有装箱，先装箱再确认发货", {
        reason: "SHIPMENT_NO_BOXES",
      });
    }
    if (liveBoxes.some((box) => box.hasDiscrepancy)) {
      throw new KernelError("KERNEL_REJECTED", "箱唛与明细不一致，先核对差异", {
        reason: "SHIPMENT_DISCREPANCY_UNRESOLVED",
      });
    }
    // 作废箱释放占用：作废只改箱状态、不删箱内明细，计数时必须先排除，
    // 否则作废箱的数量还在占量（C-002）。
    const liveBoxIds = liveBoxes.map((box) => box.id);
    const boxItems = liveBoxIds.length
      ? await tx.select().from(orderBoxItems).where(inArray(orderBoxItems.boxId, liveBoxIds))
      : [];
    // 按（订单行, 单位）逐组比较，不跨单位合计：米与千克不能凑成一个数，
    // 跨单位求和会把少发被多发抵消掉（C-002 / INV-02）。
    const mismatch = compareShipmentQuantities(
      boxItems.map((item) => ({
        orderItemId: item.orderItemId,
        unit: item.unit,
        quantityMilli: item.quantityMilli,
      })),
      items.map((item) => ({
        orderItemId: item.orderItemId,
        unit: item.unit,
        quantityMilli: item.quantityMilli,
      })),
    );
    if (mismatch) {
      throw new KernelError(
        "KERNEL_REJECTED",
        `箱内数量与发货数量不一致，先核对差异：${mismatch.unit} 箱内 ${milliToQuantity(mismatch.boxedMilli)}，` +
          `应发 ${milliToQuantity(mismatch.shipmentMilli)}`,
        { reason: "SHIPMENT_QUANTITY_MISMATCH" },
      );
    }
    if (await this.hasDeliveryContact(tx, shipment)) return;
    throw new KernelError("KERNEL_REJECTED", "缺少收货地址与联系电话，无法确认发货", {
      reason: "SHIPMENT_ADDRESS_MISSING",
    });
  }

  /** 地址或客户联系电话至少有一个：送货单与箱唛总要有落点。 */
  private async hasDeliveryContact(tx: Tx, shipment: ShipmentRow): Promise<boolean> {
    if (shipment.address?.trim()) return true;
    const order = await tx
      .select({ customerId: orders.customerId })
      .from(orders)
      .where(and(eq(orders.id, shipment.orderId), eq(orders.tenantId, this.tenantId)))
      .limit(1);
    const customerId = order[0]?.customerId;
    if (!customerId) return false;
    const customer = await tx
      .select({ contactPhone: customers.contactPhone })
      .from(customers)
      .where(and(eq(customers.id, customerId), eq(customers.tenantId, this.tenantId)))
      .limit(1);
    return Boolean(customer[0]?.contactPhone?.trim());
  }
}
