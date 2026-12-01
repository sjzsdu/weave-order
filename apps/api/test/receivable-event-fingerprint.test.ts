import { describe, expect, it } from "vitest";
import {
  fingerprintCreateReceivableV1 as create,
  fingerprintRecordPaymentV1 as payment,
  receivableEventNamespaceV1 as namespace,
} from "../src/kernel/receivable-event-fingerprint";

const target = "abcdefab-1234-4567-89ab-abcdefabcdef";
const other = "12345678-1234-4567-89ab-123456789012";
const createInput = {
  orderId: target,
  amount: { amount: 600, currency: "CNY" },
  dueDate: "2026-12-01T00:00:00Z",
};
const paymentInput = { receivableId: target, amount: { amount: 50, currency: "CNY" } };

describe("receivable event v1 fixed UTF-8 protocol vectors", () => {
  it("matches create bytes and SHA-256", () => {
    expect(create(createInput)).toMatchObject({
      version: 1,
      canonical:
        '[1,"create","abcdefab-1234-4567-89ab-abcdefabcdef",600,"CNY","2026-12-01T00:00:00.000Z"]',
      hash: "9fafb981fc6c44b0d4d4c97912a7508fc594ad39ea3637b2357982ee3ccb1d29",
    });
  });
  it("matches omitted payment values without reading a clock", () => {
    expect(payment(paymentInput)).toMatchObject({
      version: 1,
      canonical:
        '[1,"record_payment","abcdefab-1234-4567-89ab-abcdefabcdef",50,"CNY",null,null,null]',
      hash: "f76e0d2822a7e8aab1fc9db6964ae038c97955bc4dcea0967bfdea09ac8adad3",
    });
  });
  it("matches Unicode, JSON escaping, milliseconds and untrimmed proof bytes", () => {
    expect(
      payment({
        ...paymentInput,
        paidAt: "2024-02-29T12:34:56.12Z",
        note: '收到🧵\n"款"',
        proofObjectKey: " tenant/凭证 ",
      }),
    ).toMatchObject({
      canonical:
        '[1,"record_payment","abcdefab-1234-4567-89ab-abcdefabcdef",50,"CNY","2024-02-29T12:34:56.120Z","收到🧵\\n\\"款\\""," tenant/凭证 "]',
      hash: "7f27a197ff9e18a38f19103dba9b5c16f7ac361326743af3e8f73584e231b3af",
    });
  });
});

describe("semantic normalization", () => {
  it("normalizes UUID case, UTC milliseconds and key order without mutating inputs", () => {
    const input = Object.freeze({
      dueDate: "2026-12-01T00:00:00.0000Z",
      amount: Object.freeze({ currency: "CNY", amount: 600 }),
      orderId: target.toUpperCase(),
    });
    expect(create(input)).toEqual(create(createInput));
    expect(input.orderId).toBe(target.toUpperCase());
    expect(input.dueDate).toBe("2026-12-01T00:00:00.0000Z");
    expect(input.amount).toEqual({ currency: "CNY", amount: 600 });
  });
  it.each([
    {},
    { paidAt: null, note: null, proofObjectKey: null },
    { paidAt: undefined, note: undefined, proofObjectKey: "" },
  ])("normalizes payment defaults: %j", (optional) => {
    expect(payment({ ...paymentInput, ...optional })).toEqual(payment(paymentInput));
  });
  it("normalizes equivalent payment times and UUIDs", () => {
    expect(payment({ ...paymentInput, paidAt: "2024-02-29T12:00:00Z" })).toEqual(
      payment({
        amount: { currency: "CNY", amount: 50 },
        receivableId: target.toUpperCase(),
        paidAt: "2024-02-29T12:00:00.000Z",
      }),
    );
  });
  it.each([
    { orderId: other },
    { amount: { amount: 601, currency: "CNY" } },
    { amount: { amount: 600, currency: "USD" } },
    { dueDate: "2026-12-02T00:00:00Z" },
  ])("keeps different create semantics: %j", (change) => {
    expect(create({ ...createInput, ...change }).hash).not.toBe(create(createInput).hash);
  });
  it.each([
    { receivableId: other },
    { amount: { amount: 51, currency: "CNY" } },
    { amount: { amount: 50, currency: "EUR" } },
    { paidAt: "2026-12-01T00:00:00Z" },
    { note: "" },
    { note: " " },
    { note: "款🧵" },
    { proofObjectKey: " " },
    { proofObjectKey: "tenant/a" },
  ])("keeps different payment semantics: %j", (change) => {
    expect(payment({ ...paymentInput, ...change }).hash).not.toBe(payment(paymentInput).hash);
  });
  it("preserves whitespace and Unicode normalization differences", () => {
    const values = ["", " ", "é", "e\u0301", "\n", "🧵"];
    expect(new Set(values.map((note) => payment({ ...paymentInput, note }).hash)).size).toBe(
      values.length,
    );
    expect(
      new Set(values.map((proofObjectKey) => payment({ ...paymentInput, proofObjectKey }).hash))
        .size,
    ).toBe(values.length);
    expect(payment({ ...paymentInput, note: "a", proofObjectKey: "b" }).hash).not.toBe(
      payment({ ...paymentInput, note: "b", proofObjectKey: "a" }).hash,
    );
  });
  it("does not mutate optional payment fields", () => {
    const input = Object.freeze({
      ...paymentInput,
      amount: Object.freeze(paymentInput.amount),
      proofObjectKey: "",
    });
    expect(payment(input).payload).toMatchObject({
      paidAt: null,
      note: null,
      proofObjectKey: null,
    });
    expect(input).toEqual({ ...paymentInput, proofObjectKey: "" });
  });
});

describe("strict rejection and boundaries", () => {
  it.each([0, Number.MAX_SAFE_INTEGER])("allows existing create Money boundary %s", (amount) => {
    expect(
      create({ ...createInput, amount: { amount, currency: "HKD" } }).payload.amount.amount,
    ).toBe(amount);
  });
  it.each([1, Number.MAX_SAFE_INTEGER])("allows positive payment boundary %s", (amount) => {
    expect(
      payment({ ...paymentInput, amount: { amount, currency: "EUR" } }).payload.amount.amount,
    ).toBe(amount);
  });
  it.each([-1, 0.1, Number.MAX_SAFE_INTEGER + 1, NaN, Infinity, -Infinity, "50", null])(
    "rejects invalid Money %s in both actions",
    (amount) => {
      expect(() => create({ ...createInput, amount: { amount, currency: "CNY" } })).toThrow();
      expect(() => payment({ ...paymentInput, amount: { amount, currency: "CNY" } })).toThrow();
    },
  );
  it("rejects zero payment but canonicalizes create negative zero as zero", () => {
    expect(() => payment({ ...paymentInput, amount: { amount: 0, currency: "CNY" } })).toThrow();
    expect(create({ ...createInput, amount: { amount: -0, currency: "CNY" } }).canonical).toBe(
      create({ ...createInput, amount: { amount: 0, currency: "CNY" } }).canonical,
    );
  });
  it.each([
    "2023-02-29T00:00:00Z",
    "2026-02-30T00:00:00Z",
    "2026-04-31T00:00:00Z",
    "2026-13-01T00:00:00Z",
    "2026-12-01T24:00:00Z",
    "2026-12-01T00:00:60Z",
    "2026-12-01",
    "2026-12-01T00:00:00+00:00",
    "garbage",
    "",
  ])("rejects invalid or non-UTC date %s in both actions", (date) => {
    expect(() => create({ ...createInput, dueDate: date })).toThrow();
    expect(() => payment({ ...paymentInput, paidAt: date })).toThrow();
  });
  it.each(["", "not-a-uuid", target + "x", 123, null])("rejects invalid UUID %s", (id) => {
    expect(() => create({ ...createInput, orderId: id })).toThrow();
    expect(() => payment({ ...paymentInput, receivableId: id })).toThrow();
  });
  it.each(["cny", "JPY", "", 12, null])("rejects invalid currency %s", (currency) => {
    expect(() => create({ ...createInput, amount: { amount: 1, currency } })).toThrow();
    expect(() => payment({ ...paymentInput, amount: { amount: 1, currency } })).toThrow();
  });
  it("rejects unknown fields, malformed structures and missing required fields", () => {
    for (const value of [
      null,
      [],
      {},
      { ...createInput, idempotencyKey: target },
      { ...createInput, amount: { ...createInput.amount, extra: 1 } },
      { ...createInput, dueDate: null },
    ]) {
      expect(() => create(value)).toThrow();
    }
    for (const value of [
      null,
      [],
      {},
      { ...paymentInput, extra: 1 },
      { ...paymentInput, amount: { ...paymentInput.amount, extra: 1 } },
      { ...paymentInput, note: 12 },
      { ...paymentInput, proofObjectKey: 12 },
    ]) {
      expect(() => payment(value)).toThrow();
    }
  });
  it("enforces existing note/proof length limits", () => {
    expect(() =>
      payment({ ...paymentInput, note: "a".repeat(255), proofObjectKey: "b".repeat(512) }),
    ).not.toThrow();
    expect(() => payment({ ...paymentInput, note: "a".repeat(256) })).toThrow();
    expect(() => payment({ ...paymentInput, proofObjectKey: "b".repeat(513) })).toThrow();
  });
});

describe("namespace values only; no database uniqueness is proven", () => {
  const input = { tenantId: target, action: "create", targetId: target, eventKey: target };
  it("encodes a separate four-part namespace with lowercase UUIDs", () => {
    expect(namespace(input)).toBe(
      '["abcdefab-1234-4567-89ab-abcdefabcdef","create","abcdefab-1234-4567-89ab-abcdefabcdef","abcdefab-1234-4567-89ab-abcdefabcdef"]',
    );
    expect(
      namespace({
        eventKey: target.toUpperCase(),
        targetId: target.toUpperCase(),
        action: "create",
        tenantId: target.toUpperCase(),
      }),
    ).toBe(namespace(input));
  });
  it.each([
    { tenantId: other },
    { action: "record_payment" },
    { targetId: other },
    { eventKey: other },
  ])("isolates namespace dimension %j", (change) => {
    expect(namespace({ ...input, ...change })).not.toBe(namespace(input));
  });
  it("keeps tenant/event key outside the payload hash", () => {
    const hash = payment(paymentInput).hash;
    const namespaces = [input, { ...input, tenantId: other }, { ...input, eventKey: other }];
    expect(new Set(namespaces.map(namespace)).size).toBe(3);
    for (const _scope of namespaces) {
      expect(payment(paymentInput).hash).toBe(hash);
    }
    expect(() => payment({ ...paymentInput, tenantId: target })).toThrow();
    expect(() => payment({ ...paymentInput, eventKey: target })).toThrow();
  });
  it("separates actions in the payload fingerprint too", () => {
    expect(create({ ...createInput, amount: paymentInput.amount }).hash).not.toBe(
      payment(paymentInput).hash,
    );
  });
  it.each([
    { tenantId: "invalid" },
    { targetId: "invalid" },
    { eventKey: "invalid" },
    { action: "other" },
    { extra: true },
  ])("rejects malformed namespace %j", (change) => {
    expect(() => namespace({ ...input, ...change })).toThrow();
  });
});
