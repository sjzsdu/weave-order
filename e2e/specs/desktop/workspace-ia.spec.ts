import { expect, test } from "../../support/test";
import { API_URL, AUTH, WEB_URL } from "../../support/env";
import { readSeed } from "../../support/seed";
import { noHorizontalScroll } from "../../support/ui";
import type { Page } from "@playwright/test";

/**
 * 造一条「还没结束」的事项，返回它的 id。
 *
 * 为什么不能直接点「最近事项的第一条」：那一条可能是别的用例跑完的已完成事项，
 * 终态（COMPLETED / CLOSED）不允许迁移到 CLOSED，详情页就不会渲染「更多操作」，
 * 按第一条点会随跑批顺序时红时绿。断言必须落在一件自己造的、非终态的事项上。
 */
async function createOpenItem(page: Page): Promise<string> {
  const seed = await readSeed();
  const headers = { Authorization: `Bearer ${seed.ownerCredential}` };

  const customersResponse = await page.request.get(
    `${API_URL}/api/customers?query=${encodeURIComponent(seed.persona.customerCode)}&limit=50`,
    { headers },
  );
  expect(customersResponse.ok(), `查客户失败：HTTP ${customersResponse.status()}`).toBe(true);
  const customersBody = (await customersResponse.json()) as {
    customers: { id: string; code: string }[];
  };
  const customer = customersBody.customers.find((row) => row.code === seed.persona.customerCode);
  if (!customer) throw new Error(`seed 里没有客户 ${seed.persona.customerCode}`);
  const sample = seed.fabricSamples[0];
  if (!sample) throw new Error("seed 里没有可用的样品");

  const createResponse = await page.request.post(`${API_URL}/api/items`, {
    headers,
    data: {
      customerId: customer.id,
      sampleId: sample.id,
      // 数量带上轮次：同客户+样品+数量会「续接」已有事项，用新数量保证是新建的一条。
      quantity: { value: 1000 + (Date.now() % 1_000_000), unit: "meter" },
    },
  });
  expect(createResponse.ok(), `建事项失败：HTTP ${createResponse.status()}`).toBe(true);
  const created = (await createResponse.json()) as {
    outcome: string;
    item: { id: string; status: string } | null;
    message: string;
  };
  if (!created.item) {
    throw new Error(`建事项没有落库：${created.outcome} / ${created.message}`);
  }
  expect(created.item.status, "新建的事项必须是未结束状态，否则不会渲染「更多操作」").not.toBe(
    "COMPLETED",
  );
  expect(created.item.status).not.toBe("CLOSED");
  return created.item.id;
}

/**
 * WAN-196 信息架构重组验收：
 * 新首页是事项，资源承载客户/样品/模板，设置承载审计；旧路由 307 映射不 404；
 * 灰度关闭（worktree cookie `weave_ia=legacy`）后旧界面完整回来。
 */
test.describe("工作台信息架构（新 IA）", () => {
  test("登录后第一屏是工作台，/today 307 映射不 404", async ({ page }) => {
    await page.goto("/today");
    await expect(page).toHaveURL(/\/workbench$/);
    await expect(page.getByRole("heading", { name: /小织|今天|件等你决定/ }).first()).toBeVisible();
    await expect(
      page.getByRole("navigation", { name: "桌面窗口" }).getByRole("link", { name: "工作台" }),
    ).toHaveAttribute("aria-current", "page");
  });

  test("两个过滤都打同一条 /api/items，待我处理带 filter=mine", async ({ page }) => {
    await page.goto("/items?filter=recent");
    await expect(page.getByRole("heading", { name: "最近在办的事" })).toBeVisible();

    const mineRequest = page.waitForResponse(
      (response) =>
        response.url().includes("/api/items?filter=mine") ||
        (response.url().includes("/api/items?") && response.url().includes("filter=mine")),
    );
    await page.getByRole("link", { name: "待我处理" }).click();
    await expect(page).toHaveURL(/\/items\?filter=mine$/);
    const response = await mineRequest;
    expect(response.ok()).toBe(true);
  });

  test("一级导航是工作台/事项/资源/设置，审批不再出现", async ({ page }) => {
    await page.goto("/items?filter=recent");
    const nav = page.getByRole("navigation", { name: "桌面窗口" });
    await expect(nav.getByRole("link", { name: "工作台" })).toBeVisible();
    await expect(nav.getByRole("link", { name: "事项" })).toBeVisible();
    await expect(nav.getByRole("link", { name: "资源" })).toBeVisible();
    await expect(nav.getByRole("link", { name: "设置" })).toBeVisible();
    await expect(nav.getByRole("link", { name: "审批" })).toHaveCount(0);
  });

  test("工作台有独立入口，不再只能从新建事项的深链进入", async ({ page }) => {
    await page.goto("/items?filter=recent");
    // 等事项列表真的挂载再点顶栏链接。
    //
    // 顶栏是服务端渲染的：goto 一回来「工作台」就可见、可点，但那时 React 还没
    // hydrate。Next 的全局点击代理会 preventDefault 掉这次点击并发起路由跳转，
    // 可跳转提交不了 —— URL 不变，链接像坏了一样（e2e-nightly 上偶发，2026-11-22 实测）。
    // 事项列表是挂载后才渲染的，看到标题就说明 hydrate 完了，链接的 onClick 已就位。
    await expect(page.getByRole("heading", { name: "最近在办的事" })).toBeVisible();
    const workbenchLink = page
      .getByRole("navigation", { name: "桌面窗口" })
      .getByRole("link", { name: "工作台" });
    // 即使看到标题，hydrate 也可能还没覆盖顶栏链接：这时点击被路由代理吃掉，URL 不动。
    // 与其和时限赌一次，不如在同一个断言里「点一次 → 看 URL」，没跳就再点（最多 20 秒）。
    await expect(async () => {
      await workbenchLink.click();
      await expect(page).toHaveURL(/\/workbench$/, { timeout: 3_000 });
    }).toPass({ timeout: 20_000 });
    await expect(page.getByText("工作台", { exact: true }).first()).toBeVisible();
    await expect(page.getByRole("heading", { name: /小织|今天|件等你决定/ }).first()).toBeVisible();
  });

  test("新建事项打开空白输入框，不把指导语当成用户内容", async ({ page }) => {
    await page.goto("/items?filter=recent");
    await page.getByRole("link", { name: "新建事项" }).click();
    // 统一输入页就是 /inbound：以前这里回退到 /today，只是因为统一输入页还没上线，
    // 现在「新建事项」直接去它，空状态只打开输入位置（compose=1）。
    await expect(page).toHaveURL(/\/inbound\?compose=1$/);
    const composer = page.locator("textarea");
    await expect(composer).toBeVisible();
    // 指导语只当提示，不进输入框；光标已经在框里，可以直接打字。
    await expect(composer).toHaveValue("");
    await expect(composer).toBeFocused();
  });

  test("事项详情面包屑不再把「资源」当父级", async ({ page }) => {
    await page.goto("/items?filter=recent");
    const firstItem = page.getByRole("listitem").getByRole("link").first();
    await expect(firstItem).toBeVisible();
    await firstItem.click();
    const crumbs = page.getByRole("navigation", { name: "面包屑" });
    await expect(crumbs.getByRole("link", { name: "事项" })).toBeVisible();
    await expect(crumbs.getByRole("link", { name: "资源" })).toHaveCount(0);
    await expect(crumbs.locator('[aria-current="page"]')).toHaveText("事项详情");
  });

  test("关闭事项必须二次确认，不直接执行", async ({ page }) => {
    const itemId = await createOpenItem(page);
    await page.goto(`/items/${itemId}`);
    await page.getByRole("button", { name: "更多操作" }).click();
    await page.getByRole("button", { name: "关闭事项（不可撤销）" }).click();
    await expect(page.getByText("关闭后不能再改状态，确定关闭？")).toBeVisible();
    // 只走到确认层，不执行不可逆动作。
    await page.getByRole("button", { name: "先不关" }).click();
    await expect(page.getByText("关闭后不能再改状态，确定关闭？")).toHaveCount(0);
  });

  test("/panorama 307 到资源概览，统计图表取代资源明细与审计", async ({ page }) => {
    await page.goto("/panorama");
    await expect(page).toHaveURL(/\/resources$/);
    await expect(page.getByRole("heading", { name: "资源概览" })).toBeVisible();
    for (const label of ["客户档案", "样品库", "报价模板"]) {
      await expect(page.getByRole("link", { name: new RegExp(`^${label}`) }).first()).toBeVisible();
    }
    await expect(page.getByRole("heading", { name: "样品品类分布" })).toBeVisible();
    await expect(page.getByRole("heading", { name: "客户等级分布" })).toBeVisible();
    await expect(page.getByRole("heading", { name: "样品资料完整度" })).toBeVisible();
    await expect(page.getByRole("img", { name: "可用样品品类分布" })).toBeVisible();
    for (const label of ["客户", "样品", "单据", "最近审计（只追加）"]) {
      await expect(page.getByRole("heading", { name: label, exact: true })).toHaveCount(0);
    }
    // 旧业务深链不迁移。
    await page.goto("/panorama/customers");
    await expect(page).toHaveURL(/\/panorama\/customers/);
  });

  test("资源概览只请求聚合接口，四档宽度无横向滚动且支持键盘进入建客户", async ({ page }) => {
    const panoramaRequests: string[] = [];
    page.on("request", (request) => {
      if (new URL(request.url()).pathname === "/api/panorama") panoramaRequests.push(request.url());
    });

    for (const width of [375, 768, 820, 1280]) {
      await page.setViewportSize({ width, height: 900 });
      const overviewResponse = page.waitForResponse(
        (response) =>
          new URL(response.url()).pathname === "/api/resources/overview" && response.ok(),
      );
      await page.goto("/resources");
      await overviewResponse;
      await expect(page.getByRole("heading", { name: "资源概览" })).toBeVisible();
      await noHorizontalScroll(page);
    }
    expect(panoramaRequests).toEqual([]);

    const createCustomer = page.getByRole("link", { name: "建客户", exact: true });
    await createCustomer.focus();
    await expect(createCustomer).toBeFocused();
    await page.keyboard.press("Enter");
    await expect(page).toHaveURL(/\/panorama\/customers\?new=1$/);
    await expect(page.getByRole("dialog", { name: "新建客户" })).toBeVisible();
  });

  test("建客户和建样品后，资源概览重新拉取并更新计数", async ({ page }) => {
    const isOverview = (response: import("@playwright/test").Response) =>
      new URL(response.url()).pathname === "/api/resources/overview" && response.ok();
    const firstResponse = page.waitForResponse(isOverview);
    await page.goto("/resources");
    const before = (await (await firstResponse).json()) as {
      customers: { total: number };
      samples: { available: number };
    };

    await page.getByRole("link", { name: "建客户", exact: true }).click();
    const customerDialog = page.getByRole("dialog", { name: "新建客户" });
    await customerDialog.locator("#customer-name").fill(`E2E 概览客户 ${Date.now()}`);
    await customerDialog.locator("#customer-contact-name").fill("验收联系人");
    const createCustomer = page.waitForResponse(
      (response) =>
        new URL(response.url()).pathname === "/api/customers" &&
        response.request().method() === "POST",
    );
    await customerDialog.getByRole("button", { name: "建客户", exact: true }).click();
    expect((await createCustomer).ok()).toBe(true);
    await expect(customerDialog).toHaveCount(0);

    const customerRefresh = page.waitForResponse(isOverview);
    await page.getByRole("link", { name: "资源首页", exact: true }).click();
    const afterCustomer = (await (await customerRefresh).json()) as {
      customers: { total: number };
    };
    expect(afterCustomer.customers.total).toBe(before.customers.total + 1);

    await page.getByRole("link", { name: "建样品", exact: true }).click();
    await page.locator("#sample-code").fill(`E2E-OVERVIEW-${Date.now()}`);
    await page.locator("#sample-name").fill("E2E 概览样品");
    await page.getByPlaceholder("如 针织 / 梭织").fill("E2E 梭织");
    await page.locator("#sample-weight").fill("220");
    await page.locator("#sample-width").fill("150");
    const createSample = page.waitForResponse(
      (response) =>
        new URL(response.url()).pathname === "/api/samples" &&
        response.request().method() === "POST",
    );
    await page.getByRole("button", { name: "保存", exact: true }).click();
    expect((await createSample).ok()).toBe(true);
    await expect(page.locator("#sample-code")).toHaveCount(0);

    const sampleRefresh = page.waitForResponse(isOverview);
    await page.getByRole("link", { name: "资源首页", exact: true }).click();
    const afterSample = (await (await sampleRefresh).json()) as {
      samples: { available: number; categories: { code: string | null; count: number }[] };
    };
    expect(afterSample.samples.available).toBe(before.samples.available + 1);
    expect(afterSample.samples.categories.some((row) => row.code === "E2E 梭织")).toBe(true);
  });

  test("资源概览的加载、失败和空数据状态都有可读反馈", async ({ page }) => {
    let releaseOverview!: () => void;
    const overviewGate = new Promise<void>((resolve) => {
      releaseOverview = resolve;
    });
    await page.route("**/api/resources/overview", async (route) => {
      await overviewGate;
      await route.continue();
    });
    await page.goto("/resources", { waitUntil: "domcontentloaded" });
    await expect(page.getByText("正在汇总资源概览…")).toBeVisible();
    releaseOverview();
    await expect(page.getByRole("heading", { name: "资源概览" })).toBeVisible();
    await page.unroute("**/api/resources/overview");

    await page.route("**/api/resources/overview", (route) =>
      route.fulfill({ status: 500, contentType: "application/json", body: "{}" }),
    );
    await page.goto("/resources");
    await expect(page.getByText("资源概览暂时不可用")).toBeVisible();
    await page.unroute("**/api/resources/overview");

    await page.route("**/api/resources/overview", (route) =>
      route.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify({
          generatedAt: new Date().toISOString(),
          customers: { total: 0, tiers: [] },
          samples: {
            available: 0,
            draft: 0,
            archived: 0,
            categories: [],
            completeness: ["composition", "weight", "width", "primaryImage"].map((key) => ({
              key,
              completeCount: 0,
              missingCount: 0,
            })),
          },
        }),
      }),
    );
    await page.goto("/resources");
    await expect(page.getByText("还没有可用样品", { exact: true })).toBeVisible();
    await expect(page.getByText("还没有客户档案", { exact: true })).toBeVisible();
    await expect(page.getByText("暂无完整度数据", { exact: true })).toBeVisible();
    await expect(page.getByText(/NaN/)).toHaveCount(0);
  });

  test("直接访问 /approvals 不展示审批队列", async ({ page }) => {
    await page.goto("/approvals");
    await expect(page.getByText("待你决定的单都在工作台")).toBeVisible();
    await expect(page.getByText("审批已取消，事项里跟进")).toHaveCount(0);
    await expect(page.getByText("待批草稿")).toHaveCount(0);
  });

  test("待批深链能当场决策，不再落到「审批已取消」的死路", async ({ page }) => {
    /*
     * WAN-380：工作台「等你决定」的「看详情」会带 ?id=&kind= 跳到 /approvals。
     * 旧实现无论带不带参数都渲染「审批已取消」，等于把用户从决策路径上踢下去。
     */
    const seed = await readSeed();
    const headers = { Authorization: `Bearer ${seed.ownerCredential}` };
    const itemId = await createOpenItem(page);

    const createResponse = await page.request.post(`${API_URL}/api/items/${itemId}/quotes`, {
      headers,
      data: { validityDays: 30 },
    });
    expect(createResponse.ok(), `建报价草稿失败：HTTP ${createResponse.status()}`).toBe(true);
    const created = (await createResponse.json()) as {
      draft?: { id?: string };
      status?: string;
    };
    expect(created.draft?.id, "报价草稿没有返回 id").toBeTruthy();
    expect(created.status).toBe("DRAFT");

    await page.goto(`/approvals?id=${created.draft?.id}&kind=quote`);
    await expect(page.getByText("审批已取消，事项里跟进")).toHaveCount(0);
    await expect(page.getByRole("heading", { name: "确认这份报价" })).toBeVisible();
    await expect(page.getByRole("button", { name: "批准" })).toBeVisible();
  });

  test("SALES 深链能驳回与改价，只藏需要定稿权的批准", async ({ page }) => {
    /*
     * WAN-380 复核阻塞项：批准要 `quote.confirm`（OWNER / MANAGER），
     * 但驳回要 `quote.approve`、改价要 `quote.write`，SALES 两样都有。
     * 旧实现用一个 canDecide 把三个动作一起关掉，销售点进去只剩死路。
     */
    const seed = await readSeed();
    const headers = { Authorization: `Bearer ${seed.ownerCredential}` };
    const itemId = await createOpenItem(page);

    const createResponse = await page.request.post(`${API_URL}/api/items/${itemId}/quotes`, {
      headers,
      data: { validityDays: 30 },
    });
    expect(createResponse.ok(), `建报价草稿失败：HTTP ${createResponse.status()}`).toBe(true);
    const created = (await createResponse.json()) as { draft?: { id?: string } };
    expect(created.draft?.id, "报价草稿没有返回 id").toBeTruthy();

    // 同一份单据换 SALES 会话：前端按能力显隐，内核仍会在提交时按金额档位再判一次。
    const salesContext = await page
      .context()
      .browser()!
      .newContext({
        viewport: page.viewportSize(),
        baseURL: WEB_URL,
        storageState: {
          cookies: [
            {
              name: "weave_token",
              value: AUTH.sales,
              domain: "localhost",
              path: "/",
              expires: -1,
              httpOnly: true,
              secure: false,
              sameSite: "Lax" as const,
            },
            ...(seed.salesSid
              ? [
                  {
                    name: "weave_sid",
                    value: seed.salesSid,
                    domain: "localhost",
                    path: "/",
                    expires: -1,
                    httpOnly: true,
                    secure: false,
                    sameSite: "Lax" as const,
                  },
                ]
              : []),
          ],
          origins: [],
        },
      });
    const salesPage = await salesContext.newPage();
    await salesPage.goto(`/approvals?id=${created.draft?.id}&kind=quote`);
    await expect(salesPage.getByRole("heading", { name: "处理这份报价" })).toBeVisible();
    await expect(salesPage.getByRole("button", { name: "驳回" })).toBeVisible();
    await expect(salesPage.getByRole("button", { name: "改价" })).toBeVisible();
    await expect(salesPage.getByRole("button", { name: "批准" })).toHaveCount(0);
    await salesContext.close();
  });

  test("768–1023 宽：顶栏一行放得下，退出收进「更多」，1024 起回到顶栏", async ({ page }) => {
    /*
     * WAN-218：五项导航后顶栏单行天然宽度 782px，恰好 768 时溢出 12px，
     * 「打印」被挤成两行、「更多」压成 30px。这条守住两点：
     * 1) 任何一档都不能横向滚动；2) 桌面动作不能被挤到折行（高度仍是 min-h-9）。
     */
    const logout = page.locator('a[href="/auth/logout"]').first();
    const moreButton = page.getByRole("button", { name: "更多入口" });
    const printButton = page.getByRole("button", { name: /打印/ });

    for (const width of [768, 820, 1023]) {
      await page.setViewportSize({ width, height: 900 });
      await page.goto("/workbench");
      await expect(page.getByRole("navigation", { name: "桌面窗口" })).toBeVisible();
      await noHorizontalScroll(page);

      await expect(printButton, `${width} 宽打印入口`).toBeVisible();
      const printBox = await printButton.boundingBox();
      expect(printBox?.height ?? 0, `${width} 宽打印入口被挤成折行`).toBeLessThan(44);
      const moreBox = await moreButton.boundingBox();
      expect(moreBox?.width ?? 0, `${width} 宽「更多」被挤变形`).toBeGreaterThanOrEqual(40);

      // 退出是这一段唯一被收起来的顶栏动作：必须在「更多」里还能点到。
      await expect(logout, `${width} 宽退出应已收起`).toBeHidden();
      await moreButton.click();
      const menu = page.getByRole("menu", { name: "更多入口" });
      await expect(menu.getByRole("menuitem", { name: "退出登录" })).toBeVisible();
      // 打印与设置在顶栏常驻，不再在菜单里重复一遍。
      await expect(menu.getByRole("menuitem", { name: "打印", exact: true })).toHaveCount(0);
      await expect(menu.getByRole("menuitem", { name: "组织与设置" })).toHaveCount(0);
      await page.keyboard.press("Escape");
      await expect(menu).toHaveCount(0);
    }

    await page.setViewportSize({ width: 1024, height: 900 });
    await page.goto("/workbench");
    await expect(moreButton).toBeHidden();
    await expect(logout).toBeVisible();
    await noHorizontalScroll(page);
  });

  test("375 宽：底部导航五项、触控目标 ≥44px、无横向滚动", async ({ page }) => {
    await page.setViewportSize({ width: 375, height: 812 });
    await page.goto("/items?filter=recent");
    const bottomNav = page.getByRole("navigation", { name: "移动端主导航" });
    await expect(bottomNav).toBeVisible();
    const links = bottomNav.getByRole("link");
    await expect(links).toHaveCount(5);
    const boxes = await links.evaluateAll((elements) =>
      elements.map((element) => {
        const rect = element.getBoundingClientRect();
        return { label: element.textContent?.trim(), height: rect.height, width: rect.width };
      }),
    );
    expect(boxes.map((box) => box.label)).toEqual(["工作台", "小织", "事项", "资源", "设置"]);
    for (const box of boxes) {
      expect(box.height, `${box.label} 触控高度`).toBeGreaterThanOrEqual(44);
      expect(box.width, `${box.label} 触控宽度`).toBeGreaterThanOrEqual(44);
    }
    await noHorizontalScroll(page);
  });
});

test.describe("工作台信息架构（灰度回旧）", () => {
  test("worktree cookie weave_ia=legacy：/today 仍渲染旧工作台，导航回到四项", async ({
    context,
    page,
  }) => {
    await context.addCookies([
      {
        name: "weave_ia",
        value: "legacy",
        domain: "localhost",
        path: "/",
        expires: -1,
        httpOnly: false,
        secure: false,
        sameSite: "Lax",
      },
    ]);
    await page.goto("/today");
    // 没有被 307 到 /items。
    await expect(page).toHaveURL(/\/today$/);
    const nav = page.getByRole("navigation", { name: "桌面窗口" });
    await expect(nav.getByRole("link", { name: "工作台" })).toBeVisible();
    await expect(nav.getByRole("link", { name: "业务" })).toBeVisible();

    await page.goto("/panorama");
    await expect(page).toHaveURL(/\/panorama$/);
    await expect(page.getByRole("heading", { name: "全局一眼看完" })).toBeVisible();
    for (const label of ["客户", "样品", "单据", "最近审计（只追加）"]) {
      await expect(page.getByRole("heading", { name: label, exact: true })).toBeVisible();
    }
  });
});
