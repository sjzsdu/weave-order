import { renderToStaticMarkup } from "react-dom/server";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { describe, expect, it, vi } from "vitest";
import { InboundComposer } from "./inbound-composer";
import { XiaozhiAssistant } from "./xiaozhi-assistant";
import { XiaozhiPanel } from "./xiaozhi-panel";

vi.mock("next/navigation", () => ({
  useSearchParams: () => new URLSearchParams(),
  useRouter: () => ({ push: vi.fn() }),
  usePathname: () => "/xiaozhi",
}));

vi.mock("@/providers", () => ({ useApi: () => ({}) }));

// 收件箱有自己的状态测试（inbox-panel.test.tsx）；这里只验收小织面板本身的文案。
vi.mock("@/inbox-panel", () => ({ InboxPanel: () => null }));

const mocks = vi.hoisted(() => ({
  intentChannel: {
    items: [] as unknown[],
    isLoading: false,
    listError: null as string | null,
    submitting: false,
    submitError: null as string | null,
  },
}));

vi.mock("@weave-order/core", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@weave-order/core")>();
  return {
    ...actual,
    useCustomers: () => ({ data: [] }),
    useApprovals: () => ({ data: { items: [{ id: "a1" }] }, isLoading: false }),
    useIntentChannel: () => mocks.intentChannel,
  };
});

function render(node: React.ReactNode): string {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return renderToStaticMarkup(
    <QueryClientProvider client={client}>{node}</QueryClientProvider>,
  );
}

/**
 * WAN-223 文案验收：用户看到的界面上不许再出现工程术语。
 *
 * 「对象存储」「JSON」「不会猜」「确认并执行」这些词对纺织老板没有意义，
 * 只会让人怀疑自己用错了地方。锁死它们，防止下一轮改版又漏回来。
 */
const JARGON = ["对象存储", "不进 JSON", "不会猜", "统一输入", "自动判断", "确认并执行", "先理解再执行"];

describe("统一输入的文案", () => {
  it("整页输入区：说人话，不出现工程术语", () => {
    const file = new File(["x"], "名片.jpg", { type: "image/jpeg" });
    const html = render(<InboundComposer initialFiles={[file]} />);

    expect(html).toContain("小织来帮您处理");
    expect(html).toContain("识别不准的地方会留空，等您确认后再提交");
    expect(html).toContain("让系统自己认");
    expect(html).toContain("大图片会单独上传，不影响提交速度");
    for (const word of JARGON) {
      expect(html, `不该出现：${word}`).not.toContain(word);
    }
  });

  it("浮标：说人话，并且给出「更多选项」的下一站", () => {
    const html = render(<XiaozhiAssistant pendingCount={2} defaultOpen />);

    expect(html).toContain("小织来帮您处理");
    expect(html).toContain("识别不准的地方会留空，等您确认后再提交");
    expect(html).toContain("大图片会单独上传，不影响提交速度");
    expect(html).toContain("更多选项：打开小织面板");
    expect(html).toContain('href="/xiaozhi"');
    for (const word of JARGON) {
      expect(html, `不该出现：${word}`).not.toContain(word);
    }
  });

  it("小织面板：是工作台不是表单，看得见状态与记录", () => {
    const html = render(<XiaozhiPanel />);

    expect(html).toContain("小织在值守");
    expect(html).toContain("最近说过的话");
    expect(html).toContain("更多选项");
    // 面板第一屏不许摆「支持名片、面料标签、PDF」这类说明：
    // 用户第一次打开要的是「一句话就出发」。
    expect(html).not.toContain("拖入图片");
    for (const word of JARGON) {
      expect(html, `不该出现：${word}`).not.toContain(word);
    }
  });

  it("读失败要说读不出来，不能说成「还没有记录」", () => {
    mocks.intentChannel.listError = "服务暂时不可用";
    try {
      const html = render(<XiaozhiPanel />);
      expect(html).toContain("最近说过的话暂时读不出来");
      expect(html).not.toContain("还没有记录");
    } finally {
      mocks.intentChannel.listError = null;
    }
  });
});
