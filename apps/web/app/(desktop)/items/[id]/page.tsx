"use client";

import Link from "next/link";
import { useParams, useRouter, useSearchParams } from "next/navigation";
import { useEffect, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import type { ItemStatus, OrderStatus } from "@weave-order/schema";
import { auditActionLabel } from "@weave-order/schema";
import { formatMoney, Spinner } from "@weave-order/ui";
import { useTenantContext } from "@weave-order/core";
import { useApi } from "@/providers";
import { floorSourceLabel } from "@/floor-source-label";
import { createdByLabel, confirmedByLabel } from "@/format";
import { ITEM_UNIT_LABEL, itemQuantityText } from "@/item-format";
import { ItemsScreen, parseItemFilter } from "../items-screen";
import styles from "./detail.module.css";

/** 事项状态的中文与色调：与 s-006 效果图的状态徽章一一对应。 */
const STATUS_BADGE: Record<ItemStatus, { label: string; tone: string }> = {
  IN_PROGRESS: { label: "进行中", tone: "wx-badge ok" },
  WAITING_INPUT: { label: "待补充", tone: "wx-badge draft" },
  WAITING_DECISION: { label: "待决定", tone: "wx-badge warn" },
  COMPLETED: { label: "已完成", tone: "wx-badge done" },
  CLOSED: { label: "已关闭", tone: "wx-badge neutral" },
};

const QUOTE_BADGE: Record<string, { label: string; tone: string }> = {
  DRAFT: { label: "草稿", tone: "wx-badge draft" },
  SENT: { label: "已确认", tone: "wx-badge ok" },
  ACCEPTED: { label: "客户已接受", tone: "wx-badge done" },
  REJECTED: { label: "已驳回", tone: "wx-badge danger" },
  EXPIRED: { label: "已过期", tone: "wx-badge neutral" },
};

const ORDER_STATUS_LABEL: Record<OrderStatus, string> = {
  DRAFT: "草稿",
  CONFIRMED: "已确认",
  IN_PRODUCTION: "生产中",
  SHIPPED: "已发货",
  COMPLETED: "已完成",
  CANCELLED: "已取消",
};

const TRANSITION_LABEL: Partial<Record<ItemStatus, string>> = {
  WAITING_INPUT: "等我补资料",
  WAITING_DECISION: "等我决定",
  IN_PROGRESS: "回到处理中",
};

function pad(value: number): string {
  return value.toString().padStart(2, "0");
}

/** 审计动作到时间线右侧短标签；具体文案仍交给 auditActionLabel。 */
function auditTail(action: string): string {
  if (action.includes("CREATE")) return "创建";
  if (action.includes("COMPLETE")) return "完成";
  if (action.includes("REVERT")) return "撤销";
  if (action.includes("STATUS")) return "状态";
  return "记录";
}

/** 效果图的「MM-DD HH:mm」口径；无效值不猜测，直接显示占位。 */
function formatDateTime(iso: string | null | undefined): string {
  if (!iso) return "—";
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return "—";
  return `${pad(date.getMonth() + 1)}-${pad(date.getDate())} ${pad(date.getHours())}:${pad(
    date.getMinutes(),
  )}`;
}

/**
 * 事项详情（s-006 右列）：事项头、状态、来源、关联客户与报价、状态记录、动作区。
 *
 * 两个交互纪律（WAN-196 设计评审）：
 * 1. 主行动只有一个 —— 「标记完成」是这件事的终点；其余状态迁移降为次级。
 * 2. 「关闭事项」是破坏性动作，收进二次确认弹窗，不与主行动并列。
 */
export default function ItemDetailPage() {
  const params = useParams<{ id: string }>();
  const searchParams = useSearchParams();
  const itemId = params?.id;
  const filter = parseItemFilter(searchParams.get("filter"));
  const api = useApi();
  const tenantContext = useTenantContext(api);
  const membership = tenantContext.status === "READY" ? tenantContext.membership : null;
  const mySubject = membership?.subject ?? null;
  const myMembershipId = membership?.id ?? null;
  const router = useRouter();
  const queryClient = useQueryClient();
  const key = ["item", itemId] as const;

  const itemQuery = useQuery({
    queryKey: key,
    queryFn: () => api.getItem(itemId),
    enabled: Boolean(itemId),
  });
  const [feedback, setFeedback] = useState<string | null>(null);
  const [confirmClose, setConfirmClose] = useState(false);
  const [quotePrice, setQuotePrice] = useState("");
  const [copied, setCopied] = useState(false);
  const [undoNotice, setUndoNotice] = useState<{
    token: string;
    until: number | null;
  } | null>(null);
  const [undoSeconds, setUndoSeconds] = useState<number | null>(null);

  // 撤销窗口只有 60 秒：倒计时归零就把按钮收起来，避免点了才被服务端拒绝。
  useEffect(() => {
    if (!undoNotice?.until) {
      setUndoSeconds(null);
      return;
    }
    const tick = () => {
      setUndoSeconds(Math.max(0, Math.ceil((undoNotice.until! - Date.now()) / 1000)));
    };
    tick();
    const timer = window.setInterval(tick, 1000);
    return () => window.clearInterval(timer);
  }, [undoNotice]);

  const quotesQuery = useQuery({
    queryKey: ["item", itemId, "quotes"],
    queryFn: () => api.listItemQuotes(itemId),
    enabled: Boolean(itemId),
  });
  /**
   * 「可观察的业务结果」按账本判定：确认过就算，哪怕后来过了有效期。
   * 服务端的 ITEM_RESULT_MISSING 检查用的也是账本状态，两边必须同口径，
   * 否则会出现「服务端允许完成、前端却找不到已确认报价」的空按钮。
   */
  const confirmedQuote = quotesQuery.data?.quotes.find(
    (quote) =>
      quote.status === "SENT" || quote.status === "ACCEPTED" || quote.confirmedAt !== null,
  );
  const quotes = quotesQuery.data?.quotes ?? [];
  const latestQuote =
    quotes.length > 0
      ? [...quotes].sort((left, right) => (right.version ?? 0) - (left.version ?? 0))[0]
      : null;

  // 报价列表只带总额；单价与单位要读报价详情，避免前端反算金额。
  const latestQuoteDetail = useQuery({
    queryKey: ["quote", latestQuote?.id, "detail"],
    queryFn: () => api.quote(latestQuote!.id),
    enabled: Boolean(latestQuote?.id),
    retry: false,
  });

  // 事项审计：服务端审计列表支持按 entityId 关键字过滤，能补齐状态迁移历史。
  // 权限按 OWN 裁剪时只能看到本人动作，读不到就退回本地事实。
  const auditQuery = useQuery({
    queryKey: ["item", itemId, "audit"],
    queryFn: () => api.auditLog({ entityType: "item", keyword: itemId, limit: 50 }),
    enabled: Boolean(itemId) && typeof api.auditLog === "function",
    retry: false,
  });

  // 订单列表只支持按客户筛选；先取该客户订单，再对报价确认后的少量候选读工作面，
  // 用 quoteId 精确匹配，避免把同客户其它订单冒充成本事项的订单。
  const orderCustomer = itemQuery.data?.customer;
  const relatedOrders = useQuery({
    queryKey: ["item", itemId, "orders", confirmedQuote?.id],
    enabled:
      Boolean(orderCustomer && confirmedQuote) &&
      typeof api.orders === "function" &&
      typeof api.orderWorkbench === "function",
    retry: false,
    staleTime: 60_000,
    queryFn: async () => {
      const quote = confirmedQuote!;
      const list = await api.orders({ customerId: orderCustomer!.id, limit: 50 });
      const since = quote.createdAt ? new Date(quote.createdAt).getTime() - 86_400_000 : 0;
      const candidates = list.orders
        .filter((order) => new Date(order.createdAt).getTime() >= since)
        .slice(0, 6);
      const matched = await Promise.all(
        candidates.map(async (order) => {
          try {
            const workbench = await api.orderWorkbench(order.id);
            return workbench.order.quoteId === quote.id ? order : null;
          } catch {
            return null;
          }
        }),
      );
      return matched.filter((order): order is NonNullable<typeof order> => order !== null);
    },
  });
  const copyQuery = useQuery({
    queryKey: ["quote", confirmedQuote?.id, "copy-text"],
    queryFn: () => api.quoteCopyText(confirmedQuote!.id),
    enabled: Boolean(confirmedQuote),
  });

  const basisQuery = useQuery({
    queryKey: ["quote", confirmedQuote?.id, "basis"],
    queryFn: () => api.quoteBasis(confirmedQuote!.id),
    enabled: Boolean(confirmedQuote),
    retry: false,
  });
  const undo = useMutation({
    mutationFn: (token: string) => api.undoItemTransition(itemId, { undoToken: token }),
    onSuccess: () => {
      setUndoNotice(null);
      setFeedback("已撤销状态变更");
      void queryClient.invalidateQueries({ queryKey: key });
      void queryClient.invalidateQueries({ queryKey: ["items"] });
    },
    onError: (error) => {
      setUndoNotice(null);
      setFeedback(error instanceof Error ? error.message : "撤销失败，请刷新后查看");
      void queryClient.invalidateQueries({ queryKey: key });
      void queryClient.invalidateQueries({ queryKey: ["items"] });
    },
  });

  const transition = useMutation({
    onMutate: () => setUndoNotice(null),
    mutationFn: (status: ItemStatus) => api.transitionItem(itemId, { status }),
    onSuccess: (detail) => {
      queryClient.setQueryData(key, detail);
      void queryClient.invalidateQueries({ queryKey: ["items"] });
      setUndoNotice(
        detail.undoToken
          ? {
              token: detail.undoToken,
              until: detail.undoUntil ? Date.parse(detail.undoUntil) : null,
            }
          : null,
      );
      // 撤销条已经承载这条消息，再写一行内联提示就是同一句话说两遍。
      setFeedback(detail.undoToken ? null : "事项状态已更新");
      setConfirmClose(false);
    },
    onError: (error) => setFeedback(error instanceof Error ? error.message : "状态更新失败"),
  });
  const complete = useMutation({
    onMutate: () => setUndoNotice(null),
    mutationFn: () => api.completeItem(itemId),
    onSuccess: (detail) => {
      queryClient.setQueryData(key, detail);
      setUndoNotice(null);
      void queryClient.invalidateQueries({ queryKey: ["items"] });
      setFeedback("事项已完成");
    },
    onError: (error) =>
      setFeedback(error instanceof Error ? error.message : "完成失败：还缺可观察的业务结果"),
  });
  const createQuote = useMutation({
    mutationFn: () => {
      const cents = quotePrice.trim() ? Math.round(Number(quotePrice) * 100) : undefined;
      if (cents !== undefined && (!Number.isFinite(cents) || cents <= 0)) {
        throw new Error("单价必须大于 0");
      }
      return api.createItemQuote(
        itemId,
        cents ? { unitPrice: { amount: cents, currency: "CNY" } } : {},
      );
    },
    onSuccess: (quote) => {
      void queryClient.invalidateQueries({ queryKey: ["item", itemId, "quotes"] });
      router.push(`/items/${itemId}/quotes/${quote.draft.id}`);
    },
    onError: (error) => setFeedback(error instanceof Error ? error.message : "报价生成失败"),
  });

  const copyResult = async () => {
    if (!copyQuery.data) return;
    try {
      await navigator.clipboard.writeText(copyQuery.data.text);
      setCopied(true);
    } catch {
      setFeedback("浏览器拒绝了剪贴板权限，请手动全选复制");
    }
  };

  if (itemQuery.isLoading) {
    return (
      <ItemsScreen filter={filter} selectedId={itemId}>
        <div className={styles.page}>
          <section className="wx-card">
            <div className="wx-empty">
              <Spinner label="正在读取事项…" />
            </div>
          </section>
        </div>
      </ItemsScreen>
    );
  }
  if (itemQuery.isError || !itemQuery.data) {
    return (
      <ItemsScreen filter={filter} selectedId={itemId}>
        <div className={styles.page}>
          <section className="wx-card">
            <div className="wx-empty">
              <b>找不到这个事项</b>
              <p>
                {itemQuery.error instanceof Error
                  ? itemQuery.error.message
                  : "请从事项列表重新进入"}
              </p>
              <Link href="/items" className="wx-btn secondary">
                返回事项列表
              </Link>
            </div>
          </section>
        </div>
      </ItemsScreen>
    );
  }

  const { item, customer, sample, allowedTransitions } = itemQuery.data;
  const statusBadge = STATUS_BADGE[item.status];
  const terminal = item.status === "COMPLETED" || item.status === "CLOSED";
  const statusTransitions = allowedTransitions.filter(
    (status) => status !== "COMPLETED" && status !== "CLOSED",
  );
  const canClose = allowedTransitions.includes("CLOSED");
  const busy = transition.isPending || complete.isPending || undo.isPending;
  const latestBadge = latestQuote
    ? (QUOTE_BADGE[latestQuote.status] ?? {
        label: latestQuote.status,
        tone: "wx-badge neutral",
      })
    : null;
  const latestLine = latestQuoteDetail.data?.draft.items[0] ?? null;
  const creator = createdByLabel(item.createdBy, myMembershipId, mySubject);
  const shortId = item.id.slice(0, 8).toUpperCase();

  // 状态记录优先读事项审计：能还原每次状态迁移；审计读不到时退回事项与报价的本地事实。
  const timeline: {
    key: string;
    at: string;
    who: string;
    text: string;
    tail: string;
  }[] = [];
  const auditEvents = auditQuery.data?.items ?? [];
  if (auditEvents.length > 0) {
    for (const entry of auditEvents) {
      // 审计列表只给摘要，不含 after 快照；状态迁移的前值→后值由服务端摘要给出。
      // 历史行没有迁移值时明确说明，不留下四条一模一样的「变更了事项状态」。
      const summary = entry.summary?.trim() || auditActionLabel(entry.action);
      const statusAction =
        entry.action === "ITEM_STATUS_CHANGED" || entry.action === "ITEM_STATUS_REVERTED";
      timeline.push({
        key: `${itemId}-audit-${entry.seq}`,
        at: entry.createdAt,
        who:
          entry.actorName?.trim() ||
          (entry.actorType === "AGENT"
            ? "小织"
            : entry.actorType === "SYSTEM"
              ? "系统"
              : // 历史行没有姓名快照：和「创建人」用同一套口径，别让同一人一处「我」一处「同事」。
                createdByLabel(entry.actorId, myMembershipId, mySubject)),
        text: statusAction && !summary.includes("→") ? `${summary} · 迁移值未留存` : summary,
        tail: auditTail(entry.action),
      });
    }
  } else {
    if (item.createdAt) {
      timeline.push({
        key: "created",
        at: item.createdAt,
        who: creator,
        text: item.sourceIntentId ? "由统一输入创建事项" : "创建事项",
        tail: "创建",
      });
    }
    for (const quote of quotes) {
      if (quote.createdAt) {
        timeline.push({
          key: `${quote.id}-created`,
          at: quote.createdAt,
          who: "系统",
          text: `报价 ${quote.quoteNumber} 创建`,
          tail: "草稿",
        });
      }
    }
    if (
      item.updatedAt &&
      (!item.createdAt ||
        Math.abs(new Date(item.updatedAt).getTime() - new Date(item.createdAt).getTime()) > 1000)
    ) {
      timeline.push({
        key: "updated",
        at: item.updatedAt,
        who: "系统",
        text: `最近更新，当前状态为${statusBadge.label}`,
        tail: statusBadge.label,
      });
    }
  }
  // 报价确认是事项时间线上的关键节点，但审计实体是报价，单独补进来。
  for (const quote of quotes) {
    if (quote.confirmedAt) {
      timeline.push({
        key: `${quote.id}-confirmed`,
        at: quote.confirmedAt,
        who: confirmedByLabel(quote.confirmedByName, quote.confirmedBy, mySubject),
        text: `报价 ${quote.quoteNumber} 已确认`,
        tail: "已确认",
      });
    }
  }
  timeline.sort((left, right) => new Date(left.at).getTime() - new Date(right.at).getTime());

  return (
    <ItemsScreen filter={filter} selectedId={itemId}>
      <div className={styles.page}>
        <section className="wx-card">
        <div className="wx-card-head">
          <h2>事项详情</h2>
          <span className="sub">创建于 {formatDateTime(item.createdAt)}</span>
          <div className="right">
            <span className={statusBadge.tone}>{statusBadge.label}</span>
            <span className="wx-mono">#{shortId}</span>
          </div>
        </div>
        <div className="wx-card-body">
          <div className={styles.kvItem}>
            <span className={styles.k}>客户</span>
            <span className={styles.v}>
              {customer ? (
                <Link href={`/panorama/customers/${customer.id}`}>{customer.name}</Link>
              ) : (
                "待补充"
              )}
            </span>
            <span className={styles.k}>样品</span>
            <span className={styles.v}>
              {sample ? (
                <Link href={`/panorama/samples/${sample.id}/review`}>{sample.name}</Link>
              ) : (
                "待补充"
              )}
              {sample ? (
                <span className="wx-mono text-[11px] text-ink-400"> {sample.code}</span>
              ) : null}
            </span>

            <span className={styles.k}>数量</span>
            <span className={`${styles.v} wx-mono`}>
              {itemQuantityText(item.quantityMilli, item.unit)}
            </span>
            <span className={styles.k}>当前阶段</span>
            <span className={styles.v}>{item.currentStage ?? "—"}</span>

            <span className={styles.k}>下一步</span>
            <span className={styles.v}>{item.nextAction ?? "—"}</span>
            <span className={styles.k}>创建人</span>
            <span className={styles.v}>
              {creator}
              {item.sourceIntentId ? " · 统一输入" : ""}
            </span>

            <span className={styles.k}>来源</span>
            <span className={styles.v}>
              {item.sourceIntentId
                ? `统一输入 · ${item.sourceIntentId.slice(0, 8)}`
                : "—"}
            </span>
          </div>
          {customer?.status === "DRAFT" || sample?.status === "DRAFT" ? (
            <div className="wx-notice amber mt-2">
              <span>还有资源是草稿态：先确认可用，再继续报价。</span>
            </div>
          ) : null}
        </div>
      </section>

      <div className={styles.split2}>
        {/* 报价是这件事的主线，不另开审批入口。 */}
        <section className="wx-card">
          <div className="wx-card-head">
            <h2>报价</h2>
            <span className="sub">{latestQuote?.quoteNumber ?? "尚无报价"}</span>
            {latestQuote?.version ? (
              <div className="right">版本 v{latestQuote.version}</div>
            ) : null}
          </div>
          <div className="wx-card-body">
            {latestQuote && latestBadge ? (
              <>
                <div className={styles.spread}>
                  <div>
                    <div className={styles.amtLabel}>合计（含税）</div>
                    <div className={styles.amt}>{formatMoney(latestQuote.total)}</div>
                  </div>
                  <span className={latestBadge.tone}>{latestBadge.label}</span>
                </div>
                <div className={styles.rule} />
                <div className={styles.quoteLine}>
                  <span>数量</span>
                  <b className="wx-mono">
                    {itemQuantityText(item.quantityMilli, item.unit)}
                  </b>
                </div>
                {latestLine ? (
                  <div className={styles.quoteLine}>
                    <span>单价</span>
                    <b className="wx-mono">
                      {formatMoney(latestLine.unitPrice)} /{" "}
                      {ITEM_UNIT_LABEL[latestLine.quantity.unit] ?? latestLine.quantity.unit}
                    </b>
                  </div>
                ) : null}
                <div className={styles.quoteLine}>
                  <span>状态</span>
                  <b>{latestBadge.label}</b>
                </div>
                <div className={styles.quoteLine}>
                  <span>确认</span>
                  <b>
                    {latestQuote.confirmedAt
                      ? `${formatDateTime(latestQuote.confirmedAt)} · ${confirmedByLabel(
                          latestQuote.confirmedByName,
                          latestQuote.confirmedBy,
                          mySubject,
                        )}`
                      : "尚未确认"}
                  </b>
                </div>
                <Link
                  href={`/items/${itemId}/quotes/${latestQuote.id}`}
                  className={`wx-btn secondary small block ${styles.quoteBtn}`}
                >
                  打开报价
                </Link>
                {quotes.length > 1 ? (
                  <ul className={styles.versionList}>
                    {quotes
                      .filter((quote) => quote.id !== latestQuote.id)
                      .map((quote) => (
                        <li key={quote.id} className={styles.versionRow}>
                          <Link href={`/items/${itemId}/quotes/${quote.id}`}>
                            {quote.quoteNumber}
                          </Link>
                          <span>
                            v{quote.version ?? "—"} · {formatMoney(quote.total)}
                          </span>
                        </li>
                      ))}
                  </ul>
                ) : null}
              </>
            ) : (
              <>
                <p className={styles.faintText}>这个事项还没有报价。</p>
                {!terminal ? (
                  <div className="mt-3 grid gap-2">
                    <label className="wx-field">
                      <span className={styles.faintText}>
                        单价（元，留空由系统按成本底线给建议价）
                      </span>
                      <input
                        type="number"
                        min="0"
                        step="0.01"
                        inputMode="decimal"
                        value={quotePrice}
                        onChange={(event) => setQuotePrice(event.target.value)}
                        className="wx-input"
                        aria-label="报价单价（元）"
                      />
                    </label>
                    <button
                      type="button"
                      className="wx-btn secondary"
                      disabled={createQuote.isPending}
                      onClick={() => createQuote.mutate()}
                    >
                      {createQuote.isPending ? "正在生成…" : "发起报价"}
                    </button>
                  </div>
                ) : null}
              </>
            )}
            {!terminal && latestQuote && !confirmedQuote ? (
              <p className={`${styles.faintText} mt-2`}>
                还有未确认的报价版本，打开其中一份完成确认即可定稿。
              </p>
            ) : null}
          </div>
        </section>

        <section className="wx-card">
          <div className="wx-card-head">
            <h2>状态记录</h2>
            {/* 撤销控件只在本页刚改完状态时出现；没有控件就别承诺「可撤销」。 */}
            <div className="right">
              {terminal
                ? "终态 · 不再迁移"
                : undoNotice && (undoSeconds === null || undoSeconds > 0)
                  ? `撤销窗口剩余 ${undoSeconds ?? 60} 秒`
                  : "每次变更都写入审计"}
            </div>
          </div>
          <div className="wx-card-body" style={{ paddingTop: 4, paddingBottom: 6 }}>
            {timeline.length > 0 ? (
              <div className={`wx-timeline ${styles.timeline}`}>
                {timeline.map((event) => (
                  <div className="wx-time-row" key={event.key}>
                    <time>{formatDateTime(event.at)}</time>
                    <span>
                      <span className="who">{event.who}</span> {event.text}
                    </span>
                    <span className="tail">{event.tail}</span>
                  </div>
                ))}
              </div>
            ) : (
              <p className={styles.faintText}>暂无状态记录。</p>
            )}
          </div>
        </section>
      </div>

      <section className="wx-card">
        <div className="wx-card-head">
          <h2>关联订单</h2>
          <span className="sub">按已确认报价匹配</span>
          {relatedOrders.data ? <div className="right">{relatedOrders.data.length} 单</div> : null}
        </div>
        <div className="wx-card-body">
          {!confirmedQuote ? (
            <p className={styles.faintText}>报价确认后才会生成直接关联的订单。</p>
          ) : relatedOrders.isLoading ? (
            <p className={styles.faintText}>正在核对客户订单…</p>
          ) : relatedOrders.isError ? (
            <p className={styles.faintText}>无权查看订单，或订单读取失败。</p>
          ) : (relatedOrders.data?.length ?? 0) === 0 ? (
            <p className={styles.faintText}>还没有由这份报价生成的订单。</p>
          ) : (
            <ul className={styles.versionList}>
              {relatedOrders.data!.map((order) => (
                <li key={order.id} className={styles.versionRow}>
                  <Link href={`/panorama/orders/${order.id}`}>{order.code}</Link>
                  <span>
                    {ORDER_STATUS_LABEL[order.status]} · {formatMoney(order.total)} · 交期{" "}
                    {order.dueDate ? formatDateTime(order.dueDate) : "—"}
                  </span>
                </li>
              ))}
            </ul>
          )}
        </div>
      </section>

      {item.status === "COMPLETED" ? (
        <section className="wx-card">
          <div className="wx-card-head">
            <h2>完成审计</h2>
            <span className="right">只读 · 无动作按钮</span>
          </div>
          <div className="wx-card-body">
            <div className="grid grid-cols-[88px_minmax(0,1fr)] gap-x-[10px] gap-y-[7px] items-baseline">
              <span className="text-[11px] text-ink-400">完成人</span>
              <span className="text-[12.5px] text-ink-900">
                {confirmedByLabel(
                  confirmedQuote?.confirmedByName,
                  confirmedQuote?.confirmedBy,
                  mySubject,
                  
                )}
              </span>
              <span className="text-[11px] text-ink-400">完成时间</span>
              <span className="wx-mono text-[12px] text-ink-900">
                {formatDateTime(confirmedQuote?.confirmedAt ?? item.updatedAt)}
              </span>
              <span className="text-[11px] text-ink-400">依据报价</span>
              <span className="text-[12.5px] text-ink-900">
                {confirmedQuote
                  ? `${confirmedQuote.quoteNumber}${
                      confirmedQuote.version ? ` · v${confirmedQuote.version}` : ""
                    } · 已确认 · ${formatMoney(confirmedQuote.total)}`
                  : "—"}
              </span>
              <span className="text-[11px] text-ink-400">审计编号</span>
              <span className="wx-mono text-[12px] text-ink-900">#{shortId}</span>
            </div>
            <div className="wx-notice green mt-2">
              <svg
                width="14"
                height="14"
                viewBox="0 0 16 16"
                fill="none"
                stroke="currentColor"
                strokeWidth="1.6"
                aria-hidden
              >
                <path d="M3 8.4l3.2 3.2L13 4.8" />
              </svg>
              <span>
                事项已完成，客户、样品、数量与报价均只读；完成与关闭都写审计，不提供删除。
              </span>
            </div>
          </div>
        </section>
      ) : null}

      {confirmedQuote ? (
        <section className={`wx-card ${styles.supplement}`}>
          <div className="wx-card-head">
            <h2>已确认报价</h2>
            <span className="sub">{confirmedQuote.quoteNumber}</span>
            <div className="right">{formatMoney(confirmedQuote.total)}</div>
          </div>
          <div className="wx-card-body">
            <p className={styles.faintText}>
              确认人{" "}
              {confirmedByLabel(
                confirmedQuote.confirmedByName,
                confirmedQuote.confirmedBy,
                mySubject,
              )}
              {confirmedQuote.confirmedAt
                ? ` · ${new Date(confirmedQuote.confirmedAt).toLocaleString("zh-CN")}`
                : ""}
              ｜ 价格已定稿，可随时复制给客户
            </p>
            {copyQuery.data ? (
              <>
                <pre className="mt-3 overflow-x-auto whitespace-pre-wrap rounded-md bg-paper p-3 text-sm text-ink-900">
                  {copyQuery.data.text}
                </pre>
                <div className="mt-2 flex flex-wrap gap-2">
                  <button
                    type="button"
                    className="wx-btn primary"
                    onClick={() => void copyResult()}
                  >
                    {copied ? "已复制" : "复制报价文本"}
                  </button>
                  <Link
                    href={`/items/${itemId}/quotes/${confirmedQuote.id}`}
                    className="wx-btn secondary"
                  >
                    查看报价与依据
                  </Link>
                </div>
              </>
            ) : (
              <p className={`${styles.faintText} mt-2`}>正在整理报价文本…</p>
            )}
          </div>
        </section>
      ) : null}

      {confirmedQuote && basisQuery.data && !basisQuery.isError ? (
        <section className={`wx-card min-w-0 ${styles.supplement}`}>
          <div className="wx-card-head">
            <h2>已确认报价的定价依据</h2>
          </div>
          <div className="wx-card-body">
            {basisQuery.data.lastDealUnitPrice && basisQuery.data.lastDealAt ? (
              <p className="text-xs text-ink-500">
                历史成交参考：{formatMoney(basisQuery.data.lastDealUnitPrice)} ·{" "}
                {new Date(basisQuery.data.lastDealAt).toLocaleString("zh-CN")}
              </p>
            ) : null}
            {/* 窄屏不用横滚表格：底价和毛利被挤到屏幕外，等于又看不见依据了。 */}
            <ul className="mt-3 grid gap-3 md:hidden">
              {basisQuery.data.lines.map((line) => (
                <li key={line.lineIndex} className="rounded-md border border-line/70 p-3 text-sm">
                  <p className="break-words font-medium text-ink-900">
                    {line.sampleCode} · {line.sampleName}
                  </p>
                  <dl className="mt-2 grid grid-cols-2 gap-x-3 gap-y-1 text-xs">
                    {[
                      ["单价", formatMoney(line.unitPrice)],
                      ["样品成本底线", formatMoney(line.sampleCostFloor)],
                      ["含最低毛利的底价", formatMoney(line.priceFloor)],
                      ["毛利空间", `${(line.marginBps / 100).toFixed(1)}%`],
                      ["底价来源", floorSourceLabel(line.floorSource)],
                    ].map(([label, value]) => (
                      <div key={label} className="min-w-0">
                        <dt className="text-ink-400">{label}</dt>
                        <dd className="break-words text-ink-700">{value}</dd>
                      </div>
                    ))}
                  </dl>
                </li>
              ))}
            </ul>
            <div className="mt-3 hidden md:block">
              <table className="wx-table">
                <thead>
                  <tr>
                    {[
                      "样品",
                      "单价",
                      "样品成本底线",
                      "含最低毛利的底价",
                      "毛利空间",
                      "底价来源",
                    ].map((label) => (
                      <th key={label}>{label}</th>
                    ))}
                  </tr>
                </thead>
                <tbody>
                  {basisQuery.data.lines.map((line) => (
                    <tr key={line.lineIndex} className="text-ink-700">
                      <td className="max-w-64 break-words">
                        {line.sampleCode} · {line.sampleName}
                      </td>
                      <td>{formatMoney(line.unitPrice)}</td>
                      <td>{formatMoney(line.sampleCostFloor)}</td>
                      <td>{formatMoney(line.priceFloor)}</td>
                      <td>{(line.marginBps / 100).toFixed(1)}%</td>
                      <td className="max-w-64 break-words">
                        {floorSourceLabel(line.floorSource)}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>
        </section>
      ) : null}

      {!terminal ? (
        <section className={`wx-card ${styles.actCard}`}>
          <div className={styles.actBar}>
            <button
              type="button"
              className="wx-btn primary"
              disabled={!confirmedQuote || busy}
              onClick={() => complete.mutate()}
            >
              {complete.isPending ? "完成中…" : "标记完成"}
            </button>
            {canClose ? (
              <button
                type="button"
                className={`wx-btn ${styles.dangerGhost}`}
                disabled={busy}
                onClick={() => setConfirmClose(true)}
              >
                关闭事项
              </button>
            ) : null}
            {undoNotice && (undoSeconds === null || undoSeconds > 0) ? (
              <button
                type="button"
                className="wx-btn ghost"
                disabled={undo.isPending}
                onClick={() => undo.mutate(undoNotice.token)}
              >
                撤销状态变更
                {undoSeconds !== null ? (
                  <span className="wx-mono">{undoSeconds}s</span>
                ) : null}
              </button>
            ) : null}
            {statusTransitions.map((status) => (
              <button
                key={status}
                type="button"
                className="wx-btn ghost"
                disabled={busy}
                onClick={() => transition.mutate(status)}
              >
                {TRANSITION_LABEL[status] ?? STATUS_BADGE[status].label}
              </button>
            ))}
            <span className={styles.actHint}>
              {confirmedQuote ? (
                "完成需存在已确认报价，完成后只读"
              ) : (
                <span className={styles.dangerHint}>事项还没有可观察的业务结果</span>
              )}
            </span>
          </div>
          {!confirmedQuote ? (
            <div className={styles.actNotice}>
              <div className="wx-notice amber">
                <svg
                  width="14"
                  height="14"
                  viewBox="0 0 16 16"
                  fill="none"
                  stroke="currentColor"
                  strokeWidth="1.4"
                  aria-hidden
                >
                  <path d="M8 2.4l5.6 10.2H2.4z" />
                  <path d="M8 6.4v3" />
                  <circle cx="8" cy="11.2" r=".6" fill="currentColor" stroke="none" />
                </svg>
                <span>
                  完成按钮不可用：事项还没有可观察的业务结果。
                  {quotes.length > 0
                    ? "该事项当前只有未确认的报价，需先取得客户回价并由 OWNER / MANAGER 确认后才能完成；"
                    : "该事项还没有报价，需先发起并确认一份报价；"}
                  关闭为终态，不可撤销。
                </span>
              </div>
            </div>
          ) : null}
          {feedback ? (
            <div className={styles.actNotice}>
              <p className={styles.feedback} role="status">
                {feedback}
              </p>
            </div>
          ) : null}
        </section>
      ) : item.status === "CLOSED" ? (
        <section className="wx-card">
          <div className="wx-card-body">
            <p className={styles.faintText}>事项已关闭，状态与结果保留可查。</p>
          </div>
        </section>
      ) : null}

      {confirmClose && canClose ? (
        <div
          className={styles.overlay}
          role="presentation"
          onMouseDown={(event) => {
            if (event.target === event.currentTarget) setConfirmClose(false);
          }}
        >
          <div
            className={styles.modal}
            role="dialog"
            aria-modal="true"
            aria-labelledby="close-item-title"
          >
            <h2 id="close-item-title">确认关闭事项？</h2>
            <p>关闭后不可恢复，需二次确认。关闭是终态，不再接受任何状态迁移，也无法重新打开。</p>
            <div className={styles.modalSummary}>
              <div className={styles.modalRow}>
                <span>客户</span>
                <b>{customer?.name ?? "待补充"}</b>
              </div>
              <div className={styles.modalRow}>
                <span>样品 / 数量</span>
                <b>
                  {sample?.name ?? "待补充"} ·{" "}
                  {itemQuantityText(item.quantityMilli, item.unit)}
                </b>
              </div>
              <div className={styles.modalRow}>
                <span>当前状态</span>
                <b>{statusBadge.label}</b>
              </div>
              <div className={styles.modalRow}>
                <span>影响</span>
                <b>审计留存，不提供删除</b>
              </div>
            </div>
            <div className={styles.modalActions}>
              <button
                type="button"
                className="wx-btn secondary"
                onClick={() => setConfirmClose(false)}
              >
                再想想
              </button>
              <button
                type="button"
                className={`wx-btn ${styles.dangerBtn}`}
                disabled={busy}
                onClick={() => transition.mutate("CLOSED")}
              >
                确认关闭
              </button>
            </div>
          </div>
        </div>
      ) : null}
      </div>
    </ItemsScreen>
  );
}