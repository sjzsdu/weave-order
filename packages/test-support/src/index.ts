import { Pool } from "pg";

/**
 * 数据库依赖用例的统一前置探测（WAN-320）。
 *
 * 背景：集成测试各自写一份「连接失败 / 表不存在 → available=false → ctx.skip()」，
 * 库没迁移、连接串配错时整套用例静默跳过，`pnpm test` 仍然全绿，CI 门禁退化成
 * 「什么都没验证」。这里把判定收成一处：
 *
 * - 库可用 → 用例照常跑；
 * - 库不可用 + 本地离线（`CI` 不等于 `true`）→ 跳过；
 * - 库不可用 + `CI=true` → 抛错，指明环境变量与库名，把假绿变成红色。
 *
 * 探测 SQL 必须返回单行 `{ exists: boolean }`，由调用方决定「可用」的判据
 * （某张表存在 / 迁移已跑 / 应用角色存在 …）。探测失败摘要会抹掉连接串，
 * 避免密码写进 CI 日志。
 */

export interface DatabaseTarget {
  /** 定位问题用的环境变量名，例如 `DATABASE_URL`。 */
  envVar: string;
  /** 人类可读的库名，例如「业务库 weave_order」。 */
  label: string;
  /** 实际连接串；调用方负责给出默认值。 */
  url: string;
  /** 探针 SQL，必须返回 `exists: boolean`。 */
  checkSql: string;
  /** CI 失败时的补充提示，例如迁移命令（不要放连接串）。 */
  hint?: string;
  connectTimeoutMs?: number;
}

/** vitest 的 `TestContext` 满足这个结构；这里不直接依赖 vitest。 */
export interface ProbeContext {
  skip(note?: string): void;
}

export interface DatabaseProbe {
  readonly available: boolean;
  /** 探测失败摘要（已抹掉连接串）；可用时为空串。 */
  readonly reason: string;
  /**
   * CI 下不可用直接抛错（指明环境变量与库名）；本地离线无操作。
   * 用于 `beforeAll` 这类拿不到 `ctx` 的位置。
   */
  enforce(): void;
  /**
   * 用例前置判定：可用返回 `true`；本地离线跳过并返回 `false`；
   * CI 下不可用直接抛错。调用方必须 `if (!probe.require(ctx)) return;`。
   */
  require(ctx: ProbeContext): boolean;
}

export function isCiEnvironment(): boolean {
  return process.env.CI === "true";
}

/** 连接串一律替换掉，错误信息里不允许出现密码。 */
export function redactConnectionStrings(text: string): string {
  return text.replace(/postgres(?:ql)?:\/\/\S+/gi, "<连接串已隐藏>");
}

/** 保留驱动错误码与消息，抹掉可能带密码的连接串。 */
export function describeProbeError(error: unknown): string {
  const code = (error as { code?: unknown } | null | undefined)?.code;
  const message = error instanceof Error ? error.message : String(error);
  const redacted = redactConnectionStrings(message);
  return typeof code === "string" && code.length > 0 ? `${code}: ${redacted}` : redacted;
}

const MISSING_SCHEMA_REASON =
  "探测 SQL 未返回 exists=true（所需表或角色不存在：迁移可能未执行，或只执行了一半）";

export async function probeDatabase(target: DatabaseTarget): Promise<DatabaseProbe> {
  let available = false;
  let reason = "";
  const pool = new Pool({
    connectionString: target.url,
    connectionTimeoutMillis: target.connectTimeoutMs ?? 2000,
    max: 1,
  });

  try {
    const result = await pool.query<{ exists: boolean | null }>(target.checkSql);
    available = result.rows[0]?.exists === true;
    if (!available) reason = MISSING_SCHEMA_REASON;
  } catch (error) {
    reason = describeProbeError(error);
  } finally {
    await pool.end().catch(() => undefined);
  }

  const enforce = (): void => {
    if (available || !isCiEnvironment()) return;
    throw new Error(
      [
        `${target.label} 不可用：CI 环境必须真实验证数据库，不允许跳过。`,
        `检查环境变量 ${target.envVar}${target.hint ? `；${target.hint}` : ""}。`,
        `探测失败：${reason || "未知原因"}`,
      ].join("\n"),
    );
  };

  return {
    available,
    reason,
    enforce,
    require(ctx: ProbeContext): boolean {
      if (available) return true;
      enforce();
      ctx.skip();
      return false;
    },
  };
}
