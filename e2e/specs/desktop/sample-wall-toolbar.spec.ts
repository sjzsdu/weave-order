import { expect, test } from "../../support/test";
import { GALLERY_CARDS, openGallery, screenshot } from "../../support/ui";
import { readSeed } from "../../support/seed";

/**
 * 图墙工具栏「样品详情」：选中与抽屉已开是两个状态（WAN-388）。
 *
 * 断言的是「界面上真实发生了什么」：
 * - 关掉抽屉后选中不能被一起清掉，工具栏仍要写明是哪一件；
 * - 工具栏再点一下要能把抽屉打开（不是原地不动）；
 * - 抽屉已经开着时再点要有可观测的效果（内容回到顶部 + 焦点进抽屉）；
 * - 没有选中时不能偷偷打开第一件（WAN-383 的验收不回归）。
 */
test.describe("图墙工具栏「样品详情」", () => {
  test("选中与抽屉分开：关抽屉不丢选中，工具栏仍能打开它", async ({ page }, testInfo) => {
    const seed = await readSeed();
    const sample = seed.fabricSamples[0];
    if (!sample) throw new Error("缺少种子样品");

    await openGallery(page, sample.code, 1);
    const card = page.locator(GALLERY_CARDS).filter({ hasText: sample.code }).first();
    await card.locator("button").first().click();

    const drawer = page.locator('aside[aria-label="样品详情"]');
    await expect(drawer).toBeVisible();

    // 抽屉开着时工具栏要写明是哪一件，并且是「按下」状态。
    const toolbar = page.getByRole("button", { name: /样品详情/ });
    await expect(toolbar).toHaveText(`样品详情 · ${sample.code}`);
    await expect(toolbar).toHaveAttribute("aria-pressed", "true");

    // 关抽屉：只关抽屉，选中留在图墙上。
    await drawer.getByRole("button", { name: "关闭" }).click();
    await expect(drawer).toHaveCount(0);
    await expect(toolbar).toHaveText(`样品详情 · ${sample.code}`);
    await expect(toolbar).toHaveAttribute("aria-pressed", "false");
    await screenshot(page, testInfo, "sample-wall-selected-after-close");

    // 选中还在，所以工具栏这一下能把抽屉重新打开。
    await toolbar.click();
    await expect(page.locator('aside[aria-label="样品详情"]')).toBeVisible();
    await expect(toolbar).toHaveAttribute("aria-pressed", "true");
  });

  test("抽屉开着时再点工具栏：抽屉不关，内容回到顶部、焦点进抽屉", async ({ page }, testInfo) => {
    const seed = await readSeed();
    const sample = seed.fabricSamples[0];
    if (!sample) throw new Error("缺少种子样品");

    await openGallery(page, sample.code, 1);
    const card = page.locator(GALLERY_CARDS).filter({ hasText: sample.code }).first();
    await card.locator("button").first().click();

    const drawer = page.locator('aside[aria-label="样品详情"]');
    await expect(drawer).toBeVisible();
    const body = drawer.getByTestId("sample-drawer-body");

    // 先把抽屉内容滚下去：聚焦之后要回到顶部。
    await body.evaluate((element) => {
      element.scrollTop = 240;
    });
    expect(await body.evaluate((element) => element.scrollTop)).toBeGreaterThan(0);

    const toolbar = page.getByRole("button", { name: /样品详情/ });
    // 抽屉开着时会盖住页头动作区（s-008 的既有版式），鼠标点不到这个按钮，
    // 但键盘走得到：聚焦按钮后回车，这一下必须产生可观测的效果。
    await toolbar.focus();
    await page.keyboard.press("Enter");

    // 抽屉没被关掉，内容回到顶部，焦点落进抽屉标题（WAN-388）。
    await expect(drawer).toBeVisible();
    await expect.poll(async () => body.evaluate((element) => element.scrollTop)).toBe(0);
    await expect(drawer.getByTestId("sample-drawer-title")).toBeFocused();
    await screenshot(page, testInfo, "sample-wall-toolbar-focus");
  });

  test("没选中时点工具栏：提示先选，不偷偷打开第一件（WAN-383 不回归）", async ({ page }, testInfo) => {
    await openGallery(page);
    const toolbar = page.getByRole("button", { name: "样品详情" });
    await expect(toolbar).toHaveText("样品详情");

    await toolbar.click();
    await expect(page.locator('aside[aria-label="样品详情"]')).toHaveCount(0);
    await expect(page.getByText("还没选样品")).toBeVisible();
    await screenshot(page, testInfo, "sample-wall-need-selection");
  });
});
