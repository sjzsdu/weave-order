// @vitest-environment jsdom
import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  samples: [] as Array<{ id: string; code: string; name: string }>,
}));

/** 抽屉详情查询的最小可用样品：让 body 真的渲染出来，才能验证滚顶。 */
function detailFixture(id: string, code: string, name: string) {
  return {
    id,
    tenantId: "t1",
    code,
    name,
    composition: null,
    category: null,
    color: null,
    weight: null,
    width: null,
    unit: "meter",
    costFloor: null,
    priceTiers: [],
    status: "ACTIVE",
    images: [],
    primaryImageUrl: null,
    createdAt: "2026-01-01T00:00:00.000Z",
  };
}

vi.mock("@/providers", () => ({ useApi: () => ({}) }));
vi.mock("@weave-order/core", () => ({
  useAuthContext: () => ({
    data: { name: "我", membership: { role: "OWNER" } },
  }),
  useCapability: () => true,
}));
vi.mock("@tanstack/react-query", () => ({
  useInfiniteQuery: () => ({
    data: {
      pages: [
        {
          samples: mocks.samples,
          nextCursor: null,
          hasMore: false,
          total: mocks.samples.length,
          remaining: 0,
          categories: [],
          colors: [],
          weightGsmRange: null,
        },
      ],
    },
    isLoading: false,
    isError: false,
    error: null,
    hasNextPage: false,
    isFetchingNextPage: false,
    refetch: vi.fn(),
    fetchNextPage: vi.fn(),
  }),
  useQueries: () => [],
  useQuery: (opts: { queryKey?: unknown[] }) => ({
    data:
      opts.queryKey?.[0] === "sample"
        ? detailFixture(
            String(opts.queryKey?.[1]),
            String(opts.queryKey?.[1]) === "s1" ? "SP-001" : "SP-002",
            "弹力斜纹",
          )
        : undefined,
    isLoading: false,
    isFetching: false,
    isError: false,
    error: null,
    refetch: vi.fn(),
  }),
  useQueryClient: () => ({ invalidateQueries: vi.fn(), setQueryData: vi.fn() }),
  useMutation: () => ({ isPending: false, mutate: vi.fn(), mutateAsync: vi.fn() }),
}));

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

import SamplesPage from "./page";

let container: HTMLDivElement;
let root: ReturnType<typeof createRoot>;

function render(): void {
  act(() => {
    root.render(<SamplesPage />);
  });
}

function byText(tag: string, text: string): Element | null {
  const nodes = Array.from(container.querySelectorAll(tag));
  return nodes.find((node) => (node.textContent ?? "").includes(text)) ?? null;
}

beforeEach(() => {
  mocks.samples = [
    { id: "s1", code: "SP-001", name: "精梳棉" },
    { id: "s2", code: "SP-002", name: "弹力斜纹" },
  ];
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
});

afterEach(() => {
  void act(() => root.unmount());
  container.remove();
});

describe("样品图墙 · 工具栏「样品详情」", () => {
  it("没选中样品时不偷偷打开第一件，而是提示先选（WAN-383）", () => {
    render();
    const button = byText("button", "样品详情");
    expect(button).not.toBeNull();
    expect(button?.textContent).toBe("样品详情");

    act(() => {
      button?.dispatchEvent(new MouseEvent("click", { bubbles: true }));
    });

    // 没有抽屉被打开。
    expect(container.querySelector('aside[aria-label="样品详情"]')).toBeNull();
    expect(byText("span", "还没选样品")).not.toBeNull();
  });

  it("选中了样品以后，按钮写明打开的是哪一件", () => {
    render();
    const card = byText("button", "SP-002") ?? byText("li", "SP-002");
    expect(card).not.toBeNull();
    act(() => {
      card?.dispatchEvent(new MouseEvent("click", { bubbles: true }));
    });

    const button = byText("button", "样品详情");
    expect(button?.textContent).toContain("SP-002");
    expect(button?.getAttribute("aria-pressed")).toBe("true");
  });
});

describe("样品图墙 · 「选中」与「抽屉已开」分开（WAN-388）", () => {
  it("选中后关掉抽屉：工具栏仍指认那一件，再点一下能重新打开抽屉", () => {
    render();
    const card = byText("button", "SP-002") ?? byText("li", "SP-002");
    expect(card).not.toBeNull();
    act(() => {
      card?.dispatchEvent(new MouseEvent("click", { bubbles: true }));
    });
    expect(container.querySelector('aside[aria-label="样品详情"]')).not.toBeNull();

    // 关抽屉只关抽屉：选中不能被一起清掉。
    const closeBtn = container.querySelector('button[aria-label="关闭"]');
    expect(closeBtn).not.toBeNull();
    act(() => {
      closeBtn?.dispatchEvent(new MouseEvent("click", { bubbles: true }));
    });
    expect(container.querySelector('aside[aria-label="样品详情"]')).toBeNull();

    const button = byText("button", "样品详情");
    expect(button?.textContent).toContain("SP-002");
    expect(button?.getAttribute("aria-pressed")).toBe("false");

    // 选中还在，所以工具栏这一下能把抽屉重新打开。
    act(() => {
      button?.dispatchEvent(new MouseEvent("click", { bubbles: true }));
    });
    expect(container.querySelector('aside[aria-label="样品详情"]')).not.toBeNull();
  });

  it("抽屉已经开着时再点工具栏：抽屉不关，焦点移进抽屉（按钮有可观测的效果）", () => {
    render();
    const card = byText("button", "SP-002") ?? byText("li", "SP-002");
    act(() => {
      card?.dispatchEvent(new MouseEvent("click", { bubbles: true }));
    });

    const button = byText("button", "样品详情");
    expect(button?.getAttribute("aria-pressed")).toBe("true");

    act(() => {
      button?.dispatchEvent(new MouseEvent("click", { bubbles: true }));
    });

    // 抽屉还在（没被关掉），但焦点落进了抽屉标题：这一下是可观测的。
    expect(container.querySelector('aside[aria-label="样品详情"]')).not.toBeNull();
    expect(document.activeElement?.getAttribute("data-testid")).toBe("sample-drawer-title");
  });
});

describe("样品图墙 · 非模态抽屉让开页头（WAN-394）", () => {
  it("抽屉打开时没有遮罩，页头三按钮仍可点，点另一张卡片直接切换样品", () => {
    render();
    const card1 = byText("button", "SP-001");
    act(() => {
      card1?.dispatchEvent(new MouseEvent("click", { bubbles: true }));
    });
    expect(container.querySelector('aside[aria-label="样品详情"]')).not.toBeNull();
    // 非模态：不再渲染吞点击的全屏遮罩 / 「关闭详情」按钮。
    expect(container.querySelector('button[aria-label="关闭详情"]')).toBeNull();

    // 抽屉开着时点另一张卡片：抽屉不关，详情直接切到那一张。
    const card2 = byText("button", "SP-002");
    act(() => {
      card2?.dispatchEvent(new MouseEvent("click", { bubbles: true }));
    });
    expect(container.querySelector('aside[aria-label="样品详情"]')).not.toBeNull();
    expect(container.querySelector('[data-testid="sample-drawer-title"]')?.textContent).toBe(
      "SP-002",
    );
  });

  it("Esc 关闭抽屉（去掉点遮罩关闭后的等价退出路径）", () => {
    render();
    const card = byText("button", "SP-002");
    act(() => {
      card?.dispatchEvent(new MouseEvent("click", { bubbles: true }));
    });
    expect(container.querySelector('aside[aria-label="样品详情"]')).not.toBeNull();

    act(() => {
      window.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
    });
    expect(container.querySelector('aside[aria-label="样品详情"]')).toBeNull();
  });

  it("第三态：滚回顶部 + 聚焦标题 + 描边 1.2s 后移除", () => {
    vi.useFakeTimers();
    try {
      render();
      const card = byText("button", "SP-002");
      act(() => {
        card?.dispatchEvent(new MouseEvent("click", { bubbles: true }));
      });

      const body = container.querySelector('[data-testid="sample-drawer-body"]') as HTMLElement;
      expect(body).not.toBeNull();
      body.scrollTop = 240;

      const head = () => container.querySelector('aside[aria-label="样品详情"] header');
      expect(head()?.className).not.toContain("headFlash");

      const button = byText("button", "样品详情");
      act(() => {
        button?.dispatchEvent(new MouseEvent("click", { bubbles: true }));
      });

      expect(body.scrollTop).toBe(0);
      expect(document.activeElement?.getAttribute("data-testid")).toBe("sample-drawer-title");
      expect(head()?.className).toContain("headFlash");

      act(() => {
        vi.advanceTimersByTime(1200);
      });
      expect(head()?.className).not.toContain("headFlash");
      expect(container.querySelector('aside[aria-label="样品详情"]')).not.toBeNull();
    } finally {
      vi.useRealTimers();
    }
  });

  it("抽屉上沿跟随页头 + 提示区底部（--wx-samples-head-bottom）", () => {
    const realRect = Object.getOwnPropertyDescriptor(Element.prototype, "getBoundingClientRect")!
      .value as (this: Element) => DOMRect;
    vi.spyOn(Element.prototype, "getBoundingClientRect").mockImplementation(function (
      this: Element,
    ) {
      if (typeof this.className === "string" && this.className.includes("headRegion")) {
        return { bottom: 168 } as DOMRect;
      }
      return realRect.call(this);
    });
    try {
      render();
      const page = container.firstElementChild as HTMLElement;
      expect(page.style.getPropertyValue("--wx-samples-head-bottom")).toBe("168px");
    } finally {
      vi.restoreAllMocks();
    }
  });
});

describe("样品抽屉 · 关键规格首屏可见（WAN-402）", () => {
  it("抽屉体开头就有规格速览，成分/克重/门幅/成本底线不用滚动就能读到", () => {
    render();
    const card = byText("button", "SP-001");
    act(() => {
      card?.dispatchEvent(new MouseEvent("click", { bubbles: true }));
    });

    const body = container.querySelector('[data-testid="sample-drawer-body"]');
    expect(body).not.toBeNull();
    const peek = body?.querySelector('[data-testid="sample-spec-peek"]');
    expect(peek).not.toBeNull();
    // 速览排在图片之前：打开抽屉第一眼就能读到，不必滚过整张主图。
    expect(body?.firstElementChild).toBe(peek);
    const text = peek?.textContent ?? "";
    for (const label of ["成分", "克重", "门幅", "成本底线"]) {
      expect(text).toContain(label);
    }
  });
});
