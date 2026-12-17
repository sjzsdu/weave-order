import type { Capability } from "@weave-order/schema";

/**
 * 桌面外壳导航的唯一事实源（WAN-421 / s-016 §1）。
 *
 * 抽成纯数据模块是为了让侧栏分组、快捷键与面包屑可被单测直接覆盖，
 * 不必渲染 DesktopShell 这一heavyweight 客户端组件。角色可见性仍由
 * `visibleNav` 按能力投影，这里不写任何角色判断。
 */

export type SidebarItem = {
  href: string;
  label: string;
  icon: string;
  count?: string;
  requiredCapability?: Capability;
};

/** 顶层入口。事项已移除，快捷键随一级入口重排为 ⌘1/⌘2。 */
export const SIDEBAR_TOP: readonly SidebarItem[] = [
  { href: "/workbench", label: "工作台", icon: "workbench" },
  { href: "/xiaozhi", label: "小织", icon: "xiaozhi" },
];

/** 基础资料：商机与样品/客户是报价、订单的被引用方。 */
export const SIDEBAR_RESOURCES: readonly SidebarItem[] = [
  { href: "/panorama/opportunities", label: "商机", icon: "opportunities" },
  { href: "/panorama/customers", label: "客户", icon: "customers" },
  { href: "/panorama/samples", label: "样品", icon: "samples" },
  { href: "/resources/templates", label: "模板", icon: "templates" },
];

/** 上层单据：引用客户与样品，权限键原样保留。 */
export const SIDEBAR_TRADE: readonly SidebarItem[] = [
  {
    href: "/panorama/quotes",
    label: "报价",
    icon: "quotes",
    requiredCapability: "quote.workbench.view",
  },
  {
    href: "/panorama/orders",
    label: "订单",
    icon: "orders",
    requiredCapability: "panorama.orders.view",
  },
];

export const SIDEBAR_SETTINGS: readonly SidebarItem[] = [
  { href: "/settings", label: "工作区", icon: "settings" },
];

/** 组顺序：顶层（无标题）→ 资源 → 交易 → 设置。 */
export const SIDEBAR_GROUPS: readonly {
  label: string;
  items: readonly SidebarItem[];
}[] = [
  { label: "", items: SIDEBAR_TOP },
  { label: "资源", items: SIDEBAR_RESOURCES },
  { label: "交易", items: SIDEBAR_TRADE },
  { label: "设置", items: SIDEBAR_SETTINGS },
];

/** 移动端底部导航：事项移除后为 4 项。 */
export const MOBILE_NAV: readonly { href: string; label: string }[] = [
  { href: "/workbench", label: "工作台" },
  { href: "/xiaozhi", label: "小织" },
  { href: "/resources", label: "资源" },
  { href: "/settings", label: "设置" },
];

/** ⌘/Ctrl 数字键：⌘1 工作台、⌘2 小织；⌘, 保留给设置。 */
export const SHORTCUTS: Readonly<Record<string, string>> = {
  "1": "/workbench",
  "2": "/xiaozhi",
  ",": "/settings",
};

const CRUMB_ROOTS: Record<string, string> = {
  workbench: "工作台",
  xiaozhi: "工作台",
  inbound: "工作台",
  panorama: "工作台",
  resources: "工作台",
  approvals: "工作台",
  logs: "工作台",
  shipping: "工作台",
  receivables: "客户",
  settings: "设置",
};

const CRUMB_CHILD_LABELS: Record<string, string> = {
  customers: "客户",
  samples: "样品",
  quotes: "报价",
  orders: "订单",
  receivables: "应收",
  templates: "模板",
};

/** 面包屑（事项段已移除：/items 统一 307 到 /workbench，不会走到这里）。 */
export function breadcrumbFor(pathname: string): string[] {
  const parts = pathname.split("/").filter(Boolean);
  const [first, second] = parts;
  if (!first) return ["工作台"];
  const root = CRUMB_ROOTS[first] ?? first;

  if (first === "panorama" && second === "receivables") return ["客户", "应收"];
  if (first === "panorama" && second) {
    return [root, CRUMB_CHILD_LABELS[second] ?? second];
  }
  if (first === "resources") {
    return [root, second ? (CRUMB_CHILD_LABELS[second] ?? second) : "资源概览"];
  }
  if (first === "xiaozhi") return [root, "小织"];
  if (first === "inbound") return [root, "输入"];
  if (first === "shipping") return [root, "订单", "发货"];
  if (!second) return [root];
  return [root, CRUMB_CHILD_LABELS[second] ?? second];
}
