import Link from "next/link";
import { notFound } from "next/navigation";
import type {
  BreakGlassRequest,
  Invoice,
  Plan,
  PlatformAuditEntry,
  TenantDetail,
} from "@weave-order/schema";
import {
  INVOICE_STATUS_LABEL,
  REGION_LABEL,
  money,
  moneyShort,
  overdueDays,
} from "@/src/format";
import { Time } from "@/src/time";
import { PlatformApiError, platformFetch } from "@/src/server-api";
import { ActionButton, OnboardingLinkPanel, SubscriptionForm, TenantStatusActions } from "@/src/actions";

export const dynamic = "force-dynamic";

/** 详情页标题带租户名，多标签同时开着几个租户时也能区分。 */
export async function generateMetadata({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  try {
    const { tenant } = await platformFetch<TenantDetail>(`/tenants/${id}`);
    return { title: `${tenant.name} · 租户` };
  } catch {
    // 标题取不到不该让整页变成错误页：回落到通用标题，页面自己会处理 404/5xx。
    return { title: "租户详情" };
  }
}

export default async function TenantDetailPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  let detail: TenantDetail;
  try {
    detail = await platformFetch<TenantDetail>(`/tenants/${id}`);
  } catch (error) {
    if (error instanceof PlatformApiError && error.status === 404) notFound();
    throw error;
  }
  const [{ plans }, { invoices }, { entries }, { requests }] = await Promise.all([
    platformFetch<{ plans: Plan[] }>("/pricing/plans"),
    platformFetch<{ invoices: Invoice[] }>(`/invoices?tenantId=${id}`),
    platformFetch<{ entries: PlatformAuditEntry[] }>("/audit").catch(() => ({
      entries: [] as PlatformAuditEntry[],
    })),
    platformFetch<{ requests: BreakGlassRequest[] }>("/break-glass").catch(() => ({
      requests: [] as BreakGlassRequest[],
    })),
  ]);

  const tenant = detail.tenant;
  const usage = detail.usage;
  const maxActions = Math.max(1, ...usage.map((item) => item.agentActions));
  const last14 = usage.slice(-14);
  const plan = detail.plan ?? plans.find((item) => item.code === tenant.planCode) ?? null;
  const seatCap = plan?.seatMax ?? plan?.seatMin ?? null;
  const quotaRatio = tenant.agentActionsQuota > 0 ? tenant.agentActionsUsed / tenant.agentActionsQuota : 0;
  const storageGb = usage.reduce((sum, item) => sum + item.storageGb, 0);
  const storageCap = plan?.storageGb ?? 0;

  const overdueInvoices = invoices.filter((invoice) => invoice.status === "OVERDUE");
  const overdueCents = overdueInvoices.reduce((sum, invoice) => sum + invoice.totalCents, 0);
  const overdueDaysCount = overdueInvoices.reduce(
    (max, invoice) => Math.max(max, overdueDays(invoice.dueAt)),
    0,
  );

  const tenantAudit = entries
    .filter((entry) => entry.targetId === tenant.id)
    .slice(0, 4);
  const activeGlass = requests.find(
    (request) => request.tenantId === tenant.id && request.status === "ACTIVE",
  );

  const statusBadge =
    tenant.status === "ACTIVE"
      ? { className: "badge ok", text: "ACTIVE" }
      : tenant.status === "OVERDUE"
        ? { className: "badge danger", text: `OVERDUE · 欠费 ${overdueDaysCount} 天` }
        : tenant.status === "TRIAL"
          ? { className: "badge info", text: "TRIAL · 试用中" }
          : tenant.status === "SUSPENDED"
            ? { className: "badge warn", text: "SUSPENDED · 已暂停" }
            : { className: "badge neutral", text: tenant.status };

  return (
    <>
      <div className="pagehead">
      <div className="ph-left">
        <div className="eyebrow">平台控制面 · 租户详情</div>
        <div className="title-row">
          <h1>{tenant.name}</h1>
          <span className={statusBadge.className}>{statusBadge.text}</span>
          {activeGlass ? (
            <span className="badge info">BREAK-GLASS · 只读授权中</span>
          ) : null}
          <span className="badge neutral">{tenant.slug}</span>
        </div>
        <div className="ph-meta">
          <span>{plan?.name ?? tenant.planCode ?? "无套餐"}</span>
          <span className="sep">·</span>
          <span>
            席位{" "}
            <span className="mono">
              {tenant.seats}
              {seatCap ? ` / ${seatCap}` : ""}
            </span>
          </span>
          <span className="sep">·</span>
          <span>
            到期{" "}
            <span className="mono">
              <Time value={tenant.nextDueAt} mode="iso" />
            </span>
          </span>
          <span className="sep">·</span>
          <span>Owner {detail.contactName ?? "—"}</span>
          <span className="sep">·</span>
          <span>{tenant.billingCycle === "ANNUAL" ? "年付" : "月付"}</span>
        </div>
      </div>
      <div className="ph-actions">
        <Link className="btn secondary" href={`/billing?tenantId=${id}`}>
          全部账单
        </Link>
        {overdueInvoices.length > 0 ? (
          <Link className="btn danger-ghost" href={`/billing?tenantId=${id}&status=OVERDUE`}>
            发送催缴
          </Link>
        ) : null}
        <a className="btn primary" href="#danger">
          发起复核
        </a>
      </div>
    </div>

    <div className="content">
      {/* 左列 */}
      <div className="col">
        {/* 租户概览 */}
        <section className="card">
          <div className="card-head">
            <h2>租户概览</h2>
            <span className="sub">{tenant.slug}</span>
            <span className="right">
              {tenant.status === "OVERDUE" ? (
                <span style={{ color: "var(--danger)" }}>
                  欠费 {overdueDaysCount} 天 · 服务已限流
                </span>
              ) : activeGlass ? (
                <span style={{ color: "var(--accent)" }}>只读授权中 · 到期自动失效</span>
              ) : (
                <span>
                  {tenant.status === "ACTIVE" ? "订阅正常 · 下次扣费 " : "当前状态 · "}
                  <b className="mono" style={{ fontWeight: 400 }}>
                    <Time value={tenant.nextDueAt} mode="iso" />
                  </b>
                </span>
              )}
            </span>
          </div>
          <div className="card-body tight2">
            <div className="kv two">
              <div className="k">租户 ID</div>
              <div className="v mono">{tenant.slug}</div>
              <div className="k">状态</div>
              <div className="v" style={{ color: tenant.status === "OVERDUE" ? "var(--danger)" : undefined }}>
                {tenant.status}
              </div>
              <div className="k">套餐</div>
              <div className="v">
                {plan?.name ?? tenant.planCode ?? "无套餐"} ·{" "}
                {tenant.billingCycle === "ANNUAL" ? "年付" : "月付"}
              </div>
              <div className="k">席位</div>
              <div className="v">
                {tenant.seats}
                {seatCap ? ` / ${seatCap}` : ""}
              </div>
              <div className="k">到期</div>
              <div className="v mono">
                <Time value={tenant.nextDueAt} mode="iso" />
              </div>
              <div className="k">Owner</div>
              <div className="v">
                {detail.contactName ?? "—"}
                {detail.contactEmail ? ` · ${detail.contactEmail}` : ""}
              </div>
              <div className="k">隔离模式</div>
              <div className="v">
                {tenant.isolationMode === "SHARED_RLS"
                  ? "共享库 + RLS"
                  : tenant.isolationMode === "SCHEMA"
                    ? "schema-per-tenant"
                    : "独立数据库"}{" "}
                · {REGION_LABEL[tenant.region] ?? tenant.region} ·{" "}
                <Time value={tenant.createdAt} mode="iso" /> 开通
              </div>
            </div>

            {tenant.status === "OVERDUE" ? (
              <div className="notice red" style={{ marginTop: 8 }}>
                <span>
                  欠费 {overdueDaysCount} 天：日 agent 动作限流，导出与打印保持只读；账单{" "}
                  <span className="mono">{overdueInvoices[0]?.number ?? "—"}</span> 逾期。
                </span>
              </div>
            ) : null}
            {activeGlass ? (
              <div className="notice blue" style={{ marginTop: 8 }}>
                <span>授权范围只读审计日志，不含客户、报价、订单等业务数据；到期自动失效。</span>
              </div>
            ) : null}

            {/* 账号配置与开通链接：折叠起来，不打断概览阅读 */}
            <details className="card-toggle" style={{ marginTop: 10 }}>
              <summary>账号配置与开通链接</summary>
              <dl className="kv">
                <dt>区域</dt>
                <dd>{REGION_LABEL[tenant.region] ?? tenant.region}</dd>
                <dt>LLM 覆盖</dt>
                <dd>
                  {detail.llmOverride
                    ? `${detail.llmOverride.provider} · ${detail.llmOverride.defaultModel}`
                    : "继承全局"}
                </dd>
                <dt>功能开关</dt>
                <dd>{detail.featureFlags.length ? detail.featureFlags.join("、") : "无灰度"}</dd>
                <dt>联系人</dt>
                <dd>
                  {detail.contactName ?? "—"}
                  {detail.contactEmail ? ` · ${detail.contactEmail}` : ""}
                </dd>
                <dt>开票资料</dt>
                <dd>
                  {detail.taxProfile
                    ? `${detail.taxProfile.title} · ${(detail.taxProfile.taxRateBp / 100).toFixed(0)}%`
                    : "未配置（按平台默认）"}
                </dd>
                <dt>备注</dt>
                <dd>{detail.notes ?? "—"}</dd>
              </dl>
              <OnboardingLinkPanel tenantId={id} ownerEmail={detail.contactEmail ?? null} />
            </details>

            {/* 套餐与席位变更 */}
            <details className="card-toggle" style={{ marginTop: 10 }}>
              <summary>调整套餐与席位</summary>
              {detail.subscription ? (
                <SubscriptionForm
                  tenantId={id}
                  plans={plans}
                  current={{
                    planCode: detail.subscription.planCode,
                    seats: detail.subscription.seats,
                    billingCycle: detail.subscription.billingCycle,
                  }}
                />
              ) : (
                <div className="alert alert-warn">该租户没有订阅，请先补订阅。</div>
              )}
            </details>
          </div>
        </section>

        {/* 订阅与账单 */}
        <section className="card">
          <div className="card-head">
            <h2>订阅与账单</h2>
            <span className="sub">近 {Math.min(5, invoices.length)} 期</span>
            <span className="right">
              {overdueInvoices.length > 0 ? (
                <span style={{ color: "var(--danger)" }}>
                  逾期 {overdueInvoices.length} 张 · {money(overdueCents)}
                </span>
              ) : (
                "价税分离 · 金额由服务端重算"
              )}
            </span>
          </div>
          <table className="table">
            <thead>
              <tr>
                <th>账期</th>
                <th className="t-right">金额</th>
                <th>状态</th>
                <th>发票</th>
                <th className="t-actions">操作</th>
              </tr>
            </thead>
            <tbody>
              {invoices.slice(0, 5).map((invoice) => (
                <tr key={invoice.id}>
                  <td className="t-num">{invoice.periodStart.slice(0, 7)}</td>
                  <td className="t-right t-num">{money(invoice.totalCents)}</td>
                  <td>
                    <span
                      className={
                        invoice.status === "PAID"
                          ? "badge ok"
                          : invoice.status === "OVERDUE"
                            ? "badge danger"
                            : invoice.status === "DRAFT"
                              ? "badge draft"
                              : "badge info"
                      }
                    >
                      {invoice.status === "OVERDUE"
                        ? `逾期 ${overdueDays(invoice.dueAt)} 天`
                        : INVOICE_STATUS_LABEL[invoice.status]}
                    </span>
                  </td>
                  <td className="t-num">{invoice.number}</td>
                  <td className="t-actions">
                    {invoice.status === "ISSUED" || invoice.status === "OVERDUE" ? (
                      <ActionButton
                        label="登记回款"
                        path={`/invoices/${invoice.id}/paid`}
                        body={{}}
                        tiny
                      />
                    ) : (
                      <Link className="btn tiny ghost" href={`/billing?tenantId=${id}`}>
                        查看
                      </Link>
                    )}
                  </td>
                </tr>
              ))}
              {invoices.length === 0 ? (
                <tr>
                  <td colSpan={5}>
                    <div className="empty">
                      <b>还没有账单</b>
                      <p>订阅生效后按账期生成账单，金额由服务端重算。</p>
                    </div>
                  </td>
                </tr>
              ) : null}
            </tbody>
          </table>
          {detail.overrides.length > 0 ? (
            <details className="card-toggle" style={{ padding: "8px 16px 12px" }}>
              <summary>合同价覆盖（{detail.overrides.length}）</summary>
              <table className="table">
                <thead>
                  <tr>
                    <th>套餐</th>
                    <th className="t-right">月价</th>
                    <th>生效</th>
                    <th>状态</th>
                    <th>原因</th>
                  </tr>
                </thead>
                <tbody>
                  {detail.overrides.map((override) => (
                    <tr key={override.id}>
                      <td>{override.planCode}</td>
                      <td className="t-right t-num">{money(override.monthlyPriceCents)}</td>
                      <td className="t-num">
                        <Time value={override.effectiveFrom} mode="iso" />
                      </td>
                      <td>{override.status}</td>
                      <td>{override.reason}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </details>
          ) : null}
        </section>

        {/* 危险操作 */}
        <section className="card" id="danger">
          <div className="card-head">
            <h2>危险操作</h2>
            <span className="sub">双人复核</span>
            <span className="right">发起人不可自批</span>
          </div>
          <TenantStatusActions tenantId={id} status={tenant.status} />
        </section>

        {/* 平台审计 */}
        <section className="card">
          <div className="card-head">
            <h2>平台审计</h2>
            <span className="sub">{tenantAudit.length} 条</span>
            <span className="right">只追加 · 与租户审计分开</span>
          </div>
          <div className="card-body flush">
            <div className="timeline">
              {tenantAudit.map((entry) => (
                <div className="time-row" key={entry.id}>
                  <time>{entry.createdAt.slice(11, 16)}</time>
                  <span>
                    <span className="who">{entry.actorName}</span> {entry.action}
                    {entry.reason ? ` · ${entry.reason}` : ""}
                  </span>
                  <span className="tail">{entry.targetType}</span>
                </div>
              ))}
              {tenantAudit.length === 0 ? (
                <div className="empty">
                  <b>还没有该租户的平台操作记录</b>
                  <p>平台审计只追加，与租户审计完全分开。</p>
                </div>
              ) : null}
            </div>
          </div>
        </section>
      </div>

      {/* 右列 */}
      <div className="col">
        {/* 用量摘要 */}
        <section className="card">
          <div className="card-head">
            <h2>用量摘要</h2>
            <span className="sub">本月</span>
            <span className="right">日聚合 · 只读</span>
          </div>
          <div className="card-body tight2">
            <div className="q-row">
              <div className="q-top">
                <span>席位</span>
                <span className="v">
                  {tenant.seats}
                  {seatCap ? ` / ${seatCap}` : ""} <em>席</em>
                </span>
              </div>
              <div className="progress">
                <i
                  className={seatCap && tenant.seats > seatCap ? "danger" : ""}
                  style={{ width: `${seatCap ? Math.min(100, Math.round((tenant.seats / seatCap) * 100)) : 0}%` }}
                />
              </div>
            </div>
            <div className="q-row">
              <div className="q-top">
                <span>存储</span>
                <span className="v">
                  {storageGb.toFixed(1)} GB {storageCap ? <em>/ {storageCap} GB</em> : null}
                </span>
              </div>
              <div className="progress">
                <i
                  className={storageCap && storageGb > storageCap ? "amber" : ""}
                  style={{ width: `${storageCap ? Math.min(100, Math.round((storageGb / storageCap) * 100)) : 0}%` }}
                />
              </div>
            </div>
            <div className="q-row">
              <div className="q-top">
                <span>打印</span>
                <span className="v">
                  — <em>控制面不采集打印页数</em>
                </span>
              </div>
            </div>
            <div className="q-row">
              <div className="q-top">
                <span>意图</span>
                <span className="v">
                  {tenant.agentActionsUsed.toLocaleString()}{" "}
                  <em>/ {tenant.agentActionsQuota.toLocaleString()} 次</em>
                </span>
              </div>
              <div className="progress">
                <i
                  className={quotaRatio >= 1 ? "danger" : quotaRatio >= 0.8 ? "amber" : ""}
                  style={{ width: `${Math.min(100, Math.round(quotaRatio * 100))}%` }}
                />
              </div>
            </div>
          </div>
          <div className="card-foot">
            {quotaRatio >= 1
              ? `超额：agent 动作 +${(tenant.agentActionsUsed - tenant.agentActionsQuota).toLocaleString()} 次`
              : "本月未超额；超额按价格表在下期账单计收"}
          </div>
          <details className="card-toggle" style={{ padding: "8px 16px 12px" }}>
            <summary>用量趋势（近 14 天）</summary>
            {last14.length === 0 ? (
              <p className="small muted">暂无用量。</p>
            ) : (
              <>
                <div className="stack">
                  {last14.map((item) => (
                    <div className="bar-row" key={item.day}>
                      <span className="name tiny mono">{item.day.slice(5)}</span>
                      <span className="bar">
                        <span
                          style={{ width: `${Math.round((item.agentActions / maxActions) * 100)}%` }}
                        />
                      </span>
                      <span className="value tiny">{item.agentActions} 次</span>
                    </div>
                  ))}
                </div>
                <dl className="kv" style={{ marginTop: 10 }}>
                  <dt>存储</dt>
                  <dd>{storageGb.toFixed(1)} GB（近 30 天累计新增）</dd>
                  <dt>短信</dt>
                  <dd>{usage.reduce((sum, item) => sum + item.smsCount, 0)} 条</dd>
                  <dt>LLM token</dt>
                  <dd>
                    {(
                      usage.reduce((sum, item) => sum + item.llmInputTokens + item.llmOutputTokens, 0) /
                      1000
                    ).toFixed(1)}
                    K
                  </dd>
                  <dt>LLM 成本</dt>
                  <dd>{money(usage.reduce((sum, item) => sum + item.llmCostCents, 0))}</dd>
                </dl>
              </>
            )}
          </details>
        </section>

        {/* Break-glass */}
        <section className="card">
          <div className="card-head">
            <h2>Break-glass</h2>
            <span className="sub">{activeGlass ? activeGlass.ticketNo : "未申请"}</span>
            <span className="right">只读 · 留痕</span>
          </div>
          <div className="card-body tight2">
            {activeGlass ? (
              <>
                <div className="bg-count">
                  <span className="k">剩余授权</span>
                  <span className="v">
                    <Time value={activeGlass.expiresAt} mode="day" />
                  </span>
                </div>
                <div className="bg-expire">
                  <Time value={activeGlass.expiresAt} /> 自动失效 · 到期不续需重新申请
                </div>
                <div className="kv" style={{ gridTemplateColumns: "62px minmax(0,1fr)", gap: "6px 8px", marginTop: 6 }}>
                  <div className="k">操作范围</div>
                  <div className="v">只读审计日志</div>
                  <div className="k">租户同意</div>
                  <div className="v">
                    {activeGlass.tenantConsent ? "已同意" : "未同意"} ·{" "}
                    <Time value={activeGlass.consentAt} mode="day" />
                  </div>
                  <div className="k">平台复核</div>
                  <div className="v">{activeGlass.approvedBy ?? "—"}</div>
                </div>
                <Link className="btn danger-ghost block small" style={{ marginTop: 8 }} href="/support">
                  管理 Break-glass
                </Link>
              </>
            ) : (
              <>
                <div className="kv" style={{ gridTemplateColumns: "62px minmax(0,1fr)", gap: "6px 8px" }}>
                  <div className="k">需</div>
                  <div className="v">租户 Owner 同意 + 平台 Owner 复核</div>
                  <div className="k">授权</div>
                  <div className="v">≤ 60 分钟，到期自动失效</div>
                  <div className="k">可看</div>
                  <div className="v">账号 / 账单 / 用量（无需同意）</div>
                </div>
                <div className="notice amber" style={{ marginTop: 8 }}>
                  <span>查看业务数据需租户明确同意，控制面不持有业务数据。</span>
                </div>
                <Link
                  className="btn secondary block small"
                  style={{ marginTop: 8 }}
                  href={`/support?tenantId=${id}`}
                >
                  发起 Break-glass 申请
                </Link>
              </>
            )}
          </div>
        </section>

        <div className="notice brown">
          <span>平台不展示租户业务数据：客户、报价、样品图、联系人手机号均不在控制面。</span>
        </div>
      </div>
      </div>
    </>
  );
}
