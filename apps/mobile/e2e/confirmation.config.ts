import { defineConfig } from "@playwright/test";
export default defineConfig({
  testDir: ".",
  testMatch: "confirmation.spec.ts",
  workers: 1,
  timeout: 30000,
  reporter: "list",
  outputDir: "../../../test-results/wan-236",
  use: {
    baseURL: "http://127.0.0.1:4196",
    browserName: "chromium",
    permissions: ["clipboard-read", "clipboard-write"],
  },
  webServer: {
    command: "PORT=4196 node ../../../scripts/serve-static.mjs ../dist-review",
    url: "http://127.0.0.1:4196",
    reuseExistingServer: false,
  },
});
