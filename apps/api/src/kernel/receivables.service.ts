import { customers, orders, receivablePayments, receivables } from "@weave-order/db";
import type { Db } from "@weave-order/db";
import { CreateReceivableInput, RecordPaymentInput } from "@weave-order/schema";
import type { Receivable, ReceivablePayment } from "@weave-order/schema";
import { and, desc, eq, inArray } from "drizzle-orm";
import { appendAudit } from "./audit";
import type { KernelContext } from "./audit";
import { KernelError } from "./errors";
import { assertLedgerWrite } from "./ledger-authorization";
import { ownerScopeFilter } from "./data-scope";
import { toIso, toIsoOrNull } from "./mappers";

type ReceivableRow = typeof receivables.$inferSelect;
type PaymentRow = typeof receivablePayments.$inferSelect;

export function mapReceivable(row: ReceivableRow): Receivable {
  return {
    id: row.id,
    tenantId: row.tenantId,
    orderId: row.orderId,
    customerId: row.customerId,
    amount: { amount: row.amount, currency: row.currency },
    paidAmount: { amount: row.paidAmount, currency: row.currency },
    dueDate: toIso(row.dueDate),
    status: row.status,
    paidAt: toIsoOrNull(row.paidAt),
    createdAt: toIso(row.createdAt),
  };
}

export function mapPayment(row: PaymentRow): ReceivablePayment {
  return {
    id: row.id,
    tenantId: row.tenantId,
    receivableId: row.receivableId,
    amount: { amount: row.amount, currency: row.currency },
    paidAt: toIso(row.paidAt),
    note: row.note ?? null,
    proofObjectKey: row.proofObjectKey ?? null,
    recordedBy: row.recordedBy ?? null,
    createdAt: toIso(row.createdAt),
  };
}

/** 凭证 key 只能来自服务端为这笔应收签出的前缀，客户端伪造的 key 一律拒绝。 */
export function receiptObjectKeyPrefix(tenantId: string, receivableId: string): string {
  return `tenant/${tenantId}/receipts/${receivableId}/`;
}

/**
 * 应收内核服务：receivables 的唯一写入口。
 *
 * 收款是账本动作，必须由 HUMAN 执行；金额整数分，部分收款累加 paidAmount，
 * 状态由内核按「已收 vs 应收」推导，不接受调用方指定。
 */
export class ReceivableService {
  constructor(
    private readonly db: Db,
    private readonly tenantId: string,
  ) {}

  async create(input: unknown, ctx: KernelContext): Promise<Receivable> {
    assertLedgerWrite(ctx, this.tenantId, "receivable.create");
    const parsed = CreateReceivableInput.parse(input);
    return this.db.transaction(async (tx) => {
      // 应收归属随订单的客户：看不见这张订单的人不能给它挂账。
      const orderRows = await tx
        .select({ order: orders })
        .from(orders)
        .innerJoin(customers, eq(customers.id, orders.customerId))
        .where(
          and(
            eq(orders.id, parsed.orderId),
            eq(orders.tenantId, this.tenantId),
            eq(customers.tenantId, this.tenantId),
            ownerScopeFilter(tx, ctx, this.tenantId, customers.ownerId),
          ),
        )
        .limit(1)
        .for("update");
      const order = orderRows[0]?.order;
      if (!order) {
        throw new KernelError("RESOURCE_NOT_FOUND", `订单不存在：${parsed.orderId}`, {
          resourceType: "order",
          resourceId: parsed.orderId,
        });
      }
      if (order.status === "DRAFT" || order.status === "CANCELLED") {
        throw new KernelError("KERNEL_REJECTED", `订单状态 ${order.status} 不能建应收`, {
          reason: "INVALID_STATE_TRANSITION",
        });
      }
      if (parsed.amount.currency !== order.currency) {
        throw new KernelError("KERNEL_REJECTED", "应收币种与订单币种不一致", {
          reason: "CURRENCY_MISMATCH",
        });
      }
      if (parsed.amount.amount > order.totalAmount) {
        throw new KernelError("KERNEL_REJECTED", "应收金额不能超过订单总额", {
          reason: "RECEIVABLE_EXCEEDS_ORDER_TOTAL",
        });
      }

      const rows = await tx
        .insert(receivables)
        .values({
          tenantId: this.tenantId,
          orderId: order.id,
          customerId: order.customerId,
          amount: parsed.amount.amount,
          paidAmount: 0,
          currency: order.currency,
          dueDate: new Date(parsed.dueDate),
          status: "PENDING",
        })
        .returning();
      const row = rows[0];
      if (!row) {
        throw new KernelError("KERNEL_REJECTED", "应收写入未返回记录", {
          reason: "INSERT_RETURNED_NO_ROW",
        });
      }
      await appendAudit(
        tx,
        ctx,
        {
          action: "RECEIVABLE_CREATED",
          entityType: "receivable",
          entityId: row.id,
          before: null,
          after: {
            orderId: row.orderId,
            amount: row.amount,
            currency: row.currency,
            dueDate: toIso(row.dueDate),
          },
        },
        this.tenantId,
      );
      return mapReceivable(row);
    });
  }

  /**
   * 记录收款：部分收款 -> PARTIAL，收满 -> PAID；超额与币种不符一律拒绝。
   *
   * 返回值带上刚插入的那笔流水：调用方（HTTP 回执、UI）需要的正是这一次的结果。
   * 不能事后再按 paidAt 倒序查「第一条」—— paidAt 是用户可回填的到账日，
   * 补登历史回款时倒序第一条往往不是刚插入的这笔。
   */
  async recordPayment(
    input: unknown,
    ctx: KernelContext,
  ): Promise<{ receivable: Receivable; payment: ReceivablePayment }> {
    assertLedgerWrite(ctx, this.tenantId, "receivable.payment.record");
    const parsed = RecordPaymentInput.parse(input);
    const proofObjectKey = parsed.proofObjectKey ?? null;
    if (
      proofObjectKey &&
      !proofObjectKey.startsWith(receiptObjectKeyPrefix(this.tenantId, parsed.receivableId))
    ) {
      throw new KernelError("KERNEL_REJECTED", "回款凭证不是为这笔应收签发的上传地址", {
        reason: "PROOF_KEY_INVALID",
      });
    }
    // 在同一锁内核对归属与余额，避免归属判定到写入之间被交接客户。
    return this.db.transaction(async (tx) => {
      // 账本动作必须在锁内读-算-写：并发收款若读在事务外，两笔都会基于同一个
      // paidAmount 写回，后写的那笔会覆盖前一笔（丢账）。FOR UPDATE 让同一笔
      // 应收的收款串行化，第二次读到的就是第一笔提交后的值。
      const lockedRows = await tx
        .select({ receivable: receivables })
        .from(receivables)
        .innerJoin(
          orders,
          and(eq(orders.id, receivables.orderId), eq(orders.customerId, receivables.customerId)),
        )
        .innerJoin(customers, eq(customers.id, orders.customerId))
        .where(
          and(
            eq(receivables.id, parsed.receivableId),
            eq(receivables.tenantId, this.tenantId),
            eq(orders.tenantId, this.tenantId),
            eq(customers.tenantId, this.tenantId),
            ownerScopeFilter(tx, ctx, this.tenantId, customers.ownerId),
          ),
        )
        .limit(1)
        .for("update");
      const current = lockedRows[0]?.receivable;
      if (!current) {
        throw new KernelError("RESOURCE_NOT_FOUND", `应收不存在：${parsed.receivableId}`, {
          resourceType: "receivable",
          resourceId: parsed.receivableId,
        });
      }
      if (current.status === "PAID" || current.status === "CANCELLED") {
        throw new KernelError("KERNEL_REJECTED", `应收状态 ${current.status} 不能收款`, {
          reason: "INVALID_STATE_TRANSITION",
        });
      }
      if (parsed.amount.currency !== current.currency) {
        throw new KernelError("KERNEL_REJECTED", "收款币种与应收币种不一致", {
          reason: "CURRENCY_MISMATCH",
        });
      }
      const remaining = current.amount - current.paidAmount;
      if (parsed.amount.amount > remaining) {
        throw new KernelError(
          "KERNEL_REJECTED",
          `收款金额超过未收余额：${parsed.amount.amount} > ${remaining}（分）`,
          { reason: "PAYMENT_EXCEEDS_REMAINING" },
        );
      }
      const paidAmount = current.paidAmount + parsed.amount.amount;
      const status = paidAmount === current.amount ? "PAID" : "PARTIAL";
      // 每笔回款都有自己的到账日；应收表的 paidAt 只记录「收满」那一天。
      const paymentPaidAt = parsed.paidAt ? new Date(parsed.paidAt) : new Date();
      const paidAt = status === "PAID" ? paymentPaidAt : null;

      // 乐观条件作为第二道闸：即使将来有人去掉 FOR UPDATE，命中 0 行也不会覆盖账本。
      const rows = await tx
        .update(receivables)
        .set({ paidAmount, status, paidAt, updatedAt: new Date() })
        .where(
          and(
            eq(receivables.id, parsed.receivableId),
            eq(receivables.tenantId, this.tenantId),
            eq(receivables.paidAmount, current.paidAmount),
          ),
        )
        .returning();
      const row = rows[0];
      if (!row) {
        throw new KernelError("KERNEL_REJECTED", "应收已发生变化，请重试本次收款", {
          reason: "VERSION_CONFLICT",
        });
      }
      // 明细与累计值同一事务落库：只写累计值，对账单就永远答不出「哪几笔回款」。
      const paymentRows = await tx
        .insert(receivablePayments)
        .values({
          tenantId: this.tenantId,
          receivableId: row.id,
          amount: parsed.amount.amount,
          currency: current.currency,
          paidAt: paymentPaidAt,
          note: parsed.note ?? null,
          proofObjectKey,
          recordedBy: ctx.actor.id,
        })
        .returning();
      const payment = paymentRows[0];
      if (!payment) {
        throw new KernelError("KERNEL_REJECTED", "回款流水写入未返回记录", {
          reason: "INSERT_RETURNED_NO_ROW",
        });
      }
      await appendAudit(
        tx,
        ctx,
        {
          action: "RECEIVABLE_PAYMENT_RECORDED",
          entityType: "receivable",
          entityId: row.id,
          before: { paidAmount: current.paidAmount, status: current.status },
          after: {
            paidAmount: row.paidAmount,
            status: row.status,
            amount: row.amount,
            paymentId: payment.id,
            paymentAmount: payment.amount,
            paidAt: toIso(payment.paidAt),
          },
        },
        this.tenantId,
      );
      return { receivable: mapReceivable(row), payment: mapPayment(payment) };
    });
  }

  /** 某笔应收的回款流水（新→旧）。对账单与「点开看来源」共用。 */
  async listPayments(receivableId: string, ctx?: KernelContext): Promise<ReceivablePayment[]> {
    await this.getById(receivableId, ctx);
    const rows = await this.db
      .select()
      .from(receivablePayments)
      .where(
        and(
          eq(receivablePayments.tenantId, this.tenantId),
          eq(receivablePayments.receivableId, receivableId),
        ),
      )
      .orderBy(desc(receivablePayments.paidAt), desc(receivablePayments.id));
    return rows.map(mapPayment);
  }

  /**
   * 批量取流水：对账单一次查完，避免每笔应收各查一次。
   *
   * 内部方法，不校验数据范围：入参 `receivableIds` 必须来自已经过
   * `ownerScopeFilter` 的查询（目前唯一调用方 customerStatement 满足）。
   * 不要直接把它暴露成 HTTP 接口。
   */
  async listPaymentsFor(receivableIds: string[]): Promise<Map<string, ReceivablePayment[]>> {
    const grouped = new Map<string, ReceivablePayment[]>();
    if (receivableIds.length === 0) return grouped;
    const rows = await this.db
      .select()
      .from(receivablePayments)
      .where(
        and(
          eq(receivablePayments.tenantId, this.tenantId),
          inArray(receivablePayments.receivableId, receivableIds),
        ),
      )
      .orderBy(desc(receivablePayments.paidAt), desc(receivablePayments.id));
    for (const row of rows) {
      const bucket = grouped.get(row.receivableId) ?? [];
      bucket.push(mapPayment(row));
      grouped.set(row.receivableId, bucket);
    }
    return grouped;
  }

  async getById(receivableId: string, ctx?: KernelContext): Promise<Receivable> {
    // 应收归属随客户：越权时按「不存在」返回。
    const rows = await this.db
      .select({ receivable: receivables })
      .from(receivables)
      .innerJoin(customers, eq(customers.id, receivables.customerId))
      .where(
        and(
          eq(receivables.id, receivableId),
          eq(receivables.tenantId, this.tenantId),
          eq(customers.tenantId, this.tenantId),
          ownerScopeFilter(this.db, ctx, this.tenantId, customers.ownerId),
        ),
      )
      .limit(1);
    const row = rows[0]?.receivable;
    if (!row) {
      throw new KernelError("RESOURCE_NOT_FOUND", `应收不存在：${receivableId}`, {
        resourceType: "receivable",
        resourceId: receivableId,
      });
    }
    return mapReceivable(row);
  }

  async list(limit = 50, ctx?: KernelContext): Promise<Receivable[]> {
    const rows = (
      await this.db
        .select({ receivable: receivables })
        .from(receivables)
        .innerJoin(customers, eq(customers.id, receivables.customerId))
        .where(
          and(
            eq(receivables.tenantId, this.tenantId),
            eq(customers.tenantId, this.tenantId),
            ownerScopeFilter(this.db, ctx, this.tenantId, customers.ownerId),
          ),
        )
        .orderBy(desc(receivables.createdAt))
        .limit(limit)
    ).map((entry) => entry.receivable);
    return rows.map(mapReceivable);
  }
}
