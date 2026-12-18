// @vitest-environment jsdom
import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { SETTINGS_NAV_ITEMS } from "@weave-order/schema";
import { SettingsNav, resolveSectionKey } from "./settings-nav";

// 真链接在测试里退化成普通 <a>：断言的是 href 与 aria-current，不是 next 的路由行为。
vi.mock("next/link", () => ({
  default: ({
    children,
    scroll: _scroll,
    ...props
  }: {
    children: React.ReactNode;
    href: string;
    scroll?: boolean;
  }) => <a {...props}>{children}</a>,
}));

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let container: HTMLDivElement;
let root: ReturnType<typeof createRoot>;

beforeEach(() => {
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
});

function render(activeKey: string): void {
  act(() => {
    root.render(<SettingsNav activeKey={activeKey} />);
  });
}

/**
 * 设置页左栏（WAN-446）。
 *
 * 旧结构是「3 个组按钮 + 最多 8 个子页签」两层导航：分栏藏在第二层，
 * 「数据与安全」四块同屏、切页签只变高亮（WAN-435 F-02/F-27）。
 * 现在是一层直达 13 个分栏，分四组小标题。
 */
describe("设置页左栏", () => {
  it("四组小标题：组织 / 业务配置 / 小织 / 数据", () => {
    render("organization");
    const labels = Array.from(container.querySelectorAll("nav > div > div:first-child")).map(
      (node) => node.textContent,
    );
    expect(labels).toEqual(["组织", "业务配置", "小织", "数据"]);
  });

  it("一层可见 13 个分栏，每项一个真链接", () => {
    render("organization");
    const links = Array.from(container.querySelectorAll("nav a"));
    expect(links).toHaveLength(13);
    expect(links.map((link) => link.getAttribute("href"))).toEqual(
      SETTINGS_NAV_ITEMS.map((item) => `/settings?section=${item.key}`),
    );
    // 真链接：能中键/新窗口打开。
    expect(links.every((link) => link.tagName === "A")).toBe(true);
  });

  it("旧深链键一个不少，另加 permissions", () => {
    render("organization");
    const hrefs = Array.from(container.querySelectorAll("nav a")).map((link) =>
      link.getAttribute("href"),
    );
    for (const legacy of [
      "organization",
      "fields",
      "units",
      "codes",
      "input",
      "print",
      "agent",
      "model",
      "import",
      "audit",
      "billing",
      "members",
    ]) {
      expect(hrefs).toContain(`/settings?section=${legacy}`);
    }
    expect(hrefs).toContain("/settings?section=permissions");
  });

  it("当前分栏用 aria-current=page 标记，且只有一个", () => {
    render("audit");
    const current = Array.from(container.querySelectorAll('nav a[aria-current="page"]'));
    expect(current).toHaveLength(1);
    expect(current[0]?.getAttribute("href")).toBe("/settings?section=audit");
  });

  it("没有第二层页签：导航里不出现 tablist", () => {
    render("organization");
    expect(container.querySelector('[role="tablist"]')).toBeNull();
    expect(container.querySelector('[role="tab"]')).toBeNull();
  });
});

describe("?section= 解析", () => {
  it("旧键直达：给的键就是进的分栏", () => {
    for (const key of [
      "organization",
      "fields",
      "units",
      "codes",
      "input",
      "print",
      "agent",
      "model",
      "import",
      "audit",
      "billing",
      "members",
      "permissions",
    ]) {
      expect(resolveSectionKey(key, [])).toBe(key);
    }
  });

  it("不认识的键回落到默认落点：有成员管理权的人落在成员与权限", () => {
    expect(resolveSectionKey("nope", ["member.invite"])).toBe("members");
  });

  it("没有成员管理权的人落在第一个能调整的分栏", () => {
    expect(resolveSectionKey("nope", ["field_options.manage"])).toBe("fields");
  });

  it("什么都不能调时落到第一个分栏的只读态，而不是报错", () => {
    expect(resolveSectionKey("nope", [])).toBe("organization");
  });
});
