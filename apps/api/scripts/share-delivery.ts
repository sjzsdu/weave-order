import "reflect-metadata";
import { AppDatabaseProvider, DatabaseProvider } from "../src/platform/database.provider";
import { ShareDeliveryWorker } from "../src/platform/share-delivery.worker";

/**
 * 单轮客户留言投递（供 cron 每分钟跑一次，兜底 API 进程内的定时器）。
 *
 *   pnpm deliver:messages
 *
 * 与 API 进程内的 ShareDeliveryWorker 共用同一套逻辑；多处同时运行安全——
 * 领取在事务内 `FOR UPDATE SKIP LOCKED` 并写下租约，同一行在租约窗口内只会被
 * 一个消费者持有；投影写入再按 `(tenant_id, event_id)` 幂等兜一层。
 * 因此重复运行不会让 `attempts`、`delivered`/`failed` 计数翻倍。
 */
async function main(): Promise<void> {
  const database = new DatabaseProvider();
  const appDatabase = new AppDatabaseProvider();
  try {
    // 业务连接的角色检查：生产必须是 weave_app（无 BYPASSRLS），否则直接拒绝。
    await appDatabase.onApplicationBootstrap();
    const worker = new ShareDeliveryWorker(database, appDatabase);
    const result = await worker.runOnce();
    console.log(
      `✔ share-delivery: attempted=${result.attempted} delivered=${result.delivered} ` +
        `failed=${result.failed} dead=${result.dead}`,
    );
  } finally {
    await appDatabase.onApplicationShutdown();
    await database.onApplicationShutdown();
  }
}

void main().catch((error: unknown) => {
  console.error("✖ share-delivery 失败：", error instanceof Error ? error.message : error);
  process.exitCode = 1;
});
