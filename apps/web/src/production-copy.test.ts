// @vitest-environment node
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

/**
 * WAN-404：工程术语散落在多屏。这里锁住每屏的可见文案，改回去一条就红。
 * 只查 JSX 文案，不查代码注释——注释本来就该说实现细节。
 */
const ROOT = new URL("../../..", import.meta.url);
const src = (path: string) =>
  readFileSync(new URL(`apps/web/${path}`, ROOT), "utf8")
    .replace(/\/\*[\s\S]*?\*\//g, "")
    .replace(/(^|[^:])\/\/.*$/gm, "$1");
const count = (haystack: string, needle: string) => haystack.split(needle).length - 1;

function check(path: string, banned: string[], wanted: string[]): void {
  const code = src(path);
  for (const term of banned) expect(code, `${path} 还在写：${term}`).not.toContain(term);
  for (const term of wanted) expect(code, `${path} 缺少：${term}`).toContain(term);
}

describe("生产界面文案与入口", () => {
  it("工作台说业务结果，不说执行器 / 服务端 / 投影", () => {
    check(
      "src/today-page.tsx",
      [
        "执行器已接入",
        "与服务端待办计数一致",
        "差异行标红，不截零",
        "后端投影事件",
        ">{card.action}<",
        ">{card.requiredCapability}<",
      ],
      ["小织实时跟进", "数量实时更新", "有差异一眼看清", "进展实时更新"],
    );
  });

  it("设置页用组织语言，权限键只留 tooltip", () => {
    // 页头只留「设置」+ 分栏名；「可管理 N 类」是给实现看的计数，已删（WAN-446）。
    check(
      "app/(desktop)/settings/page.tsx",
      [
        "设置 · 管理面",
        "个分栏可见",
        "没有可查看的设置分栏",
        "可管理 {sections.length} 类",
        "没有可管理的设置项",
      ],
      [],
    );
    // 分栏内容已从页面模块拆到 settings-section.tsx：Next 只允许页面模块导出页面本身。
    // WAN-447：工程术语不上屏——归一化算法、额度单位、字段键尾巴、实现口径提示全部换成业务语言。
    check(
      "app/(desktop)/settings/settings-section.tsx",
      [
        "NFKC",
        "billing.view",
        "weightUnit",
        "widthUnit",
        "1 credit ≈ 1,000 tokens",
        "意图额度",
        "字段键固定",
        "文本存原文",
        "整批原子",
        "0 行落库",
        "日常使用",
      ],
      ["这一栏当前只读", "重名选项按忽略大小写与多余空格自动合并", "本月已用", "要么全部成功"],
    );
    // 权限矩阵独立成分栏后，权限键仍然只能待在 tooltip 里。
    check(
      "app/(desktop)/settings/members-section.tsx",
      [
        "能力矩阵（只读）",
        "服务端能力表为准",
        "前端隐藏只减少误触",
        "<b>{capability}</b>",
        "不能授予 OWNER",
        "已加入的 OWNER",
        "仅旧版审批形态使用",
      ],
      ["调整成员需要老板或经理"],
    );
    check(
      "app/(desktop)/settings/permissions-section.tsx",
      ["能力矩阵（只读）", "服务端能力表为准", "前端隐藏只减少误触", "<b>{capability}</b>", "data-abbr"],
      [
        "权限一览",
        "按实际生效权限显示",
        "界面隐藏只减少误触，实际权限以这张表为准",
        'scope="col"',
        "无此能力",
      ],
    );
  });

  it("打印中心把机器码写成原因", () => {
    check(
      "src/print-drawer.tsx",
      [
        "全局抽屉 · 不占一级导航 · 任何页面可唤出",
        "失败必须显示机器可读原因",
        "原因取机器可读码",
        "失败原因取机器可读码",
      ],
      ["失败会写明原因", "常见原因：驱动未就绪 / 打印机卡纸 / 模板缺少字段"],
    );
  });

  it("小织面板不列工具目录、工具键、成员 UUID 与原始 JSON", () => {
    const code = src("src/xiaozhi-panel.tsx");
    check(
      "src/xiaozhi-panel.tsx",
      [
        "小织能做的事",
        "可用工具（",
        "未绑定客户/样品上下文",
        ">{tool.toolKey}<",
        ">{call.toolKey}<",
        ">{card.action}<",
        ">{card.requiredCapability}<",
        "待办 {card.assigneeId}",
        "转交给谁（成员账号 ID）",
      ],
      ["未指定客户或样品", "查看原始数据（排障用）", 'aria-label="转交给谁"'],
    );
    // 原始 payload 只允许放进折叠的排障视图，不能当正文直接渲染。
    const marker = code.indexOf("查看原始数据（排障用）");
    const start = code.lastIndexOf("<details", marker);
    const end = code.indexOf("</details>", marker);
    expect(start).toBeGreaterThan(-1);
    expect(code.slice(0, start)).not.toContain("JSON.stringify(card.payload");
    expect(code.slice(end)).not.toContain("JSON.stringify(card.payload");
    expect(code.slice(start, end)).toContain("JSON.stringify(card.payload");
  });

  it("问号图标指向真实帮助中心，不是设置页", () => {
    check(
      "src/desktop-shell.tsx",
      ['href="/settings" className="wx-icon-btn" aria-label="帮助与支持"'],
      ["href={HELP_CENTER_URL}", 'aria-label="帮助与支持"'],
    );
    expect(src("src/support.tsx")).toContain("/docs/faq.html");
  });

  it("客户页只留一组导入导出，标签写明格式", () => {
    const code = src("app/(desktop)/panorama/customers/page.tsx");
    expect(code).toContain("导入客户 CSV");
    expect(code).toContain("导出联系人 CSV");
    expect(count(code, "onClick={() => setImportOpen(true)}")).toBe(1);
    expect(count(code, "onClick={() => void exportContacts()}")).toBe(1);
  });
});
