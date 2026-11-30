import { describe, expect, it } from "vitest";
import type { QuoteListItem } from "@weave-order/schema";
import {
  fieldLabel,
  layoutSignature,
  quoteOptionLabel,
} from "./print-template-editor";

const money = (amount: number) => ({ amount, currency: "CNY" as const });

const makeQuote = (over: Partial<QuoteListItem> & { id: string }): QuoteListItem => ({
  id: over.id,
  customerId: "cust-1",
  customerName: "天宝纺织",
  status: "SENT",
  currency: "CNY",
  total: money(240000),
  version: 1,
  itemCount: 1,
  expiresAt: "2026-12-31T00:00:00.000Z",
  createdAt: "2026-11-23T08:00:00.000Z",
  updatedAt: "2026-11-23T08:00:00.000Z",
  pendingApproval: false,
  ...over,
});

describe("P0-4：报价下拉可区分", () => {
  it("同客户同日的多条报价，选项文案互不相同", () => {
    const quotes = [
      makeQuote({ id: "aaaaaaaa-1111-...", total: money(240000), itemCount: 1 }),
      makeQuote({ id: "bbbbbbbb-2222-...", total: money(360000), itemCount: 1 }),
      makeQuote({ id: "cccccccc-3333-...", total: money(360000), itemCount: 2 }),
      makeQuote({ id: "dddddddd-4444-...", total: money(360000), itemCount: 1 }),
      makeQuote({ id: "eeeeeeee-5555-...", total: money(360000), itemCount: 1 }),
      makeQuote({ id: "ffffffff-6666-...", total: money(600000), itemCount: 3 }),
    ];
    const labels = quotes.map(quoteOptionLabel);
    expect(new Set(labels).size).toBe(labels.length);
  });

  it("每条选项都带编号前 8 位、日期、金额、行数", () => {
    const label = quoteOptionLabel(
      makeQuote({
        id: "5f0e5b7e-9f6a-4c2e-9b0c-3c9b1a2d4e5f",
        total: money(240000),
        itemCount: 1,
      }),
    );
    expect(label).toContain("天宝纺织");
    expect(label).toContain("#5f0e5b7e");
    expect(label).toContain("2026/11/23");
    expect(label).toContain("¥2400.00");
    expect(label).toContain("1 行");
  });

  it("外币报价用货币代码而不是 ¥ 前缀", () => {
    const label = quoteOptionLabel(
      makeQuote({ id: "12345678-aaaa", currency: "USD", total: { amount: 1000, currency: "USD" } }),
    );
    expect(label).toContain("USD");
    expect(label).not.toContain("¥");
  });
});

describe("P0-3：预览签名用于发布前置校验的新鲜度判断", () => {
  const layout = {
    blocks: [{ id: "b1", field: "sample.code", x: 0, y: 0, fontSize: 12, visible: true }],
  } as const;

  it("相同输入签名稳定", () => {
    const a = layoutSignature(layout as never, "q1", 0);
    const b = layoutSignature(layout as never, "q1", 0);
    expect(a).toBe(b);
  });

  it("改版式块、换报价、换行号都会让签名变化", () => {
    const base = layoutSignature(layout as never, "q1", 0);
    expect(layoutSignature(layout as never, "q1", 1)).not.toBe(base);
    expect(layoutSignature(layout as never, "q2", 0)).not.toBe(base);
    expect(
      layoutSignature(
        { blocks: [{ id: "b1", field: "sample.name", x: 0, y: 0, fontSize: 12, visible: true }] } as never,
        "q1",
        0,
      ),
    ).not.toBe(base);
  });
});

describe("字段标签（P1-4 去重展示用）", () => {
  it("已知字段给中文标签 + 路径", () => {
    expect(fieldLabel("sample.code")).toContain("sample.code");
  });
  it("未知字段原样回显路径", () => {
    expect(fieldLabel("some.unknown.path")).toBe("some.unknown.path");
  });
});
