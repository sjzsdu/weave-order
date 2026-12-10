"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { useEffect, useRef, useState, type ReactNode } from "react";
import { ADMIN_TIME_ZONE_LABEL, ROLE_LABEL } from "./format";
import { LogoutForm } from "./logout-form";

/**
 * 导航结构对齐效果图（platform-console / s-017 / s-018）的分组与图标语言：
 * 「租户与订阅」是日常经营入口，「商业化」是定价开票，「治理」是复核、配置与审计。
 * 数量徽标只在有真实数据时出现：租户数与待复核条数由服务端快照传入。
 */
const NAV: {
  group: string;
  items: { href: string; label: string; icon: string[]; count?: "tenants" | "pending" }[];
}[] = [
  {
    group: "租户与订阅",
    items: [
      { href: "/", label: "总览", icon: ["M2 2h5v5H2zM9 2h5v5H9zM2 9h5v5H2zM9 9h5v5H9z"] },
      {
        href: "/tenants",
        label: "租户",
        icon: ["M2.6 5.2h10.8l-.9 8.2H3.5z", "M5.4 5.2V4a2.6 2.6 0 0 1 5.2 0v1.2"],
        count: "tenants",
      },
      {
        href: "/billing",
        label: "订阅账单",
        icon: ["M2.4 3h11.2v10H2.4z", "M2.4 6.2h11.2M5.4 3V1.8M10.6 3V1.8"],
      },
      {
        href: "/usage",
        label: "用量",
        icon: ["M2.6 12.4V8.6M6.6 12.4V4.4M10.6 12.4V6.6M14 12.4V2.8"],
      },
    ],
  },
  {
    group: "商业化",
    items: [
      {
        href: "/pricing",
        label: "套餐与价格",
        icon: ["M2.6 7.4L7.4 2.6h6v6l-4.8 4.8z", "M10.6 5.4h.01"],
      },
      {
        href: "/settings/invoicing",
        label: "开票设置",
        icon: ["M3.4 2.6h9.2v10.8H3.4z", "M5.8 5.6h4.4M5.8 8h4.4M5.8 10.4h2.8"],
      },
    ],
  },
  {
    group: "治理",
    items: [
      {
        href: "/approvals",
        label: "复核队列",
        icon: ["M8 2.6l4.6 1.8v3.4c0 2.6-1.8 4.5-4.6 5.6-2.8-1.1-4.6-3-4.6-5.6V4.4z", "M6.2 7.8l1.4 1.4 2.6-2.8"],
        count: "pending",
      },
      {
        href: "/settings/config",
        label: "配置中心",
        icon: ["M8 5.8A2.2 2.2 0 1 0 8 10.2 2.2 2.2 0 0 0 8 5.8z", "M8 2.2v1.4M8 12.4v1.4M2.2 8h1.4M12.4 8h1.4M3.9 3.9l1 1M11.1 11.1l1 1M12.1 3.9l-1 1M4.9 11.1l-1 1"],
      },
      {
        href: "/settings/feature-flags",
        label: "功能开关",
        icon: ["M5.4 4.6h5.2a3.4 3.4 0 0 1 0 6.8H5.4a3.4 3.4 0 1 1 0-6.8z", "M8 4.6v6.8"],
      },
      {
        href: "/settings/llm",
        label: "LLM 设置",
        icon: ["M5 2.8h6v10.4H5z", "M7 5.4h2M7 8h2M7 10.6h2"],
      },
      {
        href: "/settings/identity",
        label: "身份",
        icon: ["M8 8.4a2.6 2.6 0 1 0 0-5.2 2.6 2.6 0 0 0 0 5.2z", "M3.4 13.2c.7-2.3 2.4-3.5 4.6-3.5s3.9 1.2 4.6 3.5"],
      },
      {
        href: "/support",
        label: "支持 / Break-glass",
        icon: ["M4 7h8v6H4z", "M6 7V5.4a2 2 0 0 1 4 0V7"],
      },
      {
        href: "/audit",
        label: "平台审计",
        icon: ["M8 13.2A5.2 5.2 0 1 0 8 2.8a5.2 5.2 0 0 0 0 10.4z", "M8 4.8v3.4l2.4 1.4"],
      },
    ],
  },
];

/** 面包屑：与效果图一致，平台 → 分区 → 当前页。 */
const CRUMB: { match: (path: string) => boolean; trail: string[] }[] = [
  { match: (p) => p === "/", trail: ["总览"] },
  { match: (p) => p.startsWith("/tenants/"), trail: ["租户", "租户详情"] },
  { match: (p) => p === "/tenants", trail: ["租户"] },
  { match: (p) => p === "/billing", trail: ["订阅账单"] },
  { match: (p) => p === "/usage", trail: ["用量"] },
  { match: (p) => p === "/pricing", trail: ["套餐与价格"] },
  { match: (p) => p === "/approvals", trail: ["复核队列"] },
  { match: (p) => p === "/audit", trail: ["平台审计"] },
  { match: (p) => p === "/support", trail: ["支持 / Break-glass"] },
  { match: (p) => p.startsWith("/settings"), trail: ["设置"] },
];

/** 与 globals.css 的侧栏折叠断点保持一致。 */
const MOBILE_QUERY = "(max-width: 860px)";

function NavIcon({ paths }: { paths: string[] }) {
  return (
    <svg
      width="16"
      height="16"
      viewBox="0 0 16 16"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.4"
      aria-hidden="true"
      focusable="false"
    >
      {paths.map((d) => (
        <path key={d} d={d} />
      ))}
    </svg>
  );
}

export function ConsoleShell({
  actor,
  counts,
  children,
}: {
  actor: { name: string; email: string; role: string; permissions: string[] };
  counts?: { tenants?: number; pending?: number };
  children: ReactNode;
}) {
  const pathname = usePathname();
  const [navOpen, setNavOpen] = useState(false);
  // 桌面端侧栏常驻；只有移动端抽屉关闭时才把侧栏移出可聚焦序列。
  const [isMobile, setIsMobile] = useState(false);
  const toggleRef = useRef<HTMLButtonElement>(null);
  const closeRef = useRef<HTMLButtonElement>(null);

  const isActive = (href: string) =>
    href === "/" ? pathname === "/" : pathname === href || pathname.startsWith(`${href}/`);

  // 换页后收起抽屉，避免移动端导航盖住新页面。
  useEffect(() => {
    setNavOpen(false);
  }, [pathname]);

  useEffect(() => {
    const query = window.matchMedia(MOBILE_QUERY);
    const sync = () => {
      setIsMobile(query.matches);
      if (!query.matches) setNavOpen(false);
    };
    sync();
    query.addEventListener("change", sync);
    return () => query.removeEventListener("change", sync);
  }, []);

  // 抽屉打开时锁住正文滚动，避免背景页面跟着上下滑。
  useEffect(() => {
    if (!navOpen) return;
    const previous = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    return () => {
      document.body.style.overflow = previous;
    };
  }, [navOpen]);

  useEffect(() => {
    if (!navOpen) return;
    closeRef.current?.focus();
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== "Escape") return;
      setNavOpen(false);
      toggleRef.current?.focus();
    };
    document.addEventListener("keydown", onKeyDown);
    return () => document.removeEventListener("keydown", onKeyDown);
  }, [navOpen]);

  const closeNav = () => setNavOpen(false);
  const hiddenFromA11y = isMobile && !navOpen;

  const trail = CRUMB.find((item) => item.match(pathname))?.trail ?? ["平台"];
  const roleLabel = ROLE_LABEL[actor.role] ?? actor.role;
  const countOf = (key?: "tenants" | "pending") => {
    if (key === "tenants") return counts?.tenants;
    if (key === "pending") return counts?.pending;
    return undefined;
  };

  return (
    <div className={`shell${navOpen ? " nav-open" : ""}`}>
      <a className="skip-link" href="#main">
        跳到主内容
      </a>
      <header className="topbar">
        <div className="brand">
          <span className="brand-mark">织</span>
          <span className="brand-name">织序</span>
          <span className="sub">平台</span>
        </div>
        <nav className="crumb" aria-label="面包屑">
          <span>平台</span>
          <span className="sep">/</span>
          {trail.map((item, index) => (
            <span key={item} className="crumb-item">
              <span className="sep">/</span>
              {index === trail.length - 1 ? <b>{item}</b> : item}
            </span>
          ))}
        </nav>
        <div className="topbar-right">
          <span className="admin-badge" title={`${actor.name} · ${roleLabel}`}>
            平台管理员
          </span>
          <div className="avatar blue" title={`${actor.name} · ${roleLabel}`}>
            {actor.name.slice(0, 1)}
          </div>
        </div>
      </header>
      <header className="mobile-bar">
        <button
          ref={toggleRef}
          type="button"
          className="nav-toggle"
          aria-expanded={navOpen}
          aria-controls="console-nav"
          aria-label={navOpen ? "关闭导航" : "打开导航"}
          onClick={() => setNavOpen((open) => !open)}
        >
          <svg viewBox="0 0 24 24" width="20" height="20" aria-hidden="true" focusable="false">
            <path
              d="M3 6h18M3 12h18M3 18h18"
              stroke="currentColor"
              strokeWidth="2"
              strokeLinecap="round"
            />
          </svg>
        </button>
        <span className="mobile-bar__brand">
          <strong>织序</strong>
          <span>平台</span>
        </span>
      </header>
      <button
        type="button"
        className="sidebar-backdrop"
        aria-label="关闭导航"
        tabIndex={-1}
        onClick={closeNav}
      />
      <aside
        id="console-nav"
        className="sidebar"
        aria-label="主导航"
        aria-hidden={hiddenFromA11y || undefined}
        // inert 让抽屉关闭时的链接不参与 Tab / 读屏，桌面端始终可交互。
        inert={hiddenFromA11y}
      >
        <button
          ref={closeRef}
          type="button"
          className="sidebar-close"
          aria-label="关闭导航"
          onClick={closeNav}
        >
          <svg viewBox="0 0 24 24" width="18" height="18" aria-hidden="true" focusable="false">
            <path
              d="M6 6l12 12M18 6L6 18"
              stroke="currentColor"
              strokeWidth="2"
              strokeLinecap="round"
            />
          </svg>
        </button>
        {NAV.map((group) => (
          <div className="nav-group" key={group.group}>
            <span className="label">{group.group}</span>
            {group.items.map((item) => {
              const count = countOf(item.count);
              return (
                <Link
                  key={item.href}
                  href={item.href}
                  className={`nav-link${isActive(item.href) ? " active" : ""}`}
                  aria-current={isActive(item.href) ? "page" : undefined}
                  onClick={closeNav}
                >
                  <NavIcon paths={item.icon} />
                  {item.label}
                  {count === undefined ? null : (
                    <span className={`count${item.count === "pending" ? " amber" : ""}`}>{count}</span>
                  )}
                </Link>
              );
            })}
          </div>
        ))}
        <div className="sidebar-foot">
          <span className="live-dot" />
          <span>双人复核已开启</span>
          <span className="sidebar-foot__exit">
            <LogoutForm buttonClassName="logout-button sidebar-logout">退出</LogoutForm>
          </span>
          <span className="sidebar-foot__meta" title={`时间按${ADMIN_TIME_ZONE_LABEL}显示`}>
            {actor.name} · {roleLabel}
          </span>
        </div>
      </aside>
      <main id="main" className="main" tabIndex={-1}>
        {children}
      </main>
    </div>
  );
}
