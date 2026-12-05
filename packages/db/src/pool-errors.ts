import type { Pool } from "pg";

export interface PoolErrorLoggerOptions {
  /** 日志里的池名称，用于区分控制面 / 业务池。默认「连接池」。 */
  label?: string;
  /** 日志出口。默认 `console.error`；Nest 侧可传入 `Logger`。 */
  log?: (message: string) => void;
}

function defaultLog(message: string): void {
  console.error(message);
}

/**
 * 给 pg 连接池挂上 `error` 监听器。
 *
 * pg 把「服务端主动终止空闲连接」（admin shutdown、主备切换、pg_terminate_backend、
 * DROP DATABASE ... WITH (FORCE)）路由到池的 `error` 事件。EventEmitter 对没有监听器的
 * `error` 会直接抛成进程级 unhandled error：一次后台连接回收就能打断整个 API 进程，
 * 或让整条 verify 作业假红（WAN-308 / WAN-311）。
 *
 * 只记录，不改语义：池的 `error` 只描述「空闲（未在跑查询的）连接被服务端回收」
 * 这一件与调用方无关的事实。查询路径不受影响——每次 query 仍各自 reject，连接失败
 * 也仍 reject，监听器不吞任何查询错误；也不做重连，池在下次 query 时自建新连接。
 *
 * 日志只含 code 与 message，绝不含连接串（连接串里带密码）。
 */
export function attachPoolErrorLogger(pool: Pool, options: PoolErrorLoggerOptions = {}): void {
  const { label = "连接池", log = defaultLog } = options;
  pool.on("error", (error: unknown) => {
    const code = (error as { code?: string } | null | undefined)?.code ?? "-";
    const message = error instanceof Error ? error.message : String(error);
    log(`[db] ${label}空闲连接被服务端终止（${code}）：${message}`);
  });
}
