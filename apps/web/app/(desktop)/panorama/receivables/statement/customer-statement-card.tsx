"use client";

import Link from "next/link";
import type { Currency } from "@weave-order/schema";
import { useCustomerStatement } from "@weave-order/core";
import { formatCents } from "@weave-order/ui";
import { useApi } from "@/providers";
import styles from "./statement.module.css";

export type StatementCustomerOption = { id: string; name: string };

/** 对账单上的短日期：与效果图一样只展示 mm-dd，账期仍以完整日期为准。 */
function monthDay(iso: string): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return "—";
  return `${String(date.getMonth() + 1).padStart(2, "0")}-${String(date.getDate()).padStart(2, "0")}`;
}

function isoDay(iso: string): string {
  return iso.slice(0, 10);
}

/** 小计按币种分列；不换算、不跨币种相加。 */
function currencyTotals(
  totals: readonly { currency: Currency; amount: number; paid?: number; balance?: number }[],
  field: "amount" | "paid" | "balance",
): string {
  if (totals.length === 0) return "—";
  return totals.map((total) => formatCents(total[field] ?? 0, total.currency)).join(" · ");
}

/**
 * 客户对账单卡片（s-010 右栏）。
 *
 * 订单行与回款行分开列示，小计与期末余额直接读服务端整数分汇总；
 * 页面和打印共用这一份数据，前端不重新计算金额。
 */
export function CustomerStatementCard({
  customerId,
  customers = [],
  from = "",
  to = "",
  onCustomerChange,
  onRangeChange,
  showPrint = true,
}: {
  customerId: string | null;
  customers?: StatementCustomerOption[];
  from?: string;
  to?: string;
  onCustomerChange?: (id: string) => void;
  onRangeChange?: (range: { from?: string; to?: string }) => void;
  showPrint?: boolean;
}) {
  const api = useApi();
  const statement = useCustomerStatement(api, customerId, {
    from: from ? new Date(`${from}T00:00:00`).toISOString() : undefined,
    to: to ? new Date(`${to}T23:59:59.999`).toISOString() : undefined,
  });

  if (!customerId) {
    return (
      <section className="wx-card">
        <div className="wx-empty">
          <b>还没有可对账的客户</b>
          <p>应收列表里还没有记录；有应收或回款后，这里会显示该客户的对账单。</p>
        </div>
      </section>
    );
  }

  if (statement.isLoading) {
    return (
      <section className="wx-card">
        <div className="wx-empty">
          <b>正在核对账目…</b>
        </div>
      </section>
    );
  }

  if (statement.isError || !statement.data) {
    return (
      <section className="wx-card">
        <div className="wx-empty">
          <b>对账单读不出来</b>
          <p>{statement.error instanceof Error ? statement.error.message : "请稍后重试"}</p>
        </div>
      </section>
    );
  }

  const data = statement.data;
  const options = customers.some((item) => item.id === customerId)
    ? customers
    : [{ id: customerId, name: data.customer.name }, ...customers];
  const currencyLabel = data.totalsByCurrency.map((item) => item.currency).join(" / ") || "—";
  const fromValue = from || (data.from ? isoDay(data.from) : "");
  const toValue = to || (data.to ? isoDay(data.to) : "");
  const paymentRows = data.lines.flatMap((line) =>
    line.payments.map((payment) => ({ line, payment })),
  );

  return (
    <>
      <section className={`wx-card ${styles.card}`}>
        <div className="wx-card-head">
          <h2>
            <Link
              href={`/panorama/receivables/statement?customerId=${encodeURIComponent(customerId)}&customerName=${encodeURIComponent(data.customer.name)}`}
              className={styles.cardTitleLink}
            >
              客户对账单
            </Link>
          </h2>
          <span className="sub">{currencyLabel}</span>
          <span className="right">服务端汇总</span>
        </div>
        <div className="wx-card-body" style={{ paddingTop: 8 }}>
          <div className="wx-field">
            <label htmlFor="stmtCustomer">客户</label>
            <select
              id="stmtCustomer"
              className="wx-input"
              value={customerId}
              disabled={!onCustomerChange}
              onChange={(event) => onCustomerChange?.(event.target.value)}
            >
              {options.map((option) => (
                <option key={option.id} value={option.id}>
                  {option.name}
                </option>
              ))}
            </select>
          </div>

          <div className={styles.grid2} style={{ marginTop: 7 }}>
            <div className="wx-field">
              <label htmlFor="stmtFrom">账期起</label>
              <input
                id="stmtFrom"
                type="date"
                className="wx-input mono"
                value={fromValue}
                readOnly={!onRangeChange}
                onChange={(event) => onRangeChange?.({ from: event.target.value, to: toValue })}
              />
            </div>
            <div className="wx-field">
              <label htmlFor="stmtTo">账期止</label>
              <input
                id="stmtTo"
                type="date"
                className="wx-input mono"
                value={toValue}
                readOnly={!onRangeChange}
                onChange={(event) => onRangeChange?.({ from: fromValue, to: event.target.value })}
              />
            </div>
          </div>

          <div className={styles.row} style={{ marginTop: 7 }}>
            <span className="wx-tag">币种 {currencyLabel}</span>
            <span className={styles.footNote}>按币种分列，不换算</span>
          </div>

          <div className={styles.section}>
            订单行 · 应收<span className={styles.n}>{data.lines.length}</span>
          </div>
          <div className={styles.stmtScroll}>
            {data.lines.length === 0 ? (
              <div className={styles.stmtRow}>
                <span className={styles.id}>—</span>
                <span className={styles.dt}>—</span>
                <span className={styles.amt}>暂无应收</span>
              </div>
            ) : (
              data.lines.map((line) => (
                <div className={styles.stmtRow} key={line.receivable.id}>
                  <span className={styles.id}>{line.orderCode}</span>
                  <span className={styles.dt}>{monthDay(line.receivable.createdAt)}</span>
                  <span className={styles.amt}>
                    {formatCents(line.receivable.amount.amount, line.receivable.amount.currency)}
                  </span>
                </div>
              ))
            )}
          </div>
          <div className={styles.sub}>
            应收小计<b>{currencyTotals(data.totalsByCurrency, "amount")}</b>
          </div>

          <div className={styles.section}>
            回款行 · 已收<span className={styles.n}>{paymentRows.length}</span>
          </div>
          <div className={styles.stmtScroll}>
            {paymentRows.length === 0 ? (
              <div className={styles.stmtRow}>
                <span className={styles.id}>—</span>
                <span className={styles.dt}>—</span>
                <span className={styles.amt}>暂无逐笔回款</span>
              </div>
            ) : (
              paymentRows.map(({ payment }) => (
                <div className={styles.stmtRow} key={payment.id}>
                  <span className={styles.id}>{payment.id}</span>
                  <span className={styles.dt}>{monthDay(payment.paidAt)}</span>
                  <span className={styles.amt}>
                    {formatCents(payment.amount.amount, payment.amount.currency)}
                  </span>
                  {payment.proofUrl ? (
                    <a
                      href={payment.proofUrl}
                      target="_blank"
                      rel="noreferrer"
                      className={styles.proofLink}
                    >
                      凭证
                    </a>
                  ) : null}
                </div>
              ))
            )}
          </div>
          <div className={styles.sub}>
            回款小计<b>{currencyTotals(data.totalsByCurrency, "paid")}</b>
          </div>
          {data.legacyPaidByCurrency.length > 0 ? (
            <div className={styles.sub}>
              其中历史收款（无逐笔流水）
              <b>{currencyTotals(data.legacyPaidByCurrency, "amount")}</b>
            </div>
          ) : null}

          <div className={styles.total}>
            <span className={styles.k}>期末未收余额</span>
            <b>{currencyTotals(data.totalsByCurrency, "balance")}</b>
          </div>

          <div className="wx-notice blue" style={{ marginTop: 8 }}>
            <span>
              一行一笔来源：订单行与回款行分开列示；页面与打印使用同一份服务端汇总，前端不二次计算。
            </span>
          </div>
        </div>
        {showPrint ? (
          <div className="wx-card-foot" style={{ gap: 8 }}>
            <button
              type="button"
              className={`wx-btn secondary small ${styles.noPrint}`}
              onClick={() => window.print()}
            >
              打印对账单
            </button>
            <span className={styles.footNote}>浏览器打印 · 自动隐藏操作区</span>
          </div>
        ) : null}
      </section>

      <section className="wx-card">
        <div className="wx-card-head">
          <h2>对账口径</h2>
          <span className="right">不可在前端改写</span>
        </div>
        <div className="wx-card-body" style={{ paddingTop: 3, paddingBottom: 5 }}>
          <div className={styles.ruleLine}>回款必须由人记账，智能体只提示应收金额。</div>
          <div className={styles.ruleLine}>回款金额须大于 0，且不得超过当期未收余额。</div>
          <div className={styles.ruleLine}>应收由订单或接口生成，桌面端无新建入口。</div>
        </div>
      </section>
    </>
  );
}
