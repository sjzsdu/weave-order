import { renderToStaticMarkup } from "react-dom/server";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { InboundDrawer, closeInbound, openInbound } from "./inbound-drawer";

vi.mock("@/providers", () => ({ useApi: () => ({}) }));
// packages/core 里的 hooks 与 web 侧解析到两份 react-query 实例，
// 测试里不让它真的发请求：客户/样品列表在 SSR 阶段根本不会去取。
vi.mock("@weave-order/core", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@weave-order/core")>();
  return { ...actual, useCustomers: () => ({ data: [] }) };
});

function renderDrawer(): string {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return renderToStaticMarkup(
    <QueryClientProvider client={client}>
      <InboundDrawer />
    </QueryClientProvider>,
  );
}

/**
 * WAN-223：全局输入抽屉的三档形态。
 *
 * 抽屉是所有入口的落点：⌘K、浮标、面板、业务深链都从这里走。
 * 形态选错 = 用户看到的东西和预期不符，所以这里把三档都锁住。
 */
describe("全局输入抽屉", () => {
  beforeEach(() => {
    closeInbound();
  });

  it("默认不渲染任何东西", () => {
    expect(renderDrawer()).toBe("");
  });

  it("纯文字开轻量档：只有一个输入框和发送按钮", () => {
    openInbound({ text: "这款 220g 棉的要 500 米" });
    const html = renderDrawer();

    expect(html).toContain("这款 220g 棉的要 500 米");
    expect(html).toContain("发给小织");
    // 轻量档不摆附件区：用户没说要传图，就不该先看见上传控件。
    expect(html).not.toContain("拖入图片");
    expect(html).not.toContain("选择文件");
  });

  it("带附件自动开增强档：附件区与提交提示都在", () => {
    const file = new File(["x"], "名片.jpg", { type: "image/jpeg" });
    openInbound({ text: "这是名片", files: [file] });
    const html = renderDrawer();

    expect(html).toContain("拖入图片");
    expect(html).toContain("大图片会单独上传");
    expect(html).not.toContain("对象存储");
  });

  it("校对档只给理解卡，不再摆输入区", () => {
    openInbound({ mode: "review", inboundId: "inbound-1" });
    const html = renderDrawer();

    expect(html).toContain("看看小织理解得对不对");
    expect(html).toContain("再发一条");
    expect(html).not.toContain("拖入图片");
  });

  it("关掉之后不再占着屏幕", () => {
    openInbound({ text: "一句话" });
    expect(renderDrawer()).not.toBe("");

    closeInbound();
    expect(renderDrawer()).toBe("");
  });
});
