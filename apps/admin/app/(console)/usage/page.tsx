import type { Metadata } from "next";
import Link from "next/link";
import type {
  Plan,
  PlatformAuditEntry,
  PriceBook,
  PriceBookDetail,
  TenantSummary,
  UsageOverview,
} from "@weave-order/schema";
import { money, moneyShort, snapshotTime } from "@/src/format";
import { platformFetch } from "@/src/server-api";
import { ExportCsvButton } from "@/src/export-csv";
import { GovernanceRail } from "@/src/governance-rail";

export const dynamic = "force-dynamic";
export const metadata: Metadata = { title: "用量" };

export default async function UsagePage() {
  const [data, { tenants }, { plans }, { books }, { entries }] = await Promise.all([
    platformFetch<UsageOverview>("/usage/overview"),
    platformFetch<{ tenants: TenantSummary[] }>("/tenants"),
    platformFetch<{ plans: Plan[] }>("/pricing/plans"),
    platformFetch<{ books: PriceBook[] }>("/pricing/books"),
    platformFetch<{ entries: PlatformAuditEntry[] }>("/audit").catch(() => ({
      entries: [] as PlatformAuditEntry[],
    })),
  ]);

  const activeBook = books.find((book) => book.status === "ACTIVE") ?? books[0] ?? null;
  const activeDetail = activeBook
    ? await platformFetch<PriceBookDetail>(`/pricing/books/${activeBook.id}`).catch(() => null)
    : null;

  const planByCode = new Map(plans.map((plan) => [plan.code, plan]));
  const usageByTenant = new Map(data.topConsumers.map((item) => [item.tenantId, item]));
  const activeTenants = tenants.filter((tenant) => tenant.status === "ACTIVE");
  const forecastCents = activeTenants.reduce((sum, tenant) => sum + tenant.effectiveMonthlyCents, 0);
  const overQuota = tenants.filter(
    (tenant) => tenant.agentActionsQuota > 0 && tenant.agentActionsUsed > tenant.agentActionsQuota,
  );

  const usageRows = tenants.map((tenant) => {
    const plan = tenant.planCode ? planByCode.get(tenant.planCode) : undefined;
    const seatCap = plan?.seatMax ?? plan?.seatMin ?? null;
    const usage = usageByTenant.get(tenant.id);
    return {
      tenant,
      seatCap,
      storageGb: usage?.storageGb ?? 0,
      agentActions: usage?.agentActions ?? tenant.agentActionsUsed,
      over:
        tenant.agentActionsQuota > 0 && tenant.agentActionsUsed > tenant.agentActionsQuota
          ? `agent +${(tenant.agentActionsUsed - tenant.agentActionsQuota).toLocaleString()}`
          : seatCap && tenant.seats > seatCap
            ? "席位已满"
            : null,
    };
  });

  return (
    <>
      <div className="pagehead">
        <div className="ph-left">
          <div className="eyebrow">平台控制面 · 治理</div>
          <div className="title-row">
            <h1>用量与价格</h1>
            <span className="badge info">
              {tenants.length} 个租户{activeBook ? ` · 价格表 v${activeBook.version}` : ""}
            </span>
          </div>
          <div className="ph-meta">
            <span>{data.period}</span>
            <span className="sep">·</span>
            <span>计费金额服务端重算</span>
            <span className="sep">·</span>
            <span>
              日聚合 <span className="mono">{snapshotTime().slice(-5)}</span>
            </span>
            <span className="sep">·</span>
            <span>审计只追加</span>
          </div>
        </div>
        <div className="ph-actions">
          <ExportCsvButton
            filename={`usage-${snapshotTime().replace(/[ :]/g, "")}.csv`}
            columns={["租户", "席位", "存储 GB", "agent 动作", "超额"]}
            rows={usageRows.map((row) => [
              row.tenant.name,
              row.seatCap ? `${row.tenant.seats} / ${row.seatCap}` : row.tenant.seats,
              row.storageGb.toFixed(1),
              row.agentActions,
              row.over ?? "",
            ])}
          />
          <Link className="btn secondary" href="/pricing">
            价格表版本
          </Link>
        </div>
      </div>

      <div className="content">
        <div className="col">
          {/* 租户用量 */}
          <section className="card">
            <div className="card-head">
              <h2>租户用量</h2>
              <span className="sub">
                {data.period} · {tenants.length} 个租户
              </span>
              <span className="right">只保留日聚合</span>
            </div>
            <table className="table">
              <thead>
                <tr>
                  <th>租户</th>
                  <th className="t-right">席位</th>
                  <th className="t-right">存储</th>
                  <th className="t-right">打印</th>
                  <th className="t-right">意图</th>
                  <th>超额</th>
                </tr>
              </thead>
              <tbody>
                {usageRows.map((row) => (
                  <tr key={row.tenant.id}>
                    <td>
                      <b>{row.tenant.name}</b>{" "}
                      <span className="mono faint">{row.tenant.slug}</span>
                    </td>
                    <td className="t-right t-num">
                      {row.tenant.seats}
                      {row.seatCap ? ` / ${row.seatCap}` : ""}
                    </td>
                    <td className="t-right t-num">{row.storageGb.toFixed(1)} GB</td>
                    <td className="t-right t-num faint">—</td>
                    <td className="t-right t-num">{row.agentActions.toLocaleString()} 次</td>
                    <td>
                      {row.over ? (
                        <span className={`badge ${row.over === "席位已满" ? "neutral" : "danger"}`}>
                          {row.over}
                        </span>
                      ) : (
                        <span className="faint">—</span>
                      )}
                    </td>
                  </tr>
                ))}
                {usageRows.length === 0 ? (
                  <tr>
                    <td colSpan={6}>
                      <div className="empty">
                        <b>还没有租户</b>
                        <p>开通租户后这里会显示席位、存储与 agent 动作的日聚合。</p>
                      </div>
                    </td>
                  </tr>
                ) : null}
              </tbody>
            </table>
            <div className="card-foot">
              超额按价格表在下期账单计收；token 只核算成本，不进账单。控制面不采集打印页数。
            </div>
          </section>

          {/* 价格表 */}
          <section className="card">
            <div className="card-head">
              <h2>价格表</h2>
              <span className="sub">
                {activeBook ? `v${activeBook.version} · 生效 ${activeBook.effectiveFrom.slice(0, 10)}` : "无生效版本"}
              </span>
              <span className="right">改价需双人复核</span>
            </div>
            {activeDetail ? (
              <table className="table">
                <thead>
                  <tr>
                    <th>计费项</th>
                    <th className="t-right">单价</th>
                    <th>生效</th>
                    <th>说明</th>
                  </tr>
                </thead>
                <tbody>
                  {activeDetail.prices.map((price) => {
                    const plan = planByCode.get(price.planCode);
                    return (
                      <tr key={price.planCode}>
                        <td>{plan?.name ?? price.planCode}</td>
                        <td className="t-right t-num">{money(price.monthlyPriceCents)} / 席 / 月</td>
                        <td className="t-num">{activeBook?.effectiveFrom.slice(0, 10)}</td>
                        <td className="faint">
                          {plan
                            ? `含 ${plan.seatMin} 席 · ${plan.agentActionsQuota.toLocaleString()} 次 agent 动作`
                            : "—"}
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            ) : (
              <div className="empty">
                <b>还没有生效的价格表</b>
                <p>
                  到 <Link href="/pricing">套餐与价格</Link> 新建一个价格版本并提交生效。
                </p>
              </div>
            )}
            <div className="card-foot">价格版本化：新版本只影响新账单，历史账单按当时版本重放。</div>
          </section>

          {/* 异常 */}
          <details className="card">
            <summary>用量异常（{data.anomalies.length}）</summary>
            {data.anomalies.length === 0 ? (
              <p className="small muted" style={{ padding: "10px 16px 14px", margin: 0 }}>
                没有检测到用量异常。
              </p>
            ) : (
              <div className="card-body tight2">
                {data.anomalies.map((item, index) => (
                  <div className="notice amber" key={`${item.tenantId}-${index}`}>
                    <span>
                      <Link href={`/tenants/${item.tenantId}`}>{item.tenantName}</Link>：{item.message}
                    </span>
                  </div>
                ))}
              </div>
            )}
          </details>
        </div>

        <div className="col">
          <GovernanceRail
            summaryTitle="本月摘要"
            summary={[
              { k: "账单预测", v: moneyShort(forecastCents) },
              { k: "超额租户", v: String(overQuota.length), unit: " 个" },
              {
                k: "价格表",
                v: activeBook ? `v${activeBook.version} · ${activeBook.effectiveFrom.slice(5, 10)}` : "—",
              },
              { k: "口径", v: "席位 + 超额" },
            ]}
            audit={entries.slice(0, 4)}
          />
        </div>
      </div>
    </>
  );
}
