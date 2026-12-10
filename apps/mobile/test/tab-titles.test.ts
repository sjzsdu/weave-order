import { beforeAll, describe, expect, it } from "vitest";
import { TAB_TITLES } from "../src/route-titles";

/**
 * WAN-381 review round 1 阻塞项 2：五个 tab 的计数、命名与页标题必须一致。
 * 之前 today 的 config 写「今日」、quote 写「报价」、samples 干脆没有 config
 * （H5 标题回落成全局「织序」）。现在都从 route-titles.ts 取，并用测试锁住。
 */
beforeAll(() => {
  (globalThis as Record<string, unknown>).definePageConfig = (config: unknown) => config;
  (globalThis as Record<string, unknown>).defineAppConfig = (config: unknown) => config;
});

describe("五个 tab 的标题", () => {
  it("每个 tab 页都有 config，标题与路由表一致", async () => {
    const configs = await Promise.all([
      import("../src/pages/today/index.config"),
      import("../src/pages/customers/index.config"),
      import("../src/pages/quote/index.config"),
      import("../src/pages/samples/index.config"),
      import("../src/pages/more/index.config"),
    ]);
    const expected = Object.values(TAB_TITLES);
    configs.forEach((mod, index) => {
      const config = mod.default as { navigationBarTitleText?: string };
      expect(config.navigationBarTitleText, `第 ${index + 1} 个 tab`).toBe(expected[index]);
    });
  });

  it("app.config.ts 的 tabBar 文案与路由表一致", async () => {
    const app = (await import("../src/app.config")).default as {
      tabBar: { list: { pagePath: string; text: string }[] };
    };
    expect(app.tabBar.list).toHaveLength(5);
    expect(app.tabBar.list.map((entry) => entry.text)).toEqual(Object.values(TAB_TITLES));
  });
});
