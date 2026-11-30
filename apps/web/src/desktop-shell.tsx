"use client";

import Link from "next/link";
import { usePathname, useRouter } from "next/navigation";
import { useEffect, useMemo, useRef, useState } from "react";
import type { ReactNode } from "react";
import { useQuery } from "@tanstack/react-query";
import { useApprovals, useTenantContext } from "@weave-order/core";
import type { TenantChoice } from "@weave-order/schema";
import {
  BUSINESS_NAV,
  PRIMARY_NAV,
  RESOURCE_NAV,
  WORKSPACE_NAV,
  isNavItemActive,
  visibleNav,
} from "@weave-order/schema";
import { Badge, CommandBar, OfflineBanner, cn } from "@weave-order/ui";
import { useApi } from "@/providers";
import { PrintDrawer } from "@/print-drawer";
import { PersonaBar } from "@/persona-bar";
import { appVersionLabel, footerBrandLabel } from "@/format";
import { useWorkspaceIA } from "@/workspace-ia";
import { track } from "@/analytics";
import { SUPPORT_EMAIL, SupportMailto } from "@/support";
import { NoMembershipNotice, TenantChooser, TenantSwitcher } from "@/tenant-switch";
import { XiaozhiAssistant } from "@/xiaozhi-assistant";
import { InboundDrawer, openInbound } from "@/inbound-drawer";

/**
 * 页脚只留版本与帮助：内部工程口径（几个窗口、只读与否）不属于用户界面。
 * 版本由镜像构建期的语义化 tag 注入（见 scripts/build_push_images.sh）；没有注入时
 * 不显示版本，绝不回落到写死的旧版本号。commit 只作版本附注，不单独显示。
 */
const APP_VERSION = appVersionLabel(process.env.NEXT_PUBLIC_APP_VERSION);
const GIT_COMMIT = process.env.NEXT_PUBLIC_GIT_COMMIT;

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

/**
 * 桌面外壳：顶栏（工作台 / 审批 / 业务 / 日志）+ 业务二级导航
 * + 组织设置（管理面）+ 全局打印抽屉。
 * 快捷键 ⌘1/⌘2/⌘3/⌘4/⌘,，不抢输入焦点；入口按能力显隐。
 */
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
  // 导航是租户设置 workspaceIA 的投影：新 IA 事项/资源/设置，旧 IA 保持
  // 工作台/审批/业务/日志。灰度关闭时整页回旧界面，旧路由照常工作。
  const ia = useWorkspaceIA();
  const [printOpen, setPrintOpen] = useState(false);
  const [switcherSignal, setSwitcherSignal] = useState(0);
  const [moreOpen, setMoreOpen] = useState(false);
  const moreButtonRef = useRef<HTMLButtonElement | null>(null);
  const moreRef = useRef<HTMLDivElement | null>(null);
  const [online, setOnline] = useState(true);

  // 窄屏「更多」是兜底入口：换页就收起，避免残留菜单盖住新页面。
  useEffect(() => setMoreOpen(false), [pathname]);

  // 点外面 / Esc 也要能收起：375 下菜单浮在内容上，只靠再点一次「更多」太反直觉。
  useEffect(() => {
    if (!moreOpen) return;
    const onDown = (event: MouseEvent) => {
      if (!moreRef.current?.contains(event.target as Node)) setMoreOpen(false);
    };
    const onKey = (event: globalThis.KeyboardEvent) => {
      if (event.key !== "Escape") return;
      setMoreOpen(false);
      moreButtonRef.current?.focus();
    };
    document.addEventListener("mousedown", onDown);
    document.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("mousedown", onDown);
      document.removeEventListener("keydown", onKey);
    };
  }, [moreOpen]);

  // 只有已进入工作台才需要知道「我还有哪些公司」；单租户账号这里拿到 1 条，
  // TenantSwitcher 据此不渲染切换入口。
  const tenantList = useQuery({
    queryKey: ["auth", "tenants"],
    queryFn: () => api.tenants(),
    enabled: tenantContext.status === "READY",
    staleTime: 60_000,
  });

  /**
   * 切租户 = 换一整套上下文。成功即整页重建：不保留旧租户的 query 缓存、
   * 审批角标或打印抽屉状态，避免「新租户标题 + 旧租户数据」的混搭。
   */
  const switchTenant = async (tenantId: string) => {
    try {
      await tenantContext.select(tenantId);
      window.location.replace("/today");
    } catch {
      // 失败保持当前页面；错误由 tenantContext.switchError 渲染。
    }
  };

  const approvals = useApprovals(api);

  // 菜单 = 服务端下发能力集合的投影：不在调用点写 role === "..."。
  // 未就绪（加载中 / 待选租户）时能力为空，导航只保留全员可见项。
  const capabilities = useMemo(
    () => (tenantContext.status === "READY" ? tenantContext.capabilities : []),
    [tenantContext],
  );
  const primaryNav = useMemo(
    () => visibleNav(ia === "new" ? WORKSPACE_NAV : PRIMARY_NAV, capabilities),
    [capabilities, ia],
  );
  const businessNav = useMemo(
    () => visibleNav(ia === "new" ? RESOURCE_NAV : BUSINESS_NAV, capabilities),
    [capabilities, ia],
  );
  const inResources =
    pathname === "/resources" ||
    pathname.startsWith("/resources/") ||
    pathname.startsWith("/panorama");
  const showBusinessNav = inResources;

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

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (isTypingTarget(event.target)) return;
      if (!(event.metaKey || event.ctrlKey)) return;
      // 快捷键从同一份可见导航生成：入口被能力隐藏时，⌘ 数字也不会把
      // 用户带到一个 403 页面。设置 ⌘, 固定存在（设置内部再按分栏裁剪）。
      const shortcuts = new Map<string, string>();
      for (const item of primaryNav) {
        if (item.key) shortcuts.set(item.key, item.href);
      }
      shortcuts.set(",", "/settings");
      const target = shortcuts.get(event.key);
      if (target) {
        event.preventDefault();
        router.push(target);
      }
      // ⌘⇧O：打开「当前公司」切换器（与 ⌘1/2/3 不冲突）。
      if (event.shiftKey && event.key.toLowerCase() === "o") {
        event.preventDefault();
        setSwitcherSignal((value) => value + 1);
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [router, primaryNav]);

  const pending = approvals.data?.items.length ?? 0;
  const pendingMore = approvals.data?.hasMore === true;
  const pendingLabel = pendingMore ? `${pending}+` : pending;

  // 选择页 / 零租户页是登录态的一部分，必须在工作台外壳之前渲染：
  // 此时还没有租户，顶栏的待办、打印、设置都没有意义。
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
    return (
      <main className="mx-auto flex min-h-screen w-full max-w-[480px] flex-col justify-center px-5">
        <h1 className="text-xl font-semibold text-ink-900">登录状态异常</h1>
        <p className="mt-2 text-sm text-ink-400">{tenantContext.message}</p>
        <a href="/auth/logout" className="mt-6 text-sm text-indigo-600 underline">
          重新登录
        </a>
      </main>
    );
  }

  const tenant = tenantContext.tenant;
  const membership = tenantContext.membership;
  // SSO 主键（subject）绝不能出现在界面上：先姓名，再邮箱，最后兜底「我」。
  const name = tenantContext.name?.trim() || tenantContext.email?.trim() || "我";
  const tenants: TenantChoice[] = tenantList.data?.tenants ?? [];
  // 窄屏没有顶栏的 TenantSwitcher：把可切换的公司直接列进「更多」，
  // 否则 375 宽度下「功能存在但入口消失」。
  const switchableTenants = tenants.filter(
    (choice) => choice.available && choice.tenantId !== tenant.id,
  );

  return (
    <div className="min-h-screen bg-paper">
      <header className="sticky top-0 z-30 border-b border-line bg-paper/95 backdrop-blur">
        <div className="mx-auto flex h-14 max-w-[1440px] items-center gap-3 px-3 md:px-5 lg:gap-6">
          <Link
            href={ia === "new" ? "/workbench" : "/today"}
            className="flex shrink-0 items-baseline gap-2 whitespace-nowrap"
          >
            <span className="text-lg font-semibold tracking-wide text-ink-900">织序</span>
            {/* 英文副标只在 768–1023 让位：这一段顶栏要放下五项导航、搜索、打印、
                设置与「更多」，单行天然宽度 782px 放不进 768（WAN-218）。挪走装饰性
                副标，比让按钮折行、或拿 overflow 盖住溢出更诚实。 */}
            <span className="hidden text-xs text-ink-400 sm:inline md:hidden lg:inline">
              WeaveOrder
            </span>
          </Link>

          <nav
            aria-label="桌面窗口"
            className={cn(
              "shrink-0 items-center gap-0.5 md:gap-1",
              // 新 IA 的窄屏入口统一放到底部三项导航，顶栏不再重复一遍。
              ia === "new" ? "hidden md:flex" : "flex",
            )}
          >
            {primaryNav.map((item) => {
              const active = isNavItemActive(item.href, pathname, ia);
              return (
                <Link
                  key={item.href}
                  href={item.href}
                  aria-current={active ? "page" : undefined}
                  title={item.hint}
                  onClick={() =>
                    track("workspace_nav_clicked", { target: item.href, surface: "top" })
                  }
                  className={cn(
                    "relative inline-flex min-h-9 items-center gap-1 whitespace-nowrap rounded-md px-2 text-sm md:gap-2 md:px-3",
                    active
                      ? "bg-indigo-100 font-medium text-indigo-600"
                      : "text-ink-700 hover:bg-surface",
                  )}
                >
                  {item.label}
                  {ia === "legacy" && item.key === "2" && pending > 0 && (
                    <Badge tone="danger">{pendingLabel}</Badge>
                  )}
                </Link>
              );
            })}
          </nav>

          <div className="mx-auto hidden md:block">
            <CommandBar
              // 结果区属于当前页：换页后重新收起，状态不跟着常驻外壳跨页残留。
              key={pathname}
              onSubmit={(text) => {
                // 统一输入：⌘K 不再跳整页，原话就地送进输入抽屉。
                openInbound({ text, mode: "lite", source: "command-bar" });
                return Promise.resolve(true);
              }}
              commands={[
                {
                  label: "建客户",
                  hint: "打开新建客户",
                  run: () => router.push("/panorama/customers?new=1"),
                },
                {
                  label: "建样品",
                  hint: "打开新建样品",
                  run: () => router.push("/panorama/samples?new=1"),
                },
                {
                  label: "导入客户",
                  hint: "CSV 批量导入",
                  run: () => router.push("/panorama/customers?import=1"),
                },
              ]}
              feedback={
                <p className="text-xs text-ink-400">
                  打「建客户 / 建样品 /
                  导入客户」回车直达；其他文字发给小织，先出理解卡再开始办理。
                </p>
              }
            />
          </div>

          <div className="ml-auto flex min-w-0 shrink-0 items-center gap-2 md:gap-3">
            {/* 768–1023 把「公司切换 / 退出」收进「更多」：md 断点下整套桌面入口在
                恰好 768px 时挤成 780px，撑出横向滚动（WAN-218）。lg 起才放回顶栏。 */}
            <div className="hidden lg:block">
              <TenantSwitcher
                tenants={
                  tenants.length > 0
                    ? tenants
                    : [
                        {
                          tenantId: tenant.id,
                          slug: tenant.slug,
                          name: tenant.name,
                          brand: tenant.brand,
                          role: membership.role,
                          tenantStatus: tenant.status,
                          membershipStatus: membership.status,
                          available: true,
                        },
                      ]
                }
                current={{ tenantId: tenant.id, name: tenant.name }}
                onSelect={(tenantId) => void switchTenant(tenantId)}
                openSignal={switcherSignal}
              />
            </div>
            <button
              type="button"
              onClick={() => setPrintOpen(true)}
              className="hidden min-h-9 shrink-0 items-center gap-2 whitespace-nowrap rounded-md border border-line bg-surface px-3 text-sm text-ink-700 hover:border-ink-400 md:inline-flex"
            >
              <span aria-hidden>⎙</span>
              打印
            </button>
            <Link
              href="/settings"
              aria-label="组织与设置（⌘,）"
              title={name}
              className={cn(
                // 用户名是唯一长度不可控的顶栏文本：中文名十几个字就能把 768 顶栏
                // 再撑出一次横向滚动（实测 859px）。截断并保留 title 兜底（WAN-218）。
                "hidden max-w-[10rem] min-h-9 items-center gap-2 whitespace-nowrap rounded-md px-3 text-sm md:inline-flex",
                pathname.startsWith("/settings")
                  ? "bg-indigo-100 text-indigo-600"
                  : "text-ink-700 hover:bg-surface",
              )}
            >
              <span className="min-w-0 truncate">{name}</span>
              <span className="shrink-0 text-xs text-ink-400">⌘,</span>
            </Link>
            <a
              href="/auth/logout"
              className="hidden whitespace-nowrap text-xs text-ink-400 underline underline-offset-2 lg:inline"
            >
              退出
            </a>
            <div ref={moreRef} className="relative lg:hidden">
              <button
                ref={moreButtonRef}
                type="button"
                aria-haspopup="menu"
                aria-expanded={moreOpen}
                aria-label="更多入口"
                onClick={() => setMoreOpen((open) => !open)}
                className="inline-flex min-h-9 shrink-0 items-center whitespace-nowrap rounded-md border border-line bg-surface px-2 text-xs text-ink-700 hover:border-ink-400"
              >
                更多
              </button>
              {moreOpen && (
                <div
                  role="menu"
                  aria-label="更多入口"
                  className="absolute right-0 z-40 mt-2 w-56 rounded-lg border border-line bg-surface p-1 shadow-card"
                >
                  {/* 打印 / 设置从 md 起已在顶栏常驻：768–1023 这一段「更多」只补位
                      被收起来的退出登录与公司切换，不再列一遍同样的动作（WAN-218）。 */}
                  <button
                    type="button"
                    role="menuitem"
                    onClick={() => {
                      setMoreOpen(false);
                      setPrintOpen(true);
                    }}
                    className="flex w-full items-center rounded-md px-3 py-2 text-left text-sm text-ink-700 hover:bg-paper md:hidden"
                  >
                    打印
                  </button>
                  <Link
                    role="menuitem"
                    href="/settings"
                    className="flex w-full items-center rounded-md px-3 py-2 text-left text-sm text-ink-700 hover:bg-paper md:hidden"
                  >
                    组织与设置
                  </Link>
                  <a
                    role="menuitem"
                    href="/auth/logout"
                    className="flex w-full items-center rounded-md px-3 py-2 text-left text-sm text-ink-400 hover:bg-paper"
                  >
                    退出登录
                  </a>
                  {switchableTenants.length > 0 && (
                    <div className="mt-1 border-t border-line pt-1">
                      <p className="px-3 py-1 text-[10px] text-ink-400">
                        切换公司（当前：{tenant.name}）
                      </p>
                      {switchableTenants.map((choice) => (
                        <button
                          key={choice.tenantId}
                          type="button"
                          role="menuitem"
                          onClick={() => {
                            setMoreOpen(false);
                            void switchTenant(choice.tenantId);
                          }}
                          className="flex w-full items-center rounded-md px-3 py-2 text-left text-sm text-ink-700 hover:bg-paper"
                        >
                          {choice.name}
                        </button>
                      ))}
                    </div>
                  )}
                </div>
              )}
            </div>
          </div>
        </div>
        {showBusinessNav && businessNav.length > 0 && (
          <nav
            aria-label="资源导航"
            className="mx-auto flex h-11 max-w-[1440px] items-stretch gap-7 overflow-x-auto border-t border-line/70 bg-surface/40 px-3 md:px-5"
          >
            {businessNav.map((item) => {
              // 一级「资源」覆盖整个 /panorama，二级「资源首页」则只选中自身。
              const active =
                item.href === "/resources"
                  ? pathname === item.href
                  : isNavItemActive(item.href, pathname, ia);
              return (
                <Link
                  key={item.href}
                  href={item.href}
                  aria-current={active ? "page" : undefined}
                  onClick={() =>
                    track("workspace_nav_clicked", { target: item.href, surface: "resources" })
                  }
                  className={cn(
                    "inline-flex shrink-0 items-center whitespace-nowrap border-b-2 px-1 text-sm transition-colors",
                    active
                      ? "border-indigo-600 font-medium text-indigo-600"
                      : "border-transparent text-ink-500 hover:text-ink-900",
                  )}
                >
                  {item.label}
                </Link>
              );
            })}
          </nav>
        )}
        {!online && (
          <div className="mx-auto max-w-[1440px] px-5 pb-2">
            <OfflineBanner pending={0} />
          </div>
        )}
      </header>

      <main
        className={cn(
          "mx-auto w-full max-w-[1440px] px-5 py-6",
          // 底部导航固定覆盖内容：给页面留出安全区，避免最后一行按钮点不到。
          ia === "new" && "pb-[calc(env(safe-area-inset-bottom)+5.5rem)] md:pb-6",
        )}
      >
        {children}
      </main>

      {ia === "new" ? (
        <nav
          aria-label="移动端主导航"
          className="fixed inset-x-0 bottom-0 z-30 border-t border-line bg-paper/95 backdrop-blur md:hidden"
        >
          <div
            className="mx-auto grid max-w-[480px] grid-cols-5"
            style={{ paddingBottom: "env(safe-area-inset-bottom)" }}
          >
            {visibleNav(WORKSPACE_NAV, capabilities).map((item) => {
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

      <footer className="mx-auto mt-8 max-w-[1440px] border-t border-line px-5 py-4 text-xs text-ink-400">
        <span>{footerBrandLabel(APP_VERSION, GIT_COMMIT)}</span>
        <span className="mx-2 text-line">·</span>
        {/* 没配支持邮箱时不留一个孤零零的分隔点：改成一句可执行的兜底说明。 */}
        {SUPPORT_EMAIL ? (
          <SupportMailto label="帮助与支持" className="underline underline-offset-2" />
        ) : (
          <span>帮助请联系公司管理员</span>
        )}
      </footer>

      <PrintDrawer open={printOpen} onClose={() => setPrintOpen(false)} />
      {/* 本地 dev 专属：API 有 dev 路由才出现（生产 404 自动隐藏），⌘⇧I 展开 7 个 persona。 */}
      <PersonaBar />
      <XiaozhiAssistant pendingCount={pending} />
      {/* 全局输入抽屉：全站只留一个实例，任何入口都用 openInbound() 把它叫出来。 */}
      <InboundDrawer />
    </div>
  );
}
