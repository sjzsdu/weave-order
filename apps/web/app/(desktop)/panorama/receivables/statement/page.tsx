"use client";

import Link from "next/link";
import { useRouter, useSearchParams } from "next/navigation";
import { Suspense } from "react";
import { Spinner } from "@weave-order/ui";
import styles from "./statement.module.css";
import { CustomerStatementCard } from "./customer-statement-card";

/**
 * 客户对账单独立页：仍从 URL 读客户与账期，
 * 页面与应收列表共用同一张对账单卡片和同一份服务端汇总。
 */
export default function StatementPage() {
  return (
    <Suspense fallback={<Spinner label="正在读取对账单…" />}>
      <StatementContent />
    </Suspense>
  );
}

function StatementContent() {
  const params = useSearchParams();
  const router = useRouter();
  const customerId = params.get("customerId");
  const customerName = params.get("customerName") ?? "";
  const from = params.get("from") ?? "";
  const to = params.get("to") ?? "";

  function updateParams(patch: Record<string, string | null>) {
    const next = new URLSearchParams(params.toString());
    for (const [key, value] of Object.entries(patch)) {
      if (value === null || value === "") next.delete(key);
      else next.set(key, value);
    }
    router.replace(`/panorama/receivables/statement?${next.toString()}`);
  }

  const period =
    from && to
      ? `${from} 至 ${to}`
      : from
        ? `${from} 起`
        : to
          ? `截至 ${to}`
          : "全部账期";

  return (
    <div className={styles.page}>
      <div className="wx-pagehead">
        <div className="wx-ph-left">
          <div className="wx-eyebrow">客户 · 财务</div>
          <div className="wx-title-row">
            <h1>客户对账单</h1>
            <span className="wx-badge neutral">{customerName || "未指定客户"}</span>
          </div>
          <div className="wx-ph-meta">
            <span>账期 {period}</span>
            <span className="sep">·</span>
            <span>一行一笔来源</span>
            <span className="sep">·</span>
            <span className="wx-mono">服务端汇总</span>
          </div>
        </div>
        <div className={`wx-ph-actions ${styles.noPrint}`}>
          <Link href="/panorama/receivables" className="wx-btn secondary">
            回应收与回款
          </Link>
        </div>
      </div>

      <CustomerStatementCard
        customerId={customerId}
        customers={customerId ? [{ id: customerId, name: customerName || "当前客户" }] : []}
        from={from}
        to={to}
        onRangeChange={(range) =>
          updateParams({ from: range.from ?? null, to: range.to ?? null })
        }
      />

      <p className={styles.footNote}>
        本对账单由织序按账本生成，金额为服务端整数分汇总；如有差异请以回款流水为准。
      </p>
    </div>
  );
}
