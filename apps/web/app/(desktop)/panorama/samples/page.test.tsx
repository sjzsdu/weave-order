// @vitest-environment jsdom
import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  samples: [] as Array<{ id: string; code: string; name: string }>,
}));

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
  useQuery: () => ({ data: undefined, isLoading: false, isError: false, error: null, refetch: vi.fn() }),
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
