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
  miningConfig: {
    keywords: [] as string[],
    isLoading: false,
    isError: false,
    error: null,
  },
  capabilities: ["opportunity.read", "opportunity.convert"] as string[],
  ignoreOpportunity: vi.fn(),
  startMining: vi.fn(),
  saveOpportunityMiningConfig: vi.fn(),
  invalidateQueries: vi.fn(),
}));

vi.mock("next/link", () => ({
  default: ({ children, ...props }: { children: React.ReactNode; href: string }) => (
    <a {...props}>{children}</a>
  ),
}));
vi.mock("@/providers", () => ({
  useApi: () => ({
    ignoreOpportunity: mocks.ignoreOpportunity,
    startMining: mocks.startMining,
    saveOpportunityMiningConfig: mocks.saveOpportunityMiningConfig,
  }),
}));
vi.mock("@/use-mounted", () => ({ useMounted: () => true }));
vi.mock("@tanstack/react-query", () => ({
  useQueryClient: () => ({ invalidateQueries: mocks.invalidateQueries }),
  QueryClientProvider: ({ children }: { children: React.ReactNode }) => children,
}));
vi.mock("@weave-order/core", () => ({
  queryKeys: {
    opportunities: (status?: string) => ["opportunities", "list", status ?? "all"] as const,
    opportunityMining: ["opportunities", "mining"] as const,
    opportunityMiningConfig: ["opportunities", "mining", "config"] as const,
  },
  ApiError: class ApiError extends Error {
    constructor(
      readonly status: number,
      readonly code: string,
      message: string,
    ) {
      super(message);
      this.name = "ApiError";
    }
  },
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
  useOpportunityMiningConfig: () => ({
    data: { keywords: mocks.miningConfig.keywords },
    isLoading: mocks.miningConfig.isLoading,
    isError: mocks.miningConfig.isError,
    error: mocks.miningConfig.error,
    isFetching: false,
    refetch: vi.fn(),
  }),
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

import { ApiError } from "@weave-order/core";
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
  mocks.miningConfig = { keywords: [], isLoading: false, isError: false, error: null };
  mocks.capabilities = ["opportunity.read", "opportunity.convert"];
  mocks.ignoreOpportunity.mockReset();
  mocks.ignoreOpportunity.mockResolvedValue(undefined);
  mocks.startMining.mockReset();
  mocks.startMining.mockResolvedValue(undefined);
  mocks.saveOpportunityMiningConfig.mockReset();
  mocks.saveOpportunityMiningConfig.mockResolvedValue({ keywords: [] });
  mocks.invalidateQueries.mockReset();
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

function keywordInput(): HTMLInputElement {
  return container.querySelector('input[aria-label="挖掘关键词"]') as HTMLInputElement;
}

/** 页头的「挖掘范围」入口：文案是「未配置 · 点击设置」或「N 个关键词」。 */
function scopeButton(): HTMLButtonElement {
  return Array.from(container.querySelectorAll("button")).find((button) =>
    /未配置|个关键词/.test(button.textContent ?? ""),
  ) as HTMLButtonElement;
}

async function typeKeyword(input: HTMLInputElement, value: string): Promise<void> {
  await act(async () => {
    // React 盯的是 input 事件，直接赋值不会触发 onChange：走原型上的 value setter
    // 绕开 React 装在实例上的跟踪器，再派发 input 事件。
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(input, value);
    input.dispatchEvent(new Event("input", { bubbles: true }));
    await new Promise((resolve) => setTimeout(resolve, 0));
  });
}

async function pressKey(input: HTMLInputElement, key: string): Promise<void> {
  await act(async () => {
    input.dispatchEvent(new KeyboardEvent("keydown", { key, bubbles: true }));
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

  it("开始挖掘提交后失效列表与 mining 状态查询，桩提示已删除", async () => {
    mocks.miningConfig.keywords = ["针织面料"];
    mocks.startMining.mockResolvedValue({
      active: true,
      found: 0,
      error: null,
      lastRunAt: "2026-12-17T00:00:00.000Z",
    });
    render();
    await click(findButton("开始挖掘")!);

    expect(mocks.startMining).toHaveBeenCalled();
    expect(mocks.invalidateQueries).toHaveBeenCalledWith({ queryKey: ["opportunities"] });
    expect(mocks.invalidateQueries).toHaveBeenCalledWith({
      queryKey: ["opportunities", "mining"],
    });
    expect(container.textContent).not.toContain("挖掘任务已提交");
  });

  it("挖掘中：按钮变「挖掘中…」并禁用，进度条随 found 增长", () => {
    mocks.rows = [row("aa000001-0000-4000-8000-000000000001", "公司 A")];
    mocks.counts = { open: 1, mining: 1, converted: 0, ignored: 0 };
    mocks.mining = {
      active: true,
      found: 1,
      error: null,
      lastRunAt: "2026-12-17T00:00:00.000Z",
    };
    render();
    const button = findButton("挖掘中…") as HTMLButtonElement;
    expect(button).toBeDefined();
    expect(button.disabled).toBe(true);
    expect(container.querySelector('[role="progressbar"]')?.getAttribute("aria-valuenow")).toBe(
      "1",
    );
    expect(container.textContent).toContain("已发现 1 条");
  });

  it("结束有产出：绿色提示出现、待筛选刷新，8s 后自动消失", () => {
    vi.useFakeTimers();
    try {
      mocks.mining = {
        active: true,
        found: 2,
        error: null,
        lastRunAt: "2026-12-17T00:00:00.000Z",
      };
      render();
      mocks.mining = {
        active: false,
        found: 2,
        error: null,
        lastRunAt: "2026-12-17T00:00:00.000Z",
      };
      render();

      expect(container.textContent).toContain("本轮发现 2 条，已进入待筛选");
      expect(mocks.invalidateQueries).toHaveBeenCalledWith({
        queryKey: ["opportunities", "list", "all"],
      });
      act(() => {
        vi.advanceTimersByTime(8000);
      });
      expect(container.textContent).not.toContain("本轮发现 2 条");
    } finally {
      vi.useRealTimers();
    }
  });

  it("结束零产出：显示零产出文案，「调整挖掘范围」可打开配置面板", async () => {
    mocks.mining = {
      active: true,
      found: 0,
      error: null,
      lastRunAt: "2026-12-17T00:00:00.000Z",
    };
    render();
    mocks.mining = {
      active: false,
      found: 0,
      error: null,
      lastRunAt: "2026-12-17T00:00:00.000Z",
    };
    render();

    expect(container.textContent).toContain("本轮没有找到新线索，试试调整挖掘范围");
    await click(findButton("调整挖掘范围")!);
    expect(container.querySelector('[role="dialog"]')?.textContent).toContain(
      "先告诉小织去哪找线索",
    );
  });

  it("无配置错误码 → 打开配置面板，不弹通用错误条", async () => {
    mocks.miningConfig.keywords = ["针织面料"];
    mocks.startMining.mockRejectedValue(
      new ApiError(422, "MINING_NOT_CONFIGURED", "还没有配置挖掘关键词，请先设置挖掘范围"),
    );
    render();
    await click(findButton("开始挖掘")!);

    expect(container.querySelector('[role="dialog"]')?.textContent).toContain(
      "先告诉小织去哪找线索",
    );
    expect(container.textContent).not.toContain("商机操作失败");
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

  it("未配置关键词时点「开始挖掘」先弹配置面板，不发任务请求", async () => {
    mocks.miningConfig.keywords = [];
    render();
    await click(findButton("开始挖掘")!);

    expect(mocks.startMining).not.toHaveBeenCalled();
    const dialog = container.querySelector('[role="dialog"]');
    expect(dialog).not.toBeNull();
    expect(dialog?.getAttribute("aria-modal")).toBe("true");
    expect(dialog?.textContent).toContain("先告诉小织去哪找线索");
  });

  it("面板打开后焦点落在关键词输入框", async () => {
    mocks.miningConfig.keywords = [];
    render();
    await click(findButton("开始挖掘")!);
    expect(document.activeElement).toBe(keywordInput());
  });

  it("关键词回车 / 逗号成 chip，可删除", async () => {
    mocks.miningConfig.keywords = [];
    render();
    await click(findButton("开始挖掘")!);
    const input = keywordInput();

    await typeKeyword(input, "针织面料");
    await pressKey(input, "Enter");
    await typeKeyword(input, "越南采购商");
    await pressKey(input, ",");
    expect(container.textContent).toContain("针织面料");
    expect(container.textContent).toContain("越南采购商");

    await click(container.querySelector('[aria-label="关键词 针织面料，可删除"]')!);
    expect(container.textContent).not.toContain("针织面料");
    expect(container.textContent).toContain("越南采购商");
  });

  it("空提交被行内拦截，不发任何请求", async () => {
    mocks.miningConfig.keywords = [];
    render();
    await click(findButton("开始挖掘")!);
    await click(findButton("保存并开始挖掘")!);

    expect(container.textContent).toContain("至少填写 1 个挖掘关键词");
    expect(mocks.saveOpportunityMiningConfig).not.toHaveBeenCalled();
    expect(mocks.startMining).not.toHaveBeenCalled();
  });

  it("第 11 个关键词被行内拦截，不会带着超限的词保存", async () => {
    mocks.miningConfig.keywords = [];
    render();
    await click(findButton("开始挖掘")!);
    const input = keywordInput();
    for (let index = 0; index < 10; index += 1) {
      await typeKeyword(input, `词${index}`);
      await pressKey(input, "Enter");
    }
    await typeKeyword(input, "词10");
    await pressKey(input, "Enter");

    expect(container.textContent).toContain("挖掘关键词最多 10 个");
    await click(findButton("保存并开始挖掘")!);
    expect(mocks.saveOpportunityMiningConfig).not.toHaveBeenCalled();
  });

  it("「保存并开始挖掘」先存配置，再发这一轮挖掘请求", async () => {
    mocks.miningConfig.keywords = [];
    mocks.saveOpportunityMiningConfig.mockResolvedValue({ keywords: ["针织面料"] });
    render();
    await click(findButton("开始挖掘")!);
    const input = keywordInput();
    await typeKeyword(input, "针织面料");
    await pressKey(input, "Enter");
    await click(findButton("保存并开始挖掘")!);

    expect(mocks.saveOpportunityMiningConfig).toHaveBeenCalledWith({ keywords: ["针织面料"] });
    expect(mocks.startMining).toHaveBeenCalled();
    expect(container.querySelector('[role="dialog"]')).toBeNull();
  });

  it("取消与 Esc 关闭面板都不保存配置", async () => {
    mocks.miningConfig.keywords = [];
    render();
    await click(findButton("开始挖掘")!);
    await click(findButton("取消")!);
    expect(mocks.saveOpportunityMiningConfig).not.toHaveBeenCalled();
    expect(container.querySelector('[role="dialog"]')).toBeNull();

    await click(findButton("开始挖掘")!);
    await act(async () => {
      document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
    expect(mocks.saveOpportunityMiningConfig).not.toHaveBeenCalled();
    expect(container.querySelector('[role="dialog"]')).toBeNull();
  });

  it("页头 meta 显示关键词数量；有过 lastRunAt 才显示上次挖掘时间", () => {
    mocks.miningConfig.keywords = ["针织面料", "越南采购商"];
    render();
    expect(container.textContent).toContain("挖掘范围");
    expect(container.textContent).toContain("2 个关键词");
    expect(container.textContent).not.toContain("上次挖掘");

    mocks.mining = {
      active: false,
      found: 0,
      error: null,
      lastRunAt: "2026-12-17T02:12:00.000Z",
    };
    render();
    expect(container.textContent).toContain("上次挖掘");
  });

  it("页头 meta 可点开同一面板修改；无 convert 能力时保存按钮禁用", async () => {
    mocks.capabilities = ["opportunity.read"];
    mocks.miningConfig.keywords = [];
    render();
    expect((findButton("开始挖掘") as HTMLButtonElement).disabled).toBe(true);

    await click(scopeButton());
    const save = findButton("保存并开始挖掘") as HTMLButtonElement;
    expect(save).toBeDefined();
    expect(save.disabled).toBe(true);
  });
});
