import { Injectable } from "@nestjs/common";
import { z } from "zod";
import { loadEnv } from "../env";

/**
 * one-api-pro 全站用量/计费对接（只读）。
 *
 * 事实：one-api 的账是**全站**的，没有 weave-order 的 tenantId 映射；
 * 所以它回答的是「平台整体在模型上花了多少钱」，租户维度仍以控制面 `usage_daily` 为准。
 *
 * 约束：
 * - 只用管理接口 `GET /api/admin/dashboard/{overview,charts}`，令牌来自
 *   `ONEAPI_ACCESS_TOKEN`，只读、只在本进程用，绝不透给前端；
 * - 5 秒超时 + 30 秒进程内缓存：看板刷新不会把 one-api 打成雪崩；
 * - 未配置 / 超时 / 返回非 success 一律**降级**返回 `degraded`，页面显示「统计暂不可用」，
 *   不把 one-api 的可用性绑进控制面。
 */

export const ONEAPI_RANGES = ["today", "7d", "30d"] as const;
export type OneApiRange = (typeof ONEAPI_RANGES)[number];

export interface OneApiModelUsage {
  model: string;
  requestCount: number;
  /** 消费金额（元）。 */
  quota: number;
  promptTokens: number;
  completionTokens: number;
}

export interface OneApiDailyUsage {
  day: string;
  requestCount: number;
  quota: number;
  promptTokens: number;
  completionTokens: number;
}

export interface OneApiStats {
  configured: boolean;
  range: OneApiRange;
  fetchedAt: string | null;
  /** 非 null 表示这次没取到实时数据，页面只显示原因。 */
  degraded: { reason: string } | null;
  overview: {
    /** 金额单位一律「元」，由 one-api 在 API 边界换算。 */
    quotaToday: number;
    quotaWeek: number;
    quotaMonth: number;
    quotaTotal: number;
    revenue: { total: number; topup: number; subscription: number };
    users: { total: number; enabled: number; newToday: number; active7d: number };
    channels: { total: number; enabled: number };
  } | null;
  models: OneApiModelUsage[];
  daily: OneApiDailyUsage[];
}

const Envelope = z.object({
  success: z.boolean(),
  message: z.string().optional(),
  data: z.unknown(),
});

const OverviewData = z
  .object({
    users: z
      .object({
        total: z.number().default(0),
        enabled: z.number().default(0),
        new_today: z.number().default(0),
        active_7d: z.number().default(0),
      })
      .loose(),
    channels: z
      .object({ total: z.number().default(0), enabled: z.number().default(0) })
      .loose(),
    quota: z
      .object({
        today: z.number().default(0),
        week: z.number().default(0),
        month: z.number().default(0),
        total: z.number().default(0),
      })
      .loose(),
    revenue: z
      .object({
        total: z.number().default(0),
        topup: z.number().default(0),
        subscription: z.number().default(0),
      })
      .loose(),
    generated_at: z.number().optional(),
  })
  .loose();

/** charts 返回的是 Go 结构体字段名（无 json tag），因此键名首字母大写。 */
const ChartRow = z
  .object({
    Day: z.string(),
    ModelName: z.string().default(""),
    RequestCount: z.number().default(0),
    Quota: z.number().default(0),
    PromptTokens: z.number().default(0),
    CompletionTokens: z.number().default(0),
  })
  .loose();

const CACHE_TTL_MS = 30_000;
const TIMEOUT_MS = 5_000;

@Injectable()
export class OneApiService {
  private readonly cache = new Map<string, { at: number; value: OneApiStats }>();

  async stats(rawRange?: string): Promise<OneApiStats> {
    const range: OneApiRange = (ONEAPI_RANGES as readonly string[]).includes(rawRange ?? "")
      ? (rawRange as OneApiRange)
      : "7d";
    const env = loadEnv();
    const baseUrl = env.ONEAPI_BASE_URL?.replace(/\/+$/, "");
    const token = env.ONEAPI_ACCESS_TOKEN?.trim();
    if (!baseUrl || !token) {
      return {
        configured: false,
        range,
        fetchedAt: null,
        degraded: { reason: "未配置 ONEAPI_BASE_URL / ONEAPI_ACCESS_TOKEN" },
        overview: null,
        models: [],
        daily: [],
      };
    }

    const cached = this.cache.get(range);
    if (cached && Date.now() - cached.at < CACHE_TTL_MS) return cached.value;

    try {
      const [overview, charts] = await Promise.all([
        this.fetchData(baseUrl, token, `/api/admin/dashboard/overview?range=${range}`),
        this.fetchData(baseUrl, token, `/api/admin/dashboard/charts?range=${range}`),
      ]);
      const parsedOverview = OverviewData.parse(overview);
      const rows = z.array(ChartRow).parse(charts);
      const value: OneApiStats = {
        configured: true,
        range,
        fetchedAt: new Date().toISOString(),
        degraded: null,
        overview: {
          quotaToday: parsedOverview.quota.today,
          quotaWeek: parsedOverview.quota.week,
          quotaMonth: parsedOverview.quota.month,
          quotaTotal: parsedOverview.quota.total,
          revenue: {
            total: parsedOverview.revenue.total,
            topup: parsedOverview.revenue.topup,
            subscription: parsedOverview.revenue.subscription,
          },
          users: {
            total: parsedOverview.users.total,
            enabled: parsedOverview.users.enabled,
            newToday: parsedOverview.users.new_today,
            active7d: parsedOverview.users.active_7d,
          },
          channels: {
            total: parsedOverview.channels.total,
            enabled: parsedOverview.channels.enabled,
          },
        },
        models: aggregateModels(rows),
        daily: aggregateDays(rows),
      };
      this.cache.set(range, { at: Date.now(), value });
      return value;
    } catch (error) {
      // 失败的降级结果也缓存一小会儿，避免看板每次刷新都去等 5 秒超时。
      const value: OneApiStats = {
        configured: true,
        range,
        fetchedAt: null,
        degraded: { reason: oneApiReason(error) },
        overview: null,
        models: [],
        daily: [],
      };
      this.cache.set(range, { at: Date.now(), value });
      return value;
    }
  }

  private async fetchData(baseUrl: string, token: string, path: string): Promise<unknown> {
    const response = await fetch(`${baseUrl}${path}`, {
      method: "GET",
      headers: { authorization: `Bearer ${token}`, accept: "application/json" },
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
    if (!response.ok) {
      throw new Error(`one-api 返回 HTTP ${response.status}`);
    }
    const envelope = Envelope.parse(await response.json());
    if (!envelope.success) {
      throw new Error(envelope.message?.slice(0, 200) || "one-api 返回 success=false");
    }
    return envelope.data;
  }
}

/** 把 day × model 的行按模型汇总；同名模型跨日累加。 */
function aggregateModels(rows: z.infer<typeof ChartRow>[]): OneApiModelUsage[] {
  const byModel = new Map<string, OneApiModelUsage>();
  for (const row of rows) {
    const key = row.ModelName || "（未命名）";
    const current = byModel.get(key) ?? {
      model: key,
      requestCount: 0,
      quota: 0,
      promptTokens: 0,
      completionTokens: 0,
    };
    current.requestCount += row.RequestCount;
    current.quota += row.Quota;
    current.promptTokens += row.PromptTokens;
    current.completionTokens += row.CompletionTokens;
    byModel.set(key, current);
  }
  return [...byModel.values()]
    .map((item) => ({ ...item, quota: round4(item.quota) }))
    .sort((a, b) => b.quota - a.quota || b.requestCount - a.requestCount);
}

/** 同一天跨模型合并成一条趋势点。 */
function aggregateDays(rows: z.infer<typeof ChartRow>[]): OneApiDailyUsage[] {
  const byDay = new Map<string, OneApiDailyUsage>();
  for (const row of rows) {
    const current = byDay.get(row.Day) ?? {
      day: row.Day,
      requestCount: 0,
      quota: 0,
      promptTokens: 0,
      completionTokens: 0,
    };
    current.requestCount += row.RequestCount;
    current.quota += row.Quota;
    current.promptTokens += row.PromptTokens;
    current.completionTokens += row.CompletionTokens;
    byDay.set(row.Day, current);
  }
  return [...byDay.values()]
    .map((item) => ({ ...item, quota: round4(item.quota) }))
    .sort((a, b) => a.day.localeCompare(b.day));
}

function round4(value: number): number {
  return Math.round(value * 10_000) / 10_000;
}

/** 对外只给「哪一类失败」，不回传 one-api 的响应体。 */
function oneApiReason(error: unknown): string {
  const raw = error instanceof Error ? error.message : String(error);
  if (/abort|timed?\s*out|timeout/i.test(raw)) return "one-api 响应超时（5 秒）";
  if (/HTTP 401|HTTP 403/.test(raw)) return "one-api 令牌无效或权限不足";
  if (/HTTP 404/.test(raw)) return "one-api 管理看板接口不存在（版本不匹配）";
  if (/ENOTFOUND|ECONN|fetch failed|socket hang up/i.test(raw)) return "one-api 地址不可达";
  return raw.slice(0, 120);
}
