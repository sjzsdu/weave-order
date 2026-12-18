// @vitest-environment jsdom
import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("next/link", () => ({
  default: ({ children, ...props }: { children: React.ReactNode; href: string }) => (
    <a {...props}>{children}</a>
  ),
}));
vi.mock("next/navigation", () => ({
  useRouter: () => ({ push: vi.fn() }),
  useSearchParams: () => new URLSearchParams("?compose=1"),
}));
vi.mock("@/use-mounted", () => ({ useMounted: () => true }));
vi.mock("@/providers", () => ({ useApi: () => ({}) }));
vi.mock("@/runtime-mode.client", () => ({ useProductionLike: () => true }));
vi.mock("@/print-drawer", () => ({ openPrintDrawer: () => {} }));
vi.mock("@/inbox-panel", () => ({
  InboxPanel: () => (
    <section data-testid="inbox-panel" className="wx-card">
      收件箱
    </section>
  ),
}));
vi.mock("@/onboarding-checklist", () => ({
  OnboardingChecklist: () => <section className="wx-card">开张清单</section>,
}));
vi.mock("@weave-order/ui", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@weave-order/ui")>();
  return {
    ...actual,
    IntentComposer: () => <div data-testid="intent-composer">接着补充这一单</div>,
  };
});
vi.mock("@weave-order/core", () => ({
  usePanorama: () => ({
    data: {
      stats: {
        customerCount: 2,
        sampleCount: 1,
        pendingCount: 0,
        todayAgentDoneCount: 0,
        rejectedCount: 0,
        quoteCount: 0,
        sentQuoteCount: 0,
        confirmedShipmentCount: 0,
      },
      events: [],
      customers: [],
      samples: [],
    },
    isLoading: false,
  }),
  useApprovals: () => ({ data: { items: [] }, isLoading: false }),
  // WAN-424 待关注「待收款」新增的 hook，测试里给空摘要即可。
  useReceivableAttentionSummary: () => ({
    data: null,
    isLoading: false,
    error: null,
    refetch: () => {},
  }),
  useShippingPending: () => ({
    data: [
      {
        orderId: "o1",
        orderNo: "SO251128-0003",
        customerName: "苏州云锦",
        shippedQuantity: 100,
        totalQuantity: 200,
        shipmentCount: 1,
        hasDiscrepancy: false,
      },
    ],
  }),
  useDecideApproval: () => ({ mutateAsync: vi.fn(), isPending: false }),
  // 给决定 + 发货能力，待关注卡才会投影出「等你决定 / 待发货」组。
  useAuthContext: () => ({ data: { capabilities: ["quote.approve", "shipment.write"] } }),
  useDemoScene: () => ({ data: null }),
  useIntentChannel: () => ({
    items: [],
    submitError: null,
    submitting: false,
    retry: vi.fn(),
    cancel: vi.fn(),
  }),
  useOnboardingState: () => ({
    state: { skipped: false, collapsed: false, completedAt: {} },
    update: vi.fn(),
    updating: false,
    saveError: null,
  }),
}));

import TodayPage from "./today-page";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let container: HTMLDivElement;
let root: ReturnType<typeof createRoot>;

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

describe("工作台深链 ?compose=1 的分区槽位（WAN-425 review 1）", () => {
  it("追问条出现时待发货仍在首屏，主槽不溢出且不产生死链", async () => {
    act(() => {
      root.render(<TodayPage />);
    });
    await settle();

    const mainColumn = container.querySelector(".wx-content .wx-col");
    const mainSections = Array.from(
      mainColumn?.querySelectorAll("[data-workbench-section]") ?? [],
    ).map((node) => node.getAttribute("data-workbench-section"));

    // 输入条（含合并进来的追问条）、待关注（WAN-424 把决定/异常/发货/回款
    // 收进同一张卡）、小织：主槽不溢出。待发货现在是待关注卡里的一个组。
    expect(mainSections).toEqual(["intent.entry", "attention", "agent.timeline"]);
    expect(mainColumn?.textContent).toContain("待发货");
    expect(mainColumn?.textContent).toContain("接着补充这一单");
    // 没有溢出折叠卡，因此也没有指向不存在元素的 #workbench-* 死链。
    expect(container.querySelector('[data-workbench-overflow="main"]')).toBeNull();
    expect(container.querySelector('a[href^="#workbench-"]')).toBeNull();
  });
});
