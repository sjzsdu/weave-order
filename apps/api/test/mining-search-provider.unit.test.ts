import { createServer } from "node:http";
import type { IncomingMessage, ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import { describe, expect, it } from "vitest";
import {
  createOpportunitySearchProvider,
  HttpOpportunitySearchProvider,
} from "../src/kernel/http-opportunity-search.provider";
import { UnconfiguredSearchProvider } from "../src/kernel/opportunity-mining";
import { loadEnv } from "../src/platform/env";

/**
 * s-020 真实搜索渠道（方案 A）的请求契约与失败分支。
 * 用本地 stub HTTP server，不外呼；验证请求构造、响应解析、配置选择与超时。
 */
type Handler = (req: IncomingMessage, res: ServerResponse) => void;

async function stubServer(handler: Handler): Promise<{ url: string; close: () => Promise<void> }> {
  const server = createServer(handler);
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const { port } = server.address() as AddressInfo;
  return {
    url: `http://127.0.0.1:${port}/search`,
    close: async () => {
      server.closeAllConnections();
      await new Promise<void>((resolve) => server.close(() => resolve()));
    },
  };
}

describe("商机挖掘 HTTP 搜索渠道", () => {
  it("POST query + Bearer key；只保留契约内的公开页面摘要字段", async () => {
    let seen: { method?: string; url?: string; body: string; auth?: string } | null = null;
    const stub = await stubServer((req, res) => {
      const chunks: Buffer[] = [];
      req.on("data", (chunk: Buffer) => chunks.push(chunk));
      req.on("end", () => {
        seen = {
          method: req.method,
          url: req.url,
          body: Buffer.concat(chunks).toString("utf8"),
          auth: req.headers.authorization,
        };
        res.writeHead(200, { "content-type": "application/json" });
        res.end(
          JSON.stringify({
            results: [
              {
                title: "越南面料求购",
                url: "https://example.com/a",
                snippet: "求购针织",
                noise: "丢弃",
              },
            ],
          }),
        );
      });
    });
    try {
      const provider = new HttpOpportunitySearchProvider({
        url: stub.url,
        apiKey: "sk-search-test",
        timeoutMs: 1000,
      });
      const pages = await provider.search({ keyword: "越南针织采购商" });

      expect(pages).toEqual([
        { title: "越南面料求购", url: "https://example.com/a", snippet: "求购针织" },
      ]);
      expect(seen).toMatchObject({ method: "POST", url: "/search", auth: "Bearer sk-search-test" });
      expect(JSON.parse(seen!.body)).toEqual({ query: "越南针织采购商" });
    } finally {
      await stub.close();
    }
  });

  it("非 2xx / 非法 JSON / 响应结构不符，分别显式失败", async () => {
    const badStatus = await stubServer((_req, res) => {
      res.writeHead(502);
      res.end("upstream down");
    });
    try {
      const provider = new HttpOpportunitySearchProvider({ url: badStatus.url, timeoutMs: 1000 });
      await expect(provider.search({ keyword: "x" })).rejects.toThrow(/HTTP 502/);
    } finally {
      await badStatus.close();
    }

    const badJson = await stubServer((_req, res) => {
      res.writeHead(200);
      res.end("not json");
    });
    try {
      const provider = new HttpOpportunitySearchProvider({ url: badJson.url, timeoutMs: 1000 });
      await expect(provider.search({ keyword: "x" })).rejects.toThrow(/合法 JSON/);
    } finally {
      await badJson.close();
    }

    const badShape = await stubServer((_req, res) => {
      res.writeHead(200);
      res.end(JSON.stringify({ results: [{ title: "缺 url 与 snippet" }] }));
    });
    try {
      const provider = new HttpOpportunitySearchProvider({ url: badShape.url, timeoutMs: 1000 });
      await expect(provider.search({ keyword: "x" })).rejects.toThrow(/格式不符合约定/);
    } finally {
      await badShape.close();
    }
  });

  it("请求超时收口为简短错误；工厂按环境变量选渠道", async () => {
    const provider = new HttpOpportunitySearchProvider({
      url: "http://127.0.0.1:1/search",
      timeoutMs: 30,
      fetchImpl: () => {
        const error = new Error("aborted");
        error.name = "TimeoutError";
        return Promise.reject(error);
      },
    });
    await expect(provider.search({ keyword: "x" })).rejects.toThrow(/请求超时/);

    const env = loadEnv();
    expect(
      createOpportunitySearchProvider({ ...env, MINING_SEARCH_URL: undefined }),
    ).toBeInstanceOf(UnconfiguredSearchProvider);
    expect(
      createOpportunitySearchProvider({ ...env, MINING_SEARCH_URL: "http://127.0.0.1:1/search" }),
    ).toBeInstanceOf(HttpOpportunitySearchProvider);
  });
});
