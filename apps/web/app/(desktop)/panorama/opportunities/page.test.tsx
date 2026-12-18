// @vitest-environment jsdom
import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  rows: [] as Array<{
    id: string;
    companyName: string;
    source: string;
    reason: string;
    status: string;
    customerId: string | null;
    createdAt: string;
  }>,
  counts: { open: 0, mining: 0, converted: 0, ignored: 0 },
  mining: {
    active: false,
    found: 0,
    error: null as string | null,
    lastRunAt: null as string | null,
  },
  capabilities: ["opportunity.read", "opportunity.convert"] as string[],
  ignoreOpportunity: vi.fn(),
  startMining: vi.fn(),
}));

vi.mock("next/link", () => ({
  default: ({ children, ...props }: { children: React.ReactNode; href: string }) => (
    <a {...props}>{children}</a>
  ),
}));
vi.mock("@/providers", () => ({
  useApi: () => ({ ignoreOpportunity: mocks.ignoreOpportunity, startMining: mocks.startMining }),
}));
vi.mock("@/use-mounted", () => ({ useMounted: () => true }));
vi.mock("@tanstack/react-query", () => ({
  useQueryClient: () => ({ invalidateQueries: vi.fn() }),
  QueryClientProvider: ({ children }: { children: React.ReactNode }) => children,
}));
vi.mock("@weave-order/core", () => ({
  useAuthContext: () => ({
    data: { name: "我", membership: { role: "OWNER" }, capabilities: mocks.capabilities },
    isSuccess: true,
  }),
  useOpportunities: () => ({
    data: { opportunities: mocks.rows, counts: mocks.counts },
    isLoading: false,
    isError: false,
    error: null,
    refetch: vi.fn(),
  }),
  useOpportunityMining: () => ({ data: mocks.mining }),
}));
vi.mock("@weave-order/ui", () => ({
  Spinner: ({ label }: { label: string }) => <span>{label}</span>,
}));
vi.mock("@/api-error-notice", () => ({
  ApiErrorNotice: ({ fallbackTitle }: { fallbackTitle?: string }) => (
    <div role="alert">{fallbackTitle ?? "错误"}</div>
  ),
}));

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

import OpportunitiesPage from "./page";

let container: HTMLDivElement;
let root: ReturnType<typeof createRoot>;

function row(id: string, name: string, status = "open") {
  return {
    id,
    companyName: name,
    source: "公开信息",
    reason: "近 30 天发布 600T 涤塔夫求购，与贵司产品重合",
    status,
    customerId: status === "converted" ? "cc000001-0000-4000-8000-000000000001" : null,
    createdAt: "2026-12-17T00:00:00.000Z",
  };
}

function reset() {
  mocks.rows = [];
  mocks.counts = { open: 0, mining: 0, converted: 0, ignored: 0 };
  mocks.mining = { active: false, found: 0, error: null, lastRunAt: null };
  mocks.capabilities = ["opportunity.read", "opportunity.convert"];
  mocks.ignoreOpportunity.mockReset();
  mocks.ignoreOpportunity.mockResolvedValue(undefined);
  mocks.startMining.mockReset();
  mocks.startMining.mockResolvedValue(undefined);
}

function render(): void {
  act(() => {
    root.render(<OpportunitiesPage />);
  });
}

function findButton(label: string): HTMLButtonElement | undefined {
  return Array.from(container.querySelectorAll("button")).find(
    (button) => button.textContent?.trim() === label,
  );
}

async function click(element: Element): Promise<void> {
  await act(async () => {
    element.dispatchEvent(new MouseEvent("click", { bubbles: true }));
    // 点击触发的异步 handler（开始挖掘 / 确认忽略）要等微任务与刷新完成。
    await new Promise((resolve) => setTimeout(resolve, 0));
  });
}

beforeEach(() => {
  reset();
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
});

describe("商机页", () => {
  it("等待连接完成后渲染四页签与条目；忽略按钮带公司名 aria-label", () => {
    mocks.rows = [row("aa000001-0000-4000-8000-000000000001", "无锡恒力织造有限公司")];
    mocks.counts = { open: 1, mining: 0, converted: 0, ignored: 0 };
    render();

    const tabs = Array.from(container.querySelectorAll('[role="tab"]')).map((tab) =>
      tab.textContent?.replace(/\d+/g, "").trim(),
    );
    expect(tabs).toEqual(["待筛选", "挖掘中", "已转客户", "已忽略"]);
    expect(container.textContent).toContain("无锡恒力织造有限公司");
    expect(container.textContent).toContain("来源 · 公开信息");
    const ignore = container.querySelector('[aria-label="忽略商机 无锡恒力织造有限公司"]');
    expect(ignore).not.toBeNull();
  });

  it("点击忽略先二次确认，确认后才调用接口", async () => {
    mocks.rows = [row("aa000001-0000-4000-8000-000000000001", "无锡恒力织造有限公司")];
    mocks.counts = { open: 1, mining: 0, converted: 0, ignored: 0 };
    render();

    const ignore = container.querySelector('[aria-label="忽略商机 无锡恒力织造有限公司"]')!;
    await click(ignore);
    expect(mocks.ignoreOpportunity).not.toHaveBeenCalled();
    expect(container.querySelector('[role="dialog"]')?.textContent).toContain("确认忽略这条商机");

    await click(findButton("确认忽略")!);
    expect(mocks.ignoreOpportunity).toHaveBeenCalledWith("aa000001-0000-4000-8000-000000000001");
  });

  it("空库显示两个入口：立即挖掘 / 手动建客户", () => {
    mocks.counts = { open: 0, mining: 0, converted: 0, ignored: 0 };
    render();
    expect(container.textContent).toContain("还没有商机");
    expect(findButton("立即挖掘")).toBeDefined();
    expect(
      Array.from(container.querySelectorAll("a")).some((a) => a.textContent === "手动建客户"),
    ).toBe(true);
  });

  it("挖掘中不阻塞列表，进度条显示已发现条数", () => {
    mocks.rows = [row("aa000001-0000-4000-8000-000000000001", "无锡恒力织造有限公司")];
    mocks.counts = { open: 1, mining: 1, converted: 0, ignored: 0 };
    mocks.mining = {
      active: true,
      found: 1,
      error: null,
      lastRunAt: "2026-12-17T00:00:00.000Z",
    };
    render();
    expect(container.textContent).toContain("正在挖掘");
    expect(container.textContent).toContain("已发现 1 条");
    expect(container.querySelector('[role="progressbar"]')).not.toBeNull();
    expect(container.textContent).toContain("无锡恒力织造有限公司");
  });

  it("挖掘中页签徽章数 === 该页签渲染的条目数（found 不参与徽章）", async () => {
    mocks.rows = [
      row("aa000001-0000-4000-8000-000000000001", "公司 A"),
      row("aa000002-0000-4000-8000-000000000002", "公司 B"),
      row("aa000003-0000-4000-8000-000000000003", "公司 C"),
    ];
    mocks.counts = { open: 3, mining: 3, converted: 0, ignored: 0 };
    mocks.mining = {
      active: true,
      found: 1, // 故意小于 open：徽章仍须等于列表行数 3
      error: null,
      lastRunAt: "2026-12-17T00:00:00.000Z",
    };
    render();
    const tab = Array.from(container.querySelectorAll('[role="tab"]')).find((node) =>
      node.textContent?.includes("挖掘中"),
    )!;
    await click(tab);

    const badge = tab.querySelector("span")?.textContent?.trim();
    const renderedRows = container.querySelectorAll('[aria-label^="忽略商机"]').length;
    expect(badge).toBe(String(renderedRows));
    expect(badge).toBe("3");
  });

  it("开始挖掘立即结算：不锁死按钮，显示已提交提示", async () => {
    mocks.startMining.mockResolvedValue({
      active: false,
      found: 0,
      error: null,
      lastRunAt: "2026-12-17T00:00:00.000Z",
    });
    render();
    await click(findButton("开始挖掘")!);

    expect(mocks.startMining).toHaveBeenCalled();
    expect(container.textContent).toContain("挖掘任务已提交");
    expect(findButton("开始挖掘")).toBeDefined();
    expect(findButton("挖掘中…")).toBeUndefined();
  });

  it("挖掘失败变错误条 + 重试，不丢已发现条目", () => {
    mocks.rows = [row("aa000001-0000-4000-8000-000000000001", "无锡恒力织造有限公司")];
    mocks.counts = { open: 1, mining: 0, converted: 0, ignored: 0 };
    mocks.mining = {
      active: false,
      found: 1,
      error: "挖掘服务暂时不可用",
      lastRunAt: null,
    };
    render();
    expect(container.textContent).toContain("挖掘暂时失败");
    expect(container.textContent).toContain("已发现的商机已保留");
    expect(container.textContent).toContain("无锡恒力织造有限公司");
    expect(findButton("重试")).toBeDefined();
  });

  it("无 opportunity.read 显示 403 兜底，不渲染商机内容", () => {
    mocks.capabilities = [];
    mocks.rows = [row("aa000001-0000-4000-8000-000000000001", "无锡恒力织造有限公司")];
    render();
    expect(container.textContent).toContain("没有查看商机的权限");
    expect(container.textContent).not.toContain("无锡恒力织造有限公司");
  });

  it("已转客户条目灰显并链接到客户", async () => {
    mocks.rows = [
      row("aa000001-0000-4000-8000-000000000001", "苏州丝绸进出口有限公司", "converted"),
    ];
    mocks.counts = { open: 0, mining: 0, converted: 1, ignored: 0 };
    render();
    const tab = Array.from(container.querySelectorAll('[role="tab"]')).find((node) =>
      node.textContent?.includes("已转客户"),
    )!;
    await click(tab);
    const link = Array.from(container.querySelectorAll("a")).find(
      (a) => a.textContent === "查看客户 →",
    );
    expect(link?.getAttribute("href")).toContain("/panorama/customers?id=");
  });
});
