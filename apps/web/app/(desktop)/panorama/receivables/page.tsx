"use client";

import { useMemo, useState } from "react";
import type { Currency, ReceivableListItem } from "@weave-order/schema";
import { useReceivableList, useRecordPayment, useTenantContext } from "@weave-order/core";
import type { ReceivableBucketFilter } from "@weave-order/core";
import { Spinner, formatCents } from "@weave-order/ui";
import { useApi } from "@/providers";
import { useMounted } from "@/use-mounted";
import { RECEIVABLE_STATUS_LABEL, currencyLabel, plainCents } from "@/format";
import { CustomerStatementCard } from "./statement/customer-statement-card";
import styles from "./receivables.module.css";

const BUCKETS: Array<{ key: ReceivableBucketFilter; label: string }> = [
  { key: "overdue", label: "逾期" },
  { key: "dueSoon", label: "本月到期" },
  { key: "settled", label: "已结清" },
  { key: "all", label: "全部" },
];

function toCsv(rows: ReceivableListItem[]): string {
  const header = ["客户", "订单号", "金额", "已收", "余额", "到期日", "状态", "逾期天数"];
  const lines = rows.map((row) => [
    row.customerName,
    row.orderCode,
    plainCents(row.amount.amount),
    plainCents(row.paidAmount.amount),
    plainCents(row.balance.amount),
    new Date(row.dueDate).toISOString().slice(0, 10),
    RECEIVABLE_STATUS_LABEL[row.status] ?? row.status,
    String(row.daysOverdue),
  ]);
  return [header, ...lines]
    .map((cells) => cells.map((cell) => `"${cell.replace(/"/g, '""')}"`).join(","))
    .join("\r\n");
}

/** 汇总条按已加载行展示；多币种分列，不跨币种相加。 */
function loadedTotals(
  items: readonly ReceivableListItem[],
  field: "amount" | "paidAmount" | "balance",
): string {
  const byCurrency = new Map<string, number>();
  for (const item of items) {
    const money = item[field];
    byCurrency.set(money.currency, (byCurrency.get(money.currency) ?? 0) + money.amount);
  }
  if (byCurrency.size === 0) return "—";
  return [...byCurrency.entries()]
    .map(([currency, amount]) => formatCents(amount, currency as Currency))
    .join(" · ");
}

function statusBadge(item: ReceivableListItem): { tone: string; text: string } {
  if (item.status === "OVERDUE") {
    return { tone: "wx-badge danger", text: `逾期 ${item.daysOverdue} 天` };
  }
  if (item.status === "PAID") return { tone: "wx-badge ok", text: "已结清" };
  if (item.status === "PARTIAL") return { tone: "wx-badge draft", text: "部分收款" };
  return {
    tone: "wx-badge neutral",
    text: RECEIVABLE_STATUS_LABEL[item.status] ?? item.status,
  };
}

/**
 * 应收与回款（s-010）：账龄分组即筛选，逾期优先、其次到期日升序。
 *
 * 三个分组计数与余额都由服务端一次算好；登记回款后失效同一组 query key，
 * 表格、分组数字与全景同步刷新，不靠页面自己重算状态。
 */
export default function ReceivablesPage() {
  const mounted = useMounted();
  if (!mounted) return <div className="p-6 text-sm text-ink-400">正在连接织序…</div>;
  return <ReceivablesPageContent />;
}

function ReceivablesPageContent() {
  const api = useApi();
  const tenantContext = useTenantContext(api);
  const [bucket, setBucket] = useState<ReceivableBucketFilter>("overdue");
  const filters = useMemo(() => ({ bucket }), [bucket]);
  const list = useReceivableList(api, filters);
  const [payTarget, setPayTarget] = useState<ReceivableListItem | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [statementCustomerId, setStatementCustomerId] = useState<string | null>(null);

  function downloadCsv() {
    const blob = new Blob([`\uFEFF${toCsv(list.items)}`], { type: "text/csv;charset=utf-8" });
    const url = URL.createObjectURL(blob);
    const anchor = document.createElement("a");
    anchor.href = url;
    anchor.download = `应收-${new Date().toISOString().slice(0, 10)}.csv`;
    anchor.click();
    URL.revokeObjectURL(url);
  }

  const summary = list.summary;
  /*
   * 币种 = 组织记账币种 + 当前列表实际出现的币种。
   * 以前只从已加载行里取，空列表时「币种」后面就是空白；
   * 组织资料里本来配了 CNY，页头不该因为没数据而说不出来。
   */
  const tenantCurrency = tenantContext.status === "READY" ? tenantContext.tenant.currency : "CNY";
  const loadedCurrencies = list.items.flatMap((item) => [
    item.amount.currency,
    item.paidAmount.currency,
    item.balance.currency,
  ]);
  const currencyScopeLabel = [...new Set([tenantCurrency, ...loadedCurrencies])]
    .map((currency) => currencyLabel(currency))
    .join(" / ");
  const balanceText =
    summary?.balanceByCurrency
      .map((total) => formatCents(total.amount, total.currency))
      .join(" · ") || "—";
  const headBadge =
    bucket === "overdue"
      ? { tone: "wx-badge danger", text: `逾期 ${summary?.overdue ?? 0} 笔` }
      : bucket === "dueSoon"
        ? { tone: "wx-badge draft", text: `本月到期 ${summary?.dueSoon ?? 0} 笔` }
        : bucket === "settled"
          ? { tone: "wx-badge ok", text: `已结清 ${summary?.settled ?? 0} 笔` }
          : { tone: "wx-badge neutral", text: `全部 ${list.items.length} 笔（已加载）` };
  const customers = [
    ...new Map(list.items.map((item) => [item.customerId, item.customerName])).entries(),
  ].map(([id, name]) => ({ id, name }));
  const activeCustomerId =
    statementCustomerId && customers.some((item) => item.id === statementCustomerId)
      ? statementCustomerId
      : (customers[0]?.id ?? null);

  function openPayment(item: ReceivableListItem | null) {
    if (!item) {
      setNotice("当前分组没有待登记回款的单据");
      return;
    }
    setNotice(null);
    setPayTarget(item);
  }

  return (
    <div className={styles.page}>
      <div className="wx-pagehead">
        <div className="wx-ph-left">
          <div className="wx-eyebrow">客户 · 财务</div>
          <div className="wx-title-row">
            <h1>应收与回款</h1>
            <span className={headBadge.tone}>{headBadge.text}</span>
          </div>
          <div className="wx-ph-meta">
            <span>数据范围 全部</span>
            <span className="sep">·</span>
            <span>
              币种 <span className="wx-mono">{currencyScopeLabel}</span>
            </span>
            <span className="sep">·</span>
            <span>
              {bucket === "overdue" ? "逾期余额" : "未收余额"}{" "}
              <span className="wx-mono">{balanceText}</span>
            </span>
            <span className="sep">·</span>
            <span>服务端汇总</span>
          </div>
        </div>
        <div className="wx-ph-actions">
          <button
            type="button"
            className="wx-btn secondary"
            onClick={downloadCsv}
            disabled={list.items.length === 0}
          >
            <svg width="14" height="14" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.5" aria-hidden>
              <path d="M8 2.6v8.2M4.8 7.6L8 10.8l3.2-3.2" />
              <path d="M3 13.2h10" />
            </svg>
            导出当前列表
          </button>
          <button
            type="button"
            className="wx-btn primary"
            onClick={() => openPayment(list.items.find((item) => item.status !== "PAID") ?? null)}
          >
            登记回款
          </button>
        </div>
      </div>

      <div className="wx-content">
        <div className="wx-col">
          <section className="wx-card">
            <div className={styles.tabs} role="tablist" aria-label="应收分组">
              {BUCKETS.map((item) => (
                <button
                  key={item.key}
                  type="button"
                  role="tab"
                  aria-selected={bucket === item.key}
                  className={`${styles.tab} ${bucket === item.key ? styles.tabActive : ""}`}
                  onClick={() => setBucket(item.key)}
                >
                  {item.label}
                  <span className={styles.tabCount}>
                    {item.key === "all"
                      ? list.items.length
                      : (summary?.[item.key] ?? 0)}
                  </span>
                </button>
              ))}
              <span className={styles.tabHint}>分页即筛选 · 无关键字搜索</span>
            </div>

            {notice ? <div className={styles.notice}>{notice}</div> : null}

            {list.isLoading ? (
              <div className="wx-card-body">
                <Spinner label="正在读取应收…" />
              </div>
            ) : list.isError ? (
              <div className="wx-empty">
                <b>应收暂时读不出来</b>
                <p>{list.error instanceof Error ? list.error.message : "请稍后重试"}</p>
              </div>
            ) : list.items.length === 0 ? (
              <div className="wx-empty">
                <b>{bucket === "overdue" ? "没有逾期的应收" : "这个分组没有单据"}</b>
                <p>应收由订单或接口生成，桌面端无新建入口。</p>
              </div>
            ) : (
              <>
                <div className={styles.tableWrap}>
                  <table className={`wx-table ${styles.table}`}>
                    <thead>
                      <tr>
                        <th>客户 / 订单号</th>
                        <th className="t-right">应收</th>
                        <th className="t-right">已收</th>
                        <th className="t-right">余额</th>
                        <th>到期日</th>
                        <th>状态 / 逾期</th>
                      </tr>
                    </thead>
                    <tbody>
                      {list.items.map((item) => {
                        const badge = statusBadge(item);
                        const overdue = item.status === "OVERDUE";
                        const settled = item.status === "PAID";
                        return (
                          <tr
                            key={item.id}
                            title={settled ? undefined : "点此登记回款"}
                            onClick={settled ? undefined : () => openPayment(item)}
                          >
                            <td className="t-strong" title={item.customerCode}>
                              {item.customerName}
                              <span className={`${styles.tSub} mono`}>{item.orderCode}</span>
                            </td>
                            <td className="t-right t-num">
                              {formatCents(item.amount.amount, item.amount.currency)}
                            </td>
                            <td className="t-right t-num">
                              {formatCents(item.paidAmount.amount, item.paidAmount.currency)}
                            </td>
                            <td
                              className={`t-right t-num ${
                                overdue
                                  ? styles.overdueAmt
                                  : settled
                                    ? styles.paidZero
                                    : ""
                              }`}
                            >
                              {formatCents(item.balance.amount, item.balance.currency)}
                            </td>
                            <td className="t-num">{new Date(item.dueDate).toISOString().slice(0, 10)}</td>
                            <td>
                              <span className={badge.tone}>{badge.text}</span>
                              {settled && item.lastPaymentAt ? (
                                <span className={`${styles.tSub} mono`}>
                                  {new Date(item.lastPaymentAt).toISOString().slice(5, 10)} 结清
                                </span>
                              ) : null}
                            </td>
                          </tr>
                        );
                      })}
                    </tbody>
                  </table>
                </div>
                <div className={styles.sumBar}>
                  <span>{BUCKETS.find((item) => item.key === bucket)?.label} {list.items.length} 笔</span>
                  <span>应收 <b>{loadedTotals(list.items, "amount")}</b></span>
                  <span>已收 <b>{loadedTotals(list.items, "paidAmount")}</b></span>
                  <span>余额 <b>{loadedTotals(list.items, "balance")}</b></span>
                  <span className={styles.uRight}>
                    已加载 {list.items.length} 笔 · 逾期行标红，按到期日升序
                  </span>
                </div>
              </>
            )}

            <div className="wx-card-foot">
              桌面端不新建应收、不编辑或删除回款；负数冲销走接口，不回填历史单据。
            </div>
          </section>

          {list.hasNextPage ? (
            <div className={styles.loadMore}>
              <button
                type="button"
                className="wx-btn secondary"
                onClick={() => void list.fetchNextPage()}
                disabled={list.isFetchingNextPage}
              >
                {list.isFetchingNextPage ? "正在加载…" : "加载更多"}
              </button>
            </div>
          ) : null}
        </div>

        <div className="wx-col">
          <CustomerStatementCard
            customerId={activeCustomerId}
            customers={customers}
            onCustomerChange={setStatementCustomerId}
          />
        </div>
      </div>

      {payTarget ? (
        <PaymentModal
          item={payTarget}
          onClose={() => setPayTarget(null)}
          onDone={(message) => {
            setPayTarget(null);
            setNotice(message);
          }}
        />
      ) : null}
    </div>
  );
}

function parseYuanToCents(raw: string): number | null {
  const match = /^(\d{1,12})(?:\.(\d{1,2}))?$/.exec(raw.trim());
  if (!match) return null;
  return Number(match[1]) * 100 + Number((match[2] ?? "").padEnd(2, "0"));
}

const ALLOWED_MIME = ["image/jpeg", "image/png", "image/webp"] as const;
type AllowedMime = (typeof ALLOWED_MIME)[number];

function PaymentModal({
  item,
  onClose,
  onDone,
}: {
  item: ReceivableListItem;
  onClose: () => void;
  onDone: (message: string) => void;
}) {
  const api = useApi();
  const record = useRecordPayment(api, item.id);
  const [amount, setAmount] = useState(plainCents(item.balance.amount));
  const today = new Date().toISOString().slice(0, 10);
  const [paidAt, setPaidAt] = useState(today);
  const [note, setNote] = useState("");
  const [file, setFile] = useState<File | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  async function submit() {
    setError(null);
    const cents = parseYuanToCents(amount);
    if (cents === null || cents <= 0) {
      setError("金额格式不对：最多两位小数，且必须大于 0");
      return;
    }
    if (cents > item.balance.amount) {
      setError(`超过未收余额 ${plainCents(item.balance.amount)} ${item.balance.currency}`);
      return;
    }
    setBusy(true);
    try {
      let proofObjectKey: string | null = null;
      if (file) {
        const mimeType = file.type as AllowedMime;
        if (!ALLOWED_MIME.includes(mimeType)) {
          throw new Error("凭证只支持 jpg / png / webp");
        }
        const presign = await api.presignReceipt({
          receivableId: item.id,
          mimeType,
          byteSize: file.size,
        });
        const upload = await fetch(presign.uploadUrl, {
          method: presign.method,
          headers: presign.headers,
          body: file,
        });
        if (!upload.ok) throw new Error(`凭证上传失败（HTTP ${upload.status}）`);
        proofObjectKey = presign.objectKey;
      }
      await record.mutateAsync({
        amount: { amount: cents, currency: item.amount.currency },
        paidAt: new Date(`${paidAt}T12:00:00`).toISOString(),
        note: note.trim() || null,
        proofObjectKey,
      });
      onDone(`已登记 ${plainCents(cents)} ${item.amount.currency} 回款，余额与分组已刷新。`);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "登记失败，请重试");
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className={styles.overlay} role="dialog" aria-modal="true" aria-label="登记回款">
      <div className={styles.modal}>
        <h2>登记回款</h2>
        <p>
          回款保存后立即重算应收状态：0 &lt; 已收 &lt; 应收为部分收款，已收 = 应收为已结清并记录结清时间。
        </p>

        <div className={styles.modalSummary}>
          <div className={styles.modalRow}>
            <span>客户 / 订单</span>
            <b>{item.customerName} · {item.orderCode}</b>
          </div>
          <div className={styles.modalRow}>
            <span>应收 / 已收</span>
            <b>
              {formatCents(item.amount.amount, item.amount.currency)} /{" "}
              {formatCents(item.paidAmount.amount, item.paidAmount.currency)}
            </b>
          </div>
          <div className={styles.modalRow}>
            <span>未收余额</span>
            <b>{formatCents(item.balance.amount, item.balance.currency)}</b>
          </div>
        </div>

        <div className={styles.grid2}>
          <div className="wx-field">
            <label htmlFor="payAmount">回款金额（{item.amount.currency}）</label>
            <input
              id="payAmount"
              className="wx-input mono"
              value={amount}
              onChange={(event) => setAmount(event.target.value)}
              inputMode="decimal"
            />
          </div>
          <div className="wx-field">
            <label htmlFor="payDate">回款日期</label>
            <input
              id="payDate"
              type="date"
              className="wx-input mono"
              value={paidAt}
              onChange={(event) => setPaidAt(event.target.value)}
            />
          </div>
        </div>

        <div className="wx-notice amber" style={{ marginTop: 8 }}>
          <span>
            金额须大于 0 且不超过未收余额 {plainCents(item.balance.amount)} {item.balance.currency}；
            超出时提示「超过未收余额」并禁用保存。
          </span>
        </div>

        <div className="wx-field" style={{ marginTop: 8 }}>
          <label htmlFor="payNote">备注（255 字内）</label>
          <input
            id="payNote"
            className="wx-input"
            value={note}
            maxLength={255}
            placeholder="网银转账 · 尾款"
            onChange={(event) => setNote(event.target.value)}
          />
        </div>

        <div className="wx-field" style={{ marginTop: 8 }}>
          <label>凭证图片（可空）</label>
          <div className={styles.proof}>
            <span className={styles.proofIcon}>
              <svg width="14" height="14" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.4" aria-hidden>
                <rect x="2.4" y="3.2" width="11.2" height="9.6" rx="1.4" />
                <path d="M2.4 10l3-2.6 2.6 2.2 2.2-1.8 3.4 2.8" />
              </svg>
            </span>
            <div className={styles.proofTx}>
              {file ? file.name : "选择凭证图片"}
              <span>jpg / png / webp · 仅 1 张 · 无凭证也可保存</span>
            </div>
            <input
              type="file"
              accept="image/jpeg,image/png,image/webp"
              aria-label="凭证图片"
              onChange={(event) => setFile(event.target.files?.[0] ?? null)}
              className={styles.proofFile}
            />
          </div>
        </div>

        {error ? <div className={styles.fieldError}>{error}</div> : null}

        <div className={styles.modalActions}>
          <button type="button" className="wx-btn secondary" onClick={onClose} disabled={busy}>
            取消
          </button>
          <button type="button" className="wx-btn primary" onClick={() => void submit()} disabled={busy}>
            {busy ? "正在记账…" : "保存回款"}
          </button>
        </div>
      </div>
    </div>
  );
}
