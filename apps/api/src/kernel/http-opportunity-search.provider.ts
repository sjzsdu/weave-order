import { z } from "zod";
import { MiningSearchPage } from "@weave-order/schema";
import type { MiningSearchPage as MiningSearchPageType } from "@weave-order/schema";
import type { Env } from "../platform/env";
import type { OpportunitySearchProvider } from "./opportunity-mining";
import { UnconfiguredSearchProvider } from "./opportunity-mining";

/**
 * s-020 方案 A 的真实公开搜索渠道：把关键词 POST 给一个可配置搜索网关。
 *
 * 请求：`POST {url}`，`{ query: keyword }`，携带 Bearer key（如配置）；
 * 响应：`{ results: [{ title, url, snippet }] }`，逐条过契约，多余字段丢弃。
 * URL / key 全部来自环境变量（运维配置），不落库、不进日志。
 * 只取 provider 返回的公开页面摘要，不抓正文——合规边界在管道层同样生效。
 */
export interface HttpSearchOptions {
  url: string;
  apiKey?: string;
  timeoutMs: number;
  /** 测试注入假 fetch；生产用全局 fetch。 */
  fetchImpl?: typeof fetch;
}

const SEARCH_RESPONSE = z.object({ results: MiningSearchPage.array() });

export class HttpOpportunitySearchProvider implements OpportunitySearchProvider {
  readonly name = "http-search";

  constructor(private readonly options: HttpSearchOptions) {
    // 配置错误要在启动时暴露，而不是等到挖掘任务失败。
    new URL(options.url);
  }

  async search(input: { keyword: string }): Promise<MiningSearchPageType[]> {
    const headers: Record<string, string> = { "content-type": "application/json" };
    if (this.options.apiKey) headers.authorization = `Bearer ${this.options.apiKey}`;
    let response: Response;
    try {
      response = await (this.options.fetchImpl ?? fetch)(this.options.url, {
        method: "POST",
        headers,
        body: JSON.stringify({ query: input.keyword }),
        signal: AbortSignal.timeout(this.options.timeoutMs),
      });
    } catch (error) {
      // 超时与网络错误收口成简短文案；管道会再包一层业务语言，不泄内部地址。
      if (error instanceof Error && error.name === "TimeoutError") {
        throw new Error("搜索渠道请求超时");
      }
      throw new Error("搜索渠道不可用");
    }
    if (!response.ok) throw new Error(`搜索渠道 HTTP ${response.status}`);

    let json: unknown;
    try {
      json = await response.json();
    } catch {
      throw new Error("搜索渠道响应不是合法 JSON");
    }
    const parsed = SEARCH_RESPONSE.safeParse(json);
    if (!parsed.success) throw new Error("搜索渠道响应格式不符合约定");
    return parsed.data.results;
  }
}

/** 组合根按环境变量选渠道：没配 URL 就保持显式失败，不退化成假空结果。 */
export function createOpportunitySearchProvider(env: Env): OpportunitySearchProvider {
  if (!env.MINING_SEARCH_URL) return new UnconfiguredSearchProvider();
  return new HttpOpportunitySearchProvider({
    url: env.MINING_SEARCH_URL,
    apiKey: env.MINING_SEARCH_API_KEY,
    timeoutMs: env.MINING_SEARCH_TIMEOUT_MS,
  });
}
