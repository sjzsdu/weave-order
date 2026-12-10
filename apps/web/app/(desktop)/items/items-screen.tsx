"use client";

import Link from "next/link";
import { useEffect, useMemo, useState, type ReactNode } from "react";
import { useInfiniteQuery, useQuery } from "@tanstack/react-query";
import type { ItemStatus } from "@weave-order/schema";
import { MEMBER_ROLE_LABEL } from "@weave-order/schema";
import { Spinner } from "@weave-order/ui";
import { useTenantContext } from "@weave-order/core";
import { useApi } from "@/providers";
import { track } from "@/analytics";
import { itemQuantityText } from "@/item-format";
import { UNIFIED_INPUT_PROMPT } from "@/unified-input";
import { relativeTime } from "@/format";
import styles from "./items.module.css";

export type ItemFilter = "recent" | "mine";

export function parseItemFilter(value: string | null): ItemFilter {
  return value === "mine" ? "mine" : "recent";
}

const FILTERS = [
  { key: "recent", label: "最近事项", hint: "按最近更新排序" },
  { key: "mine", label: "待我处理", hint: "我创建且还没结束的事项" },
] as const;

/** 事项状态的中文与色调：与 s-006 效果图的状态点、徽章一一对应。 */
const STATUS_BADGE: Record<ItemStatus, { label: string; tone: string; dot: string }> = {
  IN_PROGRESS: { label: "进行中", tone: "wx-badge ok", dot: "wx-dot moss" },
  WAITING_INPUT: { label: "待补充", tone: "wx-badge draft", dot: "wx-dot faint" },
  WAITING_DECISION: { label: "待决定", tone: "wx-badge warn", dot: "wx-dot amber" },
  COMPLETED: { label: "已完成", tone: "wx-badge done", dot: "wx-dot moss" },
  CLOSED: { label: "已关闭", tone: "wx-badge neutral", dot: "wx-dot faint" },
};

function isTerminal(status: ItemStatus): boolean {
  return status === "COMPLETED" || status === "CLOSED";
}

/**
 * s-006 的主从框架：同一个页头 + 380px 列表左列 + 详情右列。
 *
 * 列表页与详情页复用这一层，保证两屏的页头、筛选条、滚动区和行高完全一致；
 * 右列内容由路由页面通过 children 注入。没有选中事项时右列给出选择引导。
 */
export function ItemsScreen({
  filter,
  selectedId,
  children,
}: {
  filter: ItemFilter;
  selectedId?: string;
  children?: ReactNode;
}) {
  const api = useApi();
  const tenantContext = useTenantContext(api);
  const [showGuide, setShowGuide] = useState(false);
  const [syncedAt, setSyncedAt] = useState("--:--");

  useEffect(() => {
    setSyncedAt(
      new Date().toLocaleTimeString("zh-CN", {
        hour: "2-digit",
        minute: "2-digit",
        hour12: false,
      }),
    );
  }, []);

  const items = useInfiniteQuery({
    queryKey: ["items", filter],
    queryFn: ({ pageParam }) =>
      api.listItems({ filter, limit: 20, cursor: pageParam ?? undefined }),
    initialPageParam: null as string | null,
    getNextPageParam: (last) => last.nextCursor ?? undefined,
  });

  // 两个视图的计数：列表接口没有 total，只能各取一页上限（100）来算。
  // 超过 100 的租户会显示「100+」，不假装知道精确总数。
  const counts = useQuery({
    queryKey: ["items", "counts"],
    queryFn: async () => {
      const [recent, mine] = await Promise.all([
        api.listItems({ filter: "recent", limit: 100 }),
        api.listItems({ filter: "mine", limit: 100 }),
      ]);
      return {
        recent: recent.items.length,
        recentMore: recent.hasMore,
        mine: mine.items.filter((detail) => !isTerminal(detail.item.status)).length,
        mineMore: mine.hasMore,
      };
    },
    staleTime: 30_000,
  });

  const rows = useMemo(() => items.data?.pages.flatMap((page) => page.items) ?? [], [items.data]);
  // 「待我处理」= 我创建且未结束：服务端 filter=mine 目前只按创建人筛选，
  // 这里在展示层再收掉终态，避免已完成的事项混进待办。
  const visibleRows = useMemo(
    () => (filter === "mine" ? rows.filter((detail) => !isTerminal(detail.item.status)) : rows),
    [filter, rows],
  );

  useEffect(() => {
    track("items_viewed", { filter });
  }, [filter]);

  const fallbackActive = visibleRows.filter((detail) => !isTerminal(detail.item.status)).length;
  const activeCount = counts.data ? counts.data.mine : fallbackActive;
  const activeMore = counts.data ? (counts.data.recentMore || counts.data.mineMore) : items.hasNextPage;
  const meLabel = tenantContext.status === "READY" ? tenantContext.name?.trim() : null;
  const roleLabel =
    tenantContext.status === "READY" ? MEMBER_ROLE_LABEL[tenantContext.membership.role] : null;

  const tabHref = (key: ItemFilter) =>
    selectedId ? `/items/${selectedId}?filter=${key}` : `/items?filter=${key}`;

  const tabCount = (key: ItemFilter): { value: number; more: boolean } | null => {
    if (counts.data) {
      return key === "recent"
        ? { value: counts.data.recent, more: counts.data.recentMore }
        : { value: counts.data.mine, more: counts.data.mineMore };
    }
    if (key !== filter || items.isLoading || items.isError) return null;
    return { value: visibleRows.length, more: Boolean(items.hasNextPage) };
  };

  return (
    <div className={styles.page}>
      <div className="wx-pagehead">
        <div className="wx-ph-left">
          <div className="wx-eyebrow">{selectedId ? "事项 · 详情" : "事项 · 列表"}</div>
          <div className="wx-title-row">
            <h1>事项</h1>
            {activeCount > 0 ? (
              <span className="wx-badge info">
                {activeCount}
                {activeMore ? "+" : ""} 件进行中
              </span>
            ) : null}
          </div>
          <div className="wx-ph-meta">
            <span>
              {meLabel || "我"}
              {roleLabel ? ` · ${roleLabel}` : ""}
            </span>
            <span className="sep">·</span>
            <span>数据范围 全部</span>
            <span className="sep">·</span>
            <span>按最近更新倒序</span>
            <span className="sep">·</span>
            <span className="wx-mono">同步于 {syncedAt}</span>
          </div>
        </div>
        <div className="wx-ph-actions">
          <button
            type="button"
            className="wx-btn ghost"
            aria-expanded={showGuide}
            onClick={() => setShowGuide((open) => !open)}
          >
            浏览说明
          </button>
          <Link href="/inbound?compose=1" className="wx-btn primary">
            新建事项
          </Link>
        </div>
      </div>

      {showGuide ? (
        <div className="wx-notice blue">
          <span>
            事项没有关键字搜索：按「最近事项 / 待我处理」两个视图浏览。最近事项按更新倒序展示全部事项；待我处理只含我创建且还没结束的事项。
          </span>
        </div>
      ) : null}

      <div className={styles.grid}>
        <section className={`wx-card ${styles.listCard}`}>
          <div className={styles.tabs} role="tablist" aria-label="事项筛选">
            {FILTERS.map((entry) => {
              const active = entry.key === filter;
              const count = tabCount(entry.key);
              return (
                <Link
                  key={entry.key}
                  href={tabHref(entry.key)}
                  role="tab"
                  aria-selected={active}
                  aria-current={active ? "page" : undefined}
                  title={entry.hint}
                  className={`${styles.tab}${active ? ` ${styles.tabActive}` : ""}`}
                >
                  {entry.label}
                  {count ? (
                    <span className={styles.tabCount}>
                      {count.value}
                      {count.more ? "+" : ""}
                    </span>
                  ) : null}
                </Link>
              );
            })}
          </div>

          {items.isLoading ? (
            <div className="wx-empty">
              <Spinner label="正在读取事项…" />
            </div>
          ) : items.isError ? (
            <div className="wx-empty">
              <b>事项暂时不可用</b>
              <p>{items.error instanceof Error ? items.error.message : "请稍后重试"}</p>
              <div className={styles.emptyActions}>
                <button
                  type="button"
                  className="wx-btn secondary"
                  onClick={() => void items.refetch()}
                >
                  重试
                </button>
              </div>
            </div>
          ) : visibleRows.length === 0 ? (
            <div className="wx-empty">
              <b>{filter === "mine" ? "待我处理只含我创建且未结束的事项" : "还没有事项"}</b>
              <p>
                {filter === "mine"
                  ? "已完成、已关闭与他人创建的事项不在此视图；切换「最近事项」查看全部。"
                  : UNIFIED_INPUT_PROMPT}
              </p>
              {filter === "recent" ? (
                <div className={styles.emptyActions}>
                  <Link href="/inbound?compose=1" className="wx-btn primary">
                    用一句话或一张照片开始
                  </Link>
                  <Link href="/resources" className="wx-btn secondary">
                    先看看资源
                  </Link>
                </div>
              ) : null}
            </div>
          ) : (
            <div className={styles.itemScroll} role="tabpanel">
              {visibleRows.map((detail) => {
                const { item, customer, sample } = detail;
                const badge = STATUS_BADGE[item.status];
                const stage = item.currentStage ?? item.nextAction ?? badge.label;
                const selected = item.id === selectedId;
                return (
                  <Link
                    key={item.id}
                    href={`/items/${item.id}?filter=${filter}`}
                    onClick={() => track("item_opened", { status: item.status, filter })}
                    className={`${styles.itemRow}${selected ? ` ${styles.itemRowSelected}` : ""}`}
                    aria-current={selected ? "page" : undefined}
                  >
                    <span className={`${badge.dot} ${styles.dot}`} aria-hidden />
                    <span className={styles.itemMain}>
                      <b>{customer?.name ?? "客户待补充"}</b>
                      <span className={styles.ln2}>
                        {sample?.name ?? "样品待补充"} ·{" "}
                        {itemQuantityText(item.quantityMilli, item.unit)}
                      </span>
                      <span className={styles.ln3}>
                        {filter === "mine" ? "我创建 · " : ""}
                        {stage} · 更新 {relativeTime(item.updatedAt)}
                      </span>
                    </span>
                    <span className={styles.itemSide}>
                      <span className={badge.tone}>{badge.label}</span>
                    </span>
                  </Link>
                );
              })}
            </div>
          )}

          {rows.length > 0 ? (
            <div className={styles.loadMore}>
              {items.hasNextPage ? (
                <button
                  type="button"
                  className="wx-btn secondary small"
                  disabled={items.isFetchingNextPage}
                  onClick={() => void items.fetchNextPage()}
                >
                  {items.isFetchingNextPage ? "加载中…" : "加载更多"}
                </button>
              ) : (
                <span className="text-[11.5px] text-ink-400">没有更多了</span>
              )}
            </div>
          ) : null}

          <div className="wx-card-foot">客户 / 样品 / 数量创建后不可改 · 不提供删除</div>
        </section>

        <div className={styles.detailCol}>
          {children ?? (
            <section className={`wx-card ${styles.placeholderCard}`}>
              <div className="wx-empty">
                <b>从左侧选择一件事项</b>
                <p>点任意一行查看状态、来源、关联客户与报价记录；也可以用一句话新建事项。</p>
                <Link href="/inbound?compose=1" className="wx-btn secondary">
                  用一句话新建
                </Link>
              </div>
            </section>
          )}
        </div>
      </div>
    </div>
  );
}