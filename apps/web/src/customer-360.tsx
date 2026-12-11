"use client";

import Link from "next/link";
import { useEffect, useState } from "react";
import { useAuthContext, useCustomer360, useCustomerTimeline } from "@weave-order/core";
import { ApiError } from "@weave-order/core";
import type { CustomerTimelineEvent } from "@weave-order/schema";
import { EmptyState, Spinner, cn, formatMoney } from "@weave-order/ui";
import { useApi } from "@/providers";
import { CustomerContactsSection } from "@/customer-contacts";
import { SharePanel } from "@/share-panel";
import { InboundReplyDrawer } from "@/inbound-reply-drawer";
import { CustomerMergeDialog } from "@/customer-merge";
import { optionLabel, useFieldOptions } from "@/field-options-manager";
import { TIMELINE_KIND_LABEL, actionLabel, ownerLabel } from "@/format";
import styles from "./customer-360.module.css";

const SENSITIVITY_LABEL: Record<string, string> = {
  HIGH: "高敏感",
  MEDIUM: "中等",
  LOW: "不敏感",
};

const CHANNEL_LABEL: Record<string, string> = {
  WECHAT: "微信",
  WECHAT_WORK: "企业微信",
  EMAIL: "邮件",
  PHONE: "电话",
};

const TERMS_LABEL: Record<string, string> = {
  TT_ADVANCE: "款到发货",
  TT_30D: "月结 30 天",
  TT_60D: "月结 60 天",
  LC: "信用证",
  DP: "付款交单",
};

const WEEKDAY_LABEL: Record<string, string> = {
  MONDAY: "周一",
  TUESDAY: "周二",
  WEDNESDAY: "周三",
  THURSDAY: "周四",
  FRIDAY: "周五",
  SATURDAY: "周六",
  SUNDAY: "周日",
};

/**
 * 订单详情页的归属：WAN-120（PR #63）在 `/panorama/orders/:orderId` 新建，
 * 本 PR 不重复建一套。它合入前，订单 / 回款先复用现有发货页（同一个订单 id，
 * 行项目与发货记录都在）；WAN-120 落地后只改这一行即可。回款也指向所属订单。
 */
function orderDetailHref(orderId: string): string {
  return `/shipping/${encodeURIComponent(orderId)}`;
}

/** 时间线条目点开去哪张源单据。跟进来没有独立页面，返回 null。 */
function sourceHref(event: CustomerTimelineEvent): string | null {
  if (event.kind === "quote") {
    return `/approvals?id=${encodeURIComponent(event.sourceId)}&kind=quote`;
  }
  if (event.kind === "sample_shipment") {
    return `/approvals?id=${encodeURIComponent(event.sourceId)}&kind=sample_shipment`;
  }
  if (event.kind === "order" || event.kind === "receivable") {
    return orderDetailHref(event.sourceId);
  }
  return null;
}

function shortId(value: string | null): string {
  return value ? value.slice(0, 8).toUpperCase() : "—";
}

/** 效果图里的时间戳：月-日 时:分。 */
function stampText(iso: string | null | undefined): string {
  if (!iso) return "—";
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return "—";
  const pad = (value: number) => String(value).padStart(2, "0");
  return `${pad(date.getMonth() + 1)}-${pad(date.getDate())} ${pad(date.getHours())}:${pad(
    date.getMinutes(),
  )}`;
}

/** 资源状态 → 效果图里客户名下那颗小 chip。 */
function statusChip(status: string): { label: string; className: string } {
  if (status === "AVAILABLE") return { label: "可用", className: styles.chipOk! };
  if (status === "DRAFT") return { label: "草稿", className: styles.chipWarn! };
  return { label: "已归档", className: styles.chipWarn! };
}

function eventTitle(event: CustomerTimelineEvent): string {
  if (event.kind === "order") return `订单 · ${event.code ?? shortId(event.refId)}`;
  if (event.kind === "followup") return actionLabel(event.code ?? "");
  if (event.kind === "inbound_reply") {
    const source = event.code === "screenshot" ? "截图 OCR" : "文本粘贴";
    return `客户回复 · ${source}`;
  }
  return `${TIMELINE_KIND_LABEL[event.kind] ?? event.kind} · ${shortId(event.refId)}`;
}

/**
 * 客户 360：概览 / 时间线 / 未决事项 / 快捷动作。
 *
 * 所有数字来自后端聚合（与列表同一口径）；点数字 = 把时间线收敛到该类型，
 * 每条时间线再点开就是源单据。前端不计算金额、不推导状态。
 */
export function Customer360Panel({
  customerId,
  onClose,
  withContext = false,
}: {
  customerId: string;
  onClose?: () => void;
  embedded?: boolean;
  /** 独立页：客户上下文（选样偏好 / 议价 / 付款 / 跟进）单独成卡。 */
  withContext?: boolean;
}) {
  const api = useApi();
  const me = useAuthContext(api);
  const myMembershipId = me.data && !("tenants" in me.data) ? me.data.membership.id : null;
  const capabilities = me.data && !("tenants" in me.data) ? me.data.capabilities : [];
  const canMerge = capabilities.includes("resource.merge");
  const detail = useCustomer360(api, customerId);
  // 等级展示名与客户列表共用一份选项表（标签可被治理改写）。
  // 必须在提前 return 之前调用，否则首屏与出错态的 hook 数量对不上。
  const tierOptions = useFieldOptions("customer.tier");
  const [shareTarget, setShareTarget] = useState<{ id: string; title: string } | null>(null);
  const [inboundOpen, setInboundOpen] = useState(false);
  const [mergeOpen, setMergeOpen] = useState(false);

  // 效果图 s-007 的「动态」是一列不带筛选的时间线，这里取全部类型。
  const timeline = useCustomerTimeline(api, customerId, []);

  // 抽屉可以用 Esc 关掉，键盘用户不用去够右上角。
  useEffect(() => {
    if (!onClose) return;
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") onClose();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose]);

  if (detail.isLoading) {
    return (
      <div className={styles.stateBox}>
        <Spinner label="正在读取客户 360…" />
      </div>
    );
  }

  if (detail.isError || !detail.data) {
    const notFound = detail.error instanceof ApiError && detail.error.status === 404;
    return (
      <div className={styles.stateBox}>
        {onClose && (
          <div className="flex justify-end">
            <button type="button" className="wx-btn ghost" onClick={onClose}>
              关闭
            </button>
          </div>
        )}
        <EmptyState
          title={notFound ? "客户不存在或不在你的数据范围内" : "客户 360 暂时不可用"}
          description={
            notFound
              ? "可能已交接给其他同事，或链接已失效。"
              : detail.error instanceof Error
                ? detail.error.message
                : "请稍后重试"
          }
          actions={
            <Link href="/panorama/customers" className="text-sm text-indigo-600 underline underline-offset-2">
              回客户列表
            </Link>
          }
        />
      </div>
    );
  }

  const data = detail.data;
  const summary = data.summary;
  const customer = data.customer;
  const primaryContact =
    data.contacts.find((contact) => contact.isPrimary) ?? data.contacts[0] ?? null;

  // 分享按钮读汇总里的「最近一张已发报价」：既不受时间线筛选影响，
  // 也不会因为历史超过首屏 20 条而误判为「没有可分享的报价」。
  const shareableQuoteId = summary.latestShareableQuoteId;

  const quickIntent = encodeURIComponent(`给${customer.name}报价：`);

  return (
    <>
      <section className={cn("wx-card", styles.pano)} aria-label="客户全景">
        <div className="wx-card-head">
        <h2>客户全景</h2>
        <div className="right">
          最近联系 {summary.lastContactAt ? stampText(summary.lastContactAt) : "—"}
        </div>
      </div>

      <div className={styles.panoBody}>
        <div>
          <div className={styles.panoName}>{customer.name}</div>
          <div className={styles.panoMetaRow}>
            <span className={styles.panoCode}>{customer.code}</span>
            <span className="wx-tag blue">{optionLabel(tierOptions.options, customer.tier)}</span>
            <span className={statusChip(customer.status).className}>
              {statusChip(customer.status).label}
            </span>
          </div>
          <div className={styles.panoOwner}>
            负责人 {ownerLabel(data.ownerName, data.ownerId, myMembershipId)} · 主联系人{" "}
            {primaryContact?.name ?? "未设置"} ·{" "}
            {summary.lastContactAt
              ? `最近往来 ${stampText(summary.lastContactAt)}`
              : "还没有往来记录"}
          </div>
        </div>

        <div className={styles.panoStats}>
          <div className={styles.miniStat}>
            <div className={styles.miniStatK}>未决报价</div>
            <div className={styles.miniStatV}>
              {summary.pendingQuoteCount}
              <span className={styles.miniStatU}>张</span>
            </div>
            <div className={styles.miniStatSub}>草稿待批</div>
          </div>
          <div className={styles.miniStat}>
            <div className={styles.miniStatK}>在途寄样</div>
            <div className={styles.miniStatV}>
              {summary.inTransitSampleCount}
              <span className={styles.miniStatU}>单</span>
            </div>
            <div className={styles.miniStatSub}>未签收</div>
          </div>
          <div className={styles.miniStat}>
            <div className={styles.miniStatK}>在执行订单</div>
            <div className={styles.miniStatV}>
              {summary.activeOrderCount}
              <span className={styles.miniStatU}>单</span>
            </div>
            <div className={styles.miniStatSub}>未发货完成</div>
          </div>
          <div className={styles.miniStat}>
            <div className={styles.miniStatK}>应收余额</div>
            <div className={cn(styles.miniStatV, styles.miniStatVSm)}>
              {summary.receivableBalance.length === 0
                ? "—"
                : summary.receivableBalance.map((money) => formatMoney(money)).join(" / ")}
            </div>
            <div
              className={cn(
                styles.miniStatSub,
                summary.overdueReceivableCount > 0 && styles.miniStatSubDanger,
              )}
            >
              {summary.overdueReceivableCount > 0
                ? `其中逾期 ${summary.overdueReceivableCount} 笔`
                : "无逾期"}
            </div>
          </div>
        </div>

        <CustomerContactsSection
          customerId={customer.id}
          contacts={data.contacts}
          onChanged={() => detail.refetch()}
        />

        <div className={styles.panoSec}>
          <div className={styles.secHead}>
            <span className={styles.panoTitle}>动态</span>
          </div>
          <div className={styles.timeline}>
            {timeline.isLoading ? (
              <div className={styles.emptyNote}>正在读取动态…</div>
            ) : timeline.isError ? (
              <div className={styles.emptyNote}>
                {timeline.error instanceof Error ? timeline.error.message : "动态读取失败"}
              </div>
            ) : timeline.events.length === 0 ? (
              <div className={styles.emptyNote}>这个客户还没有动态记录。</div>
            ) : (
              timeline.events.slice(0, 8).map((event) => {
                const href = sourceHref(event);
                const body = (
                  <>
                    <time>{stampText(event.occurredAt)}</time>
                    <span className={styles.timeText}>
                      <span className={styles.timeWho}>
                        {event.kind === "inbound_reply" ? "客户" : ownerLabel(data.ownerName, data.ownerId, myMembershipId)}
                      </span>{" "}
                      {eventTitle(event)}
                      {event.amount ? ` · ${formatMoney(event.amount)}` : ""}
                    </span>
                    <span className={styles.timeTail}>
                      {TIMELINE_KIND_LABEL[event.kind] ?? event.kind}
                    </span>
                  </>
                );
                return href ? (
                  <Link key={event.id} href={href} className={styles.timeRow}>
                    {body}
                  </Link>
                ) : (
                  <div key={event.id} className={styles.timeRow}>
                    {body}
                  </div>
                );
              })
            )}
          </div>
          {timeline.hasMore ? (
            <button
              type="button"
              className="wx-btn ghost small"
              style={{ alignSelf: "flex-start" }}
              disabled={timeline.isFetchingNextPage}
              onClick={() => void timeline.fetchNextPage()}
            >
              {timeline.isFetchingNextPage ? "正在加载…" : "加载更多动态"}
            </button>
          ) : null}
        </div>

        {/* 五个主操作常驻卡片底部：面板 scrollHeight 778 / clientHeight 538 时原先全在折叠线下（WAN-402）。 */}
        <div className={styles.panoActionBar}>
        <div className={styles.panoActs}>
          <Link href={`/inbound?text=${quickIntent}&customerId=${encodeURIComponent(customer.id)}`}>
            <button type="button" className="wx-btn primary">
              新建报价
            </button>
          </Link>
          <Link
            href={`/inbound?text=${encodeURIComponent(`给${customer.name}寄样：`)}&customerId=${encodeURIComponent(customer.id)}`}
          >
            <button type="button" className="wx-btn secondary">
              建寄样单
            </button>
          </Link>
          <button
            type="button"
            className="wx-btn secondary"
            onClick={() => setInboundOpen(true)}
          >
            录入客户回复
          </button>
          <button
            type="button"
            className="wx-btn secondary"
            disabled={!shareableQuoteId}
            title={shareableQuoteId ? undefined : "还没有已发出的报价可分享"}
            onClick={() =>
              shareableQuoteId &&
              setShareTarget({ id: shareableQuoteId, title: `报价 · ${customer.name}` })
            }
          >
            分享报价链接
          </button>
          {canMerge ? (
            <button
              type="button"
              className="wx-btn secondary"
              onClick={() => setMergeOpen(true)}
              title="把当前客户的单据与联系人并入另一个客户，防止重复客户堆积"
            >
              合并客户
            </button>
          ) : null}
        </div>

        <p className={styles.panoNote}>
          <svg
            width="13"
            height="13"
            viewBox="0 0 16 16"
            fill="none"
            stroke="currentColor"
            strokeWidth="1.5"
            aria-hidden
          >
            <circle cx="8" cy="8" r="6.2" />
            <path d="M8 7.4v3.4" />
            <circle cx="8" cy="5" r=".7" fill="currentColor" stroke="none" />
          </svg>
          <span>
            {canMerge
              ? "合并仅 OWNER，预览后执行，10 分钟内可撤销；客户名称、等级、负责人可用后不可改。"
              : "客户名称、等级、负责人可用后不可改；合并需要 OWNER 权限。"}
          </span>
        </p>
        <p className={styles.panoFoot}>无删除、无手动归档；归档仅在合并时发生</p>
        </div>
        </div>
      </section>

      {withContext ? (
        <section className="wx-card" aria-label="客户上下文">
          <div className="wx-card-head">
            <h2>客户上下文</h2>
            <span className="right">智能体与人工一起补充</span>
          </div>
          <div className="wx-card-body">
            <div className={styles.contextGrid}>
              <div>
                <div className={styles.contextK}>选样偏好</div>
                {data.context.preferenceNotes.length === 0 ? (
                  <div className={styles.emptyNote}>还没有记录。</div>
                ) : (
                  <ul className={styles.contextList}>
                    {data.context.preferenceNotes.map((note) => (
                      <li key={note}>· {note}</li>
                    ))}
                  </ul>
                )}
              </div>
              <div className={styles.contextRows}>
                <ContextRow
                  label="价格敏感度"
                  value={
                    SENSITIVITY_LABEL[data.context.pricingBehavior.sensitivity] ??
                    data.context.pricingBehavior.sensitivity
                  }
                />
                <ContextRow
                  label="接受还价"
                  value={
                    data.context.pricingBehavior.counterofferAcceptanceRate === null
                      ? "未记录"
                      : `${Math.round(
                          data.context.pricingBehavior.counterofferAcceptanceRate * 100,
                        )}%`
                  }
                />
                <ContextRow
                  label="付款方式"
                  value={
                    data.context.paymentPattern.preferredTerms
                      ? (TERMS_LABEL[data.context.paymentPattern.preferredTerms] ??
                        data.context.paymentPattern.preferredTerms)
                      : "未记录"
                  }
                />
                <ContextRow
                  label="准时付款"
                  value={
                    data.context.paymentPattern.onTimeRate === null
                      ? "未记录"
                      : `${Math.round(data.context.paymentPattern.onTimeRate * 100)}%`
                  }
                />
                <ContextRow
                  label="跟进偏好"
                  value={
                    [
                      data.context.followupPreference.preferredChannel
                        ? (CHANNEL_LABEL[data.context.followupPreference.preferredChannel] ??
                          data.context.followupPreference.preferredChannel)
                        : null,
                      data.context.followupPreference.preferredTimeWindow,
                      data.context.followupPreference.avoidDays.length > 0
                        ? `避开${data.context.followupPreference.avoidDays
                            .map((day) => WEEKDAY_LABEL[day] ?? day)
                            .join("、")}`
                        : null,
                    ]
                      .filter(Boolean)
                      .join(" · ") || "未记录"
                  }
                />
              </div>
            </div>
            <p className={styles.panoFoot}>
              这份客户资料已有 {data.context.decisionDeltas.length} 条调整；更新于{" "}
              {stampText(data.context.updatedAt)}。
            </p>
          </div>
        </section>
      ) : null}

      {shareTarget && (
        <SharePanel
          quoteId={shareTarget.id}
          title={shareTarget.title}
          contacts={data.contacts}
          onClose={() => setShareTarget(null)}
        />
      )}

      <InboundReplyDrawer
        open={inboundOpen}
        customerId={customer.id}
        customerName={customer.name}
        onClose={() => setInboundOpen(false)}
        onDone={() => void timeline.refetch()}
      />

      {mergeOpen && (
        <CustomerMergeDialog
          sourceCustomer={customer}
          onClose={() => {
            setMergeOpen(false);
            // 合并（或撤销）改了当前客户的归属/状态，360 数据要跟着换。
            void detail.refetch();
            void timeline.refetch();
          }}
        />
      )}
    </>
  );
}

/** 客户上下文里的一行「标签 → 值」。 */
function ContextRow({ label, value }: { label: string; value: string }) {
  return (
    <div className={styles.contextRow}>
      <span className={styles.contextK}>{label}</span>
      <span className={styles.contextV}>{value}</span>
    </div>
  );
}
