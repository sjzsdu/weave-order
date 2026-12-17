import { describe, expect, it, vi } from "vitest";
import { createApiClient } from "../src/api-client";

const OPPORTUNITY = {
  id: "aa000001-0000-4000-8000-000000000001",
  companyName: "无锡恒力织造有限公司",
  source: "公开信息",
  reason: "近 30 天采购 600T 涤塔夫",
  status: "open",
  customerId: null,
  createdAt: "2026-12-17T00:00:00.000Z",
};

const LIST = {
  opportunities: [OPPORTUNITY],
  counts: { open: 1, mining: 0, converted: 0, ignored: 0 },
};

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json" },
  });
}

type FetchMock = ReturnType<
  typeof vi.fn<(input: RequestInfo | URL, init?: RequestInit) => Promise<Response>>
>;

function mockFetch(body: unknown, status = 200): FetchMock {
  return vi.fn((_input: RequestInfo | URL, _init?: RequestInit) =>
    Promise.resolve(jsonResponse(body, status)),
  );
}

function client(fetchImpl: FetchMock) {
  return createApiClient({ baseUrl: "http://api.test", getToken: () => null, fetchImpl });
}

describe("商机 API 客户端", () => {
  it("列表按状态带上查询参数，并解析同源计数", async () => {
    const fetchImpl = mockFetch(LIST);
    const result = await client(fetchImpl).opportunities("open");

    expect(fetchImpl.mock.calls[0]?.[0]).toBe("http://api.test/api/opportunities?status=open");
    expect(result.opportunities[0]?.companyName).toBe("无锡恒力织造有限公司");
    expect(result.counts).toEqual({ open: 1, mining: 0, converted: 0, ignored: 0 });
  });

  it("不传状态时请求全量列表", async () => {
    const fetchImpl = mockFetch(LIST);
    await client(fetchImpl).opportunities();
    expect(fetchImpl.mock.calls[0]?.[0]).toBe("http://api.test/api/opportunities");
  });

  it("转客户把 customerId 放在请求体，并解析回商机", async () => {
    const fetchImpl = mockFetch({
      opportunity: { ...OPPORTUNITY, status: "converted", customerId: OPPORTUNITY.id },
    });
    const result = await client(fetchImpl).convertOpportunity(OPPORTUNITY.id, {
      customerId: OPPORTUNITY.id,
    });

    expect(fetchImpl.mock.calls[0]?.[0]).toBe(
      `http://api.test/api/opportunities/${OPPORTUNITY.id}/convert`,
    );
    const init = fetchImpl.mock.calls[0]?.[1] as RequestInit;
    expect(init.method).toBe("POST");
    expect(JSON.parse(init.body as string)).toEqual({ customerId: OPPORTUNITY.id });
    expect(result.status).toBe("converted");
    expect(result.customerId).toBe(OPPORTUNITY.id);
  });

  it("忽略请求走独立端点", async () => {
    const fetchImpl = mockFetch({ opportunity: { ...OPPORTUNITY, status: "ignored" } });
    const result = await client(fetchImpl).ignoreOpportunity(OPPORTUNITY.id);
    expect(fetchImpl.mock.calls[0]?.[0]).toBe(
      `http://api.test/api/opportunities/${OPPORTUNITY.id}/ignore`,
    );
    expect(result.status).toBe("ignored");
  });

  it("挖掘状态与触发挖掘分别读 / 写同一契约", async () => {
    const mining = { active: true, found: 4, error: null, lastRunAt: null };
    const fetchImpl = mockFetch(mining);
    const api = client(fetchImpl);
    expect(await api.opportunityMining()).toEqual(mining);
    expect(await api.startMining()).toEqual(mining);
    expect(fetchImpl.mock.calls[1]?.[1]).toMatchObject({ method: "POST" });
  });
});
