import { describe, expect, it, vi } from "vitest";
import { createApiClient } from "../src/api-client";

/**
 * 联系人导出的请求构造（WAN-285）。
 *
 * 导出必须带上当前筛选：后端据此把导出范围收窄到用户看到的列表范围。
 * 不传筛选时 URL 不带 query，服务端行为与改前完全一致。
 */
function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json" },
  });
}

const EXPORT_BODY = { csv: "客户编号\n", rowCount: 0, masked: false };

/** 记录请求 URL 的假 fetch。 */
function fakeFetch() {
  return vi.fn((_input: RequestInfo | URL, _init?: RequestInit) =>
    Promise.resolve(jsonResponse(EXPORT_BODY)),
  );
}

function client(fetchImpl: ReturnType<typeof fakeFetch>) {
  return createApiClient({
    baseUrl: "http://api.test/",
    getToken: () => "dev:alice:acme",
    fetchImpl,
  });
}

describe("API client：联系人导出按当前筛选", () => {
  it("不带筛选 → URL 不带 query（向后兼容）", async () => {
    const fetchImpl = fakeFetch();
    const result = await client(fetchImpl).exportContacts();
    expect(result.rowCount).toBe(0);
    const [url] = fetchImpl.mock.calls[0] ?? [];
    expect(url).toBe("http://api.test/api/contacts/export");
  });

  it("带筛选 → 四个参数原样进 query string", async () => {
    const fetchImpl = fakeFetch();
    await client(fetchImpl).exportContacts({
      owner: "mine",
      tier: "VIP",
      overdueOnly: true,
      query: "青禾",
    });
    const [url] = fetchImpl.mock.calls[0] ?? [];
    expect(url).toBe(
      "http://api.test/api/contacts/export?query=%E9%9D%92%E7%A6%BE&owner=mine&tier=VIP&overdueOnly=true",
    );
  });

  it("空筛选值不拼进 query string", async () => {
    const fetchImpl = fakeFetch();
    await client(fetchImpl).exportContacts({ owner: "all", tier: "", query: "" });
    const [url] = fetchImpl.mock.calls[0] ?? [];
    expect(url).toBe("http://api.test/api/contacts/export?owner=all");
  });
});
