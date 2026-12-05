import { drizzle } from "drizzle-orm/node-postgres";
import type { NodePgDatabase } from "drizzle-orm/node-postgres";
import { Pool } from "pg";
import * as schema from "./schema";

/**
 * 连接池 + Drizzle 实例。
 *
 * 只允许 apps/api/src/kernel 与 packages/db 自身引用本模块；
 * apps/api/src/tools、agent、approval 由 ESLint 禁止 import（边界测试锁定）。
 */
export function createDb(connectionString: string) {
  const pool = new Pool({ connectionString, max: 10 });
  // pg 把「服务端主动终止空闲连接」（admin shutdown、pg_terminate_backend、
  // DROP DATABASE ... WITH (FORCE)）路由到池的 'error' 事件。EventEmitter 对
  // 没有监听器的 'error' 会直接把它抛成进程级 unhandled error——一次后台连接
  // 回收就能打断整个 API 进程，或让整条 verify 作业假红（WAN-308）。
  //
  // 这里只记录，不改语义：池的 'error' 只描述「空闲（未在跑查询的）连接被服务端
  // 回收」这一件与调用方无关的事实；查询路径的失败完全不受影响——每次 query
  // 仍各自 reject，连接失败也仍 reject，监听器不吞任何查询错误。
  pool.on("error", (error) => {
    const code = (error as { code?: string }).code ?? "-";
    console.error(`[db] 连接池空闲连接被服务端终止（${code}）：${error.message}`);
  });
  return { db: drizzle(pool, { schema }), pool };
}

/** 既可以是连接池上的实例，也可以是租户会话（单连接）上的实例。 */
export type Db = NodePgDatabase<typeof schema>;
export type DbHandle = ReturnType<typeof createDb>;
export type Tx = Parameters<Parameters<Db["transaction"]>[0]>[0];
