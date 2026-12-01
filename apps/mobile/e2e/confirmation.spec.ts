import { test, expect } from "@playwright/test";
import type { Page } from "@playwright/test";
import { createMockServer } from "../src/lib/mock/server";
import { createMemoryMockStorage } from "../src/lib/mock/storage";
import { initialQuotes } from "../src/lib/mock/seed";
import path from "node:path";
import { QuoteDetail, QuoteListResponse } from "@weave-order/schema";

// 真 H5 HTTP client + 路由层 Mock API。没有真实数据库/凭据；权限拒绝只证明客户端恢复。
const ids = initialQuotes(new Date())
  .filter((q) => q.status === "DRAFT")
  .map((q) => q.id);
const out = path.resolve(process.cwd(), "test-results/wan-236/screenshots");

async function setup(page: Page, mode = "default") {
  page.on("pageerror", (error) => {
    throw error;
  });
  const storage = createMemoryMockStorage();
  const server = createMockServer({ storage, latencyMs: 0 });
  // Seed once, then customize the API fixture only.
  await server.fetch("http://mock/api/quotes");
  if (mode === "empty") {
    // initial state is not saved until first mutation; seed an explicit empty quote collection.
    storage.save({
      quotes: [],
      approvals: [],
      revisions: [],
      shares: [],
      audit: [],
      seq: 1,
      offline: false,
    });
  }
  const active = mode === "empty" ? createMockServer({ storage, latencyMs: 0 }) : server;
  const requests: string[] = [];
  let failures = mode === "failure" ? 1 : 0;
  let release!: () => void;
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  await page.route("**/api/**", async (route) => {
    const request = route.request();
    const url = new URL(request.url());
    if (request.method() === "OPTIONS")
      return route.fulfill({
        status: 204,
        headers: {
          "access-control-allow-origin": "*",
          "access-control-allow-headers": "*",
          "access-control-allow-methods": "*",
        },
      });
    requests.push(`${request.method()} ${url.pathname}`);
    if (mode === "loading" && url.pathname === "/api/quotes") await gate;
    if (request.method() === "POST" && url.pathname.endsWith("/confirm")) {
      if (mode === "denied")
        return route.fulfill({
          status: 403,
          contentType: "application/json",
          headers: { "access-control-allow-origin": "*" },
          body: JSON.stringify({ error: { code: "FORBIDDEN", message: "拒绝确认" } }),
        });
      if (failures-- > 0)
        return route.fulfill({
          status: 500,
          contentType: "application/json",
          headers: { "access-control-allow-origin": "*" },
          body: JSON.stringify({ error: { code: "INTERNAL", message: "确认服务暂不可用" } }),
        });
    }
    if (mode === "error" && url.pathname === "/api/quotes")
      return route.fulfill({
        status: 503,
        contentType: "application/json",
        headers: { "access-control-allow-origin": "*" },
        body: JSON.stringify({ error: { code: "UNAVAILABLE", message: "暂时无法读取报价" } }),
      });
    const response = await active.fetch(request.url(), {
      method: request.method(),
      ...(request.postData() ? { body: request.postData()! } : {}),
    });
    let body: unknown = JSON.parse(await response.text());
    if (mode === "long" && url.pathname === "/api/quotes") {
      const list = QuoteListResponse.parse(body);
      list.items.forEach((item) => {
        item.customerName = "非常长的纺织贸易客户名称用于手机窄屏规格金额可读性检查".repeat(3);
      });
      body = list;
    }
    if ((mode === "long" || mode === "missing") && /^\/api\/quotes\/[^/]+$/.test(url.pathname)) {
      const detail = QuoteDetail.parse(body);
      if (mode === "long")
        detail.draft.items.forEach((line) => {
          line.description = "40S精梳棉220克加长规格文字".repeat(8);
        });
      if (mode === "missing") detail.draft.items[0]!.unitPrice.amount = 0;
      body = detail;
    }
    await route.fulfill({
      status: response.status,
      contentType: "application/json",
      headers: { "access-control-allow-origin": "*" },
      body: JSON.stringify(body),
    });
  });
  return { requests, release };
}
async function shot(page: Page, name: string) {
  await page.evaluate(() => document.fonts.ready);
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  await page.screenshot({
    path: path.join(out, name + ".png"),
    fullPage: true,
    animations: "disabled",
  });
}
for (const width of [390, 1440]) {
  test(`quote journey ${width}`, async ({ page }) => {
    await page.setViewportSize({ width, height: 900 });
    const { requests } = await setup(page, "failure");
    await page.goto("/");
    const cards = page.getByText("查看依据并确认价格", { exact: true });
    await expect(cards).toHaveCount(2);
    await shot(page, `default-${width}`);
    // Second card must be actionable and preserve identity.
    await cards.nth(1).click();
    await expect(page.getByText(`报价 ID：${ids[1]}`, { exact: true })).toBeVisible();
    await expect(page.getByText("报价依据", { exact: true })).toBeVisible();
    await expect(page.getByText("确认价格", { exact: true })).toBeVisible();
    const confirmBox = await page.getByText("确认价格", { exact: true }).boundingBox();
    expect(confirmBox).not.toBeNull();
    expect(confirmBox!.y + confirmBox!.height).toBeLessThanOrEqual(840);
    await shot(page, `review-${width}`);
    await page.locator(".quote-review input").first().fill("25.00");
    await page.getByText("保存改价", { exact: true }).click();
    await expect(page.getByText("改价已保存，请核对新金额后确认价格。")).toBeVisible();
    await page.getByText("确认价格", { exact: true }).click();
    await expect(page.getByText(/确认服务暂不可用/)).toBeVisible();
    await expect(page.locator(".quote-review input").first()).toHaveValue("25.00");
    await page
      .getByText(/确认服务暂不可用/)
      .evaluate((el) => el.scrollIntoView({ block: "center" }));
    await shot(page, `confirm-error-${width}`);
    await page.getByText("确认价格", { exact: true }).evaluate((element) => {
      (element as HTMLElement).click();
      (element as HTMLElement).click();
    });
    await expect(page.getByText("已确认价格", { exact: true })).toBeVisible();
    expect(requests.filter((req) => req.endsWith("/confirm"))).toHaveLength(2); // 1 failure + 1 retry
    expect(requests.some((req) => req.includes("quote-shares"))).toBe(false);
    await page.getByText("已确认价格", { exact: true }).scrollIntoViewIfNeeded();
    await shot(page, `confirmed-${width}`);
    await page.getByText("复制报价文本", { exact: true }).click();
    await expect(page.getByText(/报价文本已复制/)).toBeVisible();
    await page.getByText(/报价文本已复制/).scrollIntoViewIfNeeded();
    await shot(page, `copied-${width}`);
    await page.getByText("生成分享链接", { exact: true }).click();
    await expect(page.getByText(/分享链接已生成，请主动复制并转发/)).toBeVisible();
    expect(requests.filter((req) => req === "POST /api/quote-shares")).toHaveLength(1);
    await page.getByText("复制链接", { exact: true }).click();
    await expect(page.getByText(/链接已复制，请自行转发/)).toBeVisible();
    await page.getByText(/链接已复制，请自行转发/).scrollIntoViewIfNeeded();
    await shot(page, `share-link-${width}`);
    await page.getByText("返回待办", { exact: true }).click();
    await expect(page.getByText("查看依据并确认价格", { exact: true })).toHaveCount(1);
    await page.getByText("查看依据并确认价格", { exact: true }).click();
    await expect(page.getByText(`报价 ID：${ids[0]}`, { exact: true })).toBeVisible();
    expect(requests.some((req) => req.startsWith("POST") && req.includes("approvals"))).toBe(false);
  });
  for (const mode of ["empty", "loading", "error", "long", "missing", "denied"])
    test(`${mode} ${width}`, async ({ page }) => {
      await page.setViewportSize({ width, height: 900 });
      const fixture = await setup(page, mode);
      await page.goto(
        mode === "missing" || mode === "denied" ? `/#/pages/quote/index?quoteId=${ids[0]}` : "/",
      );
      if (mode === "empty") await expect(page.getByText("暂无待确认报价")).toBeVisible();
      if (mode === "loading")
        await expect(page.getByText("待确认报价", { exact: true })).toBeVisible();
      if (mode === "error") await expect(page.getByText(/暂时无法读取报价/)).toBeVisible();
      if (mode === "long")
        await expect(page.getByText("查看依据并确认价格", { exact: true })).toHaveCount(2);
      if (mode === "missing") await expect(page.getByText(/缺少客户、样品/)).toBeVisible();
      if (mode === "denied") {
        await expect(page.getByText("确认价格", { exact: true })).toBeVisible();
        await page.getByText("确认价格", { exact: true }).click();
        await expect(page.getByText(/无权执行此操作/)).toBeVisible();
        await page
          .getByText(/无权执行此操作/)
          .evaluate((el) => el.scrollIntoView({ block: "center" }));
        expect(fixture.requests.filter((req) => req.endsWith("/confirm"))).toHaveLength(1);
      }
      await shot(page, `${mode}-${width}`);
      fixture.release();
    });
  test(`legacy approval quote deep link ${width}`, async ({ page }) => {
    await page.setViewportSize({ width, height: 900 });
    await setup(page);
    await page.goto(`/#/pages/approvals/index?kind=quote&id=${ids[0]}`);
    await expect(page.getByText(`报价 ID：${ids[0]}`, { exact: true })).toBeVisible();
    await shot(page, `legacy-${width}`);
  });
}

test("sample shipment approval stays separate", async ({ page }) => {
  const { requests } = await setup(page);
  await page.goto("/");
  const shipment = page.locator(".card").filter({ hasText: "寄样 · 华瑞制衣" });
  await shipment.getByText("批准", { exact: true }).click();
  await expect(page.locator(".undo-bar")).toBeVisible();
  await page.locator(".undo-bar").getByText("撤销", { exact: true }).click();
  await expect(page.locator(".undo-bar")).toHaveCount(0);
  expect(
    requests.filter((req) => req.startsWith("POST") && req.includes("approvals")),
  ).toHaveLength(0);
  await shipment.getByText("批准", { exact: true }).click();
  await expect
    .poll(() => requests.filter((req) => req === "POST /api/approvals/decide").length, {
      timeout: 10000,
    })
    .toBe(1);
  expect(requests.filter((req) => req.endsWith("/confirm"))).toHaveLength(0);
});
