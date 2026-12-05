import type { Currency, Unit } from "@weave-order/schema";

const CURRENCY_SYMBOL: Record<Currency, string> = {
  CNY: "¥",
  USD: "$",
  EUR: "€",
  HKD: "HK$",
};

/** 金额只以整数分进入前端；展示时才转元，且固定两位小数。 */
export function formatMoney(amountCents: number, currency: Currency = "CNY"): string {
  const symbol = CURRENCY_SYMBOL[currency];
  const negative = amountCents < 0;
  const abs = Math.abs(Math.trunc(amountCents));
  const yuan = Math.floor(abs / 100);
  const cents = abs % 100;
  const grouped = yuan.toString().replace(/\B(?=(\d{3})+(?!\d))/g, ",");
  return `${negative ? "-" : ""}${symbol}${grouped}.${cents.toString().padStart(2, "0")}`;
}

/** 大额卡片只显示整数元，避免小数噪音。 */
export function formatMoneyShort(amountCents: number, currency: Currency = "CNY"): string {
  return formatMoney(amountCents, currency).replace(/\.00$/, "");
}

/** 单价：元 + 两位小数（15.20 元/米）。 */
export function formatUnitPrice(amountCents: number, currency: Currency = "CNY"): string {
  return `${formatMoney(amountCents, currency)}`;
}

export function relativeTime(iso: string, now: Date = new Date()): string {
  const target = new Date(iso).getTime();
  if (!Number.isFinite(target)) return "";
  const diffMs = now.getTime() - target;
  const minutes = Math.floor(diffMs / 60_000);
  if (minutes < 1) return "刚刚";
  if (minutes < 60) return `${minutes} 分钟前`;
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return `${hours} 小时前`;
  const days = Math.floor(hours / 24);
  if (days < 30) return `${days} 天前`;
  return new Date(iso).toLocaleDateString("zh-CN");
}

export function shortDate(iso: string): string {
  const date = new Date(iso);
  if (!Number.isFinite(date.getTime())) return "";
  return `${date.getMonth() + 1}/${date.getDate()}`;
}

/** 待办页问候：只说时段，不带姓名（姓名要靠额外接口，首屏不为一个字多发一次请求）。 */
export function greeting(now: Date = new Date()): string {
  const hour = now.getHours();
  if (hour < 6) return "还在忙";
  if (hour < 12) return "早上好";
  if (hour < 18) return "下午好";
  return "晚上好";
}

/** 客户手机号默认脱敏。 */
export function maskPhone(phone: string | null | undefined): string {
  if (!phone) return "未留电话";
  const digits = phone.replace(/\D/g, "");
  if (digits.length < 7) return "已脱敏";
  return `${digits.slice(0, 3)}****${digits.slice(-4)}`;
}

const TECHNICAL_ID_PATTERN =
  /^(?:[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}|[0-9a-f]{32})$/i;

/**
 * 负责人展示文案：像 UUID 的值绝不显示（WAN-151）。
 * 后端已只回姓名/邮箱副本，这里挡住历史数据与其它域的回退。
 */
export function ownerLabel(ownerName: string | null | undefined, ownerId?: string | null): string {
  const name = ownerName?.trim();
  if (name && !TECHNICAL_ID_PATTERN.test(name)) return name;
  return ownerId ? "同事" : "未分配";
}

/** 数量单位的中文文案：报价、发货、打印共用一份，页面不再各写一张表。 */
export const UNIT_LABEL: Record<Unit, string> = {
  meter: "米",
  kilogram: "公斤",
  yard: "码",
  piece: "件",
};

/**
 * 数量精度：契约数量带千分之一（C-002 读模型）。
 *
 * 端上一律先换成整数毫单位再加减：直接对小数求和会把 0.1 + 0.2 这类误差
 * 带进「未发 / 可新建」，而这两个数被拿去做是否超发的判断。
 */
export const QUANTITY_MILLI = 1000;

export function toMilli(value: number): number {
  return Math.round(value * QUANTITY_MILLI);
}

/**
 * 毫单位整数 → 展示文本：千分位、最多三位小数、去掉尾随零。
 * 负值原样保留（超发要看得见），不在这里截零。
 */
export function formatMilli(milli: number): string {
  const value = Math.trunc(milli);
  const abs = Math.abs(value);
  const whole = Math.floor(abs / QUANTITY_MILLI)
    .toString()
    .replace(/\B(?=(\d{3})+(?!\d))/g, ",");
  const fraction = abs % QUANTITY_MILLI;
  const tail = fraction === 0 ? "" : `.${fraction.toString().padStart(3, "0").replace(/0+$/, "")}`;
  return `${value < 0 ? "-" : ""}${whole}${tail}`;
}

/** 数量 + 单位：`1,000 米` / `-10 米`。 */
export function formatQuantity(milli: number, unit: Unit): string {
  return `${formatMilli(milli)} ${UNIT_LABEL[unit]}`;
}

/**
 * 输入框里的数量文本 → 毫单位整数；格式非法返回 null，不猜。
 * `allowZero` 给「本行不发」的显式 0 用，其余场景 0 视为未填。
 */
export function parseMilli(text: string, options: { allowZero?: boolean } = {}): number | null {
  const trimmed = text.trim();
  if (!/^\d+(?:\.\d{0,3})?$/.test(trimmed)) return null;
  const milli = Math.round(Number(trimmed) * QUANTITY_MILLI);
  if (!Number.isFinite(milli) || milli < 0) return null;
  if (milli === 0 && !options.allowZero) return null;
  return milli;
}
