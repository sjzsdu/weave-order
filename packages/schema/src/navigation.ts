import type { Capability } from "./capabilities";

/**
 * 导航的唯一事实源：菜单项 → 所需能力。
 *
 * 为什么放 `packages/schema` 而不是前端：菜单可见性与后端 403 必须由同一份能力集合
 * 投影出来。页面各自写 `role === "..."` 时，加一个角色或调一条权限就必然出现
 * 「前端藏了后端还能调」或「有权限但找不到入口」。这里只放纯数据 + 纯函数，
 * 桌面端、移动端与未来的设置页共用。
 */

export interface NavItem {
  href: string;
  label: string;
  /** 快捷键数字（⌘1…），仅一级入口使用。 */
  key?: string;
  hint?: string;
  /** 缺省 = 所有 ACTIVE 成员可见。 */
  requiredCapability?: Capability;
}

/** 桌面一级入口。快捷键顺序与 WAN-174 §4.1 一致。 */
export const PRIMARY_NAV: readonly NavItem[] = [
  { href: "/today", label: "工作台", key: "1", hint: "⌘1" },
  { href: "/approvals", label: "审批", key: "2", hint: "⌘2", requiredCapability: "quote.approve" },
  { href: "/panorama", label: "业务", key: "3", hint: "⌘3" },
  { href: "/logs", label: "日志", key: "4", hint: "⌘4", requiredCapability: "audit.read.own" },
];

/**
 * 业务二级导航。
 *
 * 路由保持 `/panorama/*`（WAN-174 §4.1）：已分享的客户/报价深链是真实资产，
 * 不能为了 URL 好看而引入 `/business/*` 与双向重定向。
 */
export const BUSINESS_NAV: readonly NavItem[] = [
  { href: "/panorama", label: "概览" },
  { href: "/panorama/customers", label: "客户" },
  { href: "/panorama/samples", label: "样品" },
  { href: "/panorama/quotes", label: "报价", requiredCapability: "quote.workbench.view" },
  { href: "/panorama/orders", label: "订单", requiredCapability: "panorama.orders.view" },
  { href: "/panorama/receivables", label: "应收", requiredCapability: "receivable.read" },
];

/**
 * 设置页的一个分栏。
 *
 * `key` 就是 `?section=` 的值：老深链（同事发过来的链接）必须继续能打开，
 * 所以键名只增不改——改了就等于让历史链接失效。
 */
export interface SettingsNavItem {
  /** `?section=` 键（深链用）。 */
  key: string;
  /** 分栏名：左栏项与页头 h1 共用同一份。 */
  label: string;
  /**
   * 能**调整**这一栏所需的能力。
   *
   * 缺它时左栏照常列出该分栏（隐藏会让用户以为功能不存在，WAN-446），
   * 进入后显示只读态。缺省 = 所有人都能调整（只读型分栏，如权限一览）。
   */
  manageCapability?: Capability;
}

/** 设置页左栏的一组：组小标题 + 组内分栏。 */
export interface SettingsNavGroup {
  /** 组标识：只用于渲染与测试，不进 URL。 */
  key: string;
  /** 组小标题（组织 / 业务配置 / 小织 / 数据）。 */
  label: string;
  /** 组内分栏，按展示顺序。 */
  items: readonly SettingsNavItem[];
}

/**
 * 设置页左栏：一层直达 13 个分栏，分四组小标题（WAN-446）。
 *
 * 为什么不再「组按钮 + 子页签」两层：旧结构把 12 个分栏压在 3 个组按钮后面，
 * 「数据与安全」四块同屏渲染、切页签只变高亮（WAN-435 F-02/F-27）。
 * 现在一次点击只换 `?section=`，没有第二层。
 */
export const SETTINGS_NAV_GROUPS: readonly SettingsNavGroup[] = [
  {
    key: "org",
    label: "组织",
    items: [
      { key: "organization", label: "组织资料", manageCapability: "settings.edit" },
      { key: "members", label: "成员与权限", manageCapability: "member.invite" },
      // 权限一览是参考表，人人可读：没有「谁能改」这回事。
      { key: "permissions", label: "权限一览" },
    ],
  },
  {
    key: "business",
    label: "业务配置",
    items: [
      { key: "fields", label: "字段选项", manageCapability: "field_options.manage" },
      { key: "units", label: "计量单位", manageCapability: "settings.edit" },
      { key: "codes", label: "编号规则", manageCapability: "settings.edit" },
      { key: "print", label: "打印与外设", manageCapability: "settings.edit" },
    ],
  },
  {
    key: "agent",
    label: "小织",
    items: [
      { key: "input", label: "输入与识别", manageCapability: "settings.edit" },
      { key: "agent", label: "小织会话", manageCapability: "settings.edit" },
      { key: "model", label: "小织模型", manageCapability: "settings.edit" },
    ],
  },
  {
    key: "data",
    label: "数据",
    items: [
      { key: "import", label: "数据导入", manageCapability: "data.import" },
      { key: "audit", label: "审计日志", manageCapability: "audit.read.own" },
      { key: "billing", label: "用量与订阅", manageCapability: "billing.view" },
    ],
  },
];

/** 设置页全部分栏（组顺序 + 组内顺序），扁平后按 `?section=` 键索引。 */
export const SETTINGS_NAV_ITEMS: readonly SettingsNavItem[] = SETTINGS_NAV_GROUPS.flatMap(
  (group) => group.items,
);

/**
 * 设置页分栏的 `NavItem` 视图：给通用导航工具（按能力过滤、深链 href）用。
 *
 * `requiredCapability` 在这里表示「能调整这一栏」——设置页左栏不再按能力隐藏分栏，
 * 缺能力时进分栏看到的是只读态。
 */
export const SETTINGS_SECTIONS: readonly NavItem[] = SETTINGS_NAV_ITEMS.map((item) => ({
  href: `/settings?section=${item.key}`,
  label: item.label,
  requiredCapability: item.manageCapability,
}));

/**
 * 按能力过滤导航项。缺默认能力即全员可见，**不做角色判断**。
 * 传入的 `capabilities` 必须是服务端 `/api/auth/me` 下发的同一份能力集合。
 */
export function visibleNav(
  items: readonly NavItem[],
  capabilities: readonly Capability[],
): NavItem[] {
  return items.filter(
    (item) =>
      item.requiredCapability === undefined || capabilities.includes(item.requiredCapability),
  );
}
