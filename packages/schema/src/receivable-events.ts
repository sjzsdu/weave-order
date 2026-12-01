import { z } from "zod";
import { EntityId, Money, Timestamp } from "./domain";

const EventUuid = EntityId.transform((value) => value.toLowerCase());

// Date parsing alone silently rolls invalid days into the following month.
const EventUtcTimestamp = Timestamp.refine((value) => {
  const date = new Date(value);
  return Number.isFinite(date.getTime()) && date.toISOString().slice(0, 10) === value.slice(0, 10);
}, "Expected a valid UTC calendar timestamp").transform((value) => new Date(value).toISOString());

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
    action: z.enum(["create", "record_payment"]),
    targetId: EventUuid,
    eventKey: EventUuid,
  })
  .strict();
export type ReceivableEventNamespaceV1 = z.infer<typeof ReceivableEventNamespaceV1>;
