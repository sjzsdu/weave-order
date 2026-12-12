// @vitest-environment node
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

/**
 * WAN-404：走查发现的工程术语不是「一处写错」，而是同一类表达散落在多屏。
 * 这里锁住每屏的可见文案：改回去一条就会红，不需要靠人再走查一遍。
 *
 * 只检查 JSX 文案，不检查代码注释——注释写给维护者，本来就该说实现细节。
 */
const REPO_ROOT = new URL("../../..", import.meta.url);

function stripComments(source: string): string {
  return source.replace(/\/\*[\s\S]*?\*\//g, "").replace(/(^|[^:])\/\/.*$/gm, "$1");
}

function source(relativePath: string): string {
  return stripComments(readFileSync(new URL(relativePath, REPO_ROOT), "utf8"));
}

function occurrences(haystack: string, needle: string): number {
  return haystack.split(needle).length - 1;
}

describe("工作台文案：说业务结果，不说实现机制", () => {
  const code = source("apps/web/src/today-page.tsx");

  it("不出现四项走查原文", () => {
    for (const jargon of [
      "执行器已接入",
      "与服务端待办计数一致",
      "差异行标红，不截零",
      "后端投影事件",
      ">{card.action}<",
      ">{card.requiredCapability}<",
    ]) {
      expect(code, `工作台还在写：${jargon}`).not.toContain(jargon);
    }
  });

  it("改成用户看得懂的结果语言", () => {
    for (const copy of ["小织实时跟进", "数量实时更新", "有差异一眼看清", "进展实时更新"]) {
      expect(code, `工作台缺少改写文案：${copy}`).toContain(copy);
    }
  });
});

describe("设置页文案：权限键只留在 tooltip", () => {
  const settingsPage = source("apps/web/app/(desktop)/settings/page.tsx");
  const membersSection = source("apps/web/app/(desktop)/settings/members-section.tsx");

  it("页头与空态不写「管理面 / 分栏可见」", () => {
    for (const jargon of ["设置 · 管理面", "个分栏可见", "没有可查看的设置分栏"]) {
      expect(settingsPage, `设置页还在写：${jargon}`).not.toContain(jargon);
    }
    expect(settingsPage).toContain("组织与成员设置");
    expect(settingsPage).toContain("没有可管理的设置项");
  });

  it("能力矩阵不把 `customer.write` 这类键当主标签", () => {
    for (const jargon of [
      "能力矩阵（只读）",
      "服务端能力表为准",
      "前端隐藏只减少误触",
      "<b>{capability}</b>",
    ]) {
      expect(membersSection, `权限区还在写：${jargon}`).not.toContain(jargon);
    }
    for (const copy of ["权限一览", "按实际生效权限显示", "看不到入口，不代表没有权限"]) {
      expect(membersSection, `权限区缺少改写文案：${copy}`).toContain(copy);
    }
  });
});

describe("打印中心文案：错误说人话，码留开发者视图", () => {
  const code = source("apps/web/src/print-drawer.tsx");

  it("不出现「机器可读 / 全局抽屉」这类实现语言", () => {
    for (const jargon of [
      "全局抽屉 · 不占一级导航 · 任何页面可唤出",
      "失败必须显示机器可读原因",
      "原因取机器可读码",
      "失败原因取机器可读码",
    ]) {
      expect(code, `打印中心还在写：${jargon}`).not.toContain(jargon);
    }
  });

  it("失败原因写成业务语言", () => {
    expect(code).toContain("失败会写明原因");
    expect(code).toContain("常见原因：驱动未就绪 / 打印机卡纸 / 模板缺少字段");
  });
});

describe("小织面板文案：能力写人话，不列原始工具键", () => {
  const code = source("apps/web/src/xiaozhi-panel.tsx");

  it("不出现四项走查原文", () => {
    for (const jargon of [
      "可用工具（",
      "未绑定客户/样品上下文",
      ">{tool.toolKey}<",
      ">{call.toolKey}<",
      ">{card.action}<",
      ">{card.requiredCapability}<",
    ]) {
      expect(code, `小织面板还在写：${jargon}`).not.toContain(jargon);
    }
  });

  it("空上下文与能力数改成用户语言", () => {
    expect(code).toContain("小织能做的事（");
    expect(code).toContain("未指定客户或样品");
  });
});

describe("帮助入口不再指向设置", () => {
  const code = source("apps/web/src/desktop-shell.tsx");
  const support = source("apps/web/src/support.tsx");

  it("问号图标指向真实帮助中心，而不是工作区设置", () => {
    expect(code).not.toContain('href="/settings" className="wx-icon-btn" aria-label="帮助与支持"');
    expect(code).toContain("href={HELP_CENTER_URL}");
    expect(code).toContain('aria-label="帮助与支持"');
    expect(support).toContain("/docs/faq.html");
  });
});

describe("客户页只保留一组导入导出入口", () => {
  const code = source("apps/web/app/(desktop)/panorama/customers/page.tsx");

  it("页头标签写明对象与格式", () => {
    expect(code).toContain("导入客户 CSV");
    expect(code).toContain("导出联系人 CSV");
  });

  it("导入、导出各只有一个按钮入口", () => {
    expect(occurrences(code, "onClick={() => setImportOpen(true)}")).toBe(1);
    expect(occurrences(code, "onClick={() => void exportContacts()}")).toBe(1);
  });
});
