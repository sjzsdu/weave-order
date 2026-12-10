"use client";

import { useMemo, useRef, useState } from "react";
import type { ReactNode } from "react";
import Link from "next/link";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { MEMBER_ROLE_LABEL } from "@weave-order/schema";
import type { Money, QuoteBasis, QuoteDetail, QuotePriceChange } from "@weave-order/schema";
import { Spinner, cn, formatMoney } from "@weave-order/ui";
import { centsToYuanInput, useCustomers, useTenantContext } from "@weave-order/core";
import { useApi } from "@/providers";
import { floorSourceLabel } from "@/floor-source-label";
import { confirmedByLabel } from "@/format";
import { ITEM_UNIT_LABEL } from "@/item-format";
import { SampleCardPrint } from "@/sample-card-print";
import { SharePanel } from "@/share-panel";
import styles from "./quote-workbench.module.css";

/**
 * 报价工作台（P0a-5，旅程 A，效果图 s-002）。
 *
 * 用户的路径只有一条：看依据 → 改价 → 确认价格 → 复制给客户 → 事项完成。
 * 这里没有任何审批队列或审批入口：D1 已取消报价审批，确认即定稿，
 * 只保留确认人留痕（`confirmQuote` 的幂等键保证重复点击不产生第二条审计）。
 *
 * 布局：左侧明细 / 本次改价 / 发给客户的文本，右侧客户汇总 / 依据 / 风险 /
 * 确认记录，底部动作条保留「保存改价」「确认价格」「回到事项」的出口。
 */

const QUOTE_STATUS_LABEL: Record<string, string> = {
  DRAFT: "待确认价格",
  SENT: "已确认价格",
  ACCEPTED: "客户已接受",
  REJECTED: "已驳回",
  EXPIRED: "已过期",
};

function dateText(iso: string | null | undefined): string {
  if (!iso) return "—";
  return new Date(iso).toLocaleString("zh-CN", {
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
  });
}

function dayText(iso: string | null | undefined): string {
  if (!iso) return "—";
  return new Date(iso).toLocaleDateString("zh-CN", {
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  });
}

function daysUntil(iso: string | null | undefined): number | null {
  if (!iso) return null;
  const end = new Date(iso).getTime();
  if (!Number.isFinite(end)) return null;
  return Math.ceil((end - Date.now()) / 86_400_000);
}

function yuanToCents(raw: string): number | null {
  const value = Number(raw.trim());
  if (!Number.isFinite(value) || value <= 0) return null;
  return Math.round(value * 100);
}

function quantityText(quantity: { value: number; unit: string }): string {
  const label = ITEM_UNIT_LABEL[quantity.unit] ?? quantity.unit;
  return `${quantity.value.toLocaleString("zh-CN", { maximumFractionDigits: 3 })} ${label}`;
}

function deltaPctText(bps: number): string {
  const value = bps / 100;
  return `${value >= 0 ? "+" : ""}${value.toFixed(1)}%`;
}

/** diff 里的值可能是金额、数量或纯文本，统一成人能读的一行。 */
function diffValue(value: unknown): string {
  if (value === null || value === undefined) return "—";
  if (typeof value === "object" && "amount" in value && "currency" in value) {
    return formatMoney(value as { amount: number; currency: "CNY" });
  }
  if (typeof value === "object" && "value" in value && "unit" in value) {
    const quantity = value as { value: number; unit: string };
    return `${quantity.value} ${ITEM_UNIT_LABEL[quantity.unit] ?? quantity.unit}`;
  }
  if (typeof value === "string" || typeof value === "number" || typeof value === "boolean") {
    return String(value);
  }
  return JSON.stringify(value);
}

/**
 * 行内出处：内核把每行数字的来源写在 `provenance` 里。
 * `previousValue` 是上一次人工改价前的单价（分），也就是效果图里的「建议价」。
 */
interface LineProvenance {
  unitPrice?: {
    source?: string;
    value?: number;
    previousValue?: number;
  };
}

function lineProvenance(line: { provenance?: Record<string, unknown> }): LineProvenance {
  return line.provenance ?? {};
}

/** 建议价：人工改过价就取改价前的那个价，没改过就没有独立的建议价。 */
function suggestedUnitPrice(line: { provenance?: Record<string, unknown> }): number | null {
  const previous = lineProvenance(line).unitPrice?.previousValue;
  return typeof previous === "number" && previous > 0 ? previous : null;
}

function CopyIcon() {
  return (
    <svg width="14" height="14" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.5" aria-hidden>
      <rect x="5.4" y="5.4" width="8.2" height="8.2" rx="1.4" />
      <path d="M10.6 5.4V3.8c0-.8-.6-1.4-1.4-1.4H3.8c-.8 0-1.4.6-1.4 1.4v5.4c0 .8.6 1.4 1.4 1.4h1.6" />
    </svg>
  );
}

function ClockIcon() {
  return (
    <svg width="15" height="15" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.4" aria-hidden>
      <circle cx="8" cy="8" r="6.2" />
      <path d="M8 4.8v3.6l2.2 1.4" />
    </svg>
  );
}

function ShareIcon() {
  return (
    <svg width="14" height="14" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.5" aria-hidden>
      <path d="M6.6 9.4a2.6 2.6 0 0 0 3.7 0l2-2a2.6 2.6 0 0 0-3.7-3.7l-.9.9" />
      <path d="M9.4 6.6a2.6 2.6 0 0 0-3.7 0l-2 2a2.6 2.6 0 0 0 3.7 3.7l.9-.9" />
    </svg>
  );
}

/** 页面头的时间戳用「MM-DD HH:mm」，与效果图一致。 */
function stampText(iso: string | null | undefined): string {
  if (!iso) return "—";
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return "—";
  const pad = (value: number) => String(value).padStart(2, "0");
  return `${pad(date.getMonth() + 1)}-${pad(date.getDate())} ${pad(date.getHours())}:${pad(
    date.getMinutes(),
  )}`;
}

function QuoteStatusBadge({ quote }: { quote: QuoteDetail }) {
  if (quote.status === "DRAFT") {
    return <span className={cn("wx-badge", styles.statusDraft)}>草稿 v{quote.version}</span>;
  }
  if (quote.status === "SENT") {
    return <span className={cn("wx-badge", "moss")}>已确认 · 版本 v{quote.version}</span>;
  }
  if (quote.status === "ACCEPTED") {
    return <span className={cn("wx-badge", "moss")}>客户已接受 · v{quote.version}</span>;
  }
  return (
    <span className={cn("wx-badge", quote.status === "REJECTED" ? "danger" : "neutral")}>
      {QUOTE_STATUS_LABEL[quote.status] ?? quote.status}
    </span>
  );
}

/**
 * 报价依据。出处行必须走 `floorSourceLabel`：同一个字段在事项详情说的是
 * 「样品成本底线 + 最低毛利规则（系统默认）」，这里露出 `samples.cost_floor(...)`
 * 就等于往里点一层可读性掉一级（WAN-219）。
 */
export function QuoteBasisCard({
  basis,
  baselineTotal,
  currentTotal,
  pendingDiff,
  loading = false,
  error = null,
  remarks = null,
  canSeeCost = true,
  customerName = null,
  customerId = null,
}: {
  basis: QuoteBasis | undefined;
  baselineTotal: Money | null;
  currentTotal: Money;
  pendingDiff: QuoteDetail["pendingDiff"];
  loading?: boolean;
  error?: unknown;
  /** 报价备注：效果图里就是「依据」卡片顶部那段客户原话。 */
  remarks?: string | null;
  /** 成本与毛利只对 OWNER / MANAGER / FINANCE 可见。 */
  canSeeCost?: boolean;
  customerName?: string | null;
  customerId?: string | null;
}) {
  return (
    <section className={cn("wx-card", styles.sideCard)}>
      <div className="wx-card-head">
        <h2>依据</h2>
        <span className="right">只读</span>
      </div>
      <div className="wx-card-body">
        {loading ? <Spinner label="正在查成本与历史价…" /> : null}
        {error ? (
          <div className="wx-notice red">
            {error instanceof Error ? error.message : "依据读取失败"}
          </div>
        ) : null}
        {basis ? (
          <div>
            {remarks ? (
              <div className={styles.quoteLine}>
                {remarks}
                <div className={styles.quoteMeta}>
                  <span>{customerName ? `${customerName} · 报价备注` : "报价备注"}</span>
                </div>
              </div>
            ) : null}

            <div className={cn(styles.basis, remarks && styles.basisSpaced)}>
              {basis.lines.map((line) => {
                const history = basis.history[0] ?? null;
                return (
                  <div key={line.lineIndex} className={styles.basisLine}>
                    <div className={styles.basisRow}>
                      <span className={styles.basisK}>样卡</span>
                      <span className={styles.basisV}>
                        <span className="wx-mono">{line.sampleCode}</span> {line.sampleName}
                      </span>
                      <span className={styles.basisTail}>原件</span>
                    </div>
                    <div className={styles.basisRow}>
                      <span className={styles.basisK}>当前单价</span>
                      <span className={styles.basisV}>
                        <b>{formatMoney(line.unitPrice)}</b>
                      </span>
                      <span className={styles.basisTail}>{quantityText(line.quantity)}</span>
                    </div>
                    <div className={styles.basisRow}>
                      <span className={styles.basisK}>历史报价</span>
                      <span className={styles.basisV}>
                        {history ? (
                          <>
                            <span className="wx-mono">{history.quoteNumber}</span> ·{" "}
                            <b>{formatMoney(history.unitPrice)}</b>
                          </>
                        ) : basis.lastDealUnitPrice ? (
                          <b>{formatMoney(basis.lastDealUnitPrice)}</b>
                        ) : (
                          "—"
                        )}
                      </span>
                      <span className={styles.basisTail}>
                        {basis.lastDealAt ? stampText(basis.lastDealAt) : "无成交"}
                      </span>
                    </div>
                    {canSeeCost ? (
                      <>
                        <div className={styles.basisRow}>
                          <span className={styles.basisK}>样品成本底线</span>
                          <span className={styles.basisV}>
                            <b>{formatMoney(line.sampleCostFloor)}</b>
                          </span>
                          <span className={styles.basisTail}>财务</span>
                        </div>
                        <div className={styles.basisRow}>
                          <span className={styles.basisK}>含最低毛利的底价</span>
                          <span className={styles.basisV}>
                            <b>{formatMoney(line.priceFloor)}</b>
                          </span>
                          <span className={styles.basisTail}>
                            {line.minMarginPct === null
                              ? "系统"
                              : `最低毛利 ${line.minMarginPct}%`}
                          </span>
                        </div>
                        <div className={styles.basisRow}>
                          <span className={styles.basisK}>毛利空间</span>
                          <span className={styles.basisV}>
                            {formatMoney(line.marginAmount)}（{(line.marginBps / 100).toFixed(1)}%）
                          </span>
                        </div>
                      </>
                    ) : null}
                    <p className={styles.costNote}>出处：{floorSourceLabel(line.floorSource)}</p>
                  </div>
                );
              })}
            </div>

            {canSeeCost ? (
              <p className={styles.costNote}>成本与毛利仅 OWNER、MANAGER、FINANCE 可见。</p>
            ) : (
              <p className={styles.costNote}>当前角色不可查看成本与毛利。</p>
            )}

            {basis.history.length > 0 ? (
              <>
                <div className={styles.basisSectionTitle}>历史成交（来源单据）</div>
                <ul className={styles.historyList}>
                  {basis.history.map((entry) => (
                    <li key={`${entry.quoteId}-${entry.unitPrice.amount}`} className={styles.historyRow}>
                      <span className={styles.historyName}>
                        {entry.customerName} · {entry.quoteNumber}
                      </span>
                      <span className={styles.historyMeta}>
                        {formatMoney(entry.unitPrice)} · {stampText(entry.confirmedAt)}
                      </span>
                    </li>
                  ))}
                </ul>
              </>
            ) : null}

            {baselineTotal && baselineTotal.amount !== currentTotal.amount ? (
              <>
                <div className={styles.basisSectionTitle}>原稿与差异</div>
                <div className={styles.basisRow}>
                  <span className={styles.basisK}>智能体原稿</span>
                  <span className={styles.basisV}>{formatMoney(baselineTotal)}</span>
                </div>
                <div className={styles.basisRow}>
                  <span className={styles.basisK}>当前</span>
                  <span className={styles.basisV}>
                    <b>{formatMoney(currentTotal)}</b>
                  </span>
                </div>
              </>
            ) : null}
            {pendingDiff.length > 0 ? (
              <div>
                {pendingDiff.map((entry) => (
                  <div
                    key={`${entry.field}-${entry.lineIndex ?? "doc"}`}
                    className={styles.diffRow}
                  >
                    <div className={styles.diffName}>
                      <b>{entry.label ?? entry.field}</b>
                      {entry.lineIndex !== null && entry.lineIndex !== undefined ? (
                        <span>第 {entry.lineIndex + 1} 行</span>
                      ) : null}
                    </div>
                    <div className={styles.diffVal}>
                      <s>{diffValue(entry.before)}</s>
                      <span className={styles.arrow}>→</span>
                      <b>{diffValue(entry.after)}</b>
                    </div>
                  </div>
                ))}
              </div>
            ) : null}

            {customerName && customerId ? (
              <Link
                href={`/panorama/customers/${customerId}`}
                className={styles.customerLink}
              >
                查看客户
              </Link>
            ) : null}
          </div>
        ) : null}
      </div>
    </section>
  );
}

export function QuoteWorkbench({ itemId, quoteId }: { itemId: string; quoteId: string }) {
  const api = useApi();
  const tenantContext = useTenantContext(api);
  const mySubject = tenantContext.status === "READY" ? tenantContext.membership.subject : null;
  const capabilities = tenantContext.status === "READY" ? tenantContext.capabilities : [];
  const roleLabel =
    tenantContext.status === "READY"
      ? (MEMBER_ROLE_LABEL[tenantContext.membership.role] ?? null)
      : null;
  const membershipRole = tenantContext.status === "READY" ? tenantContext.membership.role : null;
  const canWrite = capabilities.includes("quote.write");
  const canConfirmRole = capabilities.includes("quote.confirm");
  const queryClient = useQueryClient();
  const quoteKey = ["quote", quoteId] as const;

  const quoteQuery = useQuery({
    queryKey: quoteKey,
    queryFn: () => api.quote(quoteId),
  });
  const customersQuery = useCustomers(api, 200);
  const itemQuery = useQuery({
    queryKey: ["item", itemId],
    queryFn: () => api.getItem(itemId),
    enabled: Boolean(itemId),
  });
  // 效果图右栏常驻「依据」；P0 口径仍是实时查，不缓存，进入页面就查一次。
  const basisQuery = useQuery({
    queryKey: ["quote", quoteId, "basis"],
    queryFn: () => api.quoteBasis(quoteId),
    enabled: Boolean(quoteQuery.data),
    retry: false,
  });
  // 审计：内核按 entityType 过滤，前端再按这张报价的 id 收窄。
  const auditQuery = useQuery({
    queryKey: ["audit", "quote", quoteId],
    queryFn: () => api.auditLog({ entityType: "quote", limit: 50 }),
    enabled: Boolean(quoteQuery.data),
    retry: false,
  });

  const [priceDrafts, setPriceDrafts] = useState<Record<number, string>>({});
  /** 哪些行被手工改过：只有改过的行才提交，避免把没动过的行也写成新版本。 */
  const [dirtyLines, setDirtyLines] = useState<Record<number, boolean>>({});
  const [note, setNote] = useState("");
  const [feedback, setFeedback] = useState<string | null>(null);
  const [changeRows, setChangeRows] = useState<QuotePriceChange[]>([]);
  const [copied, setCopied] = useState(false);
  const [shareOpen, setShareOpen] = useState(false);
  // 幂等键在这一次「确认」点击期间保持不变：网络重试拿到同一个结果。
  const confirmKeyRef = useRef<string | null>(null);

  const quote = quoteQuery.data;
  /**
   * 过期是时间事实，不是「没定稿」：已发出但过了有效期的报价仍然定稿过，
   * 确认人和确认时间还在，只是不能再确认、不能再对外分享。
   * 所以「定稿过」看 `confirmedAt`，「还能不能用」看状态，两件事别混。
   */
  const finalized = Boolean(quote?.confirmedAt);
  const expired = quote?.status === "EXPIRED";
  const confirmed = quote?.status === "SENT" || quote?.status === "ACCEPTED";

  const copyQuery = useQuery({
    queryKey: ["quote", quoteId, "copy-text"],
    queryFn: () => api.quoteCopyText(quoteId),
    enabled: Boolean(confirmed),
  });

  const invalidate = () => {
    void queryClient.invalidateQueries({ queryKey: quoteKey });
    void queryClient.invalidateQueries({ queryKey: ["quote", quoteId, "basis"] });
    void queryClient.invalidateQueries({ queryKey: ["quote", quoteId, "copy-text"] });
    void queryClient.invalidateQueries({ queryKey: ["item", itemId] });
    void queryClient.invalidateQueries({ queryKey: ["item", itemId, "quotes"] });
    void queryClient.invalidateQueries({ queryKey: ["items"] });
    void queryClient.invalidateQueries({ queryKey: ["customers", 200] });
  };

  const revise = useMutation({
    mutationFn: () => {
      if (!quote) throw new Error("报价还没读出来");
      const linesToRevise = quote.draft.items
        .map((line) => {
          const lineIndex = line.lineIndex ?? 0;
          if (!dirtyLines[lineIndex]) return null;
          const raw = priceDrafts[lineIndex];
          if (raw === undefined || raw.trim() === "") return null;
          const amount = yuanToCents(raw);
          if (amount === null) throw new Error("新单价必须大于 0");
          return {
            lineIndex,
            unitPrice: { amount, currency: quote.draft.currency },
          };
        })
        .filter((line): line is NonNullable<typeof line> => line !== null);
      if (linesToRevise.length === 0) throw new Error("先填一个要改的新单价");
      return api.reviseItemQuote(quoteId, {
        baseVersion: quote.version,
        lines: linesToRevise,
        ...(note.trim() ? { note: note.trim() } : {}),
      });
    },
    onSuccess: (result) => {
      setChangeRows(result.changes);
      setPriceDrafts({});
      setDirtyLines({});
      setFeedback("价格已改，原价保留在依据里");
      invalidate();
    },
    onError: (error) => setFeedback(error instanceof Error ? error.message : "改价失败"),
  });

  const confirm = useMutation({
    mutationFn: () => {
      if (!quote) throw new Error("报价还没读出来");
      if (!confirmKeyRef.current) {
        confirmKeyRef.current = `confirm-${quoteId}-${Date.now()}-${Math.random()
          .toString(36)
          .slice(2, 10)}`;
      }
      return api.confirmQuote(quoteId, {
        baseVersion: quote.version,
        idempotencyKey: confirmKeyRef.current,
      });
    },
    onSuccess: () => {
      setFeedback("价格已确认，可以直接复制给客户");
      invalidate();
    },
    onError: (error) => {
      setFeedback(error instanceof Error ? error.message : "确认失败");
    },
  });

  const copy = async () => {
    const text = copyQuery.data?.text;
    if (!text) return;
    try {
      await navigator.clipboard.writeText(text);
      setCopied(true);
      setFeedback("已复制，粘贴到微信/WhatsApp 即可");
    } catch {
      setFeedback("浏览器拒绝了剪贴板权限，请手动全选复制下面的文本");
    }
  };

  const lines = quote?.draft.items ?? [];
  const editable = quote?.status === "DRAFT" && canWrite && !confirmed;
  const readOnly = !editable;
  const hasDraftPrices = useMemo(
    () => Object.values(dirtyLines).some((value) => value === true),
    [dirtyLines],
  );
  const canConfirm = useMemo(
    () =>
      quote?.status === "DRAFT" &&
      canWrite &&
      canConfirmRole &&
      !confirm.isPending &&
      !confirmed,
    [quote?.status, canWrite, canConfirmRole, confirm.isPending, confirmed],
  );

  if (quoteQuery.isLoading) return <Spinner label="正在读取报价…" />;
  if (quoteQuery.isError || !quote) {
    return (
      <section className="wx-card">
        <div className="wx-card-body text-sm text-ink-400">
          报价读不出来：
          {quoteQuery.error instanceof Error ? quoteQuery.error.message : "请稍后重试"}
        </div>
      </section>
    );
  }

  const customerRecord = customersQuery.data?.find(
    (entry) => entry.id === quote.draft.customerId,
  );
  const customerName = customerRecord?.name ?? itemQuery.data?.customer?.name ?? null;
  const contactName = customerRecord?.contactName ?? null;
  const sampleRef = itemQuery.data?.sample ?? null;
  const title = customerName
    ? `${customerName} · ${sampleRef?.name ?? lines[0]?.description ?? "报价"}`
    : (quote.quoteNumber ?? "报价工作台");
  const remainingDays = daysUntil(quote.draft.expiresAt);
  const lineByIndex = new Map(lines.map((line) => [line.lineIndex ?? 0, line]));
  // 高于建议价的行：人工把单价抬过了上一次的建议价，确认时要留痕。
  const aboveSuggestion = lines
    .map((line) => {
      const suggestion = suggestedUnitPrice(line);
      if (suggestion === null) return null;
      const bps = Math.round(((line.unitPrice.amount - suggestion) / suggestion) * 10000);
      return bps > 0 ? { lineIndex: line.lineIndex ?? 0, bps } : null;
    })
    .filter((entry): entry is { lineIndex: number; bps: number } => entry !== null);
  // 成本与毛利只对有权角色可见（效果图 s-002 的「无确认权」态即此口径）。
  const canSeeCost =
    membershipRole === "OWNER" || membershipRole === "MANAGER" || membershipRole === "FINANCE";
  // 审计：只留这张报价自己的行。
  const auditRows = (auditQuery.data?.items ?? [])
    .filter((entry) => entry.entityId === quoteId)
    .slice(0, 3);
  const auditTotal = (auditQuery.data?.items ?? []).filter(
    (entry) => entry.entityId === quoteId,
  ).length;

  const meta: Array<ReactNode | null> = [
    <span key="number" className="wx-mono">
      {quote.quoteNumber ?? "—"}
    </span>,
    customerName ? <span key="customer">客户 {customerName}</span> : null,
    <span key="updated">更新 {stampText(quote.draft.createdAt)}</span>,
    finalized ? (
      <span key="confirmed">
        确认 {confirmedByLabel(quote.confirmedByName, quote.confirmedBy, mySubject)} ·{" "}
        {dateText(quote.confirmedAt)}
      </span>
    ) : null,
    finalized ? <span key="current">当前版本 v{quote.version}</span> : null,
  ];

  const actionButtons = expired ? (
    <span className={styles.roleNote}>已过期 · 不能确认，也不能对外分享</span>
  ) : confirmed ? (
    <button
      type="button"
      className="wx-btn primary"
      onClick={() => void copy()}
      disabled={!copyQuery.data}
    >
      <CopyIcon />
      {copied ? "已复制报价" : "复制报价"}
    </button>
  ) : (
    <>
      {editable ? (
        <button
          type="button"
          className="wx-btn secondary"
          onClick={() => revise.mutate()}
          disabled={revise.isPending || !hasDraftPrices}
        >
          {revise.isPending ? "正在保存…" : "保存改价"}
        </button>
      ) : null}
      <button
        type="button"
        className="wx-btn primary"
        onClick={() => confirm.mutate()}
        disabled={!canConfirm}
      >
        {confirm.isPending ? "确认中…" : "确认价格"}
      </button>
    </>
  );

  return (
    <div className={styles.page}>
      <header className="wx-pagehead">
        <div className="wx-ph-left">
          <div className="wx-eyebrow">报价 · 改价与确认</div>
          <div className="wx-title-row">
            <h1>{title}</h1>
            <QuoteStatusBadge quote={quote} />
          </div>
          <div className="wx-ph-meta">
            {meta
              .filter((node): node is ReactNode => node !== null)
              .map((node, index) => (
                <span key={index} className="inline-flex items-center gap-2">
                  {index > 0 ? <span className="sep">·</span> : null}
                  {node}
                </span>
              ))}
          </div>
        </div>

        <div className="wx-ph-actions">
          {quote.status === "DRAFT" && !canWrite ? (
            <span className={styles.roleNote}>只读角色 · 不可改价</span>
          ) : null}
          {quote.status === "DRAFT" && canWrite && !canConfirmRole ? (
            <span className={styles.roleNote}>{roleLabel ?? "当前角色"} · 无确认权</span>
          ) : null}
          <button
            type="button"
            className="wx-btn ghost"
            onClick={() => setShareOpen(true)}
            disabled={quote.status === "DRAFT" || expired}
            title={
              expired
                ? "报价已过期，不能再生成客户链接"
                : quote.status === "DRAFT"
                  ? "确认价格后才能对外生成分享链接"
                  : "生成本次报价的只读分享链接"
            }
          >
            <ShareIcon />
            生成分享链接
          </button>
          {actionButtons}
          <Link href={`/items/${itemId}`} className="wx-btn ghost">
            回到事项
          </Link>
        </div>
      </header>

      {feedback ? (
        <div className={styles.feedbackRow} role="status">
          <span className="wx-notice green">{feedback}</span>
          <span className={styles.feedbackHint}>
            确认价格即定稿，不需要任何人再审批；确认人和时间会记入审计。
          </span>
        </div>
      ) : null}

      <div className={styles.content}>
        <div className={styles.col}>
          <section className="wx-card">
            <div className="wx-card-head">
              <h2>报价明细</h2>
              <span className="sub">v{quote.version}</span>
              <span className="right">
                {editable ? "单价可改 · 金额由内核重算" : "只读 · 金额由内核计算"}
              </span>
            </div>

            <div className={styles.customerStrip}>
              <div>
                <div className={styles.fieldK}>客户</div>
                <div className={styles.fieldV}>{customerName ?? "未关联客户"}</div>
              </div>
              <div>
                <div className={styles.fieldK}>联系人</div>
                <div className={styles.fieldV}>{contactName ?? "—"}</div>
              </div>
              <div>
                <div className={styles.fieldK}>有效期至</div>
                <div className={cn(styles.fieldV, styles.fieldVMono)}>
                  {dayText(quote.draft.expiresAt)}
                </div>
              </div>
              <div>
                <div className={styles.fieldK}>币种</div>
                <div className={cn(styles.fieldV, styles.fieldVMono)}>{quote.draft.currency}</div>
              </div>
            </div>

            <div className={styles.items}>
              <div className={styles.itemsHead}>
                <span>品项</span>
                <span>数量</span>
                <span>建议价</span>
                <span>本次单价</span>
                <span>小计</span>
              </div>

              {lines.length === 0 ? (
                <div className="wx-empty">
                  <b>这份报价还没有明细</b>
                  <p>回到事项重新生成报价后，明细会出现在这里。</p>
                </div>
              ) : (
                lines.map((line) => {
                  const lineIndex = line.lineIndex ?? 0;
                  const draftRaw = priceDrafts[lineIndex] ?? "";
                  const currentYuan = centsToYuanInput(line.unitPrice.amount);
                  const suggestion = suggestedUnitPrice(line);
                  const sampleMatch =
                    sampleRef && sampleRef.id === line.fabricSampleId ? sampleRef : null;
                  // 相对建议价的涨跌幅：内核给的是分与分之比，这里只做展示换算。
                  const deltaBps =
                    suggestion === null
                      ? null
                      : Math.round(((line.unitPrice.amount - suggestion) / suggestion) * 10000);
                  return (
                    <div key={lineIndex} className={styles.item}>
                      <div className={styles.itemName}>
                        <b>{line.description}</b>
                        <span>
                          {sampleMatch
                            ? `样卡 ${sampleMatch.code} · ${sampleMatch.name}`
                            : `第 ${lineIndex + 1} 行`}
                        </span>
                      </div>
                      <div className={styles.qty}>{quantityText(line.quantity)}</div>
                      <div className={styles.suggest}>
                        {suggestion === null ? "—" : `¥${centsToYuanInput(suggestion)}`}
                      </div>
                      {editable ? (
                        <div className={styles.priceWrap}>
                          <input
                            className={styles.priceInput}
                            type="text"
                            inputMode="decimal"
                            value={dirtyLines[lineIndex] ? draftRaw : currentYuan}
                            onChange={(event) => {
                              const value = event.target.value;
                              setPriceDrafts((drafts) => ({
                                ...drafts,
                                [lineIndex]: value,
                              }));
                              setDirtyLines((dirty) => ({
                                ...dirty,
                                [lineIndex]: value.trim() !== currentYuan,
                              }));
                            }}
                            aria-label={`${line.description} 单价`}
                          />
                          <span className={styles.priceOld}>
                            {suggestion === null || deltaBps === null ? (
                              "按建议价"
                            ) : (
                              <>
                                原 <s>¥{centsToYuanInput(suggestion)}</s>
                                {deltaBps !== 0 ? (
                                  <span className={styles.priceUp}>{deltaPctText(deltaBps)}</span>
                                ) : null}
                              </>
                            )}
                          </span>
                        </div>
                      ) : (
                        <span className={styles.priceStatic}>{formatMoney(line.unitPrice)}</span>
                      )}
                      <div className={styles.amount}>{formatMoney(line.lineTotal)}</div>
                    </div>
                  );
                })
              )}
            </div>

            <div className={styles.tableFoot}>
              <div className={styles.terms}>
                <div>
                  有效期{" "}
                  <b>
                    {quote.draft.validityDays} 天（至 {dayText(quote.draft.expiresAt)}）
                  </b>
                </div>
                <div>
                  金额来源 <b>由内核按数量与单价计算</b>
                </div>
                {quote.draft.remarks ? (
                  <div>
                    备注 <b>{quote.draft.remarks}</b>
                  </div>
                ) : null}
              </div>
              <div className={styles.totals}>
                <div className={styles.trow}>
                  <span>小计</span>
                  <b>{formatMoney(quote.draft.subtotal)}</b>
                </div>
                <div className={cn(styles.trow, styles.trowGrand)}>
                  <span>合计</span>
                  <b>{formatMoney(quote.draft.total)}</b>
                </div>
              </div>
            </div>
          </section>

          <section className="wx-card">
            <div className="wx-card-head">
              <h2>本次改价</h2>
              <span className="sub">v{quote.version}</span>
              <span className="right">
                {confirmed
                  ? `已随 v${quote.version} 确认`
                  : canConfirmRole
                    ? "保存后需有权人确认"
                    : "需 OWNER / MANAGER 确认"}
              </span>
            </div>
            <div className="wx-card-body">
              {changeRows.length > 0 ? (
                changeRows.map((change) => {
                  const line = lineByIndex.get(change.lineIndex);
                  const positive = change.deltaPctBps > 0;
                  return (
                    <div key={change.lineIndex} className={styles.diffRow}>
                      <div className={styles.diffName}>
                        <b>{line?.description ?? change.sampleCode}</b>
                        <span>
                          {line ? quantityText(line.quantity) : change.sampleCode}
                        </span>
                      </div>
                      <div className={styles.diffVal}>
                        <s>{formatMoney(change.beforeUnitPrice)}</s>
                        <span className={styles.arrow}>→</span>
                        <b>{formatMoney(change.afterUnitPrice)}</b>
                        <span className={cn(styles.chip, positive ? styles.chipUp : styles.chipFlat)}>
                          {deltaPctText(change.deltaPctBps)}
                        </span>
                      </div>
                      <div className={styles.diffNote}>
                        行小计 {formatMoney(change.beforeLineTotal)} →{" "}
                        {formatMoney(change.afterLineTotal)}
                      </div>
                    </div>
                  );
                })
              ) : quote.pendingDiff.length > 0 ? (
                quote.pendingDiff.map((entry) => (
                  <div
                    key={`${entry.field}-${entry.lineIndex ?? "doc"}`}
                    className={styles.diffRow}
                  >
                    <div className={styles.diffName}>
                      <b>{entry.label ?? entry.field}</b>
                      {entry.lineIndex !== null && entry.lineIndex !== undefined ? (
                        <span>第 {entry.lineIndex + 1} 行</span>
                      ) : null}
                    </div>
                    <div className={styles.diffVal}>
                      <s>{diffValue(entry.before)}</s>
                      <span className={styles.arrow}>→</span>
                      <b>{diffValue(entry.after)}</b>
                    </div>
                  </div>
                ))
              ) : (
                <p className={styles.diffQuiet}>
                  尚无改价记录。在「本次单价」里填入新价格后保存，原价与差额会显示在这里。
                </p>
              )}

              <div className={styles.reason}>
                <label htmlFor="quote-reason">
                  改价理由 <span>{readOnly ? "只读" : "可选"}</span>
                </label>
                <textarea
                  id="quote-reason"
                  value={note}
                  onChange={(event) => setNote(event.target.value)}
                  disabled={!editable}
                  placeholder={
                    readOnly
                      ? "改价理由随确认审计记录。"
                      : "例如：客户要求加深色染整，按样卡工艺重算单价。"
                  }
                />
              </div>
            </div>
          </section>

          <section className="wx-card">
            <div className="wx-card-head">
              <h2>审计</h2>
              <span className="right">
                {auditQuery.isLoading
                  ? "读取中…"
                  : auditTotal > 0
                    ? `共 ${auditTotal} 条 · 查看全部`
                    : "暂无记录"}
              </span>
            </div>
            <div className={cn("wx-card-body", styles.auditBody)}>
              {auditQuery.isError ? (
                <p className={styles.emptyNote}>
                  审计记录读取失败：
                  {auditQuery.error instanceof Error ? auditQuery.error.message : "请稍后重试"}
                </p>
              ) : auditRows.length === 0 ? (
                <p className={styles.emptyNote}>这张报价还没有留下审计记录。</p>
              ) : (
                <div className={styles.audit}>
                  {auditRows.map((entry) => (
                    <div key={entry.seq} className={styles.auditRow}>
                      <time>{stampText(entry.createdAt)}</time>
                      <span>
                        <span className={styles.auditWho}>
                          {entry.actorName ?? entry.actorId ?? "系统"}
                        </span>{" "}
                        {entry.summary}
                      </span>
                      <span className={styles.auditTail}>{entry.action}</span>
                    </div>
                  ))}
                </div>
              )}
            </div>
          </section>

          {confirmed && copyQuery.data ? (
            <section className="wx-card">
              <div className="wx-card-head">
                <h2>发给客户的文本</h2>
                <span className="right">复制不改变确认状态</span>
              </div>
              <div className="wx-card-body">
                <pre className={styles.copyText}>{copyQuery.data.text}</pre>
                <div className={styles.inlineActions}>
                  <button type="button" className="wx-btn small secondary" onClick={() => void copy()}>
                    {copied ? "已复制" : "一键复制"}
                  </button>
                </div>
              </div>
            </section>
          ) : null}

          {confirmed ? <SampleCardPrint quoteId={quoteId} /> : null}
        </div>

        <div className={styles.col}>
          <QuoteBasisCard
            basis={basisQuery.data}
            loading={basisQuery.isLoading}
            error={basisQuery.isError ? basisQuery.error : null}
            baselineTotal={quote.baselineTotal}
            currentTotal={quote.draft.total}
            pendingDiff={quote.pendingDiff}
            remarks={quote.draft.remarks}
            canSeeCost={canSeeCost}
            customerName={customerName}
            customerId={quote.draft.customerId}
          />

          <section className={cn("wx-card", styles.sideCard)}>
            <div className="wx-card-head">
              <h2>风险</h2>
              <span className="right">内核实时计算</span>
            </div>
            <div className="wx-card-body">
              <div className={styles.record}>
                {basisQuery.data
                  ? basisQuery.data.lines.map((line) => {
                      const positive = line.marginBps >= 0;
                      return (
                        <div key={`risk-${line.lineIndex}`} className={styles.riskRow}>
                          <span
                            className={cn(
                              "wx-dot",
                              styles.riskDot,
                              positive ? "moss" : "amber",
                            )}
                          />
                          <div>
                            <div className={styles.riskLabel}>毛利</div>
                            <div className={styles.riskSub}>
                              高于成本底线 {formatMoney(line.marginAmount)}
                            </div>
                          </div>
                          <div
                            className={cn(
                              styles.riskVal,
                              positive ? styles.riskValMoss : styles.riskValAmber,
                            )}
                          >
                            {(line.marginBps / 100).toFixed(1)}%
                          </div>
                        </div>
                      );
                    })
                  : null}
                {aboveSuggestion.map((entry) => (
                  <div key={`risk-above-${entry.lineIndex}`} className={styles.riskRow}>
                    <span className={cn("wx-dot", styles.riskDot, "amber")} />
                    <div>
                      <div className={styles.riskLabel}>高于建议价</div>
                      <div className={styles.riskSub}>已填理由，确认时记录</div>
                    </div>
                    <div className={cn(styles.riskVal, styles.riskValAmber)}>
                      {deltaPctText(entry.bps)}
                    </div>
                  </div>
                ))}
                <div className={styles.riskRow}>
                  <span
                    className={cn(
                      "wx-dot",
                      styles.riskDot,
                      remainingDays !== null && remainingDays >= 0 ? "moss" : "faint",
                    )}
                  />
                  <div>
                    <div className={styles.riskLabel}>有效期</div>
                    <div className={styles.riskSub}>到期后需重新核定价格</div>
                  </div>
                  <div
                    className={cn(
                      styles.riskVal,
                      remainingDays !== null && remainingDays >= 0
                        ? styles.riskValMoss
                        : styles.riskValFaint,
                    )}
                  >
                    {remainingDays === null
                      ? "—"
                      : remainingDays >= 0
                        ? `剩 ${remainingDays} 天`
                        : "已过期"}
                  </div>
                </div>
                {!basisQuery.data ? (
                  <p className={styles.emptyNote}>依据读取后显示每行的毛利空间。</p>
                ) : null}
              </div>
            </div>
          </section>

          <section className={cn("wx-card", styles.sideCard)}>
            <div className="wx-card-head">
              <h2>确认记录</h2>
              {finalized ? (
                <span className={cn("right", styles.confirmChip)}>已确认</span>
              ) : (
                <span className="right">未确认</span>
              )}
            </div>
            <div className="wx-card-body">
              {finalized ? (
                <div className={styles.record}>
                  <div className={cn(styles.recordGrid, styles.recordGridThree)}>
                    <div>
                      <div className={styles.recordK}>确认人</div>
                      <div className={styles.recordV}>
                        {confirmedByLabel(quote.confirmedByName, quote.confirmedBy, mySubject)}
                      </div>
                    </div>
                    <div>
                      <div className={styles.recordK}>确认时间</div>
                      <div className={cn(styles.recordV, styles.recordVMono)}>
                        {dateText(quote.confirmedAt)}
                      </div>
                    </div>
                    <div>
                      <div className={styles.recordK}>确认版本</div>
                      <div className={cn(styles.recordV, styles.recordVMono)}>v{quote.version}</div>
                    </div>
                  </div>
                  <p className={styles.recordNote}>
                    回执以确认版本 v{quote.version} 为准；客户查看与接受不改报价状态。
                  </p>
                  {expired ? (
                    <p className={styles.recordNote}>
                      这份报价已过有效期：不能再次确认，也不能对外分享；要重新报价请另起一单。
                    </p>
                  ) : null}
                </div>
              ) : (
                <div className={styles.record}>
                  <div className={styles.recordEmpty}>
                    <ClockIcon />
                    {expired
                      ? "报价已过期，需要重新核定价格"
                      : canConfirmRole
                        ? "等待 OWNER / MANAGER 确认"
                        : "需要有权负责人确认"}
                  </div>
                  <p className={styles.recordNote}>
                    {expired
                      ? "过期的价格不能对客户生效，历史报价仍可查看；要继续谈请另起一单。"
                      : canConfirmRole
                        ? "确认后版本 +1，并生成分享快照。复制或分享不会改变版本，也不代表已送达。"
                        : "当前角色可改价与查看，但确认价格需 OWNER / MANAGER。已保存的改价会通知负责人。"}
                  </p>
                </div>
              )}
            </div>
          </section>
        </div>
      </div>

      {shareOpen ? (
        <SharePanel
          quoteId={quoteId}
          title={`报价 · ${customerName ?? quote.quoteNumber ?? ""}`}
          onClose={() => setShareOpen(false)}
        />
      ) : null}
    </div>
  );
}

/** 让「已确认」的徽标也能被测试与页面复用。 */
export function quoteStatusLabel(status: QuoteDetail["status"]): string {
  return QUOTE_STATUS_LABEL[status] ?? status;
}
