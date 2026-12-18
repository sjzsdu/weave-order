// @vitest-environment jsdom
import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Capability } from "@weave-order/schema";

vi.mock("next/link", () => ({
  default: ({ children, ...props }: { children: React.ReactNode; href: string }) => (
    <a {...props}>{children}</a>
  ),
}));

import { AttentionCard, type AttentionGroupData, type AttentionGroupId } from "./attention-card";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const ALL: Capability[] = [
  "quote.approve",
  "sampleShipment.confirm",
  "quote.write",
  "shipment.write",
  "shipment.confirm",
  "receivable.read",
  "payment.record",
];

function groups(): Record<AttentionGroupId, AttentionGroupData> {
  return {
    "attention.decide": {
      count: 1,
      rows: (
        <button type="button" className="wx-btn small primary">
          批准
        </button>
      ),
    },
    "attention.issues": {
      count: 1,
      rows: (
        <button type="button" className="wx-btn small secondary">
          重试
        </button>
      ),
    },
    "attention.shipping": { count: 0, rows: null },
    "attention.receivable": { count: 0, rows: null },
  };
}

let container: HTMLDivElement;
let root: ReturnType<typeof createRoot>;

function renderCard() {
  act(() => {
    root.render(<AttentionCard capabilities={ALL} groups={groups()} />);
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

describe("待关注组折叠键盘可达（WAN-426）", () => {
  it("组头按钮可折叠/展开，aria-expanded 与正文 aria-hidden 同步", () => {
    renderCard();
    const toggle = container.querySelector<HTMLButtonElement>(
      '[data-attention-group="attention.decide"] .attention-group-toggle',
    );
    const body = container.querySelector<HTMLElement>("#attention-body-attention-decide");
    expect(toggle).not.toBeNull();
    expect(toggle?.tagName).toBe("BUTTON");
    expect(toggle?.getAttribute("aria-expanded")).toBe("true");
    expect(body?.getAttribute("aria-hidden")).toBe("false");

    act(() => {
      toggle?.dispatchEvent(new MouseEvent("click", { bubbles: true }));
    });
    expect(toggle?.getAttribute("aria-expanded")).toBe("false");
    expect(body?.getAttribute("data-expanded")).toBe("false");
    expect(body?.getAttribute("aria-hidden")).toBe("true");
    expect(body?.hasAttribute("inert")).toBe(true);

    act(() => {
      toggle?.dispatchEvent(new MouseEvent("click", { bubbles: true }));
    });
    expect(toggle?.getAttribute("aria-expanded")).toBe("true");
    expect(body?.getAttribute("aria-hidden")).toBe("false");
  });

  it("批准、重试、去处理入口都是原生可聚焦元素", () => {
    renderCard();
    const focusable = Array.from(
      container.querySelectorAll<HTMLElement>(
        "[data-attention-card] button, [data-attention-card] a[href]",
      ),
    );
    const labels = focusable.map((element) => element.textContent ?? "");
    expect(labels.some((label) => label.includes("批准"))).toBe(true);
    expect(labels.some((label) => label.includes("重试"))).toBe(true);
    expect(labels.some((label) => label.includes("去审批"))).toBe(true);
    expect(
      focusable.every(
        (element) =>
          element.tagName === "BUTTON" || (element.tagName === "A" && element.hasAttribute("href")),
      ),
    ).toBe(true);
  });

  it("等价 axe 抽查：按钮有可访问名、aria-controls 有目标、展开正文不被隐藏", () => {
    renderCard();
    const buttons = Array.from(container.querySelectorAll<HTMLButtonElement>("button"));
    expect(buttons.length).toBeGreaterThan(0);
    for (const button of buttons) {
      const named = (button.textContent ?? "").trim() || button.getAttribute("aria-label");
      expect(named).toBeTruthy();
    }
    for (const toggle of Array.from(
      container.querySelectorAll<HTMLButtonElement>(".attention-group-toggle"),
    )) {
      const target = toggle.getAttribute("aria-controls");
      expect(target).toBeTruthy();
      expect(container.querySelector(`#${target}`)).not.toBeNull();
      if (toggle.getAttribute("aria-expanded") === "true") {
        expect(container.querySelector(`#${target}`)?.getAttribute("aria-hidden")).toBe("false");
      }
    }
    expect(container.querySelectorAll("h2").length).toBe(1);
    expect(container.querySelectorAll("h3").length).toBeGreaterThan(0);
  });
});
