import { renderToStaticMarkup } from "react-dom/server";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { describe, expect, it, vi } from "vitest";
import { SettingsSection } from "./settings-section";

vi.mock("next/link", () => ({
  default: ({
    children,
    scroll: _scroll,
    ...props
  }: {
    children: React.ReactNode;
    href: string;
    scroll?: boolean;
  }) => <a {...props}>{children}</a>,
}));
vi.mock("next/navigation", () => ({
  useSearchParams: () => new URLSearchParams(),
  useRouter: () => ({ replace: vi.fn() }),
}));
vi.mock("@/providers", () => ({
  useApi: () => ({
    codeRules: () => Promise.resolve({ rules: [] }),
    measureUnits: () => Promise.resolve({ weight: "G_M2", width: "CM" }),
  }),
}));
vi.mock("@/audit-log", () => ({
  AuditLogView: () => <div data-testid="audit-log">审计条目</div>,
}));
vi.mock("@/measure-units", () => ({
  useMeasureUnits: () => ({ weight: "G_M2", width: "CM" }),
}));
vi.mock("@/field-options-manager", () => ({
  FIELD_LABEL: { "sample.category": "样品品类" },
  FieldOptionsManager: () => null,
  useFieldOptions: () => ({ options: [], loading: false, error: null, reload: () => {} }),
}));
vi.mock("@/workspace-ia", () => ({ useWorkspaceIA: () => "new" }));

const TENANT = {
  name: "丰泽纺织",
  brand: null,
  slug: "fengze",
  currency: "CNY" as const,
  status: "ACTIVE",
  isolationMode: "SHARED_RLS",
};

const MEMBERSHIP = {
  id: "11111111-1111-4111-8111-111111111111",
  role: "OWNER" as const,
  dataScope: "ALL" as const,
  approvalLimitAmount: null,
};

function render(
  sectionKey: string,
  canManage = true,
  capabilities: string[] = ["settings.edit", "member.invite", "field_options.manage"],
): string {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return renderToStaticMarkup(
    <QueryClientProvider client={client}>
      <SettingsSection
        sectionKey={sectionKey}
        tenant={TENANT}
        membership={MEMBERSHIP}
        selfName="孙日中"
        email="sun@fengze.cn"
        capabilities={capabilities as never}
        canManage={canManage}
      />
    </QueryClientProvider>,
  );
}

/**
 * 分栏内容（WAN-446）。
 *
 * 旧结构把「计量单位 / 数据导入 / 审计日志 / 用量」四块同屏渲染在一张网格里，
 * 点子页签只换高亮与 URL（WAN-435 F-27）。现在四块各自独立成分栏。
 */
describe("设置分栏内容", () => {
  it("审计分栏只显示审计日志一块，不再与计量单位/数据导入/用量同屏", () => {
    const html = render("audit");
    expect(html).toContain("审计日志");
    expect(html).toContain("审计条目");
    expect(html).not.toContain("计量单位");
    expect(html).not.toContain("数据导入");
    expect(html).not.toContain("用量与订阅");
  });

  it("计量单位是独立分栏，且只此一块", () => {
    const html = render("units");
    expect(html).toContain("计量单位");
    expect(html).not.toContain("审计日志");
    expect(html).not.toContain("数据导入");
    expect(html).not.toContain("用量与订阅");
  });

  it("数据导入分栏只显示导入一块", () => {
    const html = render("import");
    expect(html).toContain("数据导入");
    expect(html).not.toContain("审计日志");
    expect(html).not.toContain("计量单位");
  });

  it("用量与订阅分栏只显示用量一块", () => {
    const html = render("billing");
    expect(html).toContain("本月 AI 用量");
    expect(html).not.toContain("审计日志");
    expect(html).not.toContain("计量单位");
  });

  it("字段选项页没有内嵌的编号规则跳转卡", () => {
    const html = render("fields");
    expect(html).not.toContain("打开编号规则");
    expect(html).not.toContain("/settings?section=codes");
  });

  it("权限一览是独立分栏：矩阵在这里，不再塞在成员页里", () => {
    const html = render("permissions");
    expect(html).toContain("权限一览");
    expect(html).toContain("可执行");
    // WAN-449：表头 scope + 勾/横线的可访问名，读屏才能念出「谁 × 能不能」。
    expect(html).toContain('scope="col"');
    expect(html).toContain('scope="row"');
    expect(html).toContain('aria-label="无此能力"');
    expect(html).toContain("老板");
  });

  it("没有调整权限的分栏是只读态：不渲染可写控件", () => {
    const html = render("units", false);
    expect(html).toContain("只读");
    expect(html).not.toContain("保存默认单位");
  });
});
