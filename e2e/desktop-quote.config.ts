import { defineConfig } from "@playwright/test";

// 客户端 HTTP mock 门禁：只启动 web，不导入真实 E2E seed/globalSetup 或业务 API。
export default defineConfig({
  testDir: "./specs/desktop-quote-mock",
  outputDir: "./.artifacts/wan-239/results",
  timeout: 45_000,
  expect: { timeout: 12_000 },
  workers: 1,
  retries: 0,
  reporter: [["list"], ["json", { outputFile: ".artifacts/wan-239/results.json" }]],
  use: {
    baseURL: "http://127.0.0.1:3239",
    trace: "retain-on-failure",
    // 仅满足 web 中间件的 cookie 存在性；API 身份与结果由本地路由夹具提供。
    storageState: {
      cookies: [
        {
          name: "weave_token",
          value: "wan-239-mock-only",
          domain: "127.0.0.1",
          path: "/",
          expires: -1,
          httpOnly: true,
          secure: false,
          sameSite: "Lax",
        },
      ],
      origins: [],
    },
  },
  webServer: {
    command: "pnpm --filter @weave-order/web exec next start --port 3239 --hostname 127.0.0.1",
    url: "http://127.0.0.1:3239/config.js",
    reuseExistingServer: false,
    timeout: 60_000,
    env: {
      AUTH_MODE: "dev",
      API_PROXY_TARGET: "http://127.0.0.1:1",
      WEB_APP_URL: "http://127.0.0.1:3239",
      NEXT_PUBLIC_DEMO_MODE: "0",
    },
  },
  projects: [1440, 390].map((width) => ({
    name: `web-${width}`,
    use: { viewport: { width, height: 1000 } },
  })),
});
