// @vitest-environment jsdom
import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import {
  CODE_ENTITY_LABEL,
  CODE_ENTITY_TYPES,
  CODE_RULE_PRESETS,
  defaultCodeTemplate,
  previewCodeRule,
} from "@weave-order/schema";
import type { CodeEntityType, CodeRule } from "@weave-order/schema";
import { CodeRulesSection } from "./code-rules-section";

const mocks = vi.hoisted(() => ({
  api: {
    codeRules: vi.fn(),
    previewCodeRule: vi.fn(),
    saveCodeRule: vi.fn(),
    resetCodeRule: vi.fn(),
  },
}));

vi.mock("@/providers", () => ({ useApi: () => mocks.api }));

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const NOW = "2026-12-18T00:00:00.000Z";
const CLASSIC_CUSTOMER_TEMPLATE = defaultCodeTemplate("customer");

/** 未落库的虚拟规则与 API 口径一致：零 UUID + classic 预设。 */
function ruleOf(entityType: CodeEntityType, overrides: Partial<CodeRule> = {}): CodeRule {
  return {
    id: "00000000-0000-0000-0000-000000000000",
    tenantId: "11111111-1111-4111-8111-111111111111",
    entityType,
    template: defaultCodeTemplate(entityType),
    presetKey: "classic",
    enabled: true,
    createdBy: "system",
    createdAt: NOW,
    updatedAt: NOW,
    ...overrides,
  };
}

function defaultRules(): CodeRule[] {
  return CODE_ENTITY_TYPES.map((entityType) => ruleOf(entityType));
}

let container: HTMLDivElement;
let root: ReturnType<typeof createRoot>;

async function flush(): Promise<void> {
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 0));
  });
}

async function render(): Promise<void> {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  });
  await act(async () => {
    root.render(
      <QueryClientProvider client={client}>
        <CodeRulesSection canEdit />
      </QueryClientProvider>,
    );
    await Promise.resolve();
  });
  await flush();
  await flush();
}

/** 受控输入要改原生 value 再发 input 事件，React 才认这次改动。 */
function setInputValue(input: HTMLInputElement, value: string): void {
  const descriptor = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value");
  const setter = Reflect.get(descriptor ?? {}, "set") as
    | ((next: string) => void)
    | undefined;
  setter?.bind(input)?.(value);
  input.dispatchEvent(new Event("input", { bubbles: true }));
}

/** 受控下拉同理，change 事件走原型 setter。 */
function setSelectValue(select: HTMLSelectElement, value: string): void {
  const descriptor = Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, "value");
  const setter = Reflect.get(descriptor ?? {}, "set") as
    | ((next: string) => void)
    | undefined;
  setter?.bind(select)?.(value);
  select.dispatchEvent(new Event("change", { bubbles: true }));
}

function cardOf(label: string): Element | null {
  const cards = Array.from(container.querySelectorAll("article.wx-card"));
  return (
    cards.find((card) => card.querySelector("h2")?.textContent === label) ?? null
  );
}

function badgeOf(card: Element): string {
  return card.querySelector(".wx-card-head .wx-badge")?.textContent ?? "";
}

beforeEach(() => {
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
  mocks.api.codeRules = vi.fn().mockResolvedValue({
    rules: defaultRules(),
    presets: CODE_RULE_PRESETS.map((preset) => ({
      key: preset.key,
      name: preset.name,
      templates: preset.templates,
    })),
  }) as never;
  mocks.api.previewCodeRule = vi.fn((entityType: CodeEntityType, template: string) =>
    Promise.resolve(previewCodeRule({ entityType, template })),
  ) as never;
  mocks.api.saveCodeRule = vi.fn() as never;
  mocks.api.resetCodeRule = vi.fn() as never;
});

afterEach(() => {
  void act(() => root.unmount());
  container.remove();
});

describe("编号规则 · 可访问名（WAN-452）", () => {
  it("五张卡各有「{单据} · 推荐模板」下拉与「{单据} · 模板串」输入框", async () => {
    await render();
    for (const entityType of CODE_ENTITY_TYPES) {
      const label = CODE_ENTITY_LABEL[entityType];
      expect(container.querySelector(`select[aria-label="${label} · 推荐模板"]`)).not.toBeNull();
      expect(container.querySelector(`input[aria-label="${label} · 模板串"]`)).not.toBeNull();
    }
  });
});

describe("编号规则 · 徽标口径（WAN-452）", () => {
  it("系统推荐模板的卡显示「默认模板」，不再出现「已配置」", async () => {
    await render();
    for (const entityType of CODE_ENTITY_TYPES) {
      const card = cardOf(CODE_ENTITY_LABEL[entityType]);
      expect(card).not.toBeNull();
      expect(badgeOf(card as Element)).toBe("默认模板");
    }
    expect(container.textContent).not.toContain("已配置");
  });

  it("自定义模板的卡显示「已自定义」，下拉同步停在「自定义」", async () => {
    mocks.api.codeRules = vi.fn().mockResolvedValue({
      rules: CODE_ENTITY_TYPES.map((entityType) =>
        entityType === "order"
          ? ruleOf(entityType, {
              id: "22222222-2222-4222-8222-222222222222",
              template: "DD{YYYY}-{SEQ:5}",
              presetKey: null,
            })
          : ruleOf(entityType),
      ),
      presets: CODE_RULE_PRESETS.map((preset) => ({
        key: preset.key,
        name: preset.name,
        templates: preset.templates,
      })),
    }) as never;
    await render();
    const card = cardOf("订单");
    expect(card).not.toBeNull();
    expect(badgeOf(card as Element)).toBe("已自定义");
    const select = card?.querySelector<HTMLSelectElement>('select[aria-label="订单 · 推荐模板"]');
    expect(select?.value).toBe("custom");
  });

  it("下拉切到「自定义」徽标跟着变，切回系统推荐再变回来", async () => {
    await render();
    const card = cardOf("客户") as HTMLElement;
    const select = card.querySelector<HTMLSelectElement>('select[aria-label="客户 · 推荐模板"]');
    expect(select).not.toBeNull();

    act(() => {
      setSelectValue(select as HTMLSelectElement, "custom");
    });
    expect(badgeOf(card)).toBe("已自定义");

    act(() => {
      setSelectValue(select as HTMLSelectElement, "compact");
    });
    expect(badgeOf(card)).toBe("默认模板");
  });
});

describe("编号规则 · dirty 与保存按钮（WAN-452 / F-34）", () => {
  it("模板改回原值后「保存规则」回到禁用，下拉也回到保存时的推荐", async () => {
    await render();
    const card = cardOf("客户") as HTMLElement;
    const input = card.querySelector<HTMLInputElement>('input[aria-label="客户 · 模板串"]');
    const save = Array.from(card.querySelectorAll("button")).find(
      (button) => button.textContent === "保存规则",
    );
    const select = card.querySelector<HTMLSelectElement>('select[aria-label="客户 · 推荐模板"]');
    expect(input).not.toBeNull();
    expect(save).not.toBeNull();
    expect(save?.disabled).toBe(true);

    // 改成新模板：预览通过后保存可点。
    act(() => {
      setInputValue(input as HTMLInputElement, "X{SEQ:4}");
    });
    await flush();
    await flush();
    expect(save?.disabled).toBe(false);

    // 一字不差改回去：整张卡回到已保存状态，保存必须禁用（F-34 修复点）。
    act(() => {
      setInputValue(input as HTMLInputElement, CLASSIC_CUSTOMER_TEMPLATE);
    });
    await flush();
    await flush();
    expect(save?.disabled).toBe(true);
    expect(select?.value).toBe("classic");
  });

  it("只换下拉不动模板串不算 dirty 之外的残留：选回原预设后保存禁用", async () => {
    await render();
    const card = cardOf("客户") as HTMLElement;
    const save = Array.from(card.querySelectorAll("button")).find(
      (button) => button.textContent === "保存规则",
    );
    const select = card.querySelector<HTMLSelectElement>('select[aria-label="客户 · 推荐模板"]');
    act(() => {
      setSelectValue(select as HTMLSelectElement, "compact");
    });
    await flush();
    expect(save?.disabled).toBe(false);

    act(() => {
      setSelectValue(select as HTMLSelectElement, "classic");
    });
    await flush();
    expect(save?.disabled).toBe(true);
  });
});

describe("编号规则 · 公共说明只出现一次（WAN-452）", () => {
  it("占位符说明收进折叠帮助，不在页面铺开第二份", async () => {
    await render();
    const occurrences = container.textContent?.split("可用占位符").length ?? 0;
    expect(occurrences - 1).toBe(1);
    const details = container.querySelector("details");
    expect(details).not.toBeNull();
    expect(details?.textContent).toContain("{SEQ:4}");
  });
});
