import {
  Inject,
  Injectable,
  Logger,
  OnApplicationBootstrap,
  OnApplicationShutdown,
} from "@nestjs/common";
import { isProductionLike, isTestEnv } from "@weave-order/schema";
import { tenants, withTenantSession } from "@weave-order/db";
import { inArray } from "drizzle-orm";
import { ShareDeliveryService } from "../kernel/share-delivery.service";
import type { DeliveryErrorCode, DeliveryRoundResult } from "../kernel/share-delivery.service";
import { AppDatabaseProvider, DatabaseProvider } from "./database.provider";
import { loadEnv } from "./env";
import type { Env } from "./env";

/**
 * worker 定时器的准入判定。
 *
 * 显式配置优先；缺省按运行形态：生产态（非测试环境）启动，其余不启动。
 */
export function shareDeliveryWorkerEnabled(env: Env): boolean {
  if (env.SHARE_DELIVERY_WORKER === "1") return true;
  if (env.SHARE_DELIVERY_WORKER === "0") return false;
  return isProductionLike(env) && !isTestEnv(env);
}

/**
 * 客户留言投递的后台 worker。
 *
 * 投递链的前段（客户留言 → 投递行）由公开页同事务落库；后段
 * （投递行 → 事项时间线 / 业务员收件箱）由这里推进。
 *
 * 跨租户口径：
 * - 租户清单用 owner 连接读（控制面目录查询，与控制面对账同一条路径）；
 * - **所有业务读写都在租户会话里**——每个租户借一条业务连接、设 `app.tenant_id`，
 *   于是 RLS 照常生效：worker 只能看见自己这一租户的投递行。
 *   绝不用 owner 连接写业务表。
 *
 * 随 API 进程启动，每 30s 跑一轮；也可由 `pnpm deliver:messages` 单独跑一轮。
 */
@Injectable()
export class ShareDeliveryWorker implements OnApplicationBootstrap, OnApplicationShutdown {
  private readonly logger = new Logger(ShareDeliveryWorker.name);
  private timer: ReturnType<typeof setInterval> | null = null;
  private running = false;

  constructor(
    @Inject(DatabaseProvider) private readonly database: DatabaseProvider,
    @Inject(AppDatabaseProvider) private readonly appDatabase: AppDatabaseProvider,
  ) {}

  onApplicationBootstrap(): void {
    const env = loadEnv();
    if (!shareDeliveryWorkerEnabled(env)) {
      // 本地 dev / 测试不启动：后台线程会在集成测试跑到一半时把投递行改成
      // `DELIVERED`，让「投递行仍是 PENDING」这类断言变飘。
      // 需要投递时用 `pnpm deliver:messages` 手动跑一轮，或显式设 SHARE_DELIVERY_WORKER=1。
      this.logger.log("客户留言投递 worker 未启动（SHARE_DELIVERY_WORKER 未开启）");
      return;
    }
    // 首轮延迟 5s，避免与启动期的迁移/健康检查争抢连接。
    this.timer = setInterval(() => void this.safeRunOnce(), 30_000);
    setTimeout(() => void this.safeRunOnce(), 5_000);
  }

  onApplicationShutdown(): void {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
  }

  /** 供脚本与定时器共用；串行执行避免多轮重叠。 */
  async safeRunOnce(): Promise<DeliveryRoundResult | null> {
    if (this.running) return null;
    this.running = true;
    try {
      return await this.runOnce();
    } catch (error) {
      this.logger.error("留言投递轮次异常", error instanceof Error ? error.stack : String(error));
      return null;
    } finally {
      this.running = false;
    }
  }

  async runOnce(): Promise<DeliveryRoundResult> {
    const total: DeliveryRoundResult = { attempted: 0, delivered: 0, failed: 0, dead: 0 };
    for (const tenantId of await this.listActiveTenantIds()) {
      const round = await withTenantSession(this.appDatabase.pool, tenantId, (db) =>
        new ShareDeliveryService(db, tenantId).runRound({
          onDead: (job, code) => this.alertDead(tenantId, job, code),
        }),
      );
      total.attempted += round.attempted;
      total.delivered += round.delivered;
      total.failed += round.failed;
      total.dead += round.dead;
    }
    if (total.attempted > 0) {
      this.logger.log(
        `share-delivery: attempted=${total.attempted} delivered=${total.delivered} ` +
          `failed=${total.failed} dead=${total.dead}`,
      );
    }
    return total;
  }

  /** 在跑的租户清单（控制面目录查询，owner 连接只读）。 */
  private async listActiveTenantIds(): Promise<string[]> {
    const rows = await this.database.handle.db
      .select({ id: tenants.id })
      .from(tenants)
      .where(inArray(tenants.status, ["ACTIVE", "TRIAL"]));
    return rows.map((row) => row.id);
  }

  /**
   * 死信告警：投递退避耗尽转 `DEAD`，留言事实不会丢，但业务员收件箱里看不到它，
   * 需要人工介入。配置了 webhook 就发，否则至少留下结构化 error 日志。
   */
  private alertDead(
    tenantId: string,
    job: { id: string; eventId: string; shareId: string; assigneeId: string },
    code: DeliveryErrorCode,
  ): void {
    const line =
      `[share-delivery] 死信：租户 ${tenantId} 的客户留言连续投递失败，需人工介入` +
      `（eventId=${job.eventId} shareId=${job.shareId} 收件人=${job.assigneeId} 失败码=${code}）`;
    this.logger.error(line);
    const env = loadEnv();
    if (!env.NOTIFY_WEBHOOK_URL) return;
    void fetch(env.NOTIFY_WEBHOOK_URL, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        ...(env.NOTIFY_TOKEN ? { Authorization: `Bearer ${env.NOTIFY_TOKEN}` } : {}),
      },
      body: JSON.stringify({
        channel: "email",
        to: "ops@weaveorder.cn",
        subject: "客户留言投递死信告警",
        text: line,
      }),
      signal: AbortSignal.timeout(5000),
    }).catch((error) => this.logger.warn("死信告警发送失败", String(error)));
  }
}
