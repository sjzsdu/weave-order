import type { Metadata } from "next";
import Link from "next/link";
import type { ApprovalRequest, PlatformAuditEntry } from "@weave-order/schema";
import { APPROVAL_ACTION_LABEL, APPROVAL_STATUS_LABEL, ROLE_SHORT_LABEL } from "@/src/format";
import { Time } from "@/src/time";
import { platformFetch } from "@/src/server-api";
import { ApprovalRowActions } from "@/src/approval-row-actions";
import { GovernanceRail } from "@/src/governance-rail";

export const dynamic = "force-dynamic";
export const metadata: Metadata = { title: "待复核" };

const STATUS_TABS = ["PENDING", "EXECUTED", "REJECTED", ""];

/** 危险操作分级：与平台复核口径一致，注销与改价属高风险。 */
function riskLevel(action: string): { label: string; className: string } {
  if (["TENANT_PURGE", "PRICE_CHANGE", "TAX_CHANGE"].includes(action)) {
    return { label: "高", className: "badge danger" };
  }
  if (["INVOICE_VOID", "BREAK_GLASS", "TENANT_FORCE_PLAN"].includes(action)) {
    return { label: "中", className: "badge draft" };
  }
  return { label: "低", className: "badge neutral" };
}

/** 摘要里带「租户名」，取出来做表格的租户列。 */
function subjectOf(summary: string): string {
  const matched = /「(.+?)」/.exec(summary);
  return matched?.[1] ?? summary;
}

/** 相对时间：效果图写「46 分钟前」。 */
function relativeMinutes(createdAt: string, now = Date.now()): string {
  const minutes = Math.max(0, Math.round((now - Date.parse(createdAt)) / 60_000));
  if (minutes < 60) return `${minutes} 分钟前`;
  const hours = Math.round(minutes / 60);
  if (hours < 24) return `${hours} 小时前`;
  return `${Math.round(hours / 24)} 天前`;
}

export default async function ApprovalsPage({
  searchParams,
}: {
  searchParams: Promise<{ status?: string }>;
}) {
  const params = await searchParams;
  const status = params.status ?? "PENDING";
  const [{ approvals }, actor, { entries }] = await Promise.all([
    platformFetch<{ approvals: ApprovalRequest[] }>(
      `/approvals${status ? `?status=${status}` : ""}`,
    ),
    platformFetch<{ role: string; subject: string; permissions: string[] }>("/auth/me"),
    platformFetch<{ entries: PlatformAuditEntry[] }>("/audit").catch(() => ({
      entries: [] as PlatformAuditEntry[],
    })),
  ]);

  const pending = approvals.filter((approval) => approval.status === "PENDING");
  const highRisk = pending.filter((approval) => riskLevel(approval.action).label === "高");
  const oldest = pending.reduce(
    (min, approval) => Math.min(min, Date.parse(approval.createdAt)),
    Number.POSITIVE_INFINITY,
  );

  return (
    <>
      <div className="pagehead">
        <div className="ph-left">
          <div className="eyebrow">平台控制面 · 治理</div>
          <div className="title-row">
            <h1>复核队列</h1>
            <span className="badge draft">{pending.length} 条待复核</span>
          </div>
          <div className="ph-meta">
            <span>危险操作双人复核</span>
            <span className="sep">·</span>
            <span>发起人不能批准自己的申请</span>
            <span className="sep">·</span>
            <span>复核 30 分钟内有效</span>
            <span className="sep">·</span>
            <span>审计只追加</span>
          </div>
        </div>
        <div className="ph-actions">
          <div className="segmented" role="group" aria-label="复核状态">
            {STATUS_TABS.map((value) => (
              <Link
                key={value || "all"}
                className={status === value ? "active" : undefined}
                href={`/approvals${value ? `?status=${value}` : ""}`}
              >
                {value ? APPROVAL_STATUS_LABEL[value] : "全部"}
              </Link>
            ))}
          </div>
          <Link className="btn secondary" href="/approvals?status=PENDING">
            刷新队列
          </Link>
        </div>
      </div>

      <div className="content">
        <div className="col">
          <section className="card">
            <div className="card-head">
              <h2>复核队列</h2>
              <span className="sub">{pending.length} 条待复核</span>
              <span className="right">发起人不可自批 · 30 分钟有效</span>
            </div>
            <table className="table">
              <thead>
                <tr>
                  <th>操作</th>
                  <th>租户</th>
                  <th>发起人</th>
                  <th>复核人</th>
                  <th>风险</th>
                  <th>提交时间</th>
                  <th>状态</th>
                  <th className="t-actions">处理</th>
                </tr>
              </thead>
              <tbody>
                {approvals.map((approval) => {
                  const votedRoles = new Set(approval.votes.map((vote) => vote.role));
                  const isRequester = approval.requestedBy === actor.subject;
                  const canDecide =
                    approval.status === "PENDING" &&
                    !isRequester &&
                    actor.permissions.includes("approval:decide");
                  const risk = riskLevel(approval.action);
                  const label = APPROVAL_ACTION_LABEL[approval.action] ?? approval.action;
                  return (
                    <tr key={approval.id}>
                      <td>
                        <b>{label}</b>
                        <span className="sub2">{approval.id.slice(0, 8)}</span>
                      </td>
                      <td>
                        {subjectOf(approval.summary)}
                        <div className="tiny muted mono">
                          {approval.targetId ? approval.targetId.slice(0, 8) : "—"}
                        </div>
                      </td>
                      <td className="mono">
                        {approval.requestedBy}
                        <div className="tiny muted">{approval.requestedByName}</div>
                      </td>
                      <td className="mono">
                        {approval.requiredRoles.map((role) => (
                          <div key={role}>
                            {votedRoles.has(role) ? "✓" : "○"} {ROLE_SHORT_LABEL[role] ?? role}
                          </div>
                        ))}
                      </td>
                      <td>
                        <span className={risk.className}>{risk.label}</span>
                      </td>
                      <td className="t-num">{relativeMinutes(approval.createdAt)}</td>
                      <td>
                        <span
                          className={
                            approval.status === "PENDING"
                              ? "badge draft"
                              : approval.status === "EXECUTED" || approval.status === "APPROVED"
                                ? "badge ok"
                                : approval.status === "REJECTED"
                                  ? "badge danger"
                                  : "badge neutral"
                          }
                        >
                          {APPROVAL_STATUS_LABEL[approval.status] ?? approval.status}
                        </span>
                      </td>
                      <td className="t-actions">
                        {canDecide ? (
                          <ApprovalRowActions
                            id={approval.id}
                            subject={approval.requestedBy}
                            actionLabel={label}
                          />
                        ) : (
                          <span className="tiny muted">
                            {isRequester ? "发起人不可自批" : "—"}
                          </span>
                        )}
                      </td>
                    </tr>
                  );
                })}
                {approvals.length === 0 ? (
                  <tr>
                    <td colSpan={8}>
                      <div className="empty">
                        <b>没有待复核申请</b>
                        <p>危险操作提交后进入这里；复核 30 分钟内有效，过期自动作废。</p>
                      </div>
                    </td>
                  </tr>
                ) : null}
              </tbody>
            </table>
            <div className="card-foot">
              高风险的注销与价格表变更必须第二位平台 Owner 批准；过期申请自动作废。
            </div>
          </section>

          <details className="card">
            <summary>复核意见与结果（{approvals.length}）</summary>
            <div className="table-wrap">
              <table className="table">
                <thead>
                  <tr>
                    <th>操作</th>
                    <th>原因</th>
                    <th>过期</th>
                    <th>结果</th>
                  </tr>
                </thead>
                <tbody>
                  {approvals.map((approval) => (
                    <tr key={approval.id}>
                      <td>{APPROVAL_ACTION_LABEL[approval.action] ?? approval.action}</td>
                      <td className="tiny">{approval.reason}</td>
                      <td className="tiny">
                        <Time value={approval.expiresAt} />
                      </td>
                      <td className="tiny mono">
                        {approval.result ? JSON.stringify(approval.result).slice(0, 120) : "—"}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </details>
        </div>

        <div className="col">
          <GovernanceRail
            summaryTitle="复核摘要"
            summary={[
              { k: "待复核", v: String(pending.length), unit: " 条" },
              {
                k: "最早提交",
                v: Number.isFinite(oldest) ? relativeMinutes(new Date(oldest).toISOString()) : "—",
              },
              { k: "高风险", v: String(highRisk.length), unit: " 条" },
              { k: "自批", v: "禁止" },
            ]}
            audit={entries.slice(0, 4)}
          />
        </div>
      </div>
    </>
  );
}
