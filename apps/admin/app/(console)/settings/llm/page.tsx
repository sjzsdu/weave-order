import type { Metadata } from "next";
import type { PlatformLlmSettings } from "@weave-order/schema";
import { money } from "@/src/format";
import { platformFetch } from "@/src/server-api";
import { LlmSettingsForm, LlmTestButton } from "@/src/actions";

export const dynamic = "force-dynamic";
export const metadata: Metadata = { title: "设置 · LLM 设置" };

interface LlmStats {
  period: string;
  totalCostCents: number;
  rows: {
    tenantId: string;
    tenantName: string;
    inputTokens: number;
    outputTokens: number;
    costCents: number;
  }[];
}

/** one-api 管理看板的归一化结果（金额单位：元）。 */
interface OneApiStats {
  configured: boolean;
  range: "today" | "7d" | "30d";
  fetchedAt: string | null;
  degraded: { reason: string } | null;
  overview: {
    quotaToday: number;
    quotaWeek: number;
    quotaMonth: number;
    quotaTotal: number;
    revenue: { total: number; topup: number; subscription: number };
    users: { total: number; enabled: number; newToday: number; active7d: number };
    channels: { total: number; enabled: number };
  } | null;
  models: {
    model: string;
    requestCount: number;
    quota: number;
    promptTokens: number;
    completionTokens: number;
  }[];
  daily: {
    day: string;
    requestCount: number;
    quota: number;
    promptTokens: number;
    completionTokens: number;
  }[];
}

/** one-api 的额度在 API 边界已换算成「元」，这里不再按分处理。 */
function yuan(value: number): string {
  return `¥${value.toLocaleString("zh-CN", {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  })}`;
}

export default async function LlmSettingsPage() {
  const [{ global }, stats, oneApi] = await Promise.all([
    platformFetch<{ global: PlatformLlmSettings }>("/settings/llm"),
    platformFetch<LlmStats>("/settings/llm/stats"),
    // one-api 未配置 / 超时都返回 `degraded`，页面降级展示，不阻塞其它卡片。
    platformFetch<OneApiStats>("/settings/llm/oneapi?range=7d"),
  ]);

  const peakDay = oneApi.daily.reduce(
    (best, item) => (item.requestCount > best ? item.requestCount : best),
    0,
  );

  return (
    <>
      <div className="page-head">
        <div>
          <div className="crumbs">平台</div>
          <h1>LLM 设置</h1>
          <p>
            平台默认模型 + 全站用量（one-api）+ 各租户用量。租户可以在自己的「设置 ·
            小织模型」里覆盖模型与自带 Key，平台侧不再逐个维护租户覆盖。
          </p>
        </div>
        <LlmTestButton baseUrl={global.baseUrl ?? undefined} keyRef={global.keyRef ?? "LLM_API_KEY"} />
      </div>

      <div className="grid cols-2">
        <div className="card">
          <div className="card-head">
            <div>
              <h2>平台默认参数</h2>
              <p>
                v{global.version} · {global.updatedBy ?? "未设置"}
              </p>
            </div>
          </div>
          <LlmSettingsForm settings={global} />
        </div>

        <div className="card">
          <div className="card-head">
            <div>
              <h2>one-api 全站用量</h2>
              <p>模型渠道的整体消耗与充值口径；与租户账单分开看</p>
            </div>
          </div>
          {!oneApi.configured ? (
            <p className="muted tiny">
              {oneApi.degraded?.reason ?? "未配置 one-api"}。在部署环境配置 ONEAPI_BASE_URL 与
              ONEAPI_ACCESS_TOKEN 后，这里会显示全站消耗、按模型的用量与充值额度。
            </p>
          ) : oneApi.degraded ? (
            <p className="muted tiny">
              统计暂不可用：{oneApi.degraded.reason}。平台默认参数与租户用量不受影响。
            </p>
          ) : oneApi.overview ? (
            <div className="table-wrap">
              <table className="table">
                <tbody>
                  <tr>
                    <td>今日消耗</td>
                    <td className="num">{yuan(oneApi.overview.quotaToday)}</td>
                  </tr>
                  <tr>
                    <td>近 7 天</td>
                    <td className="num">{yuan(oneApi.overview.quotaWeek)}</td>
                  </tr>
                  <tr>
                    <td>近 30 天</td>
                    <td className="num">{yuan(oneApi.overview.quotaMonth)}</td>
                  </tr>
                  <tr>
                    <td>累计消耗</td>
                    <td className="num">{yuan(oneApi.overview.quotaTotal)}</td>
                  </tr>
                  <tr>
                    <td>累计充值 / 订阅</td>
                    <td className="num">
                      {yuan(oneApi.overview.revenue.topup)} /{" "}
                      {yuan(oneApi.overview.revenue.subscription)}
                    </td>
                  </tr>
                  <tr>
                    <td>渠道（可用 / 总数）</td>
                    <td className="num">
                      {oneApi.overview.channels.enabled} / {oneApi.overview.channels.total}
                    </td>
                  </tr>
                  <tr>
                    <td>账号（启用 / 总数）</td>
                    <td className="num">
                      {oneApi.overview.users.enabled} / {oneApi.overview.users.total}
                    </td>
                  </tr>
                </tbody>
              </table>
            </div>
          ) : null}
        </div>
      </div>

      {oneApi.overview ? (
        <div className="card">
          <div className="card-head">
            <div>
              <h2>one-api 按模型（近 7 天）</h2>
              <p>按模型汇总请求数、token 与消费；同名模型跨日累加</p>
            </div>
          </div>
          <div className="table-wrap">
            <table className="table">
              <thead>
                <tr>
                  <th>模型</th>
                  <th className="num">请求数</th>
                  <th className="num">输入 token</th>
                  <th className="num">输出 token</th>
                  <th className="num">消费</th>
                </tr>
              </thead>
              <tbody>
                {oneApi.models.map((row) => (
                  <tr key={row.model}>
                    <td className="mono tiny">{row.model}</td>
                    <td className="num">{row.requestCount.toLocaleString()}</td>
                    <td className="num">{row.promptTokens.toLocaleString()}</td>
                    <td className="num">{row.completionTokens.toLocaleString()}</td>
                    <td className="num">{yuan(row.quota)}</td>
                  </tr>
                ))}
                {oneApi.models.length === 0 ? (
                  <tr>
                    <td colSpan={5} className="muted">
                      近 7 天没有模型调用。
                    </td>
                  </tr>
                ) : null}
              </tbody>
            </table>
          </div>
          {oneApi.daily.length > 0 ? (
            <p className="muted tiny">
              日峰值 {peakDay.toLocaleString()} 次请求 · 最近一天{" "}
              {oneApi.daily[oneApi.daily.length - 1]?.day} · 抓取于{" "}
              {oneApi.fetchedAt ? new Date(oneApi.fetchedAt).toLocaleString("zh-CN") : "—"}
            </p>
          ) : null}
        </div>
      ) : null}

      <div className="card">
        <div className="card-head">
          <div>
            <h2>租户用量（{stats.period}）</h2>
            <p>来自控制面用量上报：合计成本 {money(stats.totalCostCents)}</p>
          </div>
        </div>
        <div className="table-wrap">
          <table className="table">
            <thead>
              <tr>
                <th>租户</th>
                <th className="num">输入 token</th>
                <th className="num">输出 token</th>
                <th className="num">成本</th>
              </tr>
            </thead>
            <tbody>
              {stats.rows.map((row) => (
                <tr key={row.tenantId}>
                  <td>{row.tenantName}</td>
                  <td className="num">{row.inputTokens.toLocaleString()}</td>
                  <td className="num">{row.outputTokens.toLocaleString()}</td>
                  <td className="num">{money(row.costCents)}</td>
                </tr>
              ))}
              {stats.rows.length === 0 ? (
                <tr>
                  <td colSpan={4} className="muted">
                    本月还没有 LLM 调用。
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
