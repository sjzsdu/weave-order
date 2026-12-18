// @vitest-environment jsdom
import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("next/link", () => ({
  default: ({ children, ...props }: { children: React.ReactNode; href: string }) => (
    <a {...props}>{children}</a>
  ),
}));

import { WorkbenchHost } from "./workbench-host";
import { resolved, type WorkbenchSection } from "./workbench-section";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const STATES = {
  loading: "skeleton",
  empty: "placeholder",
  error: "inline",
  noCapability: "hidden",
  overflow: "link",
  narrow: "stack",
} as const;

function makeSection(overrides: Partial<WorkbenchSection> & { id: string }): WorkbenchSection {
  return {
    title: overrides.id,
    slot: "main",
    priority: 0,
    load: () => resolved({ empty: false, body: <div>正文-{overrides.id}</div> }),
    states: STATES,
    ...overrides,
  };
}

let container: HTMLDivElement;
let root: ReturnType<typeof createRoot>;

function render(props: Partial<React.ComponentProps<typeof WorkbenchHost>> = {}) {
  act(() => {
    root.render(<WorkbenchHost sections={[]} capabilities={[]} {...props} />);
  });
}

/** 等所有 load()/count() 的 Promise 落定，并让 React 提交刷新。 */
async function settle() {
  await act(async () => {
    await Promise.resolve();
    await Promise.resolve();
  });
}

beforeEach(() => {
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
});

afterEach(() => {
  void act(() => root.unmount());
  container.remove();
});

describe("工作台宿主：注册表驱动渲染（WAN-422）", () => {
  it("新增一条描述符即可渲染新分区，无需改宿主代码", async () => {
    render({
      sections: [
        makeSection({
          id: "announcement",
          title: "公告",
          load: () => resolved({ empty: false, body: <p>国庆放假通知</p> }),
        }),
      ],
    });
    await settle();

    expect(container.querySelector('[data-workbench-section="announcement"]')).not.toBeNull();
    expect(container.textContent).toContain("国庆放假通知");
  });

  it("无能力的成员看不到受限分区（DOM 中不存在，非置灰）", async () => {
    render({
      sections: [
        makeSection({
          id: "gated",
          requiredCapabilities: ["quote.approve"],
        }),
        makeSection({ id: "public" }),
      ],
      capabilities: [],
    });
    await settle();

    expect(container.querySelector('[data-workbench-section="gated"]')).toBeNull();
    expect(container.querySelector('[data-workbench-section="public"]')).not.toBeNull();
  });

  it("分区 load 抛错：只有该卡显示错误条+重试，其它卡正常", async () => {
    const load = vi
      .fn<WorkbenchSection["load"]>()
      .mockRejectedValueOnce(new Error("接口挂了"))
      .mockResolvedValue({ empty: false, body: <p>恢复后的正文</p> });
    render({
      sections: [makeSection({ id: "broken", load }), makeSection({ id: "healthy" })],
    });
    await settle();

    const broken = container.querySelector('[data-workbench-section="broken"]');
    expect(broken?.textContent).toContain("接口挂了");
    expect(broken?.textContent).toContain("重试");
    expect(container.querySelector('[data-workbench-section="healthy"]')?.textContent).toContain(
      "正文-healthy",
    );

    const retry = Array.from(broken?.querySelectorAll("button") ?? []).find((button) =>
      (button.textContent ?? "").includes("重试"),
    );
    act(() => {
      retry?.dispatchEvent(new MouseEvent("click", { bubbles: true }));
    });
    await settle();
    expect(load).toHaveBeenCalledTimes(2);
    expect(broken?.textContent).toContain("恢复后的正文");
    expect(broken?.textContent).not.toContain("接口挂了");
  });

  it("分区 load 同步抛错也不越界：该卡显示错误条+重试，其它卡正常", async () => {
    render({
      sections: [
        makeSection({
          id: "sync-broken",
          load: () => {
            throw new Error("同步炸了");
          },
        }),
        makeSection({ id: "still-healthy" }),
      ],
    });
    await settle();

    const broken = container.querySelector('[data-workbench-section="sync-broken"]');
    expect(broken?.textContent).toContain("同步炸了");
    expect(broken?.textContent).toContain("重试");
    expect(
      container.querySelector('[data-workbench-section="still-healthy"]')?.textContent,
    ).toContain("正文-still-healthy");
  });

  it("页头徽章 = 各可见分区 count 之和（同源）", async () => {
    render({
      sections: [
        makeSection({ id: "a", count: () => resolved(2) }),
        makeSection({ id: "b", count: () => resolved(3) }),
        makeSection({
          id: "hidden",
          requiredCapabilities: ["quote.approve"],
          count: () => resolved(99),
        }),
      ],
      capabilities: [],
      titleRow: (badge) => <span data-testid="badge">{badge}</span>,
    });
    await settle();

    expect(container.querySelector('[data-testid="badge"]')?.textContent).toBe("5");
  });

  it("页头徽章带 polite 播报，批准后读屏可念剩余件数（WAN-426）", async () => {
    render({
      sections: [makeSection({ id: "a", count: () => resolved(3) })],
      titleRow: (badge) => <span className="wx-badge info">{badge} 件等你决定</span>,
    });
    await settle();

    const live = container.querySelector('[aria-live="polite"]');
    expect(live).not.toBeNull();
    expect(live?.getAttribute("aria-atomic")).toBe("true");
    expect(live?.textContent).toBe("还剩 3 件待决定");
  });

  it("超出槽内上限的分区折叠为链接", async () => {
    const sections = Array.from({ length: 5 }, (_, i) => makeSection({ id: `s${i}`, priority: i }));
    render({ sections });
    await settle();

    expect(container.querySelectorAll("[data-workbench-section]")).toHaveLength(4);
    expect(container.textContent).toContain("还有 1 个分区");
    expect(container.querySelector('[data-workbench-overflow="main"]')).not.toBeNull();
  });

  it("批准成功后徽章随同源计数 -1，不出现「徽章 3 / 列表 2」", async () => {
    // 审批成功触发页面重渲染：注册表重建、count() 重新求值，徽章必须跟着降。
    // 这正是 WAN-403 B08 的回归点，也是 WAN-424 待关注组「同源计数」的落点。
    let decideCount = 3;
    const titleRow = (badge: number) => <span data-testid="badge">{badge}</span>;
    const withCount = () => makeSection({ id: "attention", count: () => resolved(decideCount) });

    render({ sections: [withCount()], titleRow });
    await settle();
    expect(container.querySelector('[data-testid="badge"]')?.textContent).toBe("3");

    decideCount = 2;
    render({ sections: [withCount()], titleRow });
    await settle();
    expect(container.querySelector('[data-testid="badge"]')?.textContent).toBe("2");
  });

  it("分区自报空态时显示空文案，不渲染正文", async () => {
    render({
      sections: [
        makeSection({
          id: "empty-one",
          load: () => resolved({ empty: true, emptyMessage: "暂无公告" }),
        }),
      ],
    });
    await settle();

    expect(container.textContent).toContain("暂无公告");
    expect(container.textContent).not.toContain("正文-empty-one");
  });
});
