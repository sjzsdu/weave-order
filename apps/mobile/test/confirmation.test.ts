import { describe, expect, it, vi } from "vitest";
import { ApiError } from "@weave-order/core";
import { QuoteDetail } from "@weave-order/schema";
import { createMobileApi } from "../src/lib/mobile-api";
import { createMockServer } from "../src/lib/mock/server";
import { createMemoryMockStorage } from "../src/lib/mock/storage";
import {
  confirmationBlock,
  createQuoteConfirmation,
  quoteRecovery,
} from "../src/domain/quote/confirmation";

function setup() {
  const server = createMockServer({ storage: createMemoryMockStorage(), latencyMs: 0 });
  const requests: string[] = [];
  const api = createMobileApi(
    "http://mock.local",
    async (url, init) => {
      requests.push(`${init?.method ?? "GET"} ${url}`);
      return server.fetch(url, init);
    },
    () => null,
  );
  return { api, requests };
}
describe("WAN-236 client / mock boundary", () => {
  it("reads two real quote IDs, revises/confirms the same object without approvals or automatic shares", async () => {
    const { api, requests } = setup();
    const list = await api.quotes({ status: "DRAFT", limit: 1 });
    expect(list.nextCursor).toBeTruthy();
    const second = await api.quotes({ status: "DRAFT", cursor: list.nextCursor });
    const ids = [list.items[0]!.id, second.items[0]!.id];
    expect(new Set(ids).size).toBe(2);
    for (const id of ids) {
      const detail = await api.quote(id);
      expect(detail.draft.id).toBe(id);
      expect(confirmationBlock(detail)).toBeNull();
      expect((await api.customer360(detail.draft.customerId)).customer.name.length).toBeGreaterThan(
        0,
      );
      const basis = await api.quoteBasis(id);
      expect(basis.quoteId).toBe(id);
      const amount = detail.draft.items[0]!.unitPrice.amount + 200;
      const revised = await api.reviseItemQuote(id, {
        baseVersion: detail.version,
        lines: [{ lineIndex: 0, unitPrice: { amount, currency: "CNY" } }],
      });
      expect(revised.quoteId).toBe(id);
      const input = { baseVersion: revised.version, idempotencyKey: `test-${id}` };
      const receipt = await api.confirmQuote(id, input);
      expect(receipt.status).toBe("SENT");
      expect(await api.confirmQuote(id, input)).toEqual(receipt);
      const confirmed = await api.quote(id);
      expect(confirmed.status).toBe("SENT");
      expect(confirmed.draft.items[0]!.unitPrice.amount).toBe(amount);
      expect((await api.quoteCopyText(id)).quoteId).toBe(id);
    }
    expect(requests.some((path) => path.includes("approvals") || path.includes("shares"))).toBe(
      false,
    );
    expect(
      (await api.quotes({ status: "DRAFT" })).items.some((item) => ids.includes(item.id)),
    ).toBe(false);
  });
  it("locks parallel clicks, preserves the same key on failed retry and changes it for a new version", async () => {
    const execute = createQuoteConfirmation();
    let finish!: () => void;
    const pending = new Promise<void>((resolve) => {
      finish = resolve;
    });
    const write = vi.fn(async () => {
      await pending;
      throw new Error("network");
    });
    const first = execute("q1", 1, write);
    expect(await execute("q1", 1, write)).toBeUndefined();
    finish();
    await expect(first).rejects.toThrow("network");
    const retry = vi.fn(() => Promise.resolve("ok"));
    await execute("q1", 1, retry);
    expect(retry.mock.calls[0]).toEqual(write.mock.calls[0]);
    await execute("q1", 2, retry);
    expect(retry.mock.calls[1]).not.toEqual(write.mock.calls[0]);
    expect(write).toHaveBeenCalledTimes(1);
  });
  it("keeps DRAFT unconfirmed, blocks missing information and expired quotes", async () => {
    const { api } = setup();
    const id = (await api.quotes({ status: "DRAFT" })).items[0]!.id;
    const detail = await api.quote(id);
    expect(detail.status).toBe("DRAFT");
    expect(confirmationBlock({ ...detail, draft: { ...detail.draft, items: [] } })).toContain(
      "缺少",
    );
    expect(
      confirmationBlock({
        ...detail,
        draft: { ...detail.draft, expiresAt: "2020-01-01T00:00:00Z" },
      }),
    ).toContain("过期");
    expect(QuoteDetail.parse(detail).draft.id).toBe(id);
    await expect(api.quoteCopyText(id)).rejects.toMatchObject({ status: 409 });
  });
  it.each([
    [401, "重新登录"],
    [403, "人类成员会话"],
    [404, "返回待办"],
    [409, "输入已保留"],
    [500, "原报价和输入已保留"],
  ])("actionable recovery for HTTP %i", (status, expected) => {
    expect(quoteRecovery(new ApiError(Number(status), "REJECTED", "服务端拒绝"))).toContain(
      expected,
    );
  });
});
