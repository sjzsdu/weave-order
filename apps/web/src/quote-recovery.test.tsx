import { describe, expect, it } from "vitest";
import { ApiError, createMockApiClient } from "@weave-order/core";
import { quoteHref, quoteMissing, quoteRecovery } from "./quote-recovery";

const id = "44444444-4444-4444-8444-444444444444";
describe("报价恢复与确认前置条件", () => {
  it.each([
    [401, "重新登录"],
    [403, "客户范围"],
    [404, "不存在或不在可见范围"],
    [409, "刷新核对"],
  ])("%i 的恢复行动明确", (status, text) => {
    expect(quoteRecovery(new ApiError(Number(status), "FAILED", "错误"))).toContain(String(text));
  });
  it("网络失败说明保留报价和输入", () => {
    expect(quoteRecovery(new TypeError("Failed to fetch"))).toContain("原报价和输入已保留");
  });
  it("深链保留完整对象并编码路径字符", () => {
    expect(quoteHref(id)).toBe(`/quotes/${id}`);
    expect(quoteHref("a/b?c")).toBe("/quotes/a%2Fb%3Fc");
  });
  it("不因历史报价没有 itemId 而阻止有效报价", async () => {
    const quote = await createMockApiClient().quote(id);
    expect(quote.itemId).toBeNull();
    expect(quoteMissing(quote, Date.parse(quote.draft.createdAt))).toBeNull();
  });
  it("有效期到点禁止确认并给出重建行动", async () => {
    const quote = await createMockApiClient().quote(id);
    expect(quoteMissing(quote, Date.parse(quote.draft.expiresAt))).toContain("重新生成有效报价");
  });
  it("缺少明细、规格、数量或价格不能确认", async () => {
    const quote = await createMockApiClient().quote(id);
    for (const change of [
      () => {
        quote.draft.items[0]!.description = " ";
      },
      () => {
        quote.draft.items[0]!.quantity.value = 0;
      },
      () => {
        quote.draft.items[0]!.unitPrice.amount = 0;
      },
      () => {
        quote.draft.items = [];
      },
    ]) {
      change();
      expect(quoteMissing(quote, Date.parse(quote.draft.createdAt))).toContain("补齐");
    }
  });
});
