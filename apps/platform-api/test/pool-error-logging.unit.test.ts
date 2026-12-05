import { sql } from "drizzle-orm";
import { Pool } from "pg";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import type { TestContext } from "vitest";
import { createPlatformDb, resolvePlatformDatabaseUrl } from "@weave-order/control-db";

/**
 * 控制面连接池 `error` 监听（WAN-313）。
 *
 * 断言的根因不变量：生产控制面池上必须有 `error` 监听器。没有监听器时 EventEmitter
 * 会把 `error` 抛成进程级 unhandled error——主备切换 / `pg_terminate_backend` 回收一条
 * 空闲连接就能让长驻的 `apps/platform-api` 进程退出（与 WAN-311 同一根因，控制面独立实现）。
 *
 * 前三条用例不连数据库：`Pool` 构造是惰性的，`emit("error")` 也不需要真实连接。
 * 后两条需要真实 PostgreSQL：本地没有控制面库时跳过（离线全绿），CI 下没有控制面库
 * 直接失败——那里跳过等于「什么都没验证」，而池监听器正是只在真实连接上才成立的保护。
 */

const SECRET_URL = "postgres://weave_ctrl:s3cr3t-pw@127.0.0.1:1/weave_platform";
const REAL_URL =
  process.env.PLATFORM_DATABASE_URL ?? resolvePlatformDatabaseUrl({ ...process.env });

/** 与 PG 主备切换 / pg_terminate_backend 实际抛出的形状一致。 */
const TERMINATED = Object.assign(new Error("terminating connection due to administrator command"), {
  code: "57P01",
});

/** GitHub Actions 恒为 `CI=true`；本地开发一般不设。 */
const isCi = process.env.CI === "true";

let realAvailable = false;
let realUnavailableReason = "";
const realPool = new Pool({ connectionString: REAL_URL, max: 1 });

/** 连接故障摘要：保留错误码与消息，抹掉可能带密码的连接串。 */
function describeConnectError(error: unknown): string {
  const code = (error as { code?: unknown } | null | undefined)?.code;
  const message = error instanceof Error ? error.message : String(error);
  const redacted = message.replace(/postgres(?:ql)?:\/\/\S+/gi, "<连接串已隐藏>");
  return typeof code === "string" && code.length > 0 ? `${code}: ${redacted}` : redacted;
}

beforeAll(async () => {
  try {
    await realPool.query("SELECT 1");
    realAvailable = true;
  } catch (error) {
    realAvailable = false;
    realUnavailableReason = describeConnectError(error);
  }
});

afterAll(async () => {
  await realPool.end().catch(() => undefined);
});

afterEach(() => {
  vi.restoreAllMocks();
});

/**
 * 真实 PG 用例的前置判定（WAN-316）。
 *
 * - 库可用 → `true`，用例照常跑；
 * - 库不可用 + 本地离线 → 跳过，返回 `false`（调用方需 `return`）；
 * - 库不可用 + CI → 抛错，把「门禁静默降级成什么都没验证」变成红色。
 */
function requireRealDatabase(ctx: TestContext): boolean {
  if (realAvailable) return true;
  if (!isCi) {
    ctx.skip();
    return false;
  }
  throw new Error(
    [
      "控制面 PostgreSQL 不可用：CI 环境必须真实验证控制面连接池行为，不允许跳过。",
      "检查 PLATFORM_DATABASE_URL 与控制面库（默认 weave_platform）是否就绪；" +
        "CI 中先跑 `pnpm platform:migrate` 再跑测试。",
      `连接失败：${realUnavailableReason || "未知原因"}`,
    ].join("\n"),
  );
}

describe("控制面连接池 error 监听", () => {
  it("对照组：裸 Pool 没有监听器时 emit('error') 会抛出", async () => {
    const pool = new Pool({ connectionString: SECRET_URL, max: 1 });
    try {
      expect(pool.listenerCount("error")).toBe(0);
      expect(() => pool.emit("error", TERMINATED)).toThrow(/administrator command/);
    } finally {
      await pool.end().catch(() => undefined);
    }
  });

  it("createPlatformDb 的池挂上监听器：emit 不抛，日志只含 code 与 message", async () => {
    const logged: string[] = [];
    vi.spyOn(console, "error").mockImplementation((message: unknown) => {
      logged.push(String(message));
    });

    const { pool } = createPlatformDb(SECRET_URL);
    try {
      expect(pool.listenerCount("error")).toBeGreaterThanOrEqual(1);
      expect(() => pool.emit("error", TERMINATED)).not.toThrow();

      expect(logged).toHaveLength(1);
      expect(logged[0]).toContain("57P01");
      expect(logged[0]).toContain("administrator command");
      // 连接串里带密码，日志绝不允许带出来；用户名与库名同样不外泄。
      expect(logged[0]).not.toContain("s3cr3t-pw");
      expect(logged[0]).not.toContain("weave_ctrl");
      expect(logged[0]).not.toContain("postgres://");
      expect(logged[0]).not.toContain("weave_platform");
    } finally {
      await pool.end().catch(() => undefined);
    }
  });

  it("非 Error 形状的 error 也不会让监听器抛异常", async () => {
    const logged: string[] = [];
    vi.spyOn(console, "error").mockImplementation((message: unknown) => {
      logged.push(String(message));
    });

    const { pool } = createPlatformDb(SECRET_URL);
    try {
      // pg 的类型签名是 Error，但运行时可能收到字符串（驱动/代理层）。
      expect(() => pool.emit("error", "boom")).not.toThrow();
      expect(logged).toHaveLength(1);
      expect(logged[0]).toContain("boom");
      expect(logged[0]).toContain("（-）");
    } finally {
      await pool.end().catch(() => undefined);
    }
  });

  it("只记录：池状态不变，回收事件之后同一个池仍能正常查询", async (ctx) => {
    if (!requireRealDatabase(ctx)) return;

    vi.spyOn(console, "error").mockImplementation(() => undefined);
    const { pool } = createPlatformDb(REAL_URL);
    try {
      expect(() => pool.emit("error", TERMINATED)).not.toThrow();
      const result = await pool.query<{ one: number }>("SELECT 1 AS one");
      expect(result.rows[0]?.one).toBe(1);
      expect(pool.ended).toBe(false);
    } finally {
      await pool.end().catch(() => undefined);
    }
  });

  it("查询与事务 reject 不被监听器吞掉", async (ctx) => {
    if (!requireRealDatabase(ctx)) return;

    vi.spyOn(console, "error").mockImplementation(() => undefined);
    const { db, pool } = createPlatformDb(REAL_URL);
    try {
      // 先制造一次空闲连接回收事件：监听器不得改变之后的错误传播。
      expect(() => pool.emit("error", TERMINATED)).not.toThrow();

      await expect(pool.query("SELECT * FROM __weave_missing_table__")).rejects.toThrow(
        /__weave_missing_table__/,
      );
      await expect(
        db.transaction(async (tx) => {
          await tx.execute(sql`SELECT broken syntax from`);
        }),
      ).rejects.toThrow();
      // 事务失败后连接仍可用，说明监听器没有把池带坏。
      const result = await pool.query<{ one: number }>("SELECT 1 AS one");
      expect(result.rows[0]?.one).toBe(1);
    } finally {
      await pool.end().catch(() => undefined);
    }
  });
});
