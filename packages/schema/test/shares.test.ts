import { describe, expect, it } from "vitest";
import {
  QuoteShareEventType,
  QuoteShareMessageDelivery,
  QuoteShareMessageDeliveryStatus,
} from "../src/shares";

/**
 * 分享事实枚举与留言投递契约（C-001 v5）。
 *
 * 这组断言守的是「只追加」这条硬约束：既有 5 类事件不能改名、不能删除，
 * 新增的三类只能往后加。改名会让历史行读不出来，删除会让统计口径与账本对不上。
 */
describe("分享事实枚举（C-001 v5）", () => {
  it("在既有 5 类之外追加 GENERATED / COPIED / SENT", () => {
    expect(QuoteShareEventType.options).toEqual([
      "GENERATED",
      "COPIED",
      "SENT",
      "VIEWED",
      "PDF_DOWNLOADED",
      "ACCEPTED",
      "QUESTION_ASKED",
      "REVOKED",
    ]);
  });

  it("既有 5 类事件一个不少、也一个不多（不改名不删除）", () => {
    const legacy = ["VIEWED", "PDF_DOWNLOADED", "ACCEPTED", "QUESTION_ASKED", "REVOKED"];
    for (const event of legacy) {
      expect(QuoteShareEventType.options).toContain(event);
      expect(QuoteShareEventType.parse(event)).toBe(event);
    }
    expect(QuoteShareEventType.options).toHaveLength(legacy.length + 3);
  });

  it("未知事件值不被接受（防止前端塞进统计口径之外的值）", () => {
    expect(QuoteShareEventType.safeParse("MAILED").success).toBe(false);
  });
});

describe("留言投递读模型（C-001 v5）", () => {
  const delivery = {
    id: "3f2b1a44-0c1e-4a5e-9f3a-8c1d2e3f4a5b",
    tenantId: "11111111-1111-4111-8111-111111111111",
    eventId: "22222222-2222-4222-8222-222222222222",
    shareId: "33333333-3333-4333-8333-333333333333",
    customerId: "44444444-4444-4444-8444-444444444444",
    assigneeId: "sales-01",
    lineIndex: null,
    status: "PENDING",
    attempts: 0,
    nextAttemptAt: "2026-12-05T03:00:00.000Z",
    lastError: null,
    deliveredAt: null,
    createdAt: "2026-12-05T03:00:00.000Z",
  };

  it("投递状态只有 PENDING / DELIVERED / DEAD 三种", () => {
    expect(QuoteShareMessageDeliveryStatus.options).toEqual(["PENDING", "DELIVERED", "DEAD"]);
  });

  it("合法投递行能解析", () => {
    const parsed = QuoteShareMessageDelivery.parse(delivery);
    expect(parsed.status).toBe("PENDING");
    expect(parsed.attempts).toBe(0);
    expect(parsed.lineIndex).toBeNull();
  });

  it("未知状态被拒绝（投递状态是封闭枚举）", () => {
    expect(QuoteShareMessageDelivery.safeParse({ ...delivery, status: "SENT" }).success).toBe(
      false,
    );
  });

  it("负数失败次数被拒绝", () => {
    expect(QuoteShareMessageDelivery.safeParse({ ...delivery, attempts: -1 }).success).toBe(false);
  });

  it("投递行不含留言正文字段（正文只留在事件 meta.message）", () => {
    expect(Object.keys(QuoteShareMessageDelivery.shape)).not.toContain("message");
  });
});
