// @vitest-environment jsdom
import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  customers: [] as Array<{
    id: string;
    name: string;
    code: string;
    ownerId: string;
    ownerName: string | null;
    lastContactAt: string | null;
    pendingQuoteCount: number;
    inTransitSampleCount: number;
    receivableBalance: [];
    overdueReceivableCount: number;
    tier: string;
  }>,
}));

vi.mock("next/link", () => ({
  default: ({ children, ...props }: { children: React.ReactNode; href: string }) => (
    <a {...props}>{children}</a>
  ),
}));
vi.mock("next/navigation", () => ({ useRouter: () => ({ push: vi.fn() }) }));
vi.mock("@/providers", () => ({ useApi: () => ({}) }));
vi.mock("@/use-mounted", () => ({ useMounted: () => true }));
vi.mock("@tanstack/react-query", () => ({
  useQueryClient: () => ({ invalidateQueries: vi.fn() }),
}));
vi.mock("@weave-order/core", () => ({
  useAuthContext: () => ({
    data: {
      name: "我",
      membership: { role: "OWNER", dataScope: "OWN" },
      capabilities: ["customer.write"],
    },
  }),
  useCustomerList: (_api: unknown, filters: { overdueOnly?: boolean }) => ({
    data: filters?.overdueOnly ? [] : mocks.customers,
    isLoading: false,
    isError: false,
    error: null,
    refetch: vi.fn(),
  }),
}));
vi.mock("@/customer-360", () => ({
  Customer360Panel: ({ customerId }: { customerId: string }) => (
    <div data-testid="customer-360">{customerId}</div>
  ),
}));
vi.mock("@/customer-form", () => ({ CustomerForm: () => null }));
vi.mock("@/customer-import", () => ({ CustomerImport: () => null }));
vi.mock("@/field-options-manager", () => ({
  FieldOptionsManager: () => null,
  optionLabel: (_options: unknown, code: string) => code,
  useFieldOptions: () => ({ options: [], reload: vi.fn() }),
}));

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

import CustomersPage from "./page";

let container: HTMLDivElement;
let root: ReturnType<typeof createRoot>;

function customer(id: string, name: string) {
  return {
    id,
    name,
    code: id.toUpperCase(),
    ownerId: "me",
    ownerName: "我",
    lastContactAt: null,
    pendingQuoteCount: 0,
    inTransitSampleCount: 0,
    receivableBalance: [] as [],
    overdueReceivableCount: 0,
    tier: "NORMAL",
  };
}

function render(): void {
  act(() => {
    root.render(<CustomersPage />);
  });
}

function clickButton(label: string): void {
  const button = Array.from(container.querySelectorAll("button")).find(
    (node) => (node.textContent ?? "").includes(label) || node.getAttribute("aria-label") === label,
  );
  expect(button).not.toBeNull();
  act(() => {
    button?.dispatchEvent(new MouseEvent("click", { bubbles: true }));
  });
}

beforeEach(() => {
  mocks.customers = [customer("c1", "WAN146验收客户")];
  window.history.replaceState(null, "", "/panorama/customers?id=c1");
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
});

afterEach(() => {
  void act(() => root.unmount());
  container.remove();
});

describe("客户筛选与全景一致（WAN-403 B09）", () => {
  it("选中的客户被筛掉后，右侧不再拿旧数据冒充当前事实", () => {
    render();
    expect(container.querySelector('[data-testid="customer-360"]')?.textContent).toBe("c1");

    // 打开「仅看逾期」：mock 让结果集为空，原来选中的客户不在其中。
    clickButton("仅看逾期");
    expect(container.querySelector('[data-testid="customer-360"]')).toBeNull();
    expect(container.textContent).toContain("所选客户不在当前筛选结果中");
    expect(container.textContent).not.toContain("WAN146验收客户");
  });

  it("清空筛选后原选中客户回到右侧全景", () => {
    render();
    clickButton("仅看逾期");
    clickButton("清空筛选");
    expect(container.querySelector('[data-testid="customer-360"]')?.textContent).toBe("c1");
  });
});
