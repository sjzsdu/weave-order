import { randomUUID } from "node:crypto";
import {
  customers,
  orders,
  receivableEventKeys,
  receivableEvents,
  receivablePayments,
  receivables,
} from "@weave-order/db";
import type { Db, Tx } from "@weave-order/db";
import type { ReceivableEventPayload } from "@weave-order/db";
import {
  CreateReceivableInput,
  RecordPaymentInput,
  ReceivableEventReceipt,
} from "@weave-order/schema";
import type { Receivable, ReceivableEventAction, ReceivablePayment } from "@weave-order/schema";
import { and, desc, eq, inArray, sql } from "drizzle-orm";
import { appendAudit } from "./audit";
import type { KernelContext } from "./audit";
import { requireHumanWithCapability } from "./capability-gate";
import { KernelError, isUniqueViolation, uniqueViolationConstraint } from "./errors";
import { ownerScopeFilter } from "./data-scope";
import { toIso, toIsoOrNull } from "./mappers";
import {
  fingerprintCreateReceivableV1,
  fingerprintRecordPaymentV1,
} from "./receivable-event-fingerprint";
import type { ReceivableEventFingerprint, ReceivableEventScope } from "./receivable-idempotency";
import { decideIdempotency, generatedIdempotencyKey } from "./receivable-idempotency";

type ReceivableRow = typeof receivables.$inferSelect;
type PaymentRow = typeof receivablePayments.$inferSelect;
type EventRow = typeof receivableEvents.$inferSelect;
type EventKeyRow = typeof receivableEventKeys.$inferSelect;

/** 幂等作用域唯一索引名：并发同键时由它裁决出赢家。 */
const SCOPE_CONSTRAINT = "receivable_event_keys_scope_idx";

/** 回执行反推作用域：重放时用它还原回执上的动作与目标。 */
function keyRowScope(key: EventKeyRow): ReceivableEventScope {
  return {
    tenantId: key.tenantId,
    action: key.action as ReceivableEventAction,
    targetId: key.targetId,
    idempotencyKey: key.idempotencyKey,
  };
}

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
 * 收款是账本动作，必须由具备 `payment.record` 的人执行；金额整数分，部分收款累加
 * paidAmount，状态由内核按「已收 vs 应收」推导，不接受调用方指定。
 */
export class ReceivableService {
  constructor(
    private readonly db: Db,
    private readonly tenantId: string,
  ) {}

  /**
   * 建应收：同事务写「应收行 + 事件 + 幂等回执 + 审计」。
   *
   * 幂等契约（C-003）：
   * - 同键同事件重放：返回首次回执与首次那一行，不新建应收；
   * - 同键不同指纹：409，不写任何行；
   * - 余额读取仍以 `receivables` 最新投影为准，事件表不参与累加。
   */
  async create(
    input: unknown,
    ctx: KernelContext,
  ): Promise<{ receivable: Receivable; receipt: ReceivableEventReceipt }> {
    const parsed = CreateReceivableInput.parse(input);
    // 应收归属随订单的客户：看不见这张订单的人不能给它挂账。
    // 可见性先于幂等判定：否则「拿别人的幂等键重放」会把看不见的应收读出来。
    const orderRows = await this.db
      .select({ order: orders })
      .from(orders)
      .innerJoin(customers, eq(customers.id, orders.customerId))
      .where(
        and(
          eq(orders.id, parsed.orderId),
          eq(orders.tenantId, this.tenantId),
          ownerScopeFilter(this.db, ctx, this.tenantId, customers.ownerId),
        ),
      )
      .limit(1);
    const order = orderRows[0]?.order;
    if (!order) {
      throw new KernelError("RESOURCE_NOT_FOUND", `订单不存在：${parsed.orderId}`, {
        resourceType: "order",
        resourceId: parsed.orderId,
      });
    }

    // 指纹只吃入参，不读时钟：同一次提交重试必得同一字节序列。
    const fingerprint = fingerprintCreateReceivableV1({
      orderId: parsed.orderId,
      amount: parsed.amount,
      dueDate: parsed.dueDate,
    });
    const scope: ReceivableEventScope = {
      tenantId: this.tenantId,
      action: "create",
      targetId: parsed.orderId,
      idempotencyKey: parsed.idempotencyKey ?? generatedIdempotencyKey(),
    };

    // 幂等重放：命中首次回执就不建应收，也不写审计。
    const replayed = await this.findEventKey(scope);
    if (replayed) {
      return this.resolveCreateReplay(replayed, fingerprint, ctx);
    }

    // 业务校验放在幂等判定之后：重试一笔已经建过应收的订单，不该因为订单
    // 之后被取消而报「不能建应收」——重试要拿到的是首次那次的结果。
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

    try {
      const outcome = await this.db.transaction(async (tx) => {
        // 事务内再查一次：并发的同键第二次在这里就能命中，回执直接返回。
        const locked = await this.findEventKey(scope, tx);
        if (locked) {
          return { kind: "replay" as const, key: locked };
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
        // 应收是新建的，投影版本从 1 起：这是它事件流里的第一件事。
        const event = await this.insertEvent(tx, {
          action: "create",
          targetId: parsed.orderId,
          entityId: row.id,
          receivableId: row.id,
          payload: fingerprint.payload,
          fingerprint,
          projectionVersion: 1,
        });
        const key = await this.insertEventKey(tx, { scope, event, fingerprint });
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
              eventId: event.id,
              receiptId: key.receiptId,
            },
          },
          this.tenantId,
        );
        return {
          kind: "written" as const,
          receivable: mapReceivable(row),
          receipt: this.buildReceipt(scope, key, event),
        };
      });
      if (outcome.kind === "replay") {
        return this.resolveCreateReplay(outcome.key, fingerprint, ctx);
      }
      return { receivable: outcome.receivable, receipt: outcome.receipt };
    } catch (error) {
      // 并发同键：唯一索引裁决出赢家，输家整笔回滚后按首次回执重放或 409。
      if (isUniqueViolation(error) && uniqueViolationConstraint(error) === SCOPE_CONSTRAINT) {
        const winner = await this.findEventKey(scope);
        if (winner) return this.resolveCreateReplay(winner, fingerprint, ctx);
      }
      throw error;
    }
  }

  /**
   * 记录收款：部分收款 -> PARTIAL，收满 -> PAID；超额与币种不符一律拒绝。
   *
   * 返回值带上刚插入的那笔流水：调用方（HTTP 回执、UI）需要的正是这一次的结果。
   * 不能事后再按 paidAt 倒序查「第一条」—— paidAt 是用户可回填的到账日，
   * 补登历史回款时倒序第一条往往不是刚插入的这笔。
   *
   * 幂等契约（C-003）：同键同事件重放返回首次回执与首次那一笔流水，
   * 不重复写流水、不重复加 `paidAmount`；同键不同指纹 409 且不写任何行。
   */
  async recordPayment(
    input: unknown,
    ctx: KernelContext,
  ): Promise<{
    receivable: Receivable;
    payment: ReceivablePayment;
    receipt: ReceivableEventReceipt;
  }> {
    // 记账是不可逆的账本动作：先判「人 + payment.record」，再解析入参与读写。
    // 口径覆盖两层——智能体（非 HUMAN）与角色不够（VIEWER / SALES / MERCHANDISER /
    // SAMPLE_ADMIN），helper 不区分，对外统一一句。
    requireHumanWithCapability(ctx, "payment.record", "收款必须由具备回款记账权限的人确认");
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
    // 锁内按 id + 租户读，够不到「谁该看见这笔账」：先按驱动者的数据范围判一次可见性，
    // 越权当成不存在，否则看不见这笔应收的人也能替它收款。
    await this.getById(parsed.receivableId, ctx);

    // 指纹只吃入参：paidAt 缺省时不读时钟，同一次提交重试必得同一字节序列。
    const fingerprint = fingerprintRecordPaymentV1({
      receivableId: parsed.receivableId,
      amount: parsed.amount,
      paidAt: parsed.paidAt,
      note: parsed.note,
      proofObjectKey: parsed.proofObjectKey,
    });
    const scope: ReceivableEventScope = {
      tenantId: this.tenantId,
      action: "record_payment",
      targetId: parsed.receivableId,
      idempotencyKey: parsed.idempotencyKey ?? generatedIdempotencyKey(),
    };

    // 幂等重放：命中首次回执就不记账、不写审计。
    const replayed = await this.findEventKey(scope);
    if (replayed) {
      return this.resolvePaymentReplay(replayed, fingerprint, ctx);
    }

    try {
      const outcome = await this.db.transaction(async (tx) => {
        // 账本动作必须在锁内读-算-写：并发收款若读在事务外，两笔都会基于同一个
        // paidAmount 写回，后写的那笔会覆盖前一笔（丢账）。FOR UPDATE 让同一笔
        // 应收的收款串行化，第二次读到的就是第一笔提交后的值。
        const lockedRows = await tx
          .select()
          .from(receivables)
          .where(
            and(eq(receivables.id, parsed.receivableId), eq(receivables.tenantId, this.tenantId)),
          )
          .limit(1)
          .for("update");
        const current = lockedRows[0];
        if (!current) {
          throw new KernelError("RESOURCE_NOT_FOUND", `应收不存在：${parsed.receivableId}`, {
            resourceType: "receivable",
            resourceId: parsed.receivableId,
          });
        }
        // 锁内再查一次幂等键：并发的同键第二次在这里就命中首次回执。
        // 必须排在状态校验之前——首次那笔可能已经把应收收满（PAID），
        // 重放要拿的是首次结果，不能被「PAID 不能收款」挡回去。
        const locked = await this.findEventKey(scope, tx);
        if (locked) {
          return { kind: "replay" as const, key: locked };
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
        // 事件与键、审计同事务：事件是账本事实，回执是它的凭据。
        const projectionVersion = await this.nextProjectionVersion(tx, row.id);
        const event = await this.insertEvent(tx, {
          action: "record_payment",
          targetId: parsed.receivableId,
          entityId: payment.id,
          receivableId: row.id,
          payload: fingerprint.payload,
          fingerprint,
          projectionVersion,
        });
        const key = await this.insertEventKey(tx, { scope, event, fingerprint });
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
              eventId: event.id,
              receiptId: key.receiptId,
            },
          },
          this.tenantId,
        );
        return {
          kind: "written" as const,
          receivable: mapReceivable(row),
          payment: mapPayment(payment),
          receipt: this.buildReceipt(scope, key, event),
        };
      });
      if (outcome.kind === "replay") {
        return this.resolvePaymentReplay(outcome.key, fingerprint, ctx);
      }
      return {
        receivable: outcome.receivable,
        payment: outcome.payment,
        receipt: outcome.receipt,
      };
    } catch (error) {
      // 并发同键且没有共享行锁时（例如同一张订单并发建应收），由唯一索引裁决。
      if (isUniqueViolation(error) && uniqueViolationConstraint(error) === SCOPE_CONSTRAINT) {
        const winner = await this.findEventKey(scope);
        if (winner) return this.resolvePaymentReplay(winner, fingerprint, ctx);
      }
      throw error;
    }
  }

  /** 按幂等作用域找回执：租户 + 动作 + 目标 + 幂等键。 */
  private async findEventKey(
    scope: ReceivableEventScope,
    db: Db | Tx = this.db,
  ): Promise<EventKeyRow | null> {
    const rows = await db
      .select()
      .from(receivableEventKeys)
      .where(
        and(
          eq(receivableEventKeys.tenantId, scope.tenantId),
          eq(receivableEventKeys.action, scope.action),
          eq(receivableEventKeys.targetId, scope.targetId),
          eq(receivableEventKeys.idempotencyKey, scope.idempotencyKey),
        ),
      )
      .limit(1);
    return rows[0] ?? null;
  }

  /** 按事件 ID 取事件行。 */
  private async findEventById(eventId: string): Promise<EventRow | null> {
    const rows = await this.db
      .select()
      .from(receivableEvents)
      .where(and(eq(receivableEvents.tenantId, this.tenantId), eq(receivableEvents.id, eventId)))
      .limit(1);
    return rows[0] ?? null;
  }

  /** 写一条只追加事件。 */
  private async insertEvent(
    tx: Tx,
    input: {
      action: ReceivableEventAction;
      targetId: string;
      entityId: string;
      receivableId: string;
      payload: ReceivableEventPayload;
      fingerprint: ReceivableEventFingerprint;
      projectionVersion: number;
    },
  ): Promise<EventRow> {
    const rows = await tx
      .insert(receivableEvents)
      .values({
        tenantId: this.tenantId,
        receivableId: input.receivableId,
        action: input.action,
        targetId: input.targetId,
        entityId: input.entityId,
        payload: input.payload,
        canonical: input.fingerprint.canonical,
        fingerprintVersion: input.fingerprint.version,
        fingerprintHash: input.fingerprint.hash,
        projectionVersion: input.projectionVersion,
      })
      .returning();
    const row = rows[0];
    if (!row) {
      throw new KernelError("KERNEL_REJECTED", "应收事件写入未返回记录", {
        reason: "INSERT_RETURNED_NO_ROW",
      });
    }
    return row;
  }

  /** 写幂等回执：回执行就是这次写入的凭据。 */
  private async insertEventKey(
    tx: Tx,
    input: {
      scope: ReceivableEventScope;
      event: EventRow;
      fingerprint: ReceivableEventFingerprint;
    },
  ): Promise<EventKeyRow> {
    const rows = await tx
      .insert(receivableEventKeys)
      .values({
        tenantId: input.scope.tenantId,
        receivableId: input.event.receivableId,
        eventId: input.event.id,
        idempotencyKey: input.scope.idempotencyKey,
        action: input.scope.action,
        targetId: input.scope.targetId,
        fingerprintVersion: input.fingerprint.version,
        fingerprintHash: input.fingerprint.hash,
        receiptId: randomUUID(),
      })
      .returning();
    const row = rows[0];
    if (!row) {
      throw new KernelError("KERNEL_REJECTED", "应收幂等回执写入未返回记录", {
        reason: "INSERT_RETURNED_NO_ROW",
      });
    }
    return row;
  }

  /**
   * 下一版投影版本：该应收已落库事件的最大序号 + 1。
   *
   * 应收行锁已经把同一笔应收的写入串行化，所以这里读到的就是最新水位。
   */
  private async nextProjectionVersion(tx: Tx, receivableId: string): Promise<number> {
    const rows = await tx
      .select({
        next: sql<number>`COALESCE(MAX(${receivableEvents.projectionVersion}), 0) + 1`,
      })
      .from(receivableEvents)
      .where(
        and(
          eq(receivableEvents.tenantId, this.tenantId),
          eq(receivableEvents.receivableId, receivableId),
        ),
      );
    return rows[0]?.next ?? 1;
  }

  /** 组装回执：事件 ID、指纹、首次确认时间、投影版本。 */
  private buildReceipt(
    scope: ReceivableEventScope,
    key: EventKeyRow,
    event: EventRow,
  ): ReceivableEventReceipt {
    return ReceivableEventReceipt.parse({
      receiptId: key.receiptId,
      eventId: event.id,
      action: scope.action,
      targetId: scope.targetId,
      idempotencyKey: scope.idempotencyKey,
      fingerprintVersion: key.fingerprintVersion,
      fingerprintHash: key.fingerprintHash,
      confirmedAt: toIso(event.createdAt),
      projectionVersion: event.projectionVersion,
    });
  }

  /**
   * 同键同指纹：返回首次回执。
   * 同键不同指纹：409，且不写任何行。
   */
  private assertSameFingerprint(key: EventKeyRow, fingerprint: ReceivableEventFingerprint): void {
    const decision = decideIdempotency(
      { fingerprintVersion: key.fingerprintVersion, fingerprintHash: key.fingerprintHash },
      fingerprint,
    );
    if (decision === "conflict") {
      throw new KernelError(
        "KERNEL_REJECTED",
        "幂等键已被另一次请求占用：请换一个键，或核对本次提交的内容与首次是否一致",
        { reason: "IDEMPOTENCY_KEY_CONFLICT" },
      );
    }
  }

  /** 建应收的重放：返回首次建出来的那张应收与首次回执。 */
  private async resolveCreateReplay(
    key: EventKeyRow,
    fingerprint: ReceivableEventFingerprint,
    ctx: KernelContext,
  ): Promise<{ receivable: Receivable; receipt: ReceivableEventReceipt }> {
    this.assertSameFingerprint(key, fingerprint);
    const event = await this.findEventById(key.eventId);
    if (!event) {
      throw new KernelError("KERNEL_REJECTED", "幂等回执指向的应收事件不存在", {
        reason: "IDEMPOTENCY_RECEIPT_BROKEN",
      });
    }
    // 应收本体按当前最新投影返回：余额永远以投影为准，不回放历史余额。
    const receivable = await this.getById(event.receivableId, ctx);
    return { receivable, receipt: this.buildReceipt(keyRowScope(key), key, event) };
  }

  /** 登记回款的重放：返回首次那一笔流水与首次回执。 */
  private async resolvePaymentReplay(
    key: EventKeyRow,
    fingerprint: ReceivableEventFingerprint,
    ctx: KernelContext,
  ): Promise<{
    receivable: Receivable;
    payment: ReceivablePayment;
    receipt: ReceivableEventReceipt;
  }> {
    this.assertSameFingerprint(key, fingerprint);
    const event = await this.findEventById(key.eventId);
    if (!event) {
      throw new KernelError("KERNEL_REJECTED", "幂等回执指向的应收事件不存在", {
        reason: "IDEMPOTENCY_RECEIPT_BROKEN",
      });
    }
    const paymentRows = await this.db
      .select()
      .from(receivablePayments)
      .where(
        and(
          eq(receivablePayments.tenantId, this.tenantId),
          eq(receivablePayments.id, event.entityId),
        ),
      )
      .limit(1);
    const payment = paymentRows[0];
    if (!payment) {
      throw new KernelError("KERNEL_REJECTED", "幂等回执指向的回款流水不存在", {
        reason: "IDEMPOTENCY_RECEIPT_BROKEN",
      });
    }
    const receivable = await this.getById(event.receivableId, ctx);
    return {
      receivable,
      payment: mapPayment(payment),
      receipt: this.buildReceipt(keyRowScope(key), key, event),
    };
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
            ownerScopeFilter(this.db, ctx, this.tenantId, customers.ownerId),
          ),
        )
        .orderBy(desc(receivables.createdAt))
        .limit(limit)
    ).map((entry) => entry.receivable);
    return rows.map(mapReceivable);
  }
}
