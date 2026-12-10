/** 金额/百分比/状态格式化；所有金额输入都是整数分。 */
export function money(cents: number, currency = "CNY"): string {
  const sign = cents < 0 ? "-" : "";
  const absolute = Math.abs(cents) / 100;
  const formatted = absolute.toLocaleString("zh-CN", {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  });
  const symbol =
    currency === "CNY" ? "¥" : currency === "USD" ? "$" : currency === "HKD" ? "HK$" : "€";
  return `${sign}${symbol}${formatted}`;
}

/** 表格里的整数金额（效果图 MRR / 席位费都不带小数位）。 */
export function moneyShort(cents: number, currency = "CNY"): string {
  const sign = cents < 0 ? "-" : "";
  const formatted = (Math.abs(cents) / 100).toLocaleString("zh-CN", {
    maximumFractionDigits: 0,
  });
  const symbol =
    currency === "CNY" ? "¥" : currency === "USD" ? "$" : currency === "HKD" ? "HK$" : "€";
  return `${sign}${symbol}${formatted}`;
}

export function wan(cents: number): string {
  return `¥${(cents / 1_000_000).toFixed(1)} 万`;
}

export function percent(value: number): string {
  return `${(value * 100).toFixed(1)}%`;
}

export function bps(value: number): string {
  return `${(value / 100).toFixed(2)}%`;
}

/**
 * 管理端统一展示时区。
 *
 * 这些格式化函数既在服务端组件里跑（Node 进程默认 UTC），也在客户端组件里跑
 * （浏览器本地时区），不显式指定 timeZone 时两边结果会差 8 小时。运营只在国内，
 * 统一按北京时间展示；将来若有海外运营，再改成按用户时区在客户端格式化。
 */
export const ADMIN_TIME_ZONE = "Asia/Shanghai";
export const ADMIN_TIME_ZONE_LABEL = "北京时间（UTC+8）";

function parse(value: string | null | undefined): Date | null {
  if (!value) return null;
  const parsed = new Date(value);
  return Number.isNaN(parsed.getTime()) ? null : parsed;
}

export function date(value: string | null | undefined): string {
  const parsed = parse(value);
  if (!parsed) return "—";
  return parsed.toLocaleString("zh-CN", {
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    hourCycle: "h23",
    timeZone: ADMIN_TIME_ZONE,
  });
}

export function day(value: string | null | undefined): string {
  const parsed = parse(value);
  if (!parsed) return "—";
  return parsed.toLocaleDateString("zh-CN", {
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    timeZone: ADMIN_TIME_ZONE,
  });
}

/** 效果图里的日期写法：2027-03-01（北京时间日历日）。 */
export function isoDay(value: string | null | undefined): string {
  const parsed = parse(value);
  if (!parsed) return "—";
  const parts = new Intl.DateTimeFormat("en-CA", {
    timeZone: ADMIN_TIME_ZONE,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).formatToParts(parsed);
  const get = (type: string) => parts.find((part) => part.type === type)?.value ?? "";
  return `${get("year")}-${get("month")}-${get("day")}`;
}

/**
 * 审计目标引用的短码。控制面审计的 targetId 是 UUID，效果图里用 T-0017 / INV-0874
 * 这类短码；这里取前 8 位短码，避免整串 UUID 撑破时间线与 tag。
 */
export function shortRef(value: string | null | undefined, fallback = "—"): string {
  if (!value) return fallback;
  return value.length > 8 ? `${value.slice(0, 8)}…` : value;
}

/** 平台角色的短标签：复核队列表格里空间有限（效果图用 p-owner / p-risk）。 */
export const ROLE_SHORT_LABEL: Record<string, string> = {
  platform_owner: "p-owner",
  platform_finance: "p-finance",
  platform_support: "p-support",
  platform_ops: "p-ops",
  platform_risk: "p-risk",
  platform_readonly: "p-readonly",
};

/** 北京时间下的当月区间（YYYY-MM-DD），避免月初/月末在 UTC 与本地时区之间错位。 */
export function currentMonthRange(now = new Date()): { start: string; end: string } {
  const parts = new Intl.DateTimeFormat("en-US", {
    timeZone: ADMIN_TIME_ZONE,
    year: "numeric",
    month: "2-digit",
  }).formatToParts(now);
  const year = Number(parts.find((part) => part.type === "year")?.value);
  const month = Number(parts.find((part) => part.type === "month")?.value);
  const lastDay = new Date(Date.UTC(year, month, 0)).getUTCDate();
  const mm = String(month).padStart(2, "0");
  return { start: `${year}-${mm}-01`, end: `${year}-${mm}-${String(lastDay).padStart(2, "0")}` };
}

export const TENANT_STATUS_LABEL: Record<string, string> = {
  TRIAL: "试用",
  ACTIVE: "正式",
  OVERDUE: "逾期",
  SUSPENDED: "已暂停",
  CANCELLED: "已注销",
};

export const INVOICE_STATUS_LABEL: Record<string, string> = {
  DRAFT: "草稿",
  ISSUED: "已开具",
  PAID: "已回款",
  OVERDUE: "逾期",
  VOID: "已作废",
  RED_FLUSH: "已红冲",
};

export const APPROVAL_STATUS_LABEL: Record<string, string> = {
  PENDING: "待复核",
  APPROVED: "已通过",
  REJECTED: "已拒绝",
  EXPIRED: "已过期",
  EXECUTED: "已执行",
};

export const APPROVAL_ACTION_LABEL: Record<string, string> = {
  TENANT_PURGE: "注销租户",
  TENANT_FORCE_PLAN: "强制改套餐/合同价",
  PRICE_CHANGE: "价格表生效",
  TAX_CHANGE: "调整开票税率",
  INVOICE_VOID: "发票红冲",
  BREAK_GLASS: "Break-glass 只读授权",
};

export const ROLE_LABEL: Record<string, string> = {
  platform_owner: "平台 Owner",
  platform_finance: "平台财务",
  platform_support: "平台客服",
  platform_ops: "平台运维",
  platform_readonly: "只读",
};

/** 控制面区域码：租户列表展示用，与开通表单的下拉一致。 */
export const REGION_LABEL: Record<string, string> = {
  "cn-east": "华东",
  "cn-north": "华北",
  "cn-south": "华南",
  hk: "香港",
};

/** 效果图里的状态 pill：ACTIVE 绿、TRIAL 蓝、OVERDUE 红、其余中性灰。 */
export function tenantPillClass(status: string): string {
  switch (status) {
    case "ACTIVE":
      return "pill active";
    case "TRIAL":
      return "pill trial";
    case "OVERDUE":
      return "pill overdue";
    default:
      return "pill paused";
  }
}

/** 列表页右上角的快照时间（MM-DD HH:mm，北京时间）。 */
export function snapshotTime(now = new Date()): string {
  const parts = new Intl.DateTimeFormat("en-US", {
    timeZone: ADMIN_TIME_ZONE,
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    hourCycle: "h23",
  }).formatToParts(now);
  const get = (type: string) => parts.find((part) => part.type === type)?.value ?? "";
  return `${get("month")}-${get("day")} ${get("hour")}:${get("minute")}`;
}

/** 逾期天数：按北京时间日历日算，最少 0 天。 */
export function overdueDays(dueAt: string | null | undefined, now = new Date()): number {
  if (!dueAt) return 0;
  const due = new Date(dueAt);
  if (Number.isNaN(due.getTime())) return 0;
  const dayOf = (value: Date) => {
    const parts = new Intl.DateTimeFormat("en-CA", {
      timeZone: ADMIN_TIME_ZONE,
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
    }).format(value);
    return Date.parse(`${parts}T00:00:00Z`);
  };
  const days = Math.round((dayOf(now) - dayOf(due)) / 86_400_000);
  return days > 0 ? days : 0;
}

export function statusClass(status: string): string {
  switch (status) {
    case "ACTIVE":
    case "PAID":
    case "EXECUTED":
    case "APPROVED":
    case "OPEN":
      return "badge badge-ok";
    case "TRIAL":
    case "DRAFT":
    case "PENDING":
      return "badge badge-warn";
    case "OVERDUE":
    case "ISSUED":
      return "badge badge-warn";
    case "SUSPENDED":
    case "RED_FLUSH":
    case "REJECTED":
    case "EXPIRED":
    case "CANCELLED":
      return "badge badge-danger";
    default:
      return "badge";
  }
}
