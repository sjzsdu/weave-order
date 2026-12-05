import { z } from "zod";
import { EntityId, Money, Timestamp } from "./domain";

const EventUuid = EntityId.transform((value) => value.toLowerCase());

// Date parsing alone silently rolls invalid days into the following month.
const EventUtcTimestamp = Timestamp.refine((value) => {
  const date = new Date(value);
  return Number.isFinite(date.getTime()) && date.toISOString().slice(0, 10) === value.slice(0, 10);
}, "Expected a valid UTC calendar timestamp").transform((value) => new Date(value).toISOString());

/**
 * 事件动作：建应收 / 登记回款。
 *
 * 动作决定事件字段集合与哈希里的动作位；新增动作只能追加取值，
 * 不能改写既有动作的字段顺序（见 C-003「字节协议」）。
 */
export const ReceivableEventAction = z.enum(["create", "record_payment"]);
export type ReceivableEventAction = z.infer<typeof ReceivableEventAction>;

/**
 * 幂等键：同一次点击重试必须返回同一回执，不产生第二条事件。
 *
 * 长度口径与 `INTENT.clientRequestId`、`ConfirmItemQuoteInput.idempotencyKey`
 * 一致（8–128）。客户端可放在 `Idempotency-Key` 头或请求体。
 */
export const IdempotencyKey = z.string().min(8).max(128);
export type IdempotencyKey = z.infer<typeof IdempotencyKey>;

export const CreateReceivableEventV1 = z
  .object({
    orderId: EventUuid,
    amount: Money.strict(),
    dueDate: EventUtcTimestamp,
  })
  .strict();
export type CreateReceivableEventV1 = z.infer<typeof CreateReceivableEventV1>;

export const RecordPaymentEventV1 = z
  .object({
    receivableId: EventUuid,
    amount: Money.strict().refine((value) => value.amount > 0, "Payment must be positive"),
    paidAt: EventUtcTimestamp.nullish().transform((value) => value ?? null),
    note: z
      .string()
      .max(255)
      .nullish()
      .transform((value) => value ?? null),
    proofObjectKey: z
      .string()
      .max(512)
      .nullish()
      .transform((value) => (value === "" ? null : (value ?? null))),
  })
  .strict();
export type RecordPaymentEventV1 = z.infer<typeof RecordPaymentEventV1>;

/** Values only: callers must derive tenant/action/target from an authorized context. */
export const ReceivableEventNamespaceV1 = z
  .object({
    tenantId: EventUuid,
    action: ReceivableEventAction,
    targetId: EventUuid,
    eventKey: EventUuid,
  })
  .strict();
export type ReceivableEventNamespaceV1 = z.infer<typeof ReceivableEventNamespaceV1>;

/**
 * 幂等回执：一次事件写入的凭据。
 *
 * 同一个幂等键重放时返回**首次**回执——事件 ID、指纹与投影版本都不变，
 * 客户端据此判断「这笔已经记过账」，而不是再记一笔。
 */
export const ReceivableEventReceipt = z
  .object({
    /** 回执 ID：首次写入时铸造，重放时原样返回。 */
    receiptId: EntityId,
    /** 事件 ID：只追加事件表的主键。 */
    eventId: EntityId,
    /** 事件动作：建应收 / 登记回款。 */
    action: ReceivableEventAction,
    /** 幂等作用域目标：建应收为订单 ID，登记回款为应收 ID。 */
    targetId: EntityId,
    /** 本次生效的幂等键（客户端未提供时由服务端生成）。 */
    idempotencyKey: IdempotencyKey,
    /** 指纹版本：字节协议版本号。 */
    fingerprintVersion: z.number().int().positive(),
    /** 指纹哈希：SHA-256 小写十六进制。 */
    fingerprintHash: z.string().regex(/^[0-9a-f]{64}$/),
    /** 首次确认时间：事件首次落库的时刻。 */
    confirmedAt: Timestamp,
    /** 投影版本：本次事件写入后应收投影的版本号（事件流序号）。 */
    projectionVersion: z.number().int().positive(),
  })
  .strict();
export type ReceivableEventReceipt = z.infer<typeof ReceivableEventReceipt>;
