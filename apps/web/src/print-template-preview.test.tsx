import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import type { PrintLabelPreview, PrintStaticPreview } from "@weave-order/schema";

// 控制 useQuery 的返回：每个用例先赋值再渲染。
let queryState: {
  data?: PrintStaticPreview | null;
  isLoading: boolean;
  isError: boolean;
  error: unknown;
} = { data: undefined, isLoading: true, isError: false, error: null };

vi.mock("@tanstack/react-query", () => ({
  useQuery: () => queryState,
}));
vi.mock("@/providers", () => ({
  useApi: () => ({ printTemplateStaticPreview: vi.fn() }),
}));

import { TemplatePreviewModal } from "./print-template-preview";

const render = (templateId: string | null) =>
  renderToStaticMarkup(
    <TemplatePreviewModal templateId={templateId} title="拣货单" onClose={() => {}} />,
  );

const htmlData: PrintStaticPreview = {
  templateId: "system/picking-list/classic",
  kind: "PICKING_LIST",
  name: "拣货单",
  scope: "SYSTEM",
  format: "HTML",
  pageSize: "A4",
  isSystem: true,
  html: "<html><body>{{#lines}}{{.}}{{/lines}}</body></html>",
  text: null,
  labelPreview: null,
};

const labelData: PrintStaticPreview = {
  templateId: "system/box-label/zpl",
  kind: "BOX_LABEL",
  name: "箱唛",
  scope: "SYSTEM",
  format: "ZPL",
  pageSize: "100x100",
  isSystem: true,
  html: null,
  text: "^XA^XZ",
  labelPreview: {
    width: 800,
    height: 800,
    elements: [{ type: "rect", x: 0, y: 0, width: 800, height: 800 }],
  } as PrintLabelPreview,
};

describe("P0-1：系统模板只读预览", () => {
  it("HTML 模板走 sandbox='' iframe，禁脚本防 XSS，并标注系统只读", () => {
    queryState = { data: htmlData, isLoading: false, isError: false, error: null };
    const html = render("system/picking-list/classic");
    expect(html).toContain('sandbox=""');
    expect(html).toContain("{{#lines}}");
    expect(html).toContain("系统内置 · 只读");
    // 只读：无编辑 / 保存 / 发布入口。
    expect(html).not.toMatch(/发布|保存草稿|编辑版式/);
  });

  it("ZPL/TSPL 模板走 canvas 画图元，不只是贴指令文本", () => {
    queryState = { data: labelData, isLoading: false, isError: false, error: null };
    const html = render("system/box-label/zpl");
    expect(html).toContain("<canvas");
    expect(html).toContain("800×800");
  });

  it("加载态不渲染 iframe/canvas", () => {
    queryState = { data: undefined, isLoading: true, isError: false, error: null };
    const html = render("system/picking-list/classic");
    expect(html).toContain("正在渲染版式");
    expect(html).not.toContain("<canvas");
    expect(html).not.toContain("sandbox");
  });

  it("读失败给出可读错误而不是白屏", () => {
    queryState = {
      data: undefined,
      isLoading: false,
      isError: true,
      error: new Error("boom"),
    };
    const html = render("system/picking-list/classic");
    expect(html).toContain("版式读不到");
    expect(html).toContain("boom");
  });

  it("templateId 为 null 时不渲染任何内容", () => {
    queryState = { data: undefined, isLoading: true, isError: false, error: null };
    expect(render(null)).toBe("");
  });
});
