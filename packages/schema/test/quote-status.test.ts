import { describe, expect, it } from "vitest";
import { effectiveQuoteStatus } from "../src/domain";

/**
 * 过期是时间事实，不落库（产品契约 §3「过期按时间判定，不依赖状态落库」）。
 * 读取一律走 `effectiveQuoteStatus`，否则列表、详情、分享、事项各说各话。
 */
describe("报价有效状态", () => {
  const now = Date.parse("2026-12-10T00:00:00Z");

  it("未到期的草稿与已发出仍是原状态", () => {
    expect(effectiveQuoteStatus("DRAFT", "2026-12-20T00:00:00Z", now)).toBe("DRAFT");
    expect(effectiveQuoteStatus("SENT", "2026-12-20T00:00:00Z", now)).toBe("SENT");
  });

  it("过了有效期一律显示已过期", () => {
    expect(effectiveQuoteStatus("DRAFT", "2026-12-09T23:59:59Z", now)).toBe("EXPIRED");
    expect(effectiveQuoteStatus("SENT", "2026-12-09T23:59:59Z", now)).toBe("EXPIRED");
  });

  it("正好等于有效期的那一刻即视为过期", () => {
    expect(effectiveQuoteStatus("SENT", "2026-12-10T00:00:00Z", now)).toBe("EXPIRED");
  });

  it("已定稿与已驳回不看有效期", () => {
    expect(effectiveQuoteStatus("REJECTED", "2020-01-01T00:00:00Z", now)).toBe("REJECTED");
    expect(effectiveQuoteStatus("ACCEPTED", "2020-01-01T00:00:00Z", now)).toBe("ACCEPTED");
    expect(effectiveQuoteStatus("EXPIRED", "2026-12-20T00:00:00Z", now)).toBe("EXPIRED");
  });

  it("接受 Date 与 ISO 字符串两种到期时间", () => {
    const expiresAt = new Date("2026-12-09T23:59:59Z");
    expect(effectiveQuoteStatus("SENT", expiresAt, now)).toBe("EXPIRED");
    expect(effectiveQuoteStatus("SENT", expiresAt.toISOString(), now)).toBe("EXPIRED");
  });

  it("到期时间缺失或不可解析时按未过期处理，不误伤在途单据", () => {
    expect(effectiveQuoteStatus("SENT", "not-a-date", now)).toBe("SENT");
  });
});
