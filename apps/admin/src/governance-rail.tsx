import type { PlatformAuditEntry } from "@weave-order/schema";

import { shortRef } from "./format";

/**
 * 治理三态（效果图 s-018）的右栏：摘要 + 风险与规则 + 最近平台审计。
 * 用量与价格 / 租户配置 / 复核队列三个页面共用，规则文案是平台治理口径（与产品文档一致）。
 */
export function GovernanceRail({
  summaryTitle,
  summary,
  audit,
}: {
  summaryTitle: string;
  summary: { k: string; v: string; unit?: string }[];
  audit: PlatformAuditEntry[];
}) {
  return (
    <>
      <section className="card">
        <div className="card-head">
          <h2>{summaryTitle}</h2>
          <span className="right">只读</span>
        </div>
        <div className="card-body tight2">
          {summary.map((row) => (
            <div className="sum-row" key={row.k}>
              <span className="k">{row.k}</span>
              <span className="v">
                {row.v}
                {row.unit ? <em>{row.unit}</em> : null}
              </span>
            </div>
          ))}
        </div>
      </section>

      <section className="card">
        <div className="card-head">
          <h2>风险与规则</h2>
          <span className="sub">平台治理口径</span>
        </div>
        <div className="card-body tight2">
          <div className="rule-row">
            <span className="k">危险操作</span>
            <span className="v">
              <b>注销租户 · 改价与价格表生效 · 税率变更 · 发票红冲 · Break-glass</b>
            </span>
          </div>
          <div className="rule-row">
            <span className="k">双人复核</span>
            <span className="v">
              发起人不可自批；复核 <span className="mono">30 分钟</span> 内有效，过期作废，批准后才执行。
            </span>
          </div>
          <div className="rule-row">
            <span className="k">Break-glass</span>
            <span className="v">
              需租户 Owner 同意 + 平台 Owner 复核，只读且 <span className="mono">≤ 60 分钟</span>
              ，到期自动失效。
            </span>
          </div>
          <div className="rule-row">
            <span className="k">业务数据</span>
            <span className="v">控制面不展示客户、报价、订单；查看业务单据只能走 Break-glass。</span>
          </div>
          <div className="rule-row">
            <span className="k">审计</span>
            <span className="v">只追加，不可修改或删除；计费金额以服务端重算为准。</span>
          </div>
        </div>
      </section>

      <section className="card">
        <div className="card-head">
          <h2>最近平台审计</h2>
          <span className="sub">{audit.length} 条</span>
          <span className="right">只追加</span>
        </div>
        <div className="card-body" style={{ padding: "2px 14px 8px" }}>
          <div className="timeline">
            {audit.map((entry) => (
              <div className="time-row" key={entry.id}>
                <time>{entry.createdAt.slice(11, 16)}</time>
                <span>
                  <span className="who">{entry.actorName}</span> {entry.action}
                  {entry.reason ? ` · ${entry.reason}` : ""}
                </span>
                <span className="tail">{shortRef(entry.targetId, entry.targetType)}</span>
              </div>
            ))}
            {audit.length === 0 ? (
              <div className="empty">
                <b>还没有平台审计记录</b>
                <p>平台审计只追加，与租户审计分开记录。</p>
              </div>
            ) : null}
          </div>
        </div>
      </section>
    </>
  );
}
