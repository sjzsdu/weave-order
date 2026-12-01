import { expect, test } from "@playwright/test";
import { mockQuotes, q1, q2, sampleShipmentId, type Scenario } from "./fixture";
import { mkdir } from "node:fs/promises";
import path from "node:path";

async function capture(page: import("@playwright/test").Page, name: string, project: string) {
  const dir = path.resolve("e2e/.artifacts/wan-239/screenshots");
  await mkdir(dir, { recursive: true });
  await page.evaluate(() => document.fonts.ready);
  await page.screenshot({
    path: path.join(dir, `${name}-${project}.png`),
    fullPage: true,
    animations: "disabled",
  });
  const overflow = await page.evaluate(() => ({
    width: window.innerWidth,
    scroll: document.documentElement.scrollWidth,
    elements: [...document.querySelectorAll("main, main > *, main section, main header, main div")]
      .map((node) => ({
        tag: node.tagName,
        classes: node.className,
        width: node.getBoundingClientRect().width,
        right: node.getBoundingClientRect().right,
      }))
      .filter((node) => node.right > window.innerWidth + 1),
  }));
  expect(overflow.scroll, JSON.stringify(overflow)).toBeLessThanOrEqual(overflow.width);
}

test("actual navigation opens both independent quotes; confirm refreshes pending", async ({
  page,
}, info) => {
  const { log, state } = await mockQuotes(page);
  state.pageTwo = true;
  await page.goto("/xiaozhi");
  await page
    .locator("a:visible")
    .filter({ hasText: /^工作台$/ })
    .first()
    .click();
  await expect(page.locator(`[data-quote-id='${q1}']`)).toContainText("全棉府绸");
  await page.getByRole("button", { name: "加载更多待确认报价" }).click();
  await expect(page.locator(`[data-quote-id='${q2}']`)).toContainText("青禾服装");
  await capture(page, "today-default", info.project.name);
  await page.locator(`[data-quote-id='${q2}'] a`).click();
  await expect(page).toHaveURL(`/quotes/${q2}`);
  await expect(page.getByRole("heading", { level: 1 })).toContainText("BJ-MOCK-002");
  await expect(page.getByText("客户：青禾服装", { exact: true })).toBeVisible();
  await page.getByRole("link", { name: "回到工作台", exact: true }).last().click();
  await page.locator(`[data-quote-id='${q1}'] a`).click();
  await expect(page).toHaveURL(`/quotes/${q1}`);
  await page.getByRole("button", { name: "查看报价依据" }).click();
  await expect(page.getByText("报价依据（实时查）")).toBeVisible();
  await expect(page.getByText("样品成本底线", { exact: true }).first()).toBeVisible();
  await capture(page, "review-basis", info.project.name);
  await page.getByLabel("改第 1 行单价").fill("20");
  await expect(page.getByRole("button", { name: "确认价格", exact: true })).toBeDisabled();
  await page.getByRole("button", { name: "保存新价格" }).click();
  await expect(page.getByText("本次改价", { exact: true })).toBeVisible();
  await expect.poll(() => log.filter((r) => r.path.endsWith("/revise")).length).toBe(1);
  await page.getByRole("button", { name: "确认价格", exact: true }).click();
  await expect(page.getByText("已确认价格", { exact: true })).toBeVisible();
  expect(log.find((r) => r.path.endsWith("/confirm"))?.body?.baseVersion).toBe(2);
  expect(log.some((r) => r.path === "/api/approvals/decide")).toBe(false);
  expect(state.shares).toBe(0);
  await capture(page, "confirmed", info.project.name);
  await page.evaluate(() =>
    Object.defineProperty(navigator, "clipboard", {
      value: {
        writeText: (text: string) => {
          (window as unknown as { copied: string }).copied = text;
          return Promise.resolve();
        },
      },
      configurable: true,
    }),
  );
  await page.getByRole("button", { name: "复制报价文本", exact: true }).click();
  await expect(page.getByRole("status")).toContainText("已复制");
  expect(await page.evaluate(() => (window as unknown as { copied: string }).copied)).toContain(
    "BJ-MOCK-001",
  );
  expect(state.shares).toBe(0);
  await page.getByRole("button", { name: "分享报价链接" }).click();
  await expect(page.getByRole("dialog")).toBeVisible();
  expect(state.shares).toBe(0);
  const sharePanel = page.getByRole("dialog");
  await expect(sharePanel.getByText("还没有生成过链接", { exact: true })).toBeVisible();
  await expect(sharePanel).not.toContainText(/Required|invalid_type|unrecognized_keys/);
  await page.getByRole("button", { name: "生成新链接" }).click();
  await expect.poll(() => state.shares).toBe(1);
  await expect(
    sharePanel.getByText("链接已生成（明文只显示这一次）", { exact: true }),
  ).toBeVisible();
  await expect(sharePanel.getByText("访问数据 · 1 条链接", { exact: true })).toBeVisible();
  await expect(sharePanel.getByText("等待查看", { exact: true })).toBeVisible();
  await expect(sharePanel.getByText("还没有生成过链接", { exact: true })).toHaveCount(0);
  await expect(sharePanel.locator("p.text-vermilion-600")).toHaveCount(0);
  await expect(sharePanel).not.toContainText(/Required|invalid_type|unrecognized_keys/);
  expect(
    log.filter(
      (request) => request.method === "GET" && request.path === `/api/quotes/${q1}/shares`,
    ),
  ).toHaveLength(2);
  await capture(page, "share-explicit", info.project.name);
  await page.getByRole("button", { name: "关闭", exact: true }).last().click();
  await page.getByRole("link", { name: "回到工作台", exact: true }).last().click();
  await expect(page.locator(`[data-quote-id='${q1}']`)).toHaveCount(0);
  await expect(page.locator(`[data-quote-id='${q2}']`)).toBeVisible();
});

test("double click sends one in-flight request; lost result replays same key", async ({
  page,
}, info) => {
  const { log, state } = await mockQuotes(page);
  state.loseResponse = true;
  state.confirmDelay = 400;
  await page.goto(`/quotes/${q1}`);
  const confirm = page.getByRole("button", { name: "确认价格", exact: true });
  await expect(confirm).toBeEnabled();
  await confirm.evaluate((button: HTMLButtonElement) => {
    button.click();
    button.click();
  });
  await expect(page.getByRole("status")).toContainText("确认结果未知");
  expect(log.filter((r) => r.path.endsWith("/confirm"))).toHaveLength(1);
  await expect(page.getByLabel("改第 1 行单价")).toBeDisabled();
  await capture(page, "unknown-result", info.project.name);
  await page.getByRole("button", { name: "重试确认（同一次）" }).click();
  await expect(page.getByText("已确认价格", { exact: true })).toBeVisible();
  const calls = log.filter((r) => r.path.endsWith("/confirm"));
  expect(calls).toHaveLength(2);
  expect(calls[0]!.body).toEqual(calls[1]!.body);
  expect(state.shares).toBe(0);
});

for (const status of [403, 401, 409, 500]) {
  test(`server confirm ${status} preserves quote and provides recovery`, async ({ page }, info) => {
    const { state } = await mockQuotes(page);
    state.confirmStatus = status;
    await page.goto(`/quotes/${q1}`);
    await page.getByRole("button", { name: "确认价格", exact: true }).click();
    await expect(page.getByRole("status")).toContainText(
      status === 403
        ? "无权操作"
        : status === 401
          ? "会话已失效"
          : status === 409
            ? "刷新核对"
            : "确认结果未知",
    );
    await expect(page).toHaveURL(`/quotes/${q1}`);
    if (status === 401)
      await expect(page.getByRole("link", { name: "重新登录后返回本报价" })).toBeVisible();
    await capture(page, `confirm-error-${status}`, info.project.name);
  });
}

test("failed revision keeps the exact price and note; retry saves same input", async ({ page }) => {
  const { state, log } = await mockQuotes(page);
  state.reviseStatus = 503;
  await page.goto(`/quotes/${q1}`);
  await page.getByLabel("改第 1 行单价").fill("22.33");
  await page.getByPlaceholder("改价原因（可不填）").fill("客户核对后改价");
  await page.getByRole("button", { name: "保存新价格" }).click();
  await expect(page.getByRole("status")).toBeVisible();
  await expect(page.getByLabel("改第 1 行单价")).toHaveValue("22.33");
  await expect(page.getByPlaceholder("改价原因（可不填）")).toHaveValue("客户核对后改价");
  state.reviseStatus = 200;
  await page.getByRole("button", { name: "保存新价格" }).click();
  await expect(page.getByText("本次改价", { exact: true })).toBeVisible();
  const calls = log.filter((r) => r.path.endsWith("/revise"));
  expect(calls[0]!.body).toEqual(calls[1]!.body);
});

for (const scenario of [
  "normal",
  "empty",
  "loading",
  "error",
  "denied",
  "long",
  "session",
] as Scenario[]) {
  test(`today ${scenario} state`, async ({ page }, info) => {
    const { log } = await mockQuotes(page, scenario);
    await page.goto("/today");
    if (scenario === "normal" || scenario === "long")
      await expect(page.locator(`[data-quote-id='${q2}']`)).toBeVisible();
    if (scenario === "empty")
      await expect(page.getByText("今天没有待确认报价或寄样审批")).toBeVisible();
    if (scenario === "loading") await expect(page.getByText("正在读取待确认报价…")).toBeVisible();
    if (scenario === "error") await expect(page.getByText(/Mock 服务端拒绝/)).toBeVisible();
    if (scenario === "denied") await expect(page.getByText(/无权操作这份报价/)).toBeVisible();
    if (scenario === "session") await expect(page.getByText(/会话已失效/)).toBeVisible();
    await capture(page, `today-${scenario}`, info.project.name);
    expect(log.some((r) => r.path.endsWith("/confirm"))).toBe(false);
  });
}

for (const scenario of [
  "normal",
  "loading",
  "error",
  "denied",
  "long",
  "missing",
  "expired",
  "session",
  "confirmed",
] as Scenario[]) {
  test(`workbench ${scenario} state`, async ({ page }, info) => {
    const { log } = await mockQuotes(page, scenario);
    await page.goto(`/quotes/${q1}`);
    if (scenario === "normal" || scenario === "long") {
      await expect(page.getByRole("button", { name: "确认价格", exact: true })).toBeEnabled();
      await page.getByRole("button", { name: "查看报价依据" }).click();
      await expect(page.getByText("报价依据（实时查）")).toBeVisible();
      await expect(page.getByText("样品成本底线", { exact: true }).first()).toBeVisible();
    }
    if (scenario === "loading") await expect(page.getByText("正在读取报价…")).toBeVisible();
    if (scenario === "error") await expect(page.getByText(/Mock 服务端拒绝/)).toBeVisible();
    if (scenario === "denied") await expect(page.getByText(/无权操作这份报价/)).toBeVisible();
    if (scenario === "session") await expect(page.getByText(/会话已失效/)).toBeVisible();
    if (scenario === "missing" || scenario === "expired")
      await expect(page.getByRole("button", { name: "确认价格", exact: true })).toBeDisabled();
    if (scenario === "confirmed") {
      await expect(page.getByText("已确认价格", { exact: true })).toBeVisible();
      await expect(page.getByRole("button", { name: "确认价格", exact: true })).toHaveCount(0);
    }
    await capture(page, `workbench-${scenario}`, info.project.name);
    expect(log.some((r) => r.path.endsWith("/confirm"))).toBe(false);
  });
}

test("old quote deep link resolves in both IAs; invalid quote recovers", async ({
  page,
  context,
}, info) => {
  await mockQuotes(page);
  for (const ia of ["new", "legacy"]) {
    await context.addCookies([{ name: "weave_ia", value: ia, url: "http://127.0.0.1:3239" }]);
    await page.goto(`/approvals?id=${q2}&kind=quote`);
    await expect(page).toHaveURL(`/quotes/${q2}`);
    await expect(page.getByRole("heading", { level: 1 })).toContainText("BJ-MOCK-002");
    await expect(page.getByText("客户：青禾服装", { exact: true })).toBeVisible();
  }
  await page.goto("/approvals?kind=quote");
  await expect(page.getByText("缺少报价编号")).toBeVisible();
  await page.goto("/approvals?id=invalid&kind=quote");
  await expect(page.getByText(/报价不存在或不在可见范围/)).toBeVisible();
  await expect(page.getByRole("link", { name: "回到工作台", exact: true })).toBeVisible();
  await capture(page, "workbench-empty", info.project.name);
});

test("old composer uses same quoteId and cannot share a DRAFT", async ({ page }) => {
  const { log } = await mockQuotes(page);
  await page.goto("/panorama/quotes");
  await page
    .getByRole("button", { name: /查看|打开|编辑/ })
    .first()
    .click();
  const link = page.getByRole("link", { name: "核对并确认价格" });
  await expect(link).toHaveAttribute("href", `/quotes/${q1}`);
  await expect(page.getByRole("button", { name: "分享给客户", exact: true })).toBeDisabled();
  await link.click();
  await expect(page).toHaveURL(`/quotes/${q1}`);
  expect(log.some((r) => r.path === "/api/approvals/decide")).toBe(false);
});

test("sample shipment approve remains on original endpoint", async ({ page }) => {
  const { log, state } = await mockQuotes(page);
  state.sample = true;
  await page.goto("/today");
  await page.getByRole("button", { name: "批准", exact: true }).click();
  await expect.poll(() => log.filter((r) => r.path === "/api/approvals/decide").length).toBe(1);
  expect(log.find((r) => r.path === "/api/approvals/decide")!.body).toMatchObject({
    id: sampleShipmentId,
    kind: "sample_shipment",
    decision: "APPROVE",
  });
  await page.goto(`/approvals?id=${sampleShipmentId}&kind=sample_shipment`);
  await expect(page.getByText("审批已取消，事项里跟进")).toHaveCount(0);
  await expect(page.getByRole("button", { name: /批准/ }).last()).toBeVisible();
});

test("unknown confirmation survives reload with original key and version", async ({ page }) => {
  const { log, state } = await mockQuotes(page);
  state.confirmStatus = 503;
  await page.goto(`/quotes/${q1}`);
  await page.getByRole("button", { name: "确认价格", exact: true }).click();
  await expect(page.getByRole("status")).toContainText("确认结果未知");
  await page.reload();
  await expect(page.getByRole("button", { name: "重试确认（同一次）" })).toBeEnabled();
  await expect(page.getByLabel("改第 1 行单价")).toBeDisabled();
  state.confirmStatus = 200;
  await page.getByRole("button", { name: "重试确认（同一次）" }).click();
  await expect(page.getByText("已确认价格", { exact: true })).toBeVisible();
  const calls = log.filter((r) => r.path.endsWith("/confirm"));
  expect(calls).toHaveLength(2);
  expect(calls[0]!.body).toEqual(calls[1]!.body);
});

test("capability denial keeps readable draft and disables confirmation", async ({ page }, info) => {
  const { state, log } = await mockQuotes(page);
  state.canConfirm = false;
  await page.goto(`/quotes/${q1}`);
  await expect(page.getByRole("button", { name: "确认价格", exact: true })).toBeDisabled();
  await expect(page.getByText(/需要有效人类会话及 OWNER/)).toBeVisible();
  await capture(page, "capability-denied", info.project.name);
  expect(log.filter((r) => r.path.endsWith("/confirm"))).toHaveLength(0);
});

test("read and basis failures offer working retry; clipboard rejection is recoverable", async ({
  page,
}) => {
  const { state } = await mockQuotes(page);
  state.detailError = true;
  await page.goto(`/quotes/${q1}`);
  await expect(page.getByRole("button", { name: "重试读取报价" })).toBeVisible();
  state.detailError = false;
  await page.getByRole("button", { name: "重试读取报价" }).click();
  await expect(page.getByRole("button", { name: "确认价格", exact: true })).toBeEnabled();
  state.basisError = true;
  await page.getByRole("button", { name: "查看报价依据" }).click();
  await expect(page.getByRole("button", { name: "重试读取依据" })).toBeVisible();
  state.basisError = false;
  await page.getByRole("button", { name: "重试读取依据" }).click();
  await expect(page.getByText("样品成本底线", { exact: true }).first()).toBeVisible();
  await page.getByRole("button", { name: "确认价格", exact: true }).click();
  await expect(page.getByRole("button", { name: "复制报价文本", exact: true })).toBeEnabled();
  await page.evaluate(() =>
    Object.defineProperty(navigator, "clipboard", {
      value: { writeText: () => Promise.reject(new Error("denied")) },
      configurable: true,
    }),
  );
  await page.getByRole("button", { name: "复制报价文本", exact: true }).click();
  await expect(page.getByRole("status")).toContainText("手动全选复制");
  await expect(page.locator("pre").first()).toContainText("BJ-MOCK-001");
});

for (const remaining of [0, 1]) {
  test(`stale DRAFT list uses detail status for cards, count and empty state (${remaining} remaining)`, async ({
    page,
  }, info) => {
    const { details } = await mockQuotes(page);
    details.get(q1)!.status = "SENT";
    if (remaining === 0) details.get(q2)!.status = "SENT";
    // 复用独立复核的竞态：列表快照仍为 DRAFT，随后详情返回最新状态。
    await page.route("**/api/quotes?*", async (route) => {
      const items = [...details].map(([id, quote], index) => ({
        id,
        customerId: quote.draft.customerId,
        customerName: index ? "青禾服装" : "天宝纺织",
        status: "DRAFT",
        currency: quote.draft.currency,
        total: quote.draft.total,
        version: quote.version,
        itemCount: 1,
        expiresAt: quote.draft.expiresAt,
        createdAt: quote.draft.createdAt,
        updatedAt: quote.draft.createdAt,
        pendingApproval: true,
      }));
      await route.fulfill({ json: { items, nextCursor: null } });
    });
    await Promise.all([
      page.waitForResponse((response) => new URL(response.url()).pathname === `/api/quotes/${q1}`),
      page.waitForResponse((response) => new URL(response.url()).pathname === `/api/quotes/${q2}`),
      page.goto("/workbench"),
    ]);
    await expect(page.locator("[data-quote-id]")).toHaveCount(remaining);
    await expect(page.getByText(`已加载待办 ${remaining}`, { exact: true })).toBeVisible();
    await expect(page.getByRole("heading", { level: 1 })).not.toContainText("2 件等你决定");
    await expect(page.getByText("小织在等你决定 2 件，决定完它继续", { exact: true })).toHaveCount(
      0,
    );
    await expect(page.getByText("今天没有待确认报价或寄样审批", { exact: true })).toHaveCount(
      remaining === 0 ? 1 : 0,
    );
    if (remaining === 1) {
      await expect(page.locator(`[data-quote-id='${q2}']`)).toBeVisible();
      await expect(
        page.getByText("小织在等你决定 1 件，决定完它继续", { exact: true }),
      ).toBeVisible();
    }
    await capture(page, `stale-details-${remaining}`, info.project.name);
  });
}
