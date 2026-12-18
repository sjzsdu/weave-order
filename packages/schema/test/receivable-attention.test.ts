import { describe, expect, it } from "vitest";
import { ReceivableAttentionSummary } from "../src/workspace";

/**
 * 待关注「待收款」组的摘要读法契约（WAN-424）。
 *
 * 这条契约是前后端唯一口径：后端聚合未结应收 + 逾期天数，前端只展示，
 * 绝不在浏览器里拿 dueDate 再算一遍（会与后端账期口径漂移）。
 */
const valid = {
  generatedAt: "2026-12-17T09:42:00.000Z",
  unpaidCount: 3,
  overdueCount: 2,
  items: [
    {
      id: "00000000-0000-4000-8000-000000000001",
      customerName: "绍兴金梭面料",
      amount: { amount: 8_600_000, currency: "CNY" },
      dueDate: "2026-12-05T00:00:00.000Z",
      daysOverdue: 12,
    },
    {
      id: "00000000-0000-4000-8000-000000000002",
      customerName: "杭州帛悦纺织",
      amount: { amount: 1_820_000, currency: "CNY" },
      dueDate: "2026-12-31T00:00:00.000Z",
      daysOverdue: 0,
    },
  ],
};

describe("应收摘要读法契约（WAN-424）", () => {
  it("接受未结应收行与逾期天数", () => {
    const parsed = ReceivableAttentionSummary.parse(valid);
    expect(parsed.unpaidCount).toBe(3);
    expect(parsed.overdueCount).toBe(2);
    expect(parsed.items[0]?.daysOverdue).toBe(12);
    expect(parsed.items[1]?.daysOverdue).toBe(0);
  });

  it("拒绝负数计数与负数逾期天数", () => {
    expect(() => ReceivableAttentionSummary.parse({ ...valid, unpaidCount: -1 })).toThrow();
    expect(() =>
      ReceivableAttentionSummary.parse({
        ...valid,
        items: [{ ...valid.items[0], daysOverdue: -1 }],
      }),
    ).toThrow();
  });

  it("拒绝未知字段，防止两套口径偷偷混进来", () => {
    expect(() => ReceivableAttentionSummary.parse({ ...valid, bogus: 1 })).toThrow();
  });
});
