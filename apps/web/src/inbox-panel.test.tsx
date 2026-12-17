import { renderToStaticMarkup } from "react-dom/server";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { InboxPanel } from "./inbox-panel";

vi.mock("@/providers", () => ({ useApi: () => ({}) }));

interface InboxQueryState {
  data: unknown[] | undefined;
  isLoading: boolean;
  isFetching: boolean;
  isError: boolean;
  error: unknown;
  refetch: () => void;
}

interface HandleState {
  mutate: () => void;
  reset: () => void;
  isPending: boolean;
  isError: boolean;
  error: unknown;
}

const state = vi.hoisted(() => {
  const inbox: InboxQueryState = {
    data: [],
    isLoading: false,
    isFetching: false,
    isError: false,
    error: null,
    refetch: vi.fn(),
  };
  const handle: HandleState = {
    mutate: vi.fn(),
    reset: vi.fn(),
    isPending: false,
    isError: false,
    error: null,
  };
  return { canView: true, inbox, handle };
});

vi.mock("@weave-order/core", () => ({
  useCapability: () => state.canView,
  useInbox: () => state.inbox,
  useHandleMessage: () => state.handle,
}));

function render(): string {
  return renderToStaticMarkup(<InboxPanel />);
}

beforeEach(() => {
  state.canView = true;
  state.inbox = {
    data: [],
    isLoading: false,
    isFetching: false,
    isError: false,
    error: null,
    refetch: vi.fn(),
  };
  state.handle = {
    mutate: vi.fn(),
    reset: vi.fn(),
    isPending: false,
    isError: false,
    error: null,
  };
});

function message(overrides: Record<string, unknown> = {}) {
  return {
    id: "cccccccc-cccc-4ccc-8ccc-cccccccccccc",
    eventId: "dddddddd-dddd-4ddd-8ddd-dddddddddddd",
    customerId: "22222222-2222-4222-8222-222222222222",
    customerName: "杭州青禾服饰",
    itemId: "44444444-4444-4444-8444-444444444444",
    itemStage: "正在核对价格",
    lineIndex: null,
    message: "这款能不能再给个阶梯价？",
    createdAt: "2026-12-05T09:00:00.000Z",
    handledAt: null,
    canHandle: true,
    ...overrides,
  };
}

/**
 * 收件箱四种状态必须分得开：读失败不能伪装成「没有留言」，
 * 空态不能伪装成加载中，否则用户不知道该重试还是确实没人问。
 */
describe("客户留言收件箱", () => {
  it("无报价写权限：不渲染入口，也不发一个必然 403 的请求", () => {
    state.canView = false;
    expect(render()).toBe("");
    state.canView = true;
  });

  it("加载中：说正在读，不说没有留言", () => {
    state.inbox = { ...state.inbox, data: undefined, isLoading: true };
    const html = render();
    expect(html).toContain("正在读取客户留言");
    expect(html).not.toContain("暂时没有待处理的客户留言");
  });

  it("空态：明确告诉用户留言会从哪里来", () => {
    state.inbox = { ...state.inbox, data: [], isLoading: false };
    const html = render();
    expect(html).toContain("暂时没有待处理的客户留言");
    expect(html).toContain("客户在报价链接里提问后");
  });

  it("读失败：说读不出来并给重试，不说没有留言", () => {
    state.inbox = {
      ...state.inbox,
      data: undefined,
      isLoading: false,
      isError: true,
      error: new Error("网络不通"),
    };
    const html = render();
    expect(html).toContain("收件箱暂时读不出来");
    expect(html).toContain("网络不通");
    expect(html).toContain("重试");
    expect(html).not.toContain("暂时没有待处理的客户留言");
    state.inbox = { ...state.inbox, isError: false, error: null };
  });

  it("有留言：客户、正文、工作台跳转与「标记已处理」都在", () => {
    state.inbox = { ...state.inbox, data: [message()], isLoading: false };
    const html = render();
    expect(html).toContain("杭州青禾服饰");
    expect(html).toContain("这款能不能再给个阶梯价？");
    expect(html).toContain('href="/workbench"');
    expect(html).not.toContain("/items/");
    expect(html).toContain("正在核对价格");
    expect(html).toContain("标记已处理");
    expect(html).toContain("1 条待处理");
  });

  it("非收件人：行只读，不给一个点了必 403 的按钮", () => {
    state.inbox = { ...state.inbox, data: [message({ canHandle: false })] };
    const html = render();
    expect(html).toContain("仅收件人可标记");
    expect(html).not.toContain("标记已处理");
  });

  it("长留言默认折叠为摘要，可展开看全文", () => {
    state.inbox = {
      ...state.inbox,
      data: [message({ message: "这是一条很长的客户留言。".repeat(8) })],
    };
    const html = render();
    expect(html).toContain("line-clamp-2");
    expect(html).toContain("看全文");
  });
});
