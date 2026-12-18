import { expect, test } from "../../support/test";

/**
 * WAN-451：设置页窄屏断点（F-26 / F-29）。
 *
 * `settings.module.css` 曾整张没有 @media：1280 成员表「加入时间 / 操作」被遮
 * 且无横滚、1024 成员卡压到 185px 且权限矩阵「财务 / 只读」列被裁、768 整页
 * 横向溢出。spec §4 的窄屏规则：左栏收成顶部横滚分栏条、双列卡改单列、
 * 表格容器横向滚动——任何一列都不允许被裁掉，页面不允许横向溢出。
 */

test.describe("768 无横向溢出", () => {
  test.use({ viewport: { width: 768, height: 900 } });

  test("页面 scrollWidth <= 768", async ({ page }) => {
    await page.goto("/settings?section=members");
    await expect(page.getByRole("heading", { name: "成员", exact: true })).toBeVisible();

    const overflow = await page.evaluate(() => ({
      scrollWidth: document.documentElement.scrollWidth,
      bodyScrollWidth: document.body.scrollWidth,
    }));
    expect(overflow.scrollWidth).toBeLessThanOrEqual(768);
    expect(overflow.bodyScrollWidth).toBeLessThanOrEqual(768);
  });
});

test.describe("1280 窄屏布局", () => {
  test.use({ viewport: { width: 1280, height: 900 } });

  test("左栏收成顶部横滚分栏条", async ({ page }) => {
    await page.goto("/settings?section=organization");
    await expect(page.getByRole("heading", { name: "组织资料", level: 1 })).toBeVisible();

    const nav = page.getByRole("navigation", { name: "设置分栏" });
    const navStyle = await nav.evaluate((el) => {
      const style = getComputedStyle(el);
      return { flexDirection: style.flexDirection, overflowX: style.overflowX };
    });
    expect(navStyle.flexDirection).toBe("row");
    expect(navStyle.overflowX).toBe("auto");

    // 分栏条上的最后一项也要可达（横滚不裁项）。
    const lastItem = nav.locator("a").last();
    await lastItem.scrollIntoViewIfNeeded();
    await expect(lastItem).toBeVisible();
  });

  test("成员表全部列可达（横滚，不遮列）", async ({ page }) => {
    await page.goto("/settings?section=members");
    await expect(page.getByRole("heading", { name: "成员", exact: true })).toBeVisible();

    const table = page.locator("table");
    const headerTexts = await table.locator("thead th").allTextContents();
    expect(headerTexts).toContain("加入时间");
    expect(headerTexts).toContain("操作");

    // 表格容器横向滚动：容器 overflow-x 必须是 auto（hidden 会直接裁掉列）。
    const wrapperOverflow = await table.evaluate((el) => {
      const wrapper = el.parentElement!;
      return getComputedStyle(wrapper).overflowX;
    });
    expect(wrapperOverflow).toBe("auto");

    // 「不遮列」：表格内容宽度不被容器裁掉——容器 scrollWidth 覆盖表格实际宽度，
    // 且最后一列（操作）能滚动到可视区。
    const widths = await table.evaluate((el) => {
      const wrapper = el.parentElement!;
      return {
        tableScrollWidth: el.scrollWidth,
        wrapperScrollWidth: wrapper.scrollWidth,
        wrapperClientWidth: wrapper.clientWidth,
      };
    });
    expect(widths.tableScrollWidth).toBeLessThanOrEqual(widths.wrapperScrollWidth);
    expect(widths.wrapperScrollWidth).toBeGreaterThanOrEqual(widths.wrapperClientWidth);

    const lastHeader = table.locator("thead th").last();
    await lastHeader.scrollIntoViewIfNeeded();
    await expect(lastHeader).toBeVisible();
  });

  test("成员与权限双列卡改单列", async ({ page }) => {
    await page.goto("/settings?section=members");
    await expect(page.getByRole("heading", { name: "角色说明" })).toBeVisible();

    const columnCount = await page
      .locator("div.wx-content")
      .filter({ hasText: "角色说明" })
      .first()
      .evaluate((el) => getComputedStyle(el).gridTemplateColumns.split(" ").length);
    expect(columnCount).toBe(1);
  });
});

test.describe("1024 权限矩阵", () => {
  test.use({ viewport: { width: 1024, height: 900 } });

  test("矩阵 7 个角色列完整可达", async ({ page }) => {
    await page.goto("/settings?section=permissions");
    await expect(page.getByRole("heading", { name: "权限一览", level: 2 })).toBeVisible();

    const matrix = page.locator("section").filter({ hasText: "权限一览" }).first();
    const table = matrix.locator("table");
    // 7 个角色列 + 1 个能力名列。
    await expect(table.locator("thead th")).toHaveCount(8);

    const headerTexts = await table.locator("thead th").allTextContents();
    expect(headerTexts).toContain("财务");
    expect(headerTexts).toContain("只读");

    const wrapperOverflow = await table.evaluate((el) => {
      const wrapper = el.parentElement!;
      return getComputedStyle(wrapper).overflowX;
    });
    expect(wrapperOverflow).toBe("auto");

    // 「财务」「只读」列不允许被裁掉：能滚动到可视区。
    for (const name of ["财务", "只读"]) {
      const header = table.locator("thead th").filter({ hasText: name }).first();
      await header.scrollIntoViewIfNeeded();
      await expect(header).toBeVisible();
    }
  });
});
