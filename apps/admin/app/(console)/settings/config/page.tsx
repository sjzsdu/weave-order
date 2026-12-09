import type { Metadata } from "next";
import Link from "next/link";
import type { PlatformAuditEntry, PlatformConfig, TenantSummary } from "@weave-order/schema";
import { Time } from "@/src/time";
import { platformFetch } from "@/src/server-api";
import { ConfigForm, ConfigRollback } from "@/src/actions";
import { GovernanceRail } from "@/src/governance-rail";

export const dynamic = "force-dynamic";
export const metadata: Metadata = { title: "设置 · 配置中心" };

/** 配置值统一转成一行可读文本；布尔值翻成开启 / 关闭。 */
function valueText(value: unknown): string {
  if (typeof value === "boolean") return value ? "开启" : "关闭";
  if (typeof value === "string" || typeof value === "number") return String(value);
  const json = JSON.stringify(value);
  return json.length > 28 ? `${json.slice(0, 28)}…` : json;
}

export default async function ConfigPage() {
  const [{ configs }, { tenants }, { entries }] = await Promise.all([
    platformFetch<{ configs: PlatformConfig[] }>("/settings/configs"),
    platformFetch<{ tenants: TenantSummary[] }>("/tenants"),
    platformFetch<{ entries: PlatformAuditEntry[] }>("/audit").catch(() => ({
      entries: [] as PlatformAuditEntry[],
    })),
  ]);
  const histories = await Promise.all(
    configs.map((config) =>
      platformFetch<{ versions: PlatformConfig[] }>(
        `/settings/configs/history?key=${encodeURIComponent(config.key)}`,
      ).then((result) => result.versions),
    ),
  );

  const latest = configs.reduce(
    (max, config) => (config.version > max ? config.version : max),
    0,
  );
  const lastPublished = configs.reduce<PlatformConfig | null>(
    (latestConfig, config) =>
      !latestConfig || Date.parse(config.createdAt) > Date.parse(latestConfig.createdAt)
        ? config
        : latestConfig,
    null,
  );

  return (
    <>
      <div className="pagehead">
        <div className="ph-left">
          <div className="eyebrow">平台控制面 · 治理</div>
          <div className="title-row">
            <h1>租户配置</h1>
            <span className="badge neutral">全局 → 套餐 → 租户</span>
          </div>
          <div className="ph-meta">
            <span>
              配置版本 <span className="mono">CFG-v{latest}</span>
            </span>
            <span className="sep">·</span>
            <span>影响租户 {tenants.length} 个</span>
            <span className="sep">·</span>
            <span>发布即版本化</span>
            <span className="sep">·</span>
            <span>审计只追加</span>
          </div>
        </div>
        <div className="ph-actions">
          <a className="btn secondary" href="#history">
            回滚配置
          </a>
          <a className="btn primary" href="#publish">
            保存并发布
          </a>
        </div>
      </div>

      <div className="content">
        <div className="col">
          <section className="card">
            <div className="card-head">
              <h2>租户配置</h2>
              <span className="sub">
                CFG-v{latest} · {tenants.length} 个租户继承
              </span>
              <span className="right">不做用户级配置</span>
            </div>
            <div className="card-body tight2">
              {configs.map((config) => (
                <div className="cfg-row" key={config.id}>
                  <div className="cfg-txt">
                    <b>
                      {config.key}
                      <span className="mono">
                        {config.scope}
                        {config.scopeRef ? ` · ${config.scopeRef}` : ""}
                      </span>
                    </b>
                    <span>
                      v{config.version} · 更新于 <Time value={config.createdAt} mode="iso" />
                    </span>
                  </div>
                  {typeof config.value === "boolean" ? (
                    <span
                      className={`sw${config.value ? " on" : ""}`}
                      role="img"
                      aria-label={config.value ? "已开启" : "已关闭"}
                    />
                  ) : (
                    <span className="cfg-val">{valueText(config.value)}</span>
                  )}
                </div>
              ))}
              {configs.length === 0 ? (
                <div className="empty">
                  <b>还没有配置项</b>
                  <p>在下方「发布新版本」写入第一个配置项，发布后即版本化并写入平台审计。</p>
                </div>
              ) : null}
              <div className="notice blue" style={{ marginTop: 8 }}>
                <span>配置三层：全局 → 套餐 → 租户覆盖；不做用户级配置，避免口径漂移。</span>
              </div>
            </div>
            <div className="card-foot">
              <span>发布即版本化，可回滚到上一版；改动写入平台审计。</span>
            </div>
          </section>

          <details className="card" id="publish" open={configs.length === 0}>
            <summary>发布新版本</summary>
            <div className="card-body tight2">
              <ConfigForm />
            </div>
          </details>

          <details className="card" id="history">
            <summary>历史版本与回滚</summary>
            <div className="card-body tight2">
              {configs.length === 0 ? (
                <p className="small muted">还没有历史版本。</p>
              ) : (
                configs.map((config, index) => {
                  const versions = histories[index] ?? [];
                  return (
                    <div key={config.key} style={{ marginBottom: 12 }}>
                      <div className="spread" style={{ marginBottom: 6 }}>
                        <b className="mono">{config.key}</b>
                        <span className="tiny muted">{versions.length} 个历史版本</span>
                      </div>
                      <div className="table-wrap">
                        <table className="table">
                          <thead>
                            <tr>
                              <th>版本</th>
                              <th>状态</th>
                              <th>值</th>
                              <th>创建</th>
                              <th className="t-actions">操作</th>
                            </tr>
                          </thead>
                          <tbody>
                            {versions.slice(0, 5).map((version) => (
                              <tr key={version.id}>
                                <td className="t-num">v{version.version}</td>
                                <td className="tiny">{version.status}</td>
                                <td className="tiny mono">{valueText(version.value)}</td>
                                <td className="tiny">
                                  <Time value={version.createdAt} />
                                </td>
                                <td className="t-actions">
                                  {version.status === "SUPERSEDED" ? (
                                    <ConfigRollback id={version.id} />
                                  ) : (
                                    <span className="tiny muted">当前</span>
                                  )}
                                </td>
                              </tr>
                            ))}
                          </tbody>
                        </table>
                      </div>
                    </div>
                  );
                })
              )}
            </div>
          </details>
        </div>

        <div className="col">
          <GovernanceRail
            summaryTitle="配置摘要"
            summary={[
              { k: "配置版本", v: `CFG-v${latest}` },
              { k: "影响租户", v: String(tenants.length), unit: " 个" },
              {
                k: "上次发布",
                v: lastPublished ? lastPublished.createdAt.slice(5, 16).replace("T", " ") : "—",
              },
              { k: "回滚", v: "需复核" },
            ]}
            audit={entries.slice(0, 4)}
          />
        </div>
      </div>
    </>
  );
}
