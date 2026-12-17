// @vitest-environment node
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { visibleNav } from "@weave-order/schema";
import {
  MOBILE_NAV,
  SHORTCUTS,
  SIDEBAR_GROUPS,
  SIDEBAR_RESOURCES,
  SIDEBAR_TRADE,
  SIDEBAR_TOP,
  breadcrumbFor,
} from "./desktop-nav";

const labels = (items: readonly { label: string }[]) => items.map((item) => item.label);

/**
 * WAN-421：侧栏 IA 重组。顶层去掉「事项」，资源只留基础资料，
 * 报价/订单下沉到新的「交易」组，顺序固定为 顶层 → 资源 → 交易 → 设置。
 */
describe("侧栏分组 IA", () => {
  it("顶层只有工作台与小织，不再有事项", () => {
    expect(labels(SIDEBAR_TOP)).toEqual(["工作台", "小织"]);
  });

  it("资源组恰为商机/客户/样品/模板", () => {
    expect(labels(SIDEBAR_RESOURCES)).toEqual(["商机", "客户", "样品", "模板"]);
  });

  it("交易组恰为报价/订单，且权限键原样保留", () => {
    expect(labels(SIDEBAR_TRADE)).toEqual(["报价", "订单"]);
    expect(SIDEBAR_TRADE[0]!.requiredCapability).toBe("quote.workbench.view");
    expect(SIDEBAR_TRADE[1]!.requiredCapability).toBe("panorama.orders.view");
  });

  it("组顺序为顶层 → 资源 → 交易 → 设置", () => {
    expect(SIDEBAR_GROUPS.map((group) => group.label)).toEqual(["", "资源", "交易", "设置"]);
  });

  it("无 panorama.orders.view 的成员看不到订单，商机对所有成员可见", () => {
    const visible = visibleNav([...SIDEBAR_RESOURCES, ...SIDEBAR_TRADE], []);
    expect(labels(visible)).toContain("商机");
    expect(labels(visible)).not.toContain("订单");

    const withOrders = visibleNav(
      [...SIDEBAR_RESOURCES, ...SIDEBAR_TRADE],
      ["panorama.orders.view"],
    );
    expect(labels(withOrders)).toContain("订单");
  });
});

describe("快捷键与移动端底栏", () => {
  it("⌘1 工作台、⌘2 小织，且无重复目标", () => {
    expect(SHORTCUTS["1"]).toBe("/workbench");
    expect(SHORTCUTS["2"]).toBe("/xiaozhi");
    expect(new Set(Object.values(SHORTCUTS)).size).toBe(Object.values(SHORTCUTS).length);
  });

  it("移动端底栏为 4 项且无事项", () => {
    expect(labels(MOBILE_NAV)).toEqual(["工作台", "小织", "资源", "设置"]);
  });
});

describe("面包屑", () => {
  it("不再出现事项段", () => {
    expect(breadcrumbFor("/items")).not.toContain("事项");
    expect(breadcrumbFor("/items/01a2")).not.toContain("事项");
  });
});

const ROOT = new URL("../../..", import.meta.url);
const readPage = (path: string) =>
  readFileSync(new URL(`apps/web/app/(desktop)/items/${path}`, ROOT), "utf8");

describe("事项旧链接重定向", () => {
  it("/items 与 /items/<id> 都用临时重定向回工作台", () => {
    expect(readPage("page.tsx")).toContain('redirect("/workbench")');
    expect(readPage("[id]/page.tsx")).toContain('redirect("/workbench")');
  });
});
