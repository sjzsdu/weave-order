import { drizzle } from "drizzle-orm/node-postgres";
import type { NodePgDatabase } from "drizzle-orm/node-postgres";
import { Pool } from "pg";
import * as schema from "./schema";

export interface PlatformPoolErrorLoggerOptions {
  /** 日志里的池名称。默认「控制面连接池」。 */
  label?: string;
  /** 日志出口。默认 `console.error`。 */
  log?: (message: string) => void;
}

function defaultLog(message: string): void {
  console.error(message);
}

/**
 * 给控制面连接池挂上 `error` 监听器（WAN-313）。
 *
 * 主备切换、admin shutdown、`pg_terminate_backend`、`DROP DATABASE ... WITH (FORCE)`
 * 都会终止空闲连接；pg 把这件事路由到池的 `error` 事件。EventEmitter 对没有监听器的
 * `error` 直接抛成进程级 unhandled error，于是长驻的 `apps/platform-api` 进程被一次
 * 后台连接回收带走。
 *
 * 只记录，不改语义：不重连、不改池状态、不吞查询/事务 reject（每次 query 仍各自 reject，
 * 连接失败也仍 reject；池在下次 query 时自建新连接）。
 *
 * 日志只含 code 与 message，绝不含连接串（连接串里带密码）、用户名或库名。
 *
 * 与 `packages/db/src/pool-errors.ts` 同口径但独立实现：控制面与业务库物理分离，
 * 不接受 `control-db → @weave-order/db` 的反向依赖。
 */
export function attachPlatformPoolErrorLogger(
  pool: Pool,
  options: PlatformPoolErrorLoggerOptions = {},
): void {
  const { label = "控制面连接池", log = defaultLog } = options;
  pool.on("error", (error: unknown) => {
    const code = (error as { code?: string } | null | undefined)?.code ?? "-";
    const message = error instanceof Error ? error.message : String(error);
    log(`[platform-db] ${label}空闲连接被服务端终止（${code}）：${message}`);
  });
}

/**
 * 控制面连接：独立数据库（默认 weave_platform），与租户业务库无任何共享连接。
 * 只允许 apps/platform-api 引用；apps/api 不 import 本模块（隔离测试会守住）。
 */
export function createPlatformDb(connectionString: string) {
  const pool = new Pool({ connectionString, max: 10 });
  attachPlatformPoolErrorLogger(pool);
  return { db: drizzle(pool, { schema }), pool };
}

export type PlatformDb = NodePgDatabase<typeof schema>;
export type PlatformDbHandle = ReturnType<typeof createPlatformDb>;
