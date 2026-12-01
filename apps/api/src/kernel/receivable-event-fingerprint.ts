import { createHash } from "node:crypto";
import {
  CreateReceivableEventV1,
  RecordPaymentEventV1,
  ReceivableEventNamespaceV1,
} from "@weave-order/schema";

function fingerprint(canonical: string) {
  return {
    version: 1 as const,
    canonical,
    hash: createHash("sha256").update(canonical, "utf8").digest("hex"),
  };
}

export function fingerprintCreateReceivableV1(input: unknown) {
  const payload = CreateReceivableEventV1.parse(input);
  return {
    payload,
    ...fingerprint(
      JSON.stringify([
        1,
        "create",
        payload.orderId,
        payload.amount.amount,
        payload.amount.currency,
        payload.dueDate,
      ]),
    ),
  };
}

export function fingerprintRecordPaymentV1(input: unknown) {
  const payload = RecordPaymentEventV1.parse(input);
  return {
    payload,
    ...fingerprint(
      JSON.stringify([
        1,
        "record_payment",
        payload.receivableId,
        payload.amount.amount,
        payload.amount.currency,
        payload.paidAt,
        payload.note,
        payload.proofObjectKey,
      ]),
    ),
  };
}

/** A stable tuple encoding, not a uniqueness constraint or an authorization check. */
export function receivableEventNamespaceV1(input: unknown): string {
  const value = ReceivableEventNamespaceV1.parse(input);
  return JSON.stringify([value.tenantId, value.action, value.targetId, value.eventKey]);
}
