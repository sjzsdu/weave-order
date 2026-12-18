import type { ReactNode } from "react";

/**
 * 支持联系方式：统一定义在这里，页面不要再写死邮箱。
 *
 * 部署时通过 `NEXT_PUBLIC_SUPPORT_EMAIL` 配置；没配就不显示邮箱，
 * 只留「联系公司管理员」，避免把占位地址发给真实用户。
 */
export const SUPPORT_EMAIL = (process.env.NEXT_PUBLIC_SUPPORT_EMAIL ?? "").trim();

const MARKETING_URL = (
  process.env.MARKETING_URL ??
  process.env.NEXT_PUBLIC_MARKETING_URL ??
  "https://weaveorder.cn"
).replace(/\/$/, "");

/**
 * 真实帮助内容在官网文档站的常见问题页。
 *
 * 顶栏问号图标以前落到 `/settings`，用户点开看到的是成员与权限，
 * 不是帮助（WAN-404 B13）。帮助中心已经建设，这里只给一个稳定入口。
 */
export const HELP_CENTER_URL = `${MARKETING_URL}/docs/faq.html`;

/**
 * 求助句：配了支持邮箱就给 mailto，没配就退成一句完整的话。
 *
 * 直接内联 `<SupportMailto />` 在未配置邮箱时会渲染 null，留下
 * 「需要改公司名，或联系你的对接人。」这种半截句子（WAN-435 F-31）。
 */
export function SupportContact({
  className,
  label,
  fallback = "请联系你的对接人",
}: {
  className?: string;
  label?: string;
  fallback?: string;
}) {
  if (!SUPPORT_EMAIL) return <span className={className}>{fallback}</span>;
  return (
    <a href={`mailto:${SUPPORT_EMAIL}`} className={className} title={SUPPORT_EMAIL}>
      {label ?? SUPPORT_EMAIL}
    </a>
  );
}

/** 点一下就能发邮件；未配置邮箱时返回 null，调用方据此隐藏入口。 */
export function SupportMailto({
  className,
  label,
  title,
  children,
}: {
  className?: string;
  label?: string;
  title?: string;
  children?: ReactNode;
}) {
  if (!SUPPORT_EMAIL) return null;
  return (
    <a href={`mailto:${SUPPORT_EMAIL}`} className={className} title={title ?? SUPPORT_EMAIL}>
      {children ?? label ?? SUPPORT_EMAIL}
    </a>
  );
}