"use client";

import Link from "next/link";
import type {
  AgentConfirmationView,
  ApprovalItem,
  Capability,
  OrderShippingSummary,
  ReceivableAttentionSummary,
} from "@weave-order/schema";
import { cn, MoneyText } from "@weave-order/ui";
import { agentToolLabel } from "./agent-tool-label";
import { capabilityLabel } from "./capability-label";
import { KIND_LABEL, relativeTime } from "./format";
import type { AttentionGroupData, AttentionGroupId } from "./attention-card";

/**
 * 待关注四组的行构建（WAN-424）。
 *
 * 之所以从 today-page 抽出来：组头计数必须等于真正渲染的行数，这个「同源」
 * 只能在构建行时一起算出来；截图/单测也直接用这里，保证验收图不是手写 mock。
 * 这里只组装展示行与计数，不取数、不决策——数据和回调全部由调用方传入。
 */

const DECIDE_ROW_LIMIT = 8;
const ISSUE_ROW_LIMIT = 8;
const SHIPPING_ROW_LIMIT = 6;

export interface AttentionBuildInput {
  capabilities: readonly Capability[];
  /** 当前页的待审批单据（与「等你决定」组同源）。 */
  pending: readonly ApprovalItem[];
  /** 页头徽章用的服务端全量待办数。 */
  pendingCount: number;
  agentCards: readonly AgentConfirmationView[];
  /** panorama.items 里状态为 REJECTED/CANCELLED 的单据；与 rejectedCount 同源。 */
  rejected: readonly ApprovalItem[];
  /** 发货组组头副标题（业务口语，由调用方给，避免在页面与构建器各写一份）。 */
  shippingHint?: string;
  /** 全部待发货订单（发货组表格）。 */
  allShipments: readonly OrderShippingSummary[];
  /** 有差异的待发货订单（异常组逐条行）。 */
  discrepantShipments: readonly OrderShippingSummary[];
  receivable: ReceivableAttentionSummary | null;
  loading: {
    approvals: boolean;
    panorama: boolean;
    shipping: boolean;
    receivable: boolean;
  };
  errors: {
    approvals: string | null;
    panorama: string | null;
    shipping: string | null;
    receivable: string | null;
  };
  retry: {
    approvals: () => void;
    panorama: () => void;
    shipping: () => void;
    receivable: () => void;
  };
  decideAgentCard: (card: AgentConfirmationView, approve: boolean) => void;
  cardBusy: string | null;
  canApprove: (kind: ApprovalItem["kind"]) => boolean;
  approve: (id: string, kind: ApprovalItem["kind"]) => void;
  deciding: boolean;
  sceneHighlight?: { highlight: string; entityId: string } | null;
}

/**
 * 页头徽章文案：计数已经按能力投影过，<=0 就不出徽章。
 * 抽成纯函数是为了让「FINANCE/VIEWER 看不到 N 件等你决定」能直接单测。
 */
export function attentionBadgeLabel(
  badge: number,
  loading: boolean,
  newWorkspace: boolean,
): string | null {
  if (loading || newWorkspace || badge <= 0) return null;
  return `${badge} 件等你决定`;
}

export interface AttentionBuildResult {
  groups: Record<AttentionGroupId, AttentionGroupData>;
  /** 徽章与「等你决定」组共用的已投影计数。 */
  badgeCount: number;
}

function errorMessage(value: unknown): string | null {
  return value instanceof Error ? value.message : value ? "请稍后再试" : null;
}

export function buildAttentionData(input: AttentionBuildInput): AttentionBuildResult {
  const {
    capabilities,
    pending,
    pendingCount,
    agentCards,
    rejected,
    discrepantShipments,
    receivable,
    loading,
    errors,
    retry,
  } = input;

  // 能力投影：没有决定能力的成员不该在页头看到「N 件等你决定」，
  // 即使 panorama.stats.pendingCount 把全租户待批都算进来了。
  const canDecide =
    capabilities.includes("quote.approve") || capabilities.includes("sampleShipment.confirm");
  const badgeCount = canDecide ? pendingCount + agentCards.length : 0;

  const decideRows = [
    ...agentCards.map((card) => (
      <div className="wx-decide-row" key={`agent-${card.id}`}>
        <span className="wx-tag amber">执行</span>
        <div className="wx-decide-main">
          <b title={card.action}>{agentToolLabel(card.action)}</b>
          <span>
            需要 {capabilityLabel(card.requiredCapability)} · {relativeTime(card.expiresAt)} 到期
          </span>
        </div>
        <div className="flex gap-1">
          <button
            type="button"
            className="wx-btn small secondary"
            disabled={input.cardBusy === card.id}
            onClick={() => input.decideAgentCard(card, false)}
          >
            拒绝
          </button>
          <button
            type="button"
            className="wx-btn small primary"
            disabled={input.cardBusy === card.id}
            onClick={() => input.decideAgentCard(card, true)}
          >
            批准
          </button>
        </div>
      </div>
    )),
    ...pending.slice(0, DECIDE_ROW_LIMIT).map((item) => {
      const highlighted =
        input.sceneHighlight?.highlight === "approval" && input.sceneHighlight.entityId === item.id;
      return (
        <div
          key={item.id}
          data-scene-highlight={highlighted ? "true" : undefined}
          className={cn("wx-decide-row", highlighted && "bg-[#E9F0F7]")}
        >
          <span className="wx-tag blue">{KIND_LABEL[item.kind] ?? item.kind}</span>
          <div className="wx-decide-main">
            <b>{item.title}</b>
            <span>
              {item.summary} · {relativeTime(item.createdAt)}
            </span>
          </div>
          <div className="wx-decide-amt">
            {item.amountCents !== null && item.currency ? (
              <MoneyText money={{ amount: item.amountCents, currency: item.currency }} />
            ) : null}
          </div>
          <Link
            href={`/approvals?id=${item.id}&kind=${item.kind}`}
            className="wx-btn small secondary"
          >
            看详情
          </Link>
          {input.canApprove(item.kind) ? (
            <button
              type="button"
              className="wx-btn small primary"
              disabled={input.deciding}
              onClick={() => input.approve(item.id, item.kind)}
            >
              批准
            </button>
          ) : null}
        </div>
      );
    }),
  ];

  // 「有异常」逐条行：三类异常各自再按动作能力过滤。超期只取 daysOverdue > 0，
  // 账期内应收留在「待收款」；组头计数以摘要的 overdueCount（全量）为准，
  // 不受 items 前 8 行截断影响。
  const showRejected = capabilities.includes("quote.write");
  const showDiscrepancy = capabilities.includes("shipment.write");
  const showOverdue =
    capabilities.includes("receivable.read") && capabilities.includes("payment.record");
  const overdueItems = (receivable?.items ?? []).filter((item) => item.daysOverdue > 0);
  const issueTotal =
    (showRejected ? rejected.length : 0) +
    (showDiscrepancy ? discrepantShipments.length : 0) +
    (showOverdue ? (receivable?.overdueCount ?? 0) : 0);
  const issueRows = [
    ...(showRejected
      ? rejected.map((item) => {
          // 单号与驳回原因都来自真实后端（ApprovalItem.code / statusNote）；
          // 历史行没有 note 时只给中性的状态说明，绝不编造一个原因。
          const statusNote =
            item.statusNote ??
            (item.kind === "quote" ? "报价已驳回，需修改后重新提交" : "寄样单已驳回，需重新提交");
          return (
            <div className="wx-list-row" key={`rejected-${item.id}`}>
              <span className="wx-tag red">驳回</span>
              <div className="wx-list-main">
                <b>{item.code ?? item.title}</b>
                <span>
                  {statusNote} · {item.title}
                </span>
              </div>
              <Link href={`/approvals?id=${item.id}&kind=${item.kind}`} className="wx-link-btn">
                查看原因
              </Link>
            </div>
          );
        })
      : []),
    ...(showDiscrepancy
      ? discrepantShipments.map((item) => {
          const over = item.shippedQuantity - item.totalQuantity;
          return (
            <div className="wx-list-row" key={`diff-${item.orderId}`}>
              <span className="wx-tag red">差异</span>
              <div className="wx-list-main">
                <b>{item.orderNo}</b>
                <span>
                  {item.customerName} · 已发 {item.shippedQuantity} / 总量 {item.totalQuantity}
                  {over > 0 ? ` · 超发 ${over}` : " · 数量待复核"}
                </span>
              </div>
              <Link href="/panorama/orders" className="wx-link-btn">
                去处理
              </Link>
            </div>
          );
        })
      : []),
    ...(showOverdue
      ? overdueItems.map((item) => (
          <div className="wx-list-row" key={`overdue-${item.id}`}>
            <span className="wx-tag red">超期</span>
            <div className="wx-list-main">
              <b>{item.customerName}</b>
              <span>
                <MoneyText money={item.amount} /> · 逾期 {item.daysOverdue} 天
              </span>
            </div>
            <Link href="/panorama/receivables" className="wx-link-btn">
              查看
            </Link>
          </div>
        ))
      : []),
  ];

  const issueShown = issueRows.slice(0, ISSUE_ROW_LIMIT);

  const groups: Record<AttentionGroupId, AttentionGroupData> = {
    "attention.decide": {
      count: canDecide ? badgeCount : 0,
      loading: loading.approvals,
      error: errorMessage(errors.approvals),
      onRetry: () => {
        retry.approvals();
        retry.panorama();
      },
      rows: decideRows,
      footer:
        pending.length > DECIDE_ROW_LIMIT ? (
          <div className="wx-card-foot">
            <span>还有 {pending.length - DECIDE_ROW_LIMIT} 件待决定</span>
            <Link href="/panorama/quotes" className="wx-link-btn ml-auto">
              去报价工作台 →
            </Link>
          </div>
        ) : undefined,
    },
    "attention.issues": {
      // 同源计数：逾期用摘要的全量 overdueCount，不受 items 前 8 行截断影响。
      count: issueTotal,
      loading: loading.panorama,
      error: errorMessage(errors.panorama),
      onRetry: () => {
        retry.panorama();
        retry.receivable();
      },
      rows: issueShown,
      footer:
        issueTotal > issueShown.length ? (
          <div className="wx-card-foot">
            <span>还有 {issueTotal - issueShown.length} 项异常</span>
            <Link href="/panorama/quotes" className="wx-link-btn ml-auto">
              查看全部 →
            </Link>
          </div>
        ) : undefined,
    },
    "attention.shipping": {
      count: input.allShipments.length,
      hint: input.shippingHint,
      loading: loading.shipping,
      error: errorMessage(errors.shipping),
      onRetry: retry.shipping,
      rows: (
        <table className="wx-table">
          <thead>
            <tr>
              <th>订单</th>
              <th>客户</th>
              <th className="t-right">已发 / 总量</th>
              <th className="t-right">发货单</th>
              <th className="t-right">差异</th>
            </tr>
          </thead>
          <tbody>
            {input.allShipments.slice(0, SHIPPING_ROW_LIMIT).map((item) => (
              <tr key={item.orderId}>
                <td className="t-num">{item.orderNo}</td>
                <td className="t-strong">{item.customerName}</td>
                <td className="t-right t-num">
                  {item.shippedQuantity} / {item.totalQuantity}
                </td>
                <td className="t-right t-num">{item.shipmentCount} 张</td>
                <td
                  className={cn("t-right", item.hasDiscrepancy ? "wx-ship-diff" : "wx-ship-none")}
                >
                  {item.hasDiscrepancy ? "待复核" : "—"}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      ),
      footer:
        input.allShipments.length > SHIPPING_ROW_LIMIT ? (
          <div className="wx-card-foot">
            <span>还有 {input.allShipments.length - SHIPPING_ROW_LIMIT} 单待发货</span>
            <Link href="/panorama/orders" className="wx-link-btn ml-auto">
              查看全部 →
            </Link>
          </div>
        ) : undefined,
    },
    "attention.receivable": {
      count: receivable?.unpaidCount ?? 0,
      loading: loading.receivable,
      error: errorMessage(errors.receivable),
      onRetry: retry.receivable,
      rows: (receivable?.items ?? []).map((item) => (
        <div className="wx-list-row" key={`receivable-${item.id}`}>
          <span className="wx-tag amber">回款</span>
          <div className="wx-list-main">
            <b>{item.customerName}</b>
            <span>
              <MoneyText money={item.amount} /> ·{" "}
              {item.daysOverdue > 0 ? `逾期 ${item.daysOverdue} 天` : "账期内"}
            </span>
          </div>
          <Link href="/panorama/receivables" className="wx-link-btn">
            去登记
          </Link>
        </div>
      )),
      footer:
        (receivable?.unpaidCount ?? 0) > (receivable?.items.length ?? 0) ? (
          <div className="wx-card-foot">
            <span>
              还有 {(receivable?.unpaidCount ?? 0) - (receivable?.items.length ?? 0)} 笔未结应收
            </span>
            <Link href="/panorama/receivables" className="wx-link-btn ml-auto">
              去应收 →
            </Link>
          </div>
        ) : undefined,
    },
  };

  return { groups, badgeCount };
}
