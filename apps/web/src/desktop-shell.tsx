"use client";

import Link from "next/link";
import { usePathname, useRouter } from "next/navigation";
import { useEffect, useMemo, useRef, useState } from "react";
import type { ReactNode } from "react";
import { useQuery } from "@tanstack/react-query";
import { useApprovals, useTenantContext, triageApiError } from "@weave-order/core";
import type { Capability, TenantChoice } from "@weave-order/schema";
import { MEMBER_ROLE_LABEL, isNavItemActive, visibleNav } from "@weave-order/schema";
import { OfflineBanner, cn } from "@weave-order/ui";
import { useApi } from "@/providers";
import { PrintDrawer } from "@/print-drawer";
import { PersonaBar } from "@/persona-bar";
import { useWorkspaceIA } from "@/workspace-ia";
import { track } from "@/analytics";
import { SUPPORT_EMAIL, SupportMailto } from "@/support";
import { NoMembershipNotice, TenantChooser } from "@/tenant-switch";
import { XiaozhiAssistant } from "@/xiaozhi-assistant";
import { InboundDrawer, openInbound } from "@/inbound-drawer";

/**
 * 桌面外壳：严格对齐 final-state 效果图。
 *
 * 结构 = 56px 顶栏（品牌 / 公司 / 面包屑 / 打印 / 帮助 / 头像）
 *      + 218px 固定左侧导航（工作台 / 小织 / 事项 · 资源 · 设置）
 *      + 全宽内容区。导航仍由服务端能力集合投影，不在调用点写角色判断。
 */

/**
 * 面包屑根段（对照 .final-state/ui/mockups/web 各页的 data-crumb）。
 * 资源类页面在效果图里挂在「工作台」下，不是「资源」；应收挂在客户下；设置单独成组。
 */
const CRUMB_ROOTS: Record<string, string> = {
  workbench: "工作台",
  xiaozhi: "工作台",
  items: "工作台",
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

/**
 * 面包屑（对照 .final-state/ui/mockups/web 各页的 data-crumb）。
 * 效果图里资源类页面统一挂在「工作台」下；应收挂在客户下；设置单独成组。
 * 业务单号（事项号 / 订单号 / 报价号 / 发货单号）要页面自己带，外壳拿不到。
 */
function breadcrumbFor(pathname: string): string[] {
  const parts = pathname.split("/").filter(Boolean);
  const [first, second] = parts;
  if (!first) return ["工作台"];
  const root = CRUMB_ROOTS[first] ?? first;

  // 应收在效果图里挂在客户下：客户 / 客户名 / 应收。
  if (first === "panorama" && second === "receivables") return ["客户", "应收"];
  if (first === "panorama" && second) {
    return [root, CRUMB_CHILD_LABELS[second] ?? second];
  }
  if (first === "resources") {
    return [root, second ? (CRUMB_CHILD_LABELS[second] ?? second) : "资源概览"];
  }
  if (first === "items") return [root, "事项"];
  if (first === "xiaozhi") return [root, "小织"];
  if (first === "inbound") return [root, "输入"];
  // 发货准备的层级是「订单 / 发货」，单号由页面自己补。
  if (first === "shipping") return [root, "订单", "发货"];
  if (!second) return [root];
  return [root, CRUMB_CHILD_LABELS[second] ?? second];
}

/**
 * 主区修饰类：效果图的每一屏都有自己的留白与栅格宽度，写在 .final-state 各页样式里。
 * 这里按路由把修饰类挂到 <main> 上，由 weave.css 落地，页面自己不再各写一份。
 */
const MAIN_VARIANTS: readonly { match: RegExp; cls: string }[] = [
  { match: /^\/inbound/, cls: "wx-main--bleed" },
  { match: /^\/items\/[^/]+\/quotes\//, cls: "wx-main--bleed" },
  { match: /^\/panorama\/orders\/[^/]+/, cls: "wx-main--bleed" },
  { match: /^\/shipping\//, cls: "wx-main--bleed-tight" },
  { match: /^\/workbench/, cls: "wx-main--compact" },
];

function mainClassFor(pathname: string): string {
  const extra = MAIN_VARIANTS.filter((variant) => variant.match.test(pathname)).map(
    (variant) => variant.cls,
  );
  return ["wx-main", ...extra].join(" ");
}

type SidebarItem = {
  href: string;
  label: string;
  icon: string;
  count?: string;
  requiredCapability?: Capability;
};

const SIDEBAR_TOP: readonly SidebarItem[] = [
  { href: "/workbench", label: "工作台", icon: "workbench" },
  { href: "/xiaozhi", label: "小织", icon: "xiaozhi" },
  { href: "/items", label: "事项", icon: "items" },
];

const SIDEBAR_RESOURCES: readonly SidebarItem[] = [
  { href: "/panorama/customers", label: "客户", icon: "customers" },
  { href: "/panorama/samples", label: "样品", icon: "samples" },
  { href: "/panorama/quotes", label: "报价", icon: "quotes", requiredCapability: "quote.workbench.view" },
  {
    href: "/panorama/orders",
    label: "订单",
    icon: "orders",
    requiredCapability: "panorama.orders.view",
  },
  { href: "/resources/templates", label: "模板", icon: "templates" },
];

const SIDEBAR_SETTINGS: readonly SidebarItem[] = [
  { href: "/settings", label: "工作区", icon: "settings" },
];

const LEGACY_ITEMS: readonly SidebarItem[] = [
  { href: "/approvals", label: "审批", icon: "items", requiredCapability: "quote.approve" },
  { href: "/logs", label: "日志", icon: "items", requiredCapability: "audit.read.own" },
];

const ICON_PATHS: Record<string, ReactNode> = {
  workbench: (
    <>
      <rect x="2" y="2" width="5" height="5" rx="1.2" />
      <rect x="9" y="2" width="5" height="5" rx="1.2" />
      <rect x="2" y="9" width="5" height="5" rx="1.2" />
      <rect x="9" y="9" width="5" height="5" rx="1.2" />
    </>
  ),
  xiaozhi: <path d="M8 2.2l1.3 2.6 2.9.4-2.1 2 .5 2.9L8 8.7l-2.6 1.4.5-2.9-2.1-2 2.9-.4z" />,
  items: <path d="M3 4.2h10M3 8h10M3 11.8h6.5" />,
  customers: (
    <>
      <circle cx="6" cy="5.4" r="2.2" />
      <path d="M2.4 13c.3-2.2 1.8-3.5 3.6-3.5s3.3 1.3 3.6 3.5" />
      <path d="M10.6 3.6a2 2 0 0 1 0 3.7M11.8 9.8c1.1.4 1.8 1.5 2 3" />
    </>
  ),
  samples: (
    <>
      <rect x="3" y="2.4" width="10" height="11.2" rx="1.4" />
      <path d="M5.6 5.4h4.8M5.6 8h4.8M5.6 10.6h3" />
    </>
  ),
  quotes: (
    <>
      <path d="M3 2.6h10v10.8H3z" />
      <path d="M5.4 5.4h5.2M5.4 8h5.2M5.4 10.6h3.2" />
    </>
  ),
  orders: (
    <>
      <path d="M2.6 5.2h10.8l-.9 8.2H3.5z" />
      <path d="M5.4 5.2V4a2.6 2.6 0 0 1 5.2 0v1.2" />
    </>
  ),
  templates: (
    <>
      <rect x="2.4" y="3" width="11.2" height="10" rx="1.4" />
      <path d="M2.4 6.2h11.2M5.4 3V1.8M10.6 3V1.8" />
    </>
  ),
  settings: (
    <>
      <circle cx="8" cy="8" r="2.2" />
      <path d="M8 2.2v1.4M8 12.4v1.4M2.2 8h1.4M12.4 8h1.4M3.9 3.9l1 1M11.1 11.1l1 1M12.1 3.9l-1 1M4.9 11.1l-1 1" />
    </>
  ),
};

function SidebarIcon({ name }: { name: string }) {
  return (
    <svg
      width="16"
      height="16"
      viewBox="0 0 16 16"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.4"
      aria-hidden
    >
      {ICON_PATHS[name] ?? null}
    </svg>
  );
}

function isTypingTarget(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) return false;
  return (
    target.tagName === "INPUT" ||
    target.tagName === "TEXTAREA" ||
    target.tagName === "SELECT" ||
    target.isContentEditable
  );
}

/** 切换失败的文案：租户不可用给具体原因，其余保持契约里的服务端消息。 */
function switchErrorText(error: unknown): string | null {
  if (!error) return null;
  if (error instanceof Error) {
    return error.message;
  }
  return "切换失败，请稍后重试";
}

export function DesktopShell({ children }: { children: ReactNode }) {
  const [mounted, setMounted] = useState(false);
  useEffect(() => setMounted(true), []);
  if (!mounted) {
    return (
      <div className="flex min-h-screen items-center justify-center bg-paper text-sm text-ink-400">
        正在连接织序…
      </div>
    );
  }
  return <DesktopShellContent>{children}</DesktopShellContent>;
}

function DesktopShellContent({ children }: { children: ReactNode }) {
  const api = useApi();
  const router = useRouter();
  const pathname = usePathname();
  const tenantContext = useTenantContext(api);
  const ia = useWorkspaceIA();
  const [printOpen, setPrintOpen] = useState(false);
  const [tenantMenuOpen, setTenantMenuOpen] = useState(false);
  const [userMenuOpen, setUserMenuOpen] = useState(false);
  const tenantMenuRef = useRef<HTMLDivElement | null>(null);
  const userMenuRef = useRef<HTMLDivElement | null>(null);
  const [online, setOnline] = useState(true);

  // 换页就收起浮层，避免菜单残留盖住新页面。
  useEffect(() => {
    setTenantMenuOpen(false);
    setUserMenuOpen(false);
  }, [pathname]);

  useEffect(() => {
    if (!tenantMenuOpen && !userMenuOpen) return;
    const onDown = (event: MouseEvent) => {
      if (!tenantMenuRef.current?.contains(event.target as Node)) setTenantMenuOpen(false);
      if (!userMenuRef.current?.contains(event.target as Node)) setUserMenuOpen(false);
    };
    const onKey = (event: globalThis.KeyboardEvent) => {
      if (event.key !== "Escape") return;
      setTenantMenuOpen(false);
      setUserMenuOpen(false);
    };
    document.addEventListener("mousedown", onDown);
    document.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("mousedown", onDown);
      document.removeEventListener("keydown", onKey);
    };
  }, [tenantMenuOpen, userMenuOpen]);

  const tenantList = useQuery({
    queryKey: ["auth", "tenants"],
    queryFn: () => api.tenants(),
    enabled: tenantContext.status === "READY",
    staleTime: 60_000,
  });

  const switchTenant = async (tenantId: string) => {
    try {
      await tenantContext.select(tenantId);
      window.location.replace("/today");
    } catch {
      // 失败保持当前页面；错误由 tenantContext.switchError 渲染。
    }
  };

  const approvals = useApprovals(api);

  const capabilities = useMemo(
    () => (tenantContext.status === "READY" ? tenantContext.capabilities : []),
    [tenantContext],
  );

  useEffect(() => {
    const update = () => setOnline(navigator.onLine);
    update();
    window.addEventListener("online", update);
    window.addEventListener("offline", update);
    return () => {
      window.removeEventListener("online", update);
      window.removeEventListener("offline", update);
    };
  }, []);

  // 页面里的「打印中心」按钮只发事件，抽屉实例统一留在外壳。
  useEffect(() => {
    const open = () => setPrintOpen(true);
    window.addEventListener("weave:open-print", open);
    return () => window.removeEventListener("weave:open-print", open);
  }, []);

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (isTypingTarget(event.target)) return;
      if (!(event.metaKey || event.ctrlKey)) return;
      // ⌘K：统一输入抽屉。顶栏不再放常驻搜索框，保留快捷键即可。
      if (event.key.toLowerCase() === "k") {
        event.preventDefault();
        openInbound({ mode: "lite", source: "command-bar" });
        return;
      }
      const shortcuts = new Map<string, string>();
      for (const item of SIDEBAR_TOP) {
        if (item.href === "/items") shortcuts.set("1", item.href);
        if (item.href === "/resources") shortcuts.set("2", item.href);
        if (item.href === "/settings") shortcuts.set("3", item.href);
        if (item.href === "/xiaozhi") shortcuts.set("4", item.href);
      }
      shortcuts.set(",", "/settings");
      const target = shortcuts.get(event.key);
      if (target) {
        event.preventDefault();
        router.push(target);
      }
      if (event.shiftKey && event.key.toLowerCase() === "o") {
        event.preventDefault();
        setTenantMenuOpen(true);
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [router]);

  const pending = approvals.data?.items.length ?? 0;
  const pendingMore = approvals.data?.hasMore === true;
  const pendingLabel = pendingMore ? `${pending}+` : String(pending);

  if (tenantContext.status === "LOADING") {
    return (
      <div className="flex min-h-screen items-center justify-center bg-paper text-sm text-ink-400">
        正在连接织序…
      </div>
    );
  }
  if (tenantContext.status === "MULTI_TENANT") {
    return (
      <TenantChooser
        tenants={tenantContext.tenants}
        switching={tenantContext.switching}
        error={switchErrorText(tenantContext.switchError)}
        onSelect={(tenantId) => void switchTenant(tenantId)}
      />
    );
  }
  if (tenantContext.status === "NO_MEMBERSHIP") {
    return <NoMembershipNotice message={tenantContext.message} />;
  }
  if (tenantContext.status === "ERROR") {
    // 登录上下文读不出来不等于「登录坏了」：断网、服务端 500、没权限都走这里。
    // 按失败类型分流，别再一律说成「登录状态异常」（WAN-383）。
    const failure = triageApiError(tenantContext.error, "工作区暂时读不出来");
    return (
      <main className="mx-auto flex min-h-screen w-full max-w-[480px] flex-col justify-center px-5">
        <h1 className="text-xl font-semibold text-ink-900">{failure.title}</h1>
        <p className="mt-2 text-sm text-ink-400">{failure.detail}</p>
        <div className="mt-6 flex flex-wrap items-center gap-4">
          {failure.canRetry ? (
            <button
              type="button"
              className="text-sm text-indigo-600 underline"
              onClick={() => void tenantContext.refetch()}
            >
              重试
            </button>
          ) : null}
          {failure.needsLogin ? (
            <a href="/auth/logout" className="text-sm text-indigo-600 underline">
              重新登录
            </a>
          ) : null}
        </div>
      </main>
    );
  }

  const tenant = tenantContext.tenant;
  const membership = tenantContext.membership;
  const name = tenantContext.name?.trim() || tenantContext.email?.trim() || "我";
  const roleLabel = MEMBER_ROLE_LABEL[membership.role];
  const tenants: TenantChoice[] = tenantList.data?.tenants ?? [];
  const switchableTenants = tenants.filter(
    (choice) => choice.available && choice.tenantId !== tenant.id,
  );

  // 一级导航按能力投影；资源与设置在侧栏分组展示。
  const topNav = visibleNav(
    SIDEBAR_TOP.map((item) => ({
      href: item.href,
      label: item.label,
      requiredCapability: item.requiredCapability,
    })),
    capabilities,
  );
  const resourceNav = visibleNav(
    SIDEBAR_RESOURCES.map((item) => ({
      href: item.href,
      label: item.label,
      requiredCapability: item.requiredCapability,
    })),
    capabilities,
  );
  const settingsNav = visibleNav(SIDEBAR_SETTINGS, capabilities);
  const legacyNav = ia === "legacy" ? visibleNav(LEGACY_ITEMS, capabilities) : [];

  const crumb = breadcrumbFor(pathname);
  const topItems = new Map(topNav.map((item) => [item.href, item]));
  const resourceIcons = new Map(SIDEBAR_RESOURCES.map((item) => [item.href, item.icon]));

  const renderNavItem = (item: { href: string; label: string }, icon: string, count?: string) => {
    const active = isNavItemActive(item.href, pathname, ia);
    return (
      <Link
        key={item.href}
        href={item.href}
        aria-current={active ? "page" : undefined}
        className={cn("wx-nav-item", active && "current")}
        onClick={() => track("workspace_nav_clicked", { target: item.href, surface: "sidebar" })}
      >
        <SidebarIcon name={icon} />
        {item.label}
        {count ? <span className="wx-count">{count}</span> : null}
      </Link>
    );
  };

  return (
    <div className="wx-app">
      <header className="wx-topbar">
        <Link href={ia === "new" ? "/workbench" : "/today"} className="wx-brand">
          <span className="wx-brand-mark">织</span>
          <span className="wx-brand-name">织序</span>
        </Link>

        {switchableTenants.length > 0 ? (
          <div ref={tenantMenuRef} className="relative">
            <button
              type="button"
              className="wx-tenant"
              aria-haspopup="listbox"
              aria-expanded={tenantMenuOpen}
              aria-label={`切换公司，当前：${tenant.name}`}
              onClick={() => setTenantMenuOpen((open) => !open)}
            >
              <i>{tenant.name.slice(0, 1)}</i>
              <span>{tenant.name}</span>
            </button>
            {tenantMenuOpen && (
              <div
                role="listbox"
                aria-label="切换公司"
                className="absolute left-0 z-40 mt-2 w-64 rounded-lg border border-line bg-surface p-1 shadow-card"
              >
                {switchableTenants.map((choice) => (
                  <button
                    key={choice.tenantId}
                    type="button"
                    role="option"
                    aria-selected={false}
                    onClick={() => {
                      setTenantMenuOpen(false);
                      void switchTenant(choice.tenantId);
                    }}
                    className="flex w-full items-center gap-2 rounded-md px-3 py-2 text-left text-sm text-ink-700 hover:bg-paper"
                  >
                    <i className="flex h-5 w-5 items-center justify-center rounded-full bg-moss-100 text-[10px] not-italic text-moss-600">
                      {choice.name.slice(0, 1)}
                    </i>
                    <span className="min-w-0 truncate">{choice.name}</span>
                  </button>
                ))}
              </div>
            )}
          </div>
        ) : (
          <div className="wx-tenant">
            <i>{tenant.name.slice(0, 1)}</i>
            <span>{tenant.name}</span>
          </div>
        )}

        <nav className="wx-crumb" aria-label="面包屑">
          {crumb.map((part, index) => (
            <span key={`${part}-${index}`} className="flex items-center gap-1.5">
              {index > 0 && <span className="sep">/</span>}
              {index === crumb.length - 1 ? <b>{part}</b> : <span>{part}</span>}
            </span>
          ))}
        </nav>

        <div className="wx-topbar-right">
          <button
            type="button"
            className="wx-icon-btn"
            aria-label="打印中心"
            title="打印中心"
            onClick={() => setPrintOpen(true)}
          >
            <svg width="16" height="16" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.4">
              <path d="M4.6 6V2.6h6.8V6" />
              <rect x="2.4" y="6" width="11.2" height="5.6" rx="1.2" />
              <path d="M4.6 10h6.8v3.4H4.6z" />
            </svg>
          </button>
          {SUPPORT_EMAIL ? (
            <SupportMailto title="帮助与支持" className="wx-icon-btn" label="">
              <svg width="16" height="16" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.5">
                <circle cx="8" cy="8" r="6.2" />
                <path d="M6.3 6.2a1.8 1.8 0 1 1 2.4 1.7c-.5.2-.7.6-.7 1.1v.3" />
                <circle cx="8" cy="11.4" r=".7" fill="currentColor" stroke="none" />
              </svg>
            </SupportMailto>
          ) : (
            <Link href="/settings" className="wx-icon-btn" aria-label="帮助与支持" title="帮助与支持">
              <svg width="16" height="16" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.5">
                <circle cx="8" cy="8" r="6.2" />
                <path d="M6.3 6.2a1.8 1.8 0 1 1 2.4 1.7c-.5.2-.7.6-.7 1.1v.3" />
                <circle cx="8" cy="11.4" r=".7" fill="currentColor" stroke="none" />
              </svg>
            </Link>
          )}
          <div ref={userMenuRef} className="relative">
            <button
              type="button"
              className="wx-avatar"
              aria-haspopup="menu"
              aria-expanded={userMenuOpen}
              aria-label={`账户：${name}`}
              title={`${name} · ${roleLabel}`}
              onClick={() => setUserMenuOpen((open) => !open)}
            >
              {name.slice(0, 1)}
            </button>
            {userMenuOpen && (
              <div
                role="menu"
                aria-label="账户"
                className="absolute right-0 z-40 mt-2 w-48 rounded-lg border border-line bg-surface p-1 shadow-card"
              >
                <p className="px-3 py-1.5 text-[11px] text-ink-400">
                  {name} · {roleLabel}
                </p>
                <Link
                  role="menuitem"
                  href="/settings"
                  className="flex w-full items-center rounded-md px-3 py-2 text-left text-sm text-ink-700 hover:bg-paper"
                >
                  组织与设置
                </Link>
                <a
                  role="menuitem"
                  href="/auth/logout"
                  className="flex w-full items-center rounded-md px-3 py-2 text-left text-sm text-ink-700 hover:bg-paper"
                >
                  退出登录
                </a>
              </div>
            )}
          </div>
        </div>
      </header>

      <div className="wx-shell">
        <nav className="wx-sidebar" aria-label="主导航">
          {/*
           * 「事项」角标不再挂审批数：/items 显示的是我创建且未结束的事项数，
           * 两者口径不同，同屏出现「事项 2 / 1 件进行中」会让人以为数字坏了
           * （WAN-403 B08）。待决定数只放在真正叫「审批」的入口上，工作台
           * 页头的「N 件等你决定」也是同一个口径。
           */}
          {[...SIDEBAR_TOP]
            .filter((item) => topItems.has(item.href))
            .map((item) => renderNavItem(item, item.icon))}

          {resourceNav.length > 0 && <div className="wx-nav-label">资源</div>}
          {resourceNav.map((item) =>
            renderNavItem(item, resourceIcons.get(item.href) ?? "customers"),
          )}

          {legacyNav.length > 0 && <div className="wx-nav-label">更多</div>}
          {legacyNav.map((item) =>
            renderNavItem(
              item,
              "items",
              item.href === "/approvals" && pending > 0 ? pendingLabel : undefined,
            ),
          )}

          {settingsNav.length > 0 && <div className="wx-nav-label">设置</div>}
          {settingsNav.map((item) => renderNavItem(item, "settings"))}

          <div className="wx-sidebar-foot">
            <span className="wx-live-dot" />
            已连接 · {tenant.name}
          </div>
        </nav>

        <main className={mainClassFor(pathname)}>
          {!online && (
            <div className="mb-3">
              <OfflineBanner pending={0} />
            </div>
          )}
          {children}
        </main>
      </div>

      {ia === "new" ? (
        <nav
          aria-label="移动端主导航"
          className="fixed inset-x-0 bottom-0 z-30 border-t border-line bg-paper/95 backdrop-blur md:hidden"
        >
          <div
            className="mx-auto grid max-w-[480px] grid-cols-5"
            style={{ paddingBottom: "env(safe-area-inset-bottom)" }}
          >
            {[
              { href: "/workbench", label: "工作台" },
              { href: "/xiaozhi", label: "小织" },
              { href: "/items", label: "事项" },
              { href: "/resources", label: "资源" },
              { href: "/settings", label: "设置" },
            ].map((item) => {
              const active = isNavItemActive(item.href, pathname, ia);
              return (
                <Link
                  key={item.href}
                  href={item.href}
                  aria-current={active ? "page" : undefined}
                  onClick={() =>
                    track("workspace_nav_clicked", { target: item.href, surface: "bottom" })
                  }
                  className={cn(
                    "flex min-h-12 items-center justify-center text-sm",
                    active ? "font-medium text-indigo-600" : "text-ink-700",
                  )}
                >
                  {item.label}
                </Link>
              );
            })}
          </div>
        </nav>
      ) : null}

      <PrintDrawer open={printOpen} onClose={() => setPrintOpen(false)} />
      <PersonaBar />
      {/* 小织整页已有完整输入框，移动端浮标再叠上去会盖住「发给小织」（WAN-402）。 */}
      {pathname !== "/xiaozhi" ? <XiaozhiAssistant pendingCount={pending} /> : null}
      <InboundDrawer />
    </div>
  );
}