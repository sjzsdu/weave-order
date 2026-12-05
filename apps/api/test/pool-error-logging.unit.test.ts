import { Logger } from "@nestjs/common";
import { attachPoolErrorLogger, createDb } from "@weave-order/db";
import { Pool } from "pg";
import { afterEach, describe, expect, it, vi } from "vitest";
import { AppDatabaseProvider } from "../src/platform/database.provider";

/**
 * 连接池 `error` 监听（WAN-311）。
 *
 * 不连数据库：`Pool` 构造是惰性的，`emit("error")` 也不需要真实连接。
 * 断言的正是根因不变量——「池上必须有 error 监听器」，没有监听器时 EventEmitter
 * 会把 `error` 抛成进程级 unhandled error（下面第一条用例就是对照组）。
 */

const SECRET_URL = "postgres://weave_app:s3cr3t@127.0.0.1:1/weave_order";

/** 与 PG 主备切换 / pg_terminate_backend 实际抛出的形状一致。 */
const TERMINATED = Object.assign(new Error("terminating connection due to administrator command"), {
  code: "57P01",
});

describe("连接池 error 监听", () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("对照组：裸 Pool 没有监听器时 emit('error') 会抛出", () => {
    const pool = new Pool({ connectionString: SECRET_URL, max: 1 });
    expect(pool.listenerCount("error")).toBe(0);
    expect(() => pool.emit("error", TERMINATED)).toThrow(/administrator command/);
    void pool.end();
  });

  it("createDb 的池挂上监听器：emit 不抛，日志只含 code 与 message", async () => {
    const logged: string[] = [];
    vi.spyOn(console, "error").mockImplementation((message: unknown) => {
      logged.push(String(message));
    });

    const { pool } = createDb(SECRET_URL);
    expect(pool.listenerCount("error")).toBeGreaterThanOrEqual(1);
    expect(() => pool.emit("error", TERMINATED)).not.toThrow();

    expect(logged).toHaveLength(1);
    expect(logged[0]).toContain("57P01");
    expect(logged[0]).toContain("administrator command");
    expect(logged[0]).not.toContain("s3cr3t");
    expect(logged[0]).not.toContain("postgres://");

    await pool.end();
  });

  it("AppDatabaseProvider 业务池挂上监听器，日志走 Nest Logger 且不泄漏连接串", async () => {
    const warn = vi.spyOn(Logger.prototype, "warn").mockImplementation(() => undefined);
    const original = { ...process.env };
    process.env.NODE_ENV = "development";
    process.env.AUTH_MODE = "dev";
    process.env.DATABASE_URL = SECRET_URL;
    process.env.APP_DATABASE_URL = SECRET_URL;
    delete process.env.WEAVE_ENV;

    const provider = new AppDatabaseProvider();
    try {
      expect(provider.pool.listenerCount("error")).toBeGreaterThanOrEqual(1);
      expect(() => provider.pool.emit("error", TERMINATED)).not.toThrow();

      expect(warn).toHaveBeenCalledTimes(1);
      const [firstCall] = warn.mock.calls;
      const message = String(firstCall?.[0] ?? "");
      expect(message).toContain("57P01");
      expect(message).toContain("administrator command");
      expect(message).not.toContain("s3cr3t");
      expect(message).not.toContain("postgres://");
    } finally {
      await provider.onApplicationShutdown();
      process.env = original;
    }
  });

  it("非 Error 形状的 error 也不会让日志抛异常", async () => {
    const logged: string[] = [];
    vi.spyOn(console, "error").mockImplementation((message: unknown) => {
      logged.push(String(message));
    });

    const pool = new Pool({ connectionString: SECRET_URL, max: 1 });
    attachPoolErrorLogger(pool);
    // pg 的类型签名是 Error，但运行时可能收到字符串（驱动/代理层）。
    expect(() => pool.emit("error", "boom")).not.toThrow();
    expect(logged).toHaveLength(1);
    expect(logged[0]).toContain("boom");
    expect(logged[0]).toContain("（-）");

    await pool.end();
  });
});
