"use client";

import { useEffect, useRef, useState } from "react";
import Link from "next/link";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import type { Money, QuoteBasis, QuoteDetail } from "@weave-order/schema";
import { Badge, Button, Card, Spinner, formatMoney } from "@weave-order/ui";
import { ApiError, centsToYuanInput, useTenantContext } from "@weave-order/core";
import { useApi } from "@/providers";
import { floorSourceLabel } from "@/floor-source-label";
import { confirmedByLabel } from "@/format";
import { ITEM_UNIT_LABEL } from "@/item-format";
import { QuoteRecovery, quoteMissing, quoteRecovery } from "@/quote-recovery";
import { SharePanel } from "@/share-panel";
import { SampleCardPrint } from "@/sample-card-print";

/**
 * 报价工作面（P0a-5，旅程 A）。
 *
 * 用户的路径只有一条：看依据 → 改价 → 确认价格 → 复制给客户 → 事项完成。
 * 这里没有任何审批队列或审批入口：D1 已取消报价审批，确认即定稿，
 * 只保留确认人留痕（`confirmQuote` 的幂等键保证重复点击不产生第二条审计）。
 */

const QUOTE_STATUS_LABEL: Record<string, string> = {
  DRAFT: "待确认价格",
  SENT: "已确认价格",
  ACCEPTED: "客户已接受",
  REJECTED: "已驳回",
  EXPIRED: "已过期",
};

const QUOTE_STATUS_TONE: Record<string, "warning" | "success" | "neutral" | "danger"> = {
  DRAFT: "warning",
  SENT: "success",
  ACCEPTED: "success",
  REJECTED: "danger",
  EXPIRED: "neutral",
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

function yuanToCents(raw: string): number | null {
  const value = Number(raw.trim());
  if (!Number.isFinite(value) || value <= 0) return null;
  return Math.round(value * 100);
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
}: {
  basis: QuoteBasis | undefined;
  baselineTotal: Money | null;
  currentTotal: Money;
  pendingDiff: QuoteDetail["pendingDiff"];
  loading?: boolean;
  error?: unknown;
}) {
  return (
    <Card className="min-w-0 border-l-4 border-l-indigo-600 p-4">
      <h2 className="text-sm font-medium text-ink-700">报价依据（实时查）</h2>
      {loading ? <Spinner label="正在查成本与历史价…" /> : null}
      {error ? (
        <p className="mt-2 text-sm text-vermilion-600">
          {error instanceof Error ? error.message : "依据读取失败"}
        </p>
      ) : null}
      {basis ? (
        <div className="mt-3 grid gap-3">
          {basis.lines.map((line) => (
            <div key={line.lineIndex} className="rounded-md bg-paper p-3 text-sm">
              <div className="font-medium text-ink-900">
                {line.sampleName}（{line.sampleCode}）
              </div>
              <dl className="mt-2 grid gap-1 text-ink-700">
                <div className="flex justify-between gap-2">
                  <dt className="text-ink-400">当前单价</dt>
                  <dd>{formatMoney(line.unitPrice)}</dd>
                </div>
                <div className="flex justify-between gap-2">
                  <dt className="text-ink-400">样品成本底线</dt>
                  <dd>{formatMoney(line.sampleCostFloor)}</dd>
                </div>
                <div className="flex justify-between gap-2">
                  <dt className="text-ink-400">公司成本底线</dt>
                  <dd>{formatMoney(line.companyCostFloor)}</dd>
                </div>
                <div className="flex justify-between gap-2">
                  <dt className="text-ink-400">含最低毛利的底价</dt>
                  <dd>{formatMoney(line.priceFloor)}</dd>
                </div>
                <div className="flex justify-between gap-2">
                  <dt className="text-ink-400">毛利空间</dt>
                  <dd>
                    {formatMoney(line.marginAmount)}（{(line.marginBps / 100).toFixed(1)}%）
                  </dd>
                </div>
              </dl>
              <p className="mt-1 text-xs text-ink-400">{floorSourceLabel(line.floorSource)}</p>
            </div>
          ))}
          <div>
            <h3 className="text-xs uppercase tracking-[0.16em] text-ink-400">
              历史成交（来源单据）
            </h3>
            {basis.history.length === 0 ? (
              <p className="mt-1 text-sm text-ink-400">这个样品还没有确认过的成交价。</p>
            ) : (
              <ul className="mt-1 grid gap-1 text-sm">
                {basis.history.map((entry) => (
                  <li
                    key={`${entry.quoteId}-${entry.unitPrice.amount}`}
                    className="flex flex-wrap justify-between gap-2 border-b border-line/60 py-1"
                  >
                    <span className="text-ink-900">
                      {entry.customerName} · {entry.quoteNumber}
                    </span>
                    <span className="text-ink-700">
                      {formatMoney(entry.unitPrice)} ｜ {dateText(entry.confirmedAt)}
                    </span>
                  </li>
                ))}
              </ul>
            )}
            {basis.lastDealUnitPrice ? (
              <p className="mt-2 text-xs text-ink-500">
                最近一次成交：{formatMoney(basis.lastDealUnitPrice)}（{dateText(basis.lastDealAt)}）
              </p>
            ) : null}
          </div>
          <div>
            <h3 className="text-xs uppercase tracking-[0.16em] text-ink-400">原稿与差异</h3>
            <p className="mt-1 text-sm text-ink-700">
              智能体原稿：{baselineTotal ? formatMoney(baselineTotal) : "—"}
              {" → "}
              当前：{formatMoney(currentTotal)}
            </p>
            {pendingDiff.length === 0 ? (
              <p className="mt-1 text-sm text-ink-400">当前价格与智能体原稿一致。</p>
            ) : (
              <ul className="mt-1 grid gap-1 text-sm">
                {pendingDiff.map((entry) => (
                  <li
                    key={`${entry.field}-${entry.lineIndex ?? "doc"}`}
                    className="flex flex-wrap gap-2 text-ink-700"
                  >
                    <span className="text-ink-400">
                      {entry.label ?? entry.field}
                      {entry.lineIndex !== null && entry.lineIndex !== undefined
                        ? `（第 ${entry.lineIndex + 1} 行）`
                        : ""}
                    </span>
                    <span className="line-through">{diffValue(entry.before)}</span>
                    <span aria-hidden>→</span>
                    <span className="text-ink-900">{diffValue(entry.after)}</span>
                  </li>
                ))}
              </ul>
            )}
          </div>
        </div>
      ) : null}
    </Card>
  );
}

export function QuoteWorkbench({
  itemId: routeItemId,
  quoteId,
}: {
  itemId?: string;
  quoteId: string;
}) {
  const api = useApi();
  const tenantContext = useTenantContext(api);
  const mySubject = tenantContext.status === "READY" ? tenantContext.membership.subject : null;
  const queryClient = useQueryClient();
  const permission =
    tenantContext.status === "READY" && tenantContext.capabilities.includes("quote.confirm");
  const [shareOpen, setShareOpen] = useState(false);
  const confirmBusyRef = useRef(false);
  const reviseBusyRef = useRef(false);
  const [uncertain, setUncertain] = useState(false);
  const quoteKey = ["quote", quoteId] as const;

  const quoteQuery = useQuery({
    queryKey: quoteKey,
    queryFn: () => api.quote(quoteId),
  });
  const [basisOpen, setBasisOpen] = useState(false);
  const basisQuery = useQuery({
    queryKey: ["quote", quoteId, "basis"],
    queryFn: () => api.quoteBasis(quoteId),
    enabled: basisOpen,
  });

  const [priceDrafts, setPriceDrafts] = useState<Record<number, string>>({});
  const [note, setNote] = useState("");
  const [feedback, setFeedback] = useState<string | null>(null);
  const [changeRows, setChangeRows] = useState<
    Array<{ label: string; before: number; after: number; delta: number }>
  >([]);
  const [copied, setCopied] = useState(false);
  // 同一次确认固定版本与幂等键，未知回执不允许改价后换版本重试。
  const confirmAttempt = useRef<{ idempotencyKey: string; baseVersion: number } | null>(null);

  const attemptStorageKey =
    tenantContext.status === "READY"
      ? `quote-confirm:${tenantContext.tenant.id}:${tenantContext.membership.id}:${quoteId}`
      : null;
  useEffect(() => {
    if (!attemptStorageKey) return;
    try {
      const saved = sessionStorage.getItem(attemptStorageKey);
      if (!saved) return;
      const attempt = JSON.parse(saved) as { idempotencyKey?: unknown; baseVersion?: unknown };
      if (typeof attempt.idempotencyKey === "string" && typeof attempt.baseVersion === "number") {
        confirmAttempt.current = {
          idempotencyKey: attempt.idempotencyKey,
          baseVersion: attempt.baseVersion,
        };
        setUncertain(true);
        setFeedback("上次确认结果待核对，请重试确认取回同一次结果。");
      }
    } catch {
      /* 存储不可用时保留当前页面内的重试能力。 */
    }
  }, [attemptStorageKey]);
  const clearAttempt = () => {
    confirmAttempt.current = null;
    try {
      if (attemptStorageKey) sessionStorage.removeItem(attemptStorageKey);
    } catch {
      /* 页面内仍可继续。 */
    }
  };

  const quote = quoteQuery.data;
  const customerQuery = useQuery({
    queryKey: ["customer", quote?.draft.customerId, "360"],
    queryFn: () => api.customer360(quote!.draft.customerId),
    enabled: Boolean(quote),
  });
  const itemId = quote?.itemId ?? routeItemId;
  const confirmed = quote?.status === "SENT" || quote?.status === "ACCEPTED";
  const missing = quote ? quoteMissing(quote) : null;
  const unsaved =
    Object.values(priceDrafts).some((value) => value.trim() !== "") || note.trim() !== "";

  const copyQuery = useQuery({
    queryKey: ["quote", quoteId, "copy-text"],
    queryFn: () => api.quoteCopyText(quoteId),
    enabled: Boolean(confirmed),
  });

  const invalidate = () =>
    Promise.all([
      queryClient.invalidateQueries({ queryKey: quoteKey }),
      ...(itemId ? [queryClient.invalidateQueries({ queryKey: ["item", itemId] })] : []),
      queryClient.invalidateQueries({ queryKey: ["items"] }),
      queryClient.invalidateQueries({ queryKey: ["quotes"] }),
      queryClient.invalidateQueries({ queryKey: ["panorama"] }),
    ]);

  const revise = useMutation({
    mutationFn: () => {
      if (!quote) throw new Error("报价还没读出来");
      const lines = quote.draft.items
        .map((line) => {
          const raw = priceDrafts[line.lineIndex ?? 0];
          if (raw === undefined) return null;
          const amount = yuanToCents(raw);
          if (amount === null) throw new Error("新单价必须大于 0");
          return {
            lineIndex: line.lineIndex ?? 0,
            unitPrice: { amount, currency: quote.draft.currency },
          };
        })
        .filter((line): line is NonNullable<typeof line> => line !== null);
      if (lines.length === 0) throw new Error("先填一个要改的新单价");
      return api.reviseItemQuote(quoteId, {
        baseVersion: quote.version,
        lines,
        ...(note.trim() ? { note: note.trim() } : {}),
      });
    },
    onSuccess: (result) => {
      clearAttempt();
      setChangeRows(
        result.changes.map((change) => ({
          label: `第 ${change.lineIndex + 1} 行 · ${change.sampleCode}`,
          before: change.beforeUnitPrice.amount,
          after: change.afterUnitPrice.amount,
          delta: change.delta.amount,
        })),
      );
      setPriceDrafts({});
      setNote("");
      setFeedback("价格已改，原价保留在依据里");
      setBasisOpen(true);
      return invalidate();
    },
    onError: (error) => setFeedback(quoteRecovery(error)),
    onSettled: () => {
      reviseBusyRef.current = false;
    },
  });

  const confirm = useMutation({
    mutationFn: () => {
      if (!quote) throw new Error("报价还没读出来");
      if (!confirmAttempt.current) {
        confirmAttempt.current = {
          idempotencyKey: `confirm-${quoteId}-${crypto.randomUUID()}`,
          baseVersion: quote.version,
        };
      }
      try {
        if (attemptStorageKey)
          sessionStorage.setItem(attemptStorageKey, JSON.stringify(confirmAttempt.current));
      } catch {
        /* 不因可选存储失败阻止明确确认。 */
      }
      return api.confirmQuote(quoteId, confirmAttempt.current);
    },
    onSuccess: (result) => {
      clearAttempt();
      queryClient.setQueryData<QuoteDetail>(quoteKey, (current) =>
        current
          ? {
              ...current,
              status: result.status,
              version: result.version ?? current.version,
              confirmedBy: result.confirmedBy,
              confirmedByName: result.confirmedByName,
              confirmedAt: result.confirmedAt,
            }
          : current,
      );
      setUncertain(false);
      setFeedback("已确认价格；尚未对外发送，请主动复制或分享。");
      return invalidate();
    },
    onError: (error) => {
      // 连接中断、5xx 或回执解析失败都不能证明服务端没有提交。
      const unknown = uncertain || !(error instanceof ApiError) || error.status >= 500;
      setUncertain(unknown);
      if (!unknown) clearAttempt();
      setFeedback(
        unknown
          ? "确认结果未知。请重试确认以取回同一次结果；原报价、版本和幂等键已保留。"
          : quoteRecovery(error),
      );
    },
    onSettled: () => {
      confirmBusyRef.current = false;
    },
  });

  const startConfirm = () => {
    if (
      confirmBusyRef.current ||
      reviseBusyRef.current ||
      confirmed ||
      !permission ||
      !quote ||
      (missing && !uncertain) ||
      unsaved
    )
      return;
    confirmBusyRef.current = true;
    confirm.mutate();
  };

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
  const canConfirm =
    quote?.status === "DRAFT" &&
    !confirmed &&
    permission &&
    (!missing || uncertain) &&
    !unsaved &&
    !confirm.isPending &&
    !revise.isPending;

  if (quoteQuery.isLoading) return <Spinner label="正在读取报价…" />;
  if (quoteQuery.isError || !quote) {
    return <QuoteRecovery error={quoteQuery.error} retry={() => void quoteQuery.refetch()} />;
  }

  return (
    <div className="grid min-w-0 gap-4 break-words pb-24 md:pb-6">
      <header className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <nav className="flex flex-wrap items-center gap-1 text-xs text-ink-400">
            <Link href="/items" className="hover:text-ink-900">
              事项
            </Link>
            <span>/</span>
            <Link href={itemId ? `/items/${itemId}` : "/today"} className="hover:text-ink-900">
              {itemId ? "事项详情" : "工作台"}
            </Link>
            <span>/</span>
            <span className="text-ink-700">报价</span>
          </nav>
          <h1 className="mt-1 text-2xl font-semibold text-ink-900">
            {quote.quoteNumber ?? "报价"} · {formatMoney(quote.draft.total)}
          </h1>
          <p className="mt-1 text-sm text-ink-700">
            客户：{customerQuery.data?.customer.name ?? "客户信息暂不可用，请回工作台核对"}
          </p>
          <p className="mt-1 text-sm text-ink-400">
            v{quote.version} ｜ 有效期 {quote.draft.validityDays} 天（至{" "}
            {dateText(quote.draft.expiresAt)}）
            {quote.confirmedBy
              ? ` ｜ 确认人 ${confirmedByLabel(quote.confirmedByName, quote.confirmedBy, mySubject)} · ${dateText(quote.confirmedAt)}`
              : ""}
          </p>
        </div>
        <Badge tone={QUOTE_STATUS_TONE[quote.status] ?? "neutral"}>
          {QUOTE_STATUS_LABEL[quote.status] ?? quote.status}
        </Badge>
      </header>

      <Card className="min-w-0 p-4">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h2 className="text-sm font-medium text-ink-700">报价明细</h2>
          <Button variant="secondary" className="min-h-11" onClick={() => setBasisOpen((v) => !v)}>
            {basisOpen ? "收起报价依据" : "查看报价依据"}
          </Button>
        </div>
        <div className="mt-3 overflow-x-auto">
          <table className="w-full min-w-[36rem] text-sm">
            <thead>
              <tr className="border-b border-line text-left text-xs text-ink-400">
                <th className="py-2 pr-3 font-normal">样品</th>
                <th className="py-2 pr-3 font-normal">数量</th>
                <th className="py-2 pr-3 font-normal">单价</th>
                <th className="py-2 font-normal">金额</th>
              </tr>
            </thead>
            <tbody>
              {lines.map((line) => (
                <tr key={line.lineIndex ?? 0} className="border-b border-line/60">
                  <td className="py-2 pr-3 text-ink-900">{line.description}</td>
                  <td className="py-2 pr-3 text-ink-700">
                    {line.quantity.value}{" "}
                    {ITEM_UNIT_LABEL[line.quantity.unit] ?? line.quantity.unit}
                  </td>
                  <td className="py-2 pr-3 text-ink-900">{formatMoney(line.unitPrice)}</td>
                  <td className="py-2 text-ink-900">{formatMoney(line.lineTotal)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        {quote.baselineTotal && quote.baselineTotal.amount !== quote.draft.total.amount ? (
          <p className="mt-2 text-xs text-ink-400">
            智能体原稿 {formatMoney(quote.baselineTotal)} → 当前 {formatMoney(quote.draft.total)}
            （原稿保留，依据里可对照）
          </p>
        ) : null}
      </Card>

      {basisOpen ? (
        <QuoteBasisCard
          basis={basisQuery.data}
          loading={basisQuery.isLoading}
          error={basisQuery.isError ? basisQuery.error : null}
          baselineTotal={quote.baselineTotal}
          currentTotal={quote.draft.total}
          pendingDiff={quote.pendingDiff}
        />
      ) : null}

      {basisOpen && basisQuery.isError ? (
        <Button variant="secondary" onClick={() => void basisQuery.refetch()}>
          重试读取依据
        </Button>
      ) : null}
      {changeRows.length > 0 ? (
        <Card className="min-w-0 p-4">
          <h2 className="text-sm font-medium text-ink-700">本次改价</h2>
          <ul className="mt-2 grid gap-1 text-sm">
            {changeRows.map((row) => (
              <li key={row.label} className="flex flex-wrap items-center gap-2">
                <span className="text-ink-400">{row.label}</span>
                <span className="text-ink-500 line-through">¥{centsToYuanInput(row.before)}</span>
                <span aria-hidden>→</span>
                <span className="font-medium text-ink-900">¥{centsToYuanInput(row.after)}</span>
                <span className={row.delta >= 0 ? "text-emerald-700" : "text-vermilion-600"}>
                  {row.delta >= 0 ? "+" : ""}¥{centsToYuanInput(row.delta)}
                </span>
              </li>
            ))}
          </ul>
        </Card>
      ) : null}

      {quote.status === "DRAFT" && !confirmed ? (
        <Card className="min-w-0 p-4">
          <h2 className="text-sm font-medium text-ink-700">改价</h2>
          <div className="mt-3 grid gap-2">
            {lines.map((line) => (
              <label
                key={line.lineIndex ?? 0}
                className="grid gap-1 text-sm sm:grid-cols-[1fr_10rem] sm:items-center"
              >
                <span className="text-ink-700">
                  {line.description}（当前 {formatMoney(line.unitPrice)}）
                </span>
                <input
                  disabled={confirm.isPending || revise.isPending || uncertain}
                  type="number"
                  min="0"
                  step="0.01"
                  inputMode="decimal"
                  placeholder={centsToYuanInput(line.unitPrice.amount)}
                  value={priceDrafts[line.lineIndex ?? 0] ?? ""}
                  onChange={(event) =>
                    setPriceDrafts((drafts) => ({
                      ...drafts,
                      [line.lineIndex ?? 0]: event.target.value,
                    }))
                  }
                  className="min-h-11 rounded-md border border-line bg-surface px-3 text-sm text-ink-900"
                  aria-label={`改第 ${(line.lineIndex ?? 0) + 1} 行单价`}
                />
              </label>
            ))}
            <input
              disabled={confirm.isPending || revise.isPending || uncertain}
              type="text"
              value={note}
              onChange={(event) => setNote(event.target.value)}
              placeholder="改价原因（可不填）"
              className="min-h-11 rounded-md border border-line bg-surface px-3 text-sm text-ink-900"
            />
            <div className="flex flex-wrap items-center gap-2">
              <Button
                variant="secondary"
                className="min-h-11"
                disabled={revise.isPending || confirm.isPending || uncertain}
                onClick={() => {
                  if (reviseBusyRef.current || confirmBusyRef.current || uncertain) return;
                  reviseBusyRef.current = true;
                  revise.mutate();
                }}
              >
                {revise.isPending ? "正在改价…" : "保存新价格"}
              </Button>
              <span className="text-xs text-ink-400">改价不会丢掉原价，依据里能对照。</span>
            </div>
          </div>
        </Card>
      ) : null}

      {missing && !confirmed ? (
        <div role="alert" className="p-4 text-sm text-vermilion-600">
          {missing}{" "}
          <Link href={itemId ? `/items/${itemId}` : "/panorama/quotes"} className="underline">
            补齐并重新生成
          </Link>
        </div>
      ) : null}
      {!permission && !confirmed && tenantContext.status !== "LOADING" ? (
        <p className="text-sm text-vermilion-600" role="alert">
          需要有效人类会话及 OWNER / MANAGER
          的报价确认权限。请重新登录或联系负责人；最终以服务端授权结果为准。
        </p>
      ) : null}
      {tenantContext.status === "LOADING" ? <Spinner label="正在核对会话与权限…" /> : null}
      {unsaved && !confirmed ? (
        <p className="text-sm text-ink-700">请先保存新价格，确认使用服务端已保存的版本。</p>
      ) : null}
      <div className="rounded-lg border border-line bg-surface p-3">
        <div className="mx-auto grid max-w-3xl gap-2 md:flex md:flex-wrap md:items-center">
          {confirmed ? (
            <Button
              className="min-h-11 md:flex-1"
              variant="primary"
              disabled={!copyQuery.data}
              onClick={() => void copy()}
            >
              {copied ? "已复制报价文本" : "复制报价文本"}
            </Button>
          ) : (
            <Button
              className="min-h-11 md:flex-1"
              variant="primary"
              disabled={!canConfirm}
              onClick={startConfirm}
            >
              {confirm.isPending ? "确认中…" : uncertain ? "重试确认（同一次）" : "确认价格"}
            </Button>
          )}
          <Button
            variant="secondary"
            disabled={confirm.isPending || revise.isPending}
            onClick={() => void quoteQuery.refetch()}
          >
            刷新报价状态
          </Button>
          {confirmed ? (
            <Button variant="secondary" className="min-h-11" onClick={() => setShareOpen(true)}>
              分享报价链接
            </Button>
          ) : null}
          <Link
            href={itemId ? `/items/${itemId}` : "/today"}
            className="inline-flex min-h-11 items-center justify-center rounded-md border border-line px-4 text-sm text-ink-900 hover:bg-paper md:flex-1"
          >
            {itemId ? "回到事项" : "回到工作台"}
          </Link>
        </div>
        {!confirmed ? (
          <p className="mx-auto mt-2 max-w-3xl text-xs text-ink-400">
            确认价格即定稿，不需要任何人再审批；确认人和时间会记入审计。
          </p>
        ) : null}
        {confirm.isError && confirm.error instanceof ApiError && confirm.error.status === 401 ? (
          <Link
            href={`/auth/login?next=${encodeURIComponent(`/quotes/${quoteId}`)}`}
            className="underline"
          >
            重新登录后返回本报价
          </Link>
        ) : null}
        {feedback ? (
          <p className="mx-auto mt-2 max-w-3xl text-xs text-ink-400" role="status">
            {feedback}
          </p>
        ) : null}
      </div>

      {confirmed ? (
        <p className="text-sm text-ink-700">
          已确认价格。复制或生成链接是独立操作，不代表客户已收到。
        </p>
      ) : null}
      {confirmed && copyQuery.isLoading ? <Spinner label="正在准备报价文本…" /> : null}
      {confirmed && copyQuery.isError ? (
        <QuoteRecovery error={copyQuery.error} retry={() => void copyQuery.refetch()} />
      ) : null}
      {shareOpen ? (
        <SharePanel
          quoteId={quoteId}
          title={quote.quoteNumber ?? "报价"}
          onClose={() => setShareOpen(false)}
        />
      ) : null}
      {confirmed ? <SampleCardPrint quoteId={quoteId} /> : null}

      {confirmed && copyQuery.data ? (
        <Card className="min-w-0 p-4">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h2 className="text-sm font-medium text-ink-700">发给客户的文本</h2>
            <Button variant="secondary" className="min-h-11" onClick={() => void copy()}>
              一键复制
            </Button>
          </div>
          <pre className="mt-3 break-words whitespace-pre-wrap rounded-md bg-paper p-3 text-sm text-ink-900">
            {copyQuery.data.text}
          </pre>
        </Card>
      ) : null}
    </div>
  );
}

/** 让「已确认」的徽标也能被测试与页面复用。 */
export function quoteStatusLabel(status: QuoteDetail["status"]): string {
  return QUOTE_STATUS_LABEL[status] ?? status;
}
