"use client";

import Link from "next/link";
import type { ItemStatus } from "@weave-order/schema";
import { Badge } from "@weave-order/ui";
import { ITEM_STATUS_LABEL, ITEM_STATUS_TONE, itemQuantityText } from "@/item-format";

/**
 * 样品详情里的跟进入口（WAN-383）。
 *
 * 契约里「跟进」落在事项上：事项绑定客户、样品与数量，串起报价、寄样与完成
 * （见 product/modules/08-items-workbench.md）。所以这里给的是「这块面料现在
 * 有哪些事在办、走到哪一步、下一步是什么」，外加一个去操作日志的入口。
 * 空态是一句事实，不编内容。
 */
export interface SampleRelatedItem {
  id: string;
  status: ItemStatus;
  customerName: string | null;
  quantityMilli: number | null;
  unit: string;
  currentStage: string | null;
  nextAction: string | null;
  updatedAt: string;
}

export function SampleFollowUp({
  items,
  loading = false,
  error = null,
  onRetry,
  auditHref,
}: {
  items: readonly SampleRelatedItem[] | undefined;
  loading?: boolean;
  error?: string | null;
  onRetry?: () => void;
  /** 操作日志入口：只有能看日志的席位才给这条链接。 */
  auditHref?: string;
}) {
  const rows = items ?? [];
  return (
    <section
      data-testid="sample-follow-up"
      className="grid gap-2 rounded-lg border border-line bg-paper px-3 py-3"
    >
      <div className="flex items-center justify-between gap-2">
        <p className="text-xs font-medium text-ink-700">跟进与关联事项</p>
        {!loading && !error && rows.length > 0 && (
          <span className="text-[10px] text-ink-400">{rows.length} 条</span>
        )}
      </div>

      {loading ? <p className="text-xs text-ink-400">正在读取关联事项…</p> : null}

      {!loading && error ? (
        <div className="grid gap-1">
          <p className="text-xs text-rose-700">{error}</p>
          {onRetry ? (
            <button type="button" className="wx-link-btn w-fit" onClick={onRetry}>
              重试
            </button>
          ) : null}
        </div>
      ) : null}

      {!loading && !error && rows.length === 0 ? (
        <p className="text-xs text-ink-400">
          这块面料还没有在办的事项。事项是从小织或统一输入里长出来的，跟进到哪一步、下一步做什么都记在这里。
        </p>
      ) : null}

      {rows.length > 0 ? (
        <ul className="grid gap-2">
          {rows.map((row) => (
            <li
              key={row.id}
              className="grid gap-1 rounded-md border border-line bg-surface px-2.5 py-2"
            >
              <div className="flex flex-wrap items-center justify-between gap-2">
                <span className="text-sm text-ink-900">
                  {row.customerName ?? "未绑定客户"}
                </span>
                <Badge tone={ITEM_STATUS_TONE[row.status]}>{ITEM_STATUS_LABEL[row.status]}</Badge>
              </div>
              <div className="flex flex-wrap items-center gap-2 text-[11px] text-ink-500">
                <span>{itemQuantityText(row.quantityMilli, row.unit)}</span>
                {row.currentStage ? <span>· {row.currentStage}</span> : null}
                {row.nextAction ? <span>· 下一步：{row.nextAction}</span> : null}
              </div>
              <Link href={`/items/${row.id}`} className="wx-link-btn w-fit">
                打开事项
              </Link>
            </li>
          ))}
        </ul>
      ) : null}

      {auditHref ? (
        <Link href={auditHref} className="wx-link-btn w-fit">
          查看这块面料的操作记录
        </Link>
      ) : null}
    </section>
  );
}
