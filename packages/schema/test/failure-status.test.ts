import { describe, expect, it } from "vitest";
import { statusForFailureCode, statusForToolFailure } from "../src";

/**
 * 内核失败 -> HTTP 状态码的唯一映射。
 *
 * 工具层（body 里带 ok:false）与 HTTP 层（状态码）读的是同一张表：
 * 两边各维护一份映射必然漂移，表现为「文档写 422、接口给 400/409」。
 */
describe("失败码 -> HTTP 状态码映射", () => {
  it("状态 / 版本 / 唯一键冲突落 409：重试前必须先读到最新状态", () => {
    const reasons = [
      "VERSION_CONFLICT",
      "INVALID_STATE_TRANSITION",
      "CUSTOMER_CODE_EXISTS",
      "SAMPLE_CODE_EXISTS",
      "TENANT_SLUG_EXISTS",
      "MEMBERSHIP_EXISTS",
      "PRICING_POLICY_EXISTS",
      "REVISION_REASON_EXISTS",
      "FIELD_OPTION_LABEL_EXISTS",
      "CONTACT_PHONE_DUPLICATE",
      "CONTACT_EMAIL_DUPLICATE",
      "CONTACT_PRIMARY_CONFLICT",
      "INTENT_ALREADY_FINISHED",
      "INTENT_CANCEL_WINDOW_EXPIRED",
      // main 上 HTTP 面按 409 处理；合并进冲突表后工具层与 HTTP 层同口径。
      "IDEMPOTENCY_KEY_CONFLICT",
    ];
    for (const reason of reasons) {
      expect(statusForFailureCode("KERNEL_REJECTED", reason), reason).toBe(409);
    }
  });

  it("其余业务拒绝落 422：入参合法但业务规则不接受", () => {
    const reasons = [
      "QUOTE_EXPIRED",
      "PAYMENT_EXCEEDS_REMAINING",
      "CURRENCY_MISMATCH",
      "PRICE_BELOW_COST",
      "SHIPMENT_NO_BOXES",
      "SHIPMENT_DISCREPANCY_UNRESOLVED",
      "SHIPMENT_QUANTITY_MISMATCH",
      "SHIPMENT_ADDRESS_MISSING",
      // WAN-299：作废箱的契约前置。业务拒绝而非冲突——入参合法，
      // 是「箱当前状态不允许作废」，重试前读最新状态没有意义（状态不会自己变）。
      "BOX_ALREADY_VERIFIED",
      "BOX_HAS_DISCREPANCY",
      "BOX_ALREADY_SHIPPED",
    ];
    for (const reason of reasons) {
      expect(statusForFailureCode("KERNEL_REJECTED", reason), reason).toBe(422);
    }
  });

  it("契约点名的失败语义与 C-001 一致", () => {
    // C-001：版本冲突 409（保留草稿）；已过期 422（提示重新确认有效期）。
    expect(statusForFailureCode("KERNEL_REJECTED", "VERSION_CONFLICT")).toBe(409);
    expect(statusForFailureCode("KERNEL_REJECTED", "QUOTE_EXPIRED")).toBe(422);
    expect(statusForFailureCode("INVALID_INPUT")).toBe(400);
    expect(statusForFailureCode("PERMISSION_DENIED")).toBe(403);
    expect(statusForFailureCode("RESOURCE_NOT_FOUND")).toBe(404);
    expect(statusForFailureCode("CUSTOMER_NOT_FOUND")).toBe(404);
    expect(statusForFailureCode("AMOUNT_NOT_AUTHORITATIVE")).toBe(422);
    expect(statusForFailureCode("UPSTREAM_UNAVAILABLE")).toBe(502);
    expect(statusForFailureCode("INTERNAL")).toBe(500);
  });

  it("工具层与 HTTP 层同源：同一次失败给出同一个状态码", () => {
    const expired = {
      code: "KERNEL_REJECTED",
      message: "报价已过期",
      reason: "QUOTE_EXPIRED",
    } as const;
    expect(statusForToolFailure(expired)).toBe(422);
    expect(statusForToolFailure(expired)).toBe(statusForFailureCode(expired.code, expired.reason));
    const conflict = {
      code: "KERNEL_REJECTED",
      message: "版本已变",
      reason: "VERSION_CONFLICT",
    } as const;
    expect(statusForToolFailure(conflict)).toBe(
      statusForFailureCode(conflict.code, conflict.reason),
    );
  });
});
