import { afterEach, describe, expect, it, vi } from "vitest";
import { OneApiService } from "../src/control/oneapi.service";

/**
 * one-api 对接的降级契约：
 * 未配置 / 鉴权失败 / 超时都必须变成可展示的 `degraded`，而不是把控制面打成 500。
 */
const ENV_KEYS = ["ONEAPI_BASE_URL", "ONEAPI_ACCESS_TOKEN"] as const;

function restoreEnv(): void {
  for (const key of ENV_KEYS) delete process.env[key];
  vi.unstubAllGlobals();
}

function jsonResponse(payload: unknown, status = 200): Response {
  return new Response(JSON.stringify(payload), {
    status,
    headers: { "content-type": "application/json" },
  });
}

function urlOf(input: string | URL | Request): string {
  if (typeof input === "string") return input;
  return input instanceof URL ? input.href : input.url;
}

describe("OneApiService", () => {
  afterEach(restoreEnv);

  it("未配置地址 / 令牌时返回 configured=false 与明确原因", async () => {
    const stats = await new OneApiService().stats("7d");
    expect(stats.configured).toBe(false);
    expect(stats.degraded?.reason).toContain("ONEAPI_BASE_URL");
    expect(stats.models).toEqual([]);
  });

  it("成功时归一化总览 KPI，并把 day×model 聚合成按模型 / 按天", async () => {
    process.env.ONEAPI_BASE_URL = "https://oneapi.example.test/";
    process.env.ONEAPI_ACCESS_TOKEN = "token";
    vi.stubGlobal(
      "fetch",
      vi.fn((input: string | URL | Request) => {
        const url = urlOf(input);
        if (url.includes("/overview")) {
          return Promise.resolve(
            jsonResponse({
              success: true,
              data: {
                users: { total: 12, enabled: 10, new_today: 2, active_7d: 6 },
                channels: { total: 4, enabled: 3 },
                quota: { today: 1.5, week: 8, month: 20, total: 100 },
                revenue: { total: 500, topup: 300, subscription: 200 },
              },
            }),
          );
        }
        return Promise.resolve(
          jsonResponse({
            success: true,
            data: [
              {
                Day: "2026-12-15",
                ModelName: "qwen-plus",
                RequestCount: 10,
                Quota: 1,
                PromptTokens: 1000,
                CompletionTokens: 200,
              },
              {
                Day: "2026-12-16",
                ModelName: "qwen-plus",
                RequestCount: 5,
                Quota: 0.5,
                PromptTokens: 500,
                CompletionTokens: 100,
              },
              {
                Day: "2026-12-16",
                ModelName: "qwen-max",
                RequestCount: 2,
                Quota: 2,
                PromptTokens: 800,
                CompletionTokens: 400,
              },
            ],
          }),
        );
      }),
    );

    const stats = await new OneApiService().stats("7d");
    expect(stats.configured).toBe(true);
    expect(stats.degraded).toBeNull();
    expect(stats.overview?.quotaWeek).toBe(8);
    expect(stats.overview?.channels).toEqual({ total: 4, enabled: 3 });
    // 按消费降序：qwen-max 2 元 > qwen-plus 1.5 元。
    expect(stats.models.map((row) => row.model)).toEqual(["qwen-max", "qwen-plus"]);
    const plus = stats.models.find((row) => row.model === "qwen-plus");
    expect(plus).toMatchObject({ requestCount: 15, promptTokens: 1500, quota: 1.5 });
    expect(stats.daily.map((row) => row.day)).toEqual(["2026-12-15", "2026-12-16"]);
    expect(stats.daily[1]).toMatchObject({ requestCount: 7, quota: 2.5 });
  });

  it("鉴权失败降级为令牌无效，不抛 500", async () => {
    process.env.ONEAPI_BASE_URL = "https://oneapi.example.test";
    process.env.ONEAPI_ACCESS_TOKEN = "bad";
    vi.stubGlobal(
      "fetch",
      vi.fn(() => Promise.resolve(jsonResponse({ success: false, message: "unauthorized" }, 401))),
    );
    const stats = await new OneApiService().stats("7d");
    expect(stats.configured).toBe(true);
    expect(stats.overview).toBeNull();
    expect(stats.degraded?.reason).toContain("令牌无效");
  });

  it("非法 range 回落到 7d", async () => {
    process.env.ONEAPI_BASE_URL = "https://oneapi.example.test";
    process.env.ONEAPI_ACCESS_TOKEN = "token";
    vi.stubGlobal(
      "fetch",
      vi.fn(() => Promise.resolve(jsonResponse({ success: false, message: "boom" }))),
    );
    const stats = await new OneApiService().stats("forever");
    expect(stats.range).toBe("7d");
    expect(stats.degraded).not.toBeNull();
  });
});
