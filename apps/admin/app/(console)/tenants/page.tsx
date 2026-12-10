import type { Metadata } from "next";
import Link from "next/link";
import type {
  ApprovalRequest,
  Invoice,
  Plan,
  PlatformAuditEntry,
  TenantSummary,
} from "@weave-order/schema";
import {
  REGION_LABEL,
  money,
  moneyShort,
  overdueDays,
  shortRef,
  snapshotTime,
  tenantPillClass,
} from "@/src/format";
import { Time } from "@/src/time";
import { platformFetch } from "@/src/server-api";
import { ProvisionTenantDialog } from "@/src/actions";
import { ExportCsvButton } from "@/src/export-csv";
import { TenantRowAction } from "@/src/tenant-row-action";

export const dynamic = "force-dynamic";
export const metadata: Metadata = { title: "租户" };

const STATUSES = ["", "TRIAL", "ACTIVE", "OVERDUE", "SUSPENDED", "CANCELLED"];
const VIEWS = ["tenants", "members", "audit"] as const;
type View = (typeof VIEWS)[number];

/** 租户 logo 方块的底色跟着状态走，方便一眼看出风险。 */
function logoTone(status: string): { background: string; color: string } {
  switch (status) {
    case "ACTIVE":
      return { background: "var(--accent-soft)", color: "var(--accent)" };
    case "TRIAL":
      return { background: "var(--amber-soft)", color: "#8a5e1c" };
    case "OVERDUE":
      return { background: "var(--danger-soft)", color: "var(--danger)" };
    case "SUSPENDED":
      return { background: "var(--moss-soft)", color: "var(--moss)" };
    default:
      return { background: "var(--rule-soft)", color: "var(--muted)" };
  }
}

export default async function TenantsPage({
  searchParams,
}: {
  searchParams: Promise<{
    q?: string;
    status?: string;
    plan?: string;
    view?: string;
    tenant?: string;
    provision?: string;
  }>;
}) {
  const params = await searchParams;
  const view: View = (VIEWS as readonly string[]).includes(params.view ?? "")
    ? (params.view as View)
    : "tenants";

  const query = new URLSearchParams();
  if (params.q) query.set("q", params.q);
  if (params.status) query.set("status", params.status);
  if (params.plan) query.set("plan", params.plan);

  const [{ tenants }, { plans }, overdue, pending, audit] = await Promise.all([
    platformFetch<{ tenants: TenantSummary[] }>(`/tenants?${query.toString()}`),
    platformFetch<{ plans: Plan[] }>("/pricing/plans"),
    platformFetch<{ invoices: Invoice[] }>("/invoices?status=OVERDUE").catch(() => ({
      invoices: [] as Invoice[],
    })),
    platformFetch<{ approvals: ApprovalRequest[] }>("/approvals?status=PENDING").catch(() => ({
      approvals: [] as ApprovalRequest[],
    })),
    view === "audit"
      ? platformFetch<{ entries: PlatformAuditEntry[] }>("/audit").catch(() => ({
          entries: [] as PlatformAuditEntry[],
        }))
      : Promise.resolve({ entries: [] as PlatformAuditEntry[] }),
  ]);

  const planByCode = new Map(plans.map((plan) => [plan.code, plan]));
  const activeTenants = tenants.filter((tenant) => tenant.status === "ACTIVE");
  const mrrCents = activeTenants.reduce((sum, tenant) => sum + tenant.effectiveMonthlyCents, 0);
  const trialCount = tenants.filter((tenant) => tenant.status === "TRIAL").length;
  const pausedCount = tenants.filter((tenant) => tenant.status === "SUSPENDED").length;
  const overdueCents = overdue.invoices.reduce((sum, invoice) => sum + invoice.totalCents, 0);
  const oldestOverdueDays = overdue.invoices.reduce(
    (max, invoice) => Math.max(max, overdueDays(invoice.dueAt)),
    0,
  );
  const pendingCount = pending.approvals.length;

  const tabHref = (next: View) => {
    const nextQuery = new URLSearchParams(query.toString());
    nextQuery.set("view", next);
    if (params.tenant) nextQuery.set("tenant", params.tenant);
    return `/tenants?${nextQuery.toString()}`;
  };

  const selectedTenant =
    tenants.find((tenant) => tenant.id === params.tenant) ?? tenants[0] ?? null;

  return (
    <div className="console-page">
      <div className="pagehead">
        <div className="ph-left">
          <div className="eyebrow">平台控制面 · 租户</div>
          <div className="title-row">
            <h1>租户</h1>
            <span className="badge info">{tenants.length} 个</span>
          </div>
          <div className="ph-meta">
            只管理租户、订阅、账单、用量与平台配置，不展示租户业务数据。
          </div>
        </div>
        <div className="ph-actions">
          <ExportCsvButton
            filename={`tenants-${snapshotTime().replace(/[ :]/g, "")}.csv`}
            columns={["租户", "slug", "区域", "套餐", "席位", "状态", "本月 agent 动作", "MRR", "到期"]}
            rows={tenants.map((tenant) => [
              tenant.name,
              tenant.slug,
              REGION_LABEL[tenant.region] ?? tenant.region,
              tenant.planCode ?? "",
              tenant.seats,
              tenant.status,
              tenant.agentActionsUsed,
              moneyShort(tenant.effectiveMonthlyCents),
              tenant.nextDueAt ?? "",
            ])}
          />
          <ProvisionTenantDialog
            plans={plans}
            defaultOpen={params.provision === "1"}
            label="开通租户"
          />
        </div>
      </div>

      <section className="stats" aria-label="平台概览">
        <div className="stat">
          <div className="k">MRR</div>
          <div className="v">{moneyShort(mrrCents)}</div>
          <div className="sub">活跃订阅月费合计</div>
        </div>
        <div className="stat">
          <div className="k">活跃租户</div>
          <div className="v">
            {activeTenants.length}
            <span className="u">/ {tenants.length}</span>
          </div>
          <div className="sub">
            试用 {trialCount} · 暂停 {pausedCount}
          </div>
        </div>
        <div className="stat">
          <div className="k">逾期账单</div>
          <div className="v" style={{ color: overdueCents > 0 ? "var(--danger)" : undefined }}>
            {moneyShort(overdueCents)}
          </div>
          <div className="sub">
            {overdue.invoices.length} 张
            {oldestOverdueDays > 0 ? ` · 最早逾期 ${oldestOverdueDays} 天` : ""}
          </div>
        </div>
        <div className="stat">
          <div className="k">待复核</div>
          <div className="v" style={{ color: pendingCount > 0 ? "var(--amber)" : undefined }}>
            {pendingCount}
          </div>
          <div className="sub">危险操作 · 双人复核</div>
        </div>
      </section>

      {plans.length === 0 ? (
        <p className="alert alert-info" style={{ margin: 0 }}>
          尚未配置任何套餐，暂时无法开通租户。请先到 <Link href="/pricing">套餐与价格</Link>{" "}
          新建套餐。
        </p>
      ) : null}

      <section className="panel">
        <div className="tabs" role="tablist" aria-label="租户视图">
          <Link
            role="tab"
            aria-selected={view === "tenants"}
            className={view === "tenants" ? "active" : undefined}
            href={tabHref("tenants")}
          >
            租户列表
          </Link>
          <Link
            role="tab"
            aria-selected={view === "members"}
            className={view === "members" ? "active" : undefined}
            href={tabHref("members")}
          >
            成员与席位
          </Link>
          <Link
            role="tab"
            aria-selected={view === "audit"}
            className={view === "audit" ? "active" : undefined}
            href={tabHref("audit")}
          >
            平台审计
          </Link>
          <span className="right">快照 {snapshotTime()}</span>
        </div>

        <div className="panel-body">
          {view === "tenants" ? (
            <form key={query.toString()} className="inline-form table-toolbar" method="get">
              <input type="hidden" name="view" value={view} />
              <div className="field">
                <label htmlFor="q">搜索</label>
                <input id="q" name="q" defaultValue={params.q ?? ""} placeholder="公司名 / slug" />
              </div>
              <div className="field">
                <label htmlFor="status">状态</label>
                <select id="status" name="status" defaultValue={params.status ?? ""}>
                  {STATUSES.map((status) => (
                    <option key={status} value={status}>
                      {status ? status : "全部"}
                    </option>
                  ))}
                </select>
              </div>
              <div className="field">
                <label htmlFor="plan">套餐</label>
                <select id="plan" name="plan" defaultValue={params.plan ?? ""}>
                  <option value="">全部</option>
                  {plans.map((plan) => (
                    <option key={plan.code} value={plan.code}>
                      {plan.name}
                    </option>
                  ))}
                </select>
              </div>
              <div className="btn-row">
                <button className="btn secondary" type="submit">
                  筛选
                </button>
                <Link className="btn ghost" href={`/tenants?view=${view}`}>
                  重置
                </Link>
              </div>
            </form>
          ) : null}
          {view === "tenants" ? (
            <table aria-label="租户列表">
            <colgroup>
              <col style={{ width: "23%" }} />
              <col style={{ width: "9%" }} />
              <col style={{ width: "9%" }} />
              <col style={{ width: "9%" }} />
              <col style={{ width: "13%" }} />
              <col style={{ width: "9%" }} />
              <col style={{ width: "11%" }} />
              <col style={{ width: "17%" }} />
            </colgroup>
              <thead>
                <tr>
                  <th>租户</th>
                  <th>套餐</th>
                  <th>席位</th>
                  <th>状态</th>
                  <th>本月 agent 动作</th>
                  <th>MRR</th>
                  <th>到期</th>
                  <th className="t-actions">操作</th>
                </tr>
              </thead>
              <tbody>
                {tenants.map((tenant) => {
                  const plan = tenant.planCode ? planByCode.get(tenant.planCode) : undefined;
                  const seatCap = plan?.seatMax ?? plan?.seatMin ?? null;
                  const tone = logoTone(tenant.status);
                  return (
                    <tr key={tenant.id}>
                      <td>
                        <div className="tenant-cell">
                          <span
                            className="tenant-logo"
                            style={{ background: tone.background, color: tone.color }}
                          >
                            {tenant.name.slice(0, 1)}
                          </span>
                          <div>
                            <div className="name">{tenant.name}</div>
                            <div className="id">
                              {tenant.slug} · {REGION_LABEL[tenant.region] ?? tenant.region}
                            </div>
                          </div>
                        </div>
                      </td>
                      <td>{tenant.planCode ?? "—"}</td>
                      <td className="mono">
                        {tenant.seats}
                        {seatCap ? ` / ${seatCap}` : ""}
                      </td>
                      <td>
                        <span className={tenantPillClass(tenant.status)}>{tenant.status}</span>
                      </td>
                      <td className="mono">{tenant.agentActionsUsed.toLocaleString()}</td>
                      <td className="mono">{moneyShort(tenant.effectiveMonthlyCents)}</td>
                      <td className="mono">
                        <Time value={tenant.nextDueAt} mode="iso" />
                      </td>
                      <td className="t-actions">
                        <div className="row-actions">
                          <Link className="mini" href={`/tenants/${tenant.id}`}>
                            详情
                          </Link>
                          {tenant.status === "ACTIVE" ? (
                            <TenantRowAction
                              tenantId={tenant.id}
                              status="SUSPENDED"
                              label="暂停"
                              reason="平台暂停（人工）"
                            />
                          ) : null}
                          {tenant.status === "TRIAL" ? (
                            <TenantRowAction
                              tenantId={tenant.id}
                              status="ACTIVE"
                              label="转正"
                              reason="试用转正式"
                            />
                          ) : null}
                          {tenant.status === "OVERDUE" ? (
                            <Link className="mini danger" href={`/billing?tenantId=${tenant.id}`}>
                              催缴
                            </Link>
                          ) : null}
                          {tenant.status === "SUSPENDED" ? (
                            <TenantRowAction
                              tenantId={tenant.id}
                              status="ACTIVE"
                              label="恢复"
                              reason="平台恢复"
                            />
                          ) : null}
                        </div>
                      </td>
                    </tr>
                  );
                })}
                {tenants.length === 0 ? (
                  <tr>
                    <td colSpan={8}>
                      <div className="empty">
                        <b>没有匹配的租户</b>
                        <p>可重置筛选条件，或点右上角「开通租户」新建一个租户账号。</p>
                      </div>
                    </td>
                  </tr>
                ) : null}
              </tbody>
            </table>
          ) : null}

          {view === "members" ? (
            <div className="detail-grid">
              <div>
                {selectedTenant ? (
                  <>
                    <div className="kv">
                      <div>
                        <div className="k">租户</div>
                        <div className="v">
                          {selectedTenant.name} · {selectedTenant.slug}
                        </div>
                      </div>
                      <div>
                        <div className="k">套餐 / 席位</div>
                        <div className="v">
                          {selectedTenant.planCode ?? "—"} · {selectedTenant.seats} 席
                        </div>
                      </div>
                      <div>
                        <div className="k">订阅状态</div>
                        <div className="v" style={{ color: "var(--moss)" }}>
                          {selectedTenant.status} ·{" "}
                          {selectedTenant.nextDueAt
                            ? `${selectedTenant.nextDueAt.slice(0, 10)} 到期`
                            : "无到期日"}
                        </div>
                      </div>
                      <div>
                        <div className="k">本月 agent 动作</div>
                        <div className="v mono">
                          {selectedTenant.agentActionsUsed.toLocaleString()} /{" "}
                          {selectedTenant.agentActionsQuota.toLocaleString()}
                        </div>
                      </div>
                    </div>
                    <div className="block">
                      <h3>成员</h3>
                      <div className="empty">
                        <b>控制面不保存租户成员</b>
                        <p>
                          成员与角色属于租户业务数据，控制面只读订阅投影；成员权限请到租户 Web
                          设置内维护。这里不展示任何租户业务数据。
                        </p>
                      </div>
                    </div>
                  </>
                ) : (
                  <div className="empty">
                    <b>还没有租户</b>
                    <p>开通第一个租户后，这里会显示席位与订阅投影。</p>
                  </div>
                )}
              </div>
              <div className="side-box">
                <h3>席位与账单</h3>
                <div className="line">
                  <span>已用席位</span>
                  <b>
                    {selectedTenant?.seats ?? 0}
                    {selectedTenant?.planCode &&
                    planByCode.get(selectedTenant.planCode)?.seatMax
                      ? ` / ${planByCode.get(selectedTenant.planCode)?.seatMax}`
                      : ""}
                  </b>
                </div>
                <div className="line">
                  <span>席位单价</span>
                  <b>
                    {selectedTenant && selectedTenant.seats > 0
                      ? `${moneyShort(
                          Math.round(selectedTenant.effectiveMonthlyCents / selectedTenant.seats),
                        )} / 席 / 月`
                      : "—"}
                  </b>
                </div>
                <div className="line">
                  <span>本期账单</span>
                  <b>{selectedTenant ? money(selectedTenant.effectiveMonthlyCents) : "—"}</b>
                </div>
                <div className="line">
                  <span>付款状态</span>
                  <b
                    style={{
                      color:
                        selectedTenant?.status === "OVERDUE"
                          ? "var(--danger)"
                          : selectedTenant?.status === "ACTIVE"
                            ? "var(--moss)"
                            : undefined,
                    }}
                  >
                    {selectedTenant?.status === "OVERDUE"
                      ? "逾期"
                      : selectedTenant?.status === "ACTIVE"
                        ? "已回款"
                        : selectedTenant?.status === "TRIAL"
                          ? "试用中"
                          : "—"}
                  </b>
                </div>
                <p className="side-note">平台只调整订阅与席位；租户成员权限在租户 Web 设置内维护。</p>
              </div>
            </div>
          ) : null}

          {view === "audit" ? (
            <div className="audit-list">
              {audit.entries.map((entry) => (
                <div className="audit-row" key={entry.id}>
                  <time>{entry.createdAt.slice(11, 16)}</time>
                  <span>
                    <b>{entry.actorName}</b> {entry.action}
                    {entry.reason ? `，原因「${entry.reason}」` : ""}
                  </span>
                  <span className="tag">{entry.targetType}</span>
                  <span className="tag">{shortRef(entry.targetId)}</span>
                </div>
              ))}
              {audit.entries.length === 0 ? (
                <div className="empty">
                  <b>还没有平台审计记录</b>
                  <p>平台审计只追加，与租户审计分开记录。</p>
                </div>
              ) : null}
            </div>
          ) : null}
        </div>
      </section>
    </div>
  );
}
