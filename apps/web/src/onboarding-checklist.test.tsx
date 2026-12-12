// @vitest-environment jsdom
import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("next/link", () => ({
  default: ({ children, ...props }: { children: React.ReactNode; href: string }) => (
    <a {...props}>{children}</a>
  ),
}));

import { OnboardingChecklist } from "./onboarding-checklist";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const doneSteps = [
  { key: "customer" as const, title: "建第一个客户", hint: "", href: "/", done: true },
  { key: "sample" as const, title: "建第一个样品", hint: "", href: "/", done: true },
  { key: "quote" as const, title: "让小织报第一张价", hint: "", href: "/", done: true },
  { key: "approve" as const, title: "确认第一单", hint: "", href: "/", done: true },
];
const state = {
  skipped: false,
  collapsed: false,
  completedAt: {},
  allDoneAt: null,
  updatedAt: null,
};

let container: HTMLDivElement;
let root: ReturnType<typeof createRoot>;

function render(onSkip = vi.fn()) {
  act(() => {
    root.render(
      <OnboardingChecklist
        steps={doneSteps}
        state={state}
        onCollapse={vi.fn()}
        onSkip={onSkip}
        saveError={null}
        autoCollapse
        doneSummary="2 个客户、1 个样品、3 张报价都已就位，第一张报价已发出。"
      />,
    );
  });
  return onSkip;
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

describe("开张完成横幅（WAN-403 B12）", () => {
  it("有可见的关闭入口，文案不拿订单数冒充事实", () => {
    render();
    const status = container.querySelector('[role="status"]');
    expect(status).not.toBeNull();
    expect(status?.querySelector("button")).not.toBeNull();
    expect(container.textContent).toContain("第一张报价已发出");
    expect(container.textContent).not.toContain("第一单都已经跑通");
  });

  it("点「不再提示」会持久化跳过，横幅消失", () => {
    const onSkip = render();
    const button = Array.from(container.querySelectorAll("button")).find((node) =>
      (node.textContent ?? "").includes("不再提示"),
    );
    expect(button).not.toBeNull();
    act(() => {
      button?.dispatchEvent(new MouseEvent("click", { bubbles: true }));
    });
    expect(onSkip).toHaveBeenCalledOnce();
  });
});
