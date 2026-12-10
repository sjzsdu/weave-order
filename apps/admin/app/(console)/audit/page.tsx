import type { Metadata } from "next";
import type { PlatformAuditEntry } from "@weave-order/schema";
import { shortRef } from "@/src/format";
import { Time } from "@/src/time";
import { platformFetch } from "@/src/server-api";

export const dynamic = "force-dynamic";
export const metadata: Metadata = { title: "平台审计" };

export default async function AuditPage({
  searchParams,
}: {
  searchParams: Promise<{ action?: string }>;
}) {
  const params = await searchParams;
  const query = params.action ? `?action=${encodeURIComponent(params.action)}` : "";
  const { entries } = await platformFetch<{ entries: PlatformAuditEntry[] }>(`/audit${query}`);

  return (
    <>
      <div className="pagehead">
        <div className="ph-left">
          <div className="eyebrow">平台控制面 · 治理</div>
          <div className="title-row">
            <h1>平台审计</h1>
            <span className="badge neutral">{entries.length} 条</span>
          </div>
          <div className="ph-meta">与租户审计完全分开；只追加，数据库触发器拒绝 UPDATE / DELETE。</div>
        </div>
      </div>

      <div className="card">
        <div className="table-wrap">
          <table className="table">
            <thead>
              <tr>
                <th>时间</th>
                <th>动作</th>
                <th>操作人</th>
                <th>对象</th>
                <th>变更</th>
                <th>原因</th>
              </tr>
            </thead>
            <tbody>
              {entries.map((entry) => (
                <tr key={entry.id}>
                  <td className="tiny nowrap">
                    <Time value={entry.createdAt} />
                  </td>
                  <td className="mono">{entry.action}</td>
                  <td className="tiny">
                    {entry.actorName}
                    <div className="muted">{entry.actorRole}</div>
                  </td>
                  <td className="tiny">
                    {entry.targetType}
                    <div className="muted mono" title={entry.targetId ?? undefined}>
                      {shortRef(entry.targetId)}
                    </div>
                  </td>
                  <td className="tiny" style={{ maxWidth: 380 }}>
                    {entry.before ? (
                      <div className="muted mono">
                        - {JSON.stringify(entry.before).slice(0, 140)}
                      </div>
                    ) : null}
                    {entry.after ? (
                      <div className="mono">+ {JSON.stringify(entry.after).slice(0, 140)}</div>
                    ) : null}
                  </td>
                  <td className="tiny">{entry.reason ?? "—"}</td>
                </tr>
              ))}
              {entries.length === 0 ? (
                <tr>
                  <td colSpan={6} className="muted">
                    还没有平台审计记录。
                  </td>
                </tr>
              ) : null}
            </tbody>
          </table>
        </div>
      </div>
    </>
  );
}
