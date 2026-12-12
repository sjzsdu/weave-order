// @vitest-environment jsdom
import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  CustomerForm,
  EMPTY_CUSTOMER_DRAFT,
  customerSubmitError,
  validateCustomerDraft,
} from "./customer-form";

const mocks = vi.hoisted(() => ({ createCustomer: vi.fn() }));

vi.mock("@/providers", () => ({
  useApi: () => ({ createCustomer: mocks.createCustomer }),
}));
vi.mock("@/field-options-manager", () => ({
  useFieldOptions: () => ({ options: [], error: null }),
}));

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

describe("validateCustomerDraft", () => {
  it("客户名 + 第一位联系人姓名必填（等级默认新客）", () => {
    expect(validateCustomerDraft({ ...EMPTY_CUSTOMER_DRAFT, name: "杭州青禾" }).contactName).toBe(
      "请先填第一位联系人的姓名",
    );
    expect(
      validateCustomerDraft({ ...EMPTY_CUSTOMER_DRAFT, name: "杭州青禾", contactName: "周敏" }),
    ).toEqual({});
    expect(EMPTY_CUSTOMER_DRAFT.tier).toBe("NEW");
  });

  it("名字必填，且去掉首尾空格后再判断", () => {
    expect(validateCustomerDraft({ ...EMPTY_CUSTOMER_DRAFT, name: "   " }).name).toBe(
      "客户名称必填",
    );
  });

  it("可选字段只在有值时校验", () => {
    const errors = validateCustomerDraft({
      ...EMPTY_CUSTOMER_DRAFT,
      name: "青禾",
      contactName: "周敏",
      contactPhone: "abc",
      contactEmail: "not-an-email",
    });
    expect(errors.contactPhone).toBeDefined();
    expect(errors.contactEmail).toBeDefined();
  });
});

describe("customerSubmitError", () => {
  it("编号冲突和未知失败都有人话", () => {
    expect(customerSubmitError(new Error("boom"))).toBe("boom");
    expect(customerSubmitError(null)).toContain("表单内容还在");
  });
});

/** 受控输入的 value 必须用原型 setter 写，否则 React 收不到 input 事件。 */
function type(el: HTMLInputElement, value: string): void {
  // eslint-disable-next-line @typescript-eslint/unbound-method -- 原型 setter 必须取出后 call(el)，这是 React 受控输入的惯用写法
  const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!;
  setter.call(el, value);
  el.dispatchEvent(new Event("input", { bubbles: true }));
}

describe("CustomerForm · Esc（WAN-402）", () => {
  let container: HTMLDivElement;
  let root: ReturnType<typeof createRoot>;

  beforeEach(() => {
    container = document.createElement("div");
    document.body.appendChild(container);
    root = createRoot(container);
  });

  afterEach(() => {
    void act(() => root.unmount());
    container.remove();
    vi.clearAllMocks();
  });

  function render(onClose: () => void): void {
    act(() => {
      root.render(createElement(CustomerForm, { onClose, onCreated: () => {} }));
    });
  }

  it("按 Esc 关闭抽屉", () => {
    const onClose = vi.fn();
    render(onClose);

    act(() => {
      window.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape" }));
    });

    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it("提交中不响应 Esc，避免误按丢掉正在建的客户", async () => {
    let resolveSubmit!: (value: { id: string }) => void;
    mocks.createCustomer.mockImplementationOnce(
      () => new Promise((resolve) => (resolveSubmit = resolve)),
    );
    const onClose = vi.fn();
    render(onClose);

    type(container.querySelector("#customer-name")!, "青禾");
    type(container.querySelector("#customer-contact-name")!, "周敏");
    const submit = Array.from(container.querySelectorAll("button")).find(
      (button) => button.textContent === "建客户",
    )!;
    await act(async () => {
      submit.click();
      await Promise.resolve();
    });
    expect(mocks.createCustomer).toHaveBeenCalledTimes(1);

    act(() => {
      window.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape" }));
    });
    expect(onClose).not.toHaveBeenCalled();

    // 让挂起的提交收尾，卸载时不再有 setState 落到旧实例上。
    await act(async () => {
      resolveSubmit({ id: "c1" });
      await Promise.resolve();
    });
  });
});
