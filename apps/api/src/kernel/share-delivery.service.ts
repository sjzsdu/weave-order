import {
  customers,
  items,
  itemTimelineEvents,
  quoteShareEvents,
  quoteShareMessageOutbox,
  quoteShares,
  quotes,
} from "@weave-order/db";
import type { Db } from "@weave-order/db";
import { InboxMessage, ItemTimelineEvent } from "@weave-order/schema";
import { and, asc, desc, eq, inArray, isNull, sql } from "drizzle-orm";
import type { KernelContext } from "./audit";
import { requireHumanWithCapability } from "./capability-gate";
import { KernelError } from "./errors";
import { toIso, toIsoOrNull } from "./mappers";

/**
 * 客户留言投递的消费端（契约 C-001 v7「客户留言投递」）。
 *
 * 投递分两段：客户提交留言时同事务落 `quote_share_message_outbox`，
 * 这里负责**后段**——领取投递行、按 `share → quote → item` 路由、
 * 追加一行投影到 `item_timeline_events`，成功后回写投递行 `DELIVERED`。
 *
 * 四条铁律：
 * - **只追加、幂等**：投影写入用 `ON CONFLICT (tenant_id, event_id) DO NOTHING`，
 *   崩溃重投或重复领取都不会产生第二条时间线记录。
 * - **同一行只被一个消费者持有**：领取在事务内 `FOR UPDATE SKIP LOCKED` 并写下租约
 *   （复用 `next_attempt_at`），同一租约窗口内另一个消费者看不到这批行；
 *   API 进程内定时器与 `pnpm deliver:messages` 因此可以并存而不会重复计次。
 * - **失败不删不改**：投递失败只退避重试，不改投影事实、不删任何行；
 *   退避耗尽转 `DEAD` 并告警，客户回执不受影响。
 * - **收件箱只认 `DELIVERED`**：投影行先入库、投递行后回写 `DELIVERED`，
 *   两者不在同一事务，崩溃窗口内可能已有投影行而投递行仍是 `PENDING`。
 *   因此**任何读路径都必须 JOIN 投递队列并过滤 `status='DELIVERED'`**，
 *   不允许绕过投递状态直查投影表当作收件箱。
 */

/** 投影来源；当前仅「客户留言」一种。 */
const PROJECTION_SOURCE = "QUOTE_SHARE_QUESTION";

/** 退避耗尽即转 `DEAD`：连续 6 次失败后不再自动重试，需要人工介入。 */
export const DELIVERY_MAX_ATTEMPTS = 6;
/** 退避基数（毫秒）：attempt=1 → 1 分钟，2 → 5 分钟，3 → 25 分钟…… */
export const DELIVERY_BACKOFF_BASE_MS = 60_000;
/** 单轮领取上限；与控制面 outbox worker 同量级。 */
export const DELIVERY_BATCH_LIMIT = 50;

/**
 * 领取租约（毫秒）：领取成功即把 `next_attempt_at` 推到「租约到期」时刻，
 * 第二个消费者在同一窗口内看不到这些行。
 *
 * 复用既有列的语义（`next_attempt_at` = 「下次可以尝试的时间」），零 schema 变更。
 * 时长被两条边界夹住：
 * - **大于单轮批次的最长处理时间**：一批最多 `DELIVERY_BATCH_LIMIT`(50) 行，每行两次
 *   写库往返（投影 insert + 回写），本地实测单轮 5 行在百毫秒量级；30 s 留出两个
 *   数量级余量，正常轮次不会把租约跑到过期。
 * - **不大于退避下界** `DELIVERY_BACKOFF_BASE_MS`(60 s)：失败回写的
 *   `next_attempt_at = at + 60 s × 5^(attempts-1)` 一定晚于租约到期，
 *   租约不会被退避时间「追尾」提前放开。
 *
 * 崩溃语义：消费者在轮次中途死掉时行停在租约上（行锁随连接断开释放、租约留下），
 * 最多 30 s（与 worker 的 30 s 间隔同量级）后被下一轮重新领取。
 * 租约偶尔超时（单轮跑到 30 s 以上）时退化为「两个消费者各投影一次」——
 * `ON CONFLICT DO NOTHING` 保证投影仍只有一行，`markDelivered` 的 `status='PENDING'`
 * 条件让后到的一次不计数，代价只是一次多余写入，不是错账。
 */
export const DELIVERY_CLAIM_LEASE_MS = 30_000;

/**
 * 租约到期时刻的 SQL 表达式：`now() + 租约`。
 *
 * 用库时钟算，不用进程时钟——领取与「能不能领取」两端都读同一个时钟，
 * 主机的时钟漂移不会把租约窗口算错。
 */
function claimLeaseExpiry() {
  return sql`now() + ${DELIVERY_CLAIM_LEASE_MS}::int * interval '1 millisecond'`;
}

/**
 * 机器可读失败码。
 *
 * `last_error` 列是 `varchar(500)`，存的是**码**而不是人话：
 * 运维按码聚合告警，细节跟在 `:` 后面，便于人看。
 */
export type DeliveryErrorCode =
  /** 分享链接已不在（正常路径不该发生）。 */
  | "ROUTE_SHARE_NOT_FOUND"
  /** 报价已不在（正常路径不该发生）。 */
  | "ROUTE_QUOTE_NOT_FOUND"
  /** 留言事实已不在（正常路径不该发生）。 */
  | "ROUTE_FACT_NOT_FOUND"
  /** 投影行写入失败（外键冲突、连接异常等）。 */
  | "PROJECTION_INSERT_FAILED";

/** 把失败码与细节拼成机器可读串：`CODE` 或 `CODE:detail`。 */
export function formatDeliveryError(code: DeliveryErrorCode, detail?: string | null): string {
  const suffix = detail ? `:${detail}` : "";
  return `${code}${suffix}`.slice(0, 500);
}

export interface DeliveryRoundResult {
  /** 本轮领取到的投递行数。 */
  attempted: number;
  /** 投影写入成功并回写 `DELIVERED` 的行数。 */
  delivered: number;
  /** 失败但仍在退避重试的行数。 */
  failed: number;
  /** 退避耗尽转 `DEAD` 的行数。 */
  dead: number;
}

export interface ShareDeliveryOptions {
  /** 单轮领取上限。 */
  limit?: number;
  /** 退避耗尽阈值；超过即转 `DEAD`。 */
  maxAttempts?: number;
  /** 退避基数（毫秒）。 */
  backoffBaseMs?: number;
  /** 时钟注入，便于测试断言退避时间。 */
  now?: () => Date;
  /** 转 `DEAD` 时的告警回调。 */
  onDead?: (
    job: { id: string; eventId: string; shareId: string; assigneeId: string },
    error: DeliveryErrorCode,
  ) => void;
}

/** 一条待投递的队列行（领取结果）。 */
interface ClaimedDelivery {
  id: string;
  eventId: string;
  shareId: string;
  customerId: string;
  assigneeId: string;
  lineIndex: number | null;
  attempts: number;
}

/** 路由结果：`share → quote → item` 与留言事实时间都已解析出来。 */
interface ResolvedRoute extends ClaimedDelivery {
  /** 分享链接行是否还在。 */
  shareFound: boolean;
  /** 报价行是否还在。 */
  quoteFound: boolean;
  /** 留言事实行是否还在。 */
  factFound: boolean;
  /** 事项挂载点；报价没有 itemId 时为 null。 */
  itemId: string | null;
  /** `QUESTION_ASKED` 的事实时间；投影行的 `created_at` 用它，不用落库时间。 */
  factCreatedAt: Date | null;
}

/**
 * 路由三缺一时的失败码：先看分享链接，再看报价，最后看留言事实。
 * 返回 null 表示路由完好，可以写投影。
 */
function routeFailureCode(route: ResolvedRoute): DeliveryErrorCode | null {
  if (!route.shareFound) return "ROUTE_SHARE_NOT_FOUND";
  if (!route.quoteFound) return "ROUTE_QUOTE_NOT_FOUND";
  if (!route.factFound || !route.factCreatedAt) return "ROUTE_FACT_NOT_FOUND";
  return null;
}

const projectionColumns = {
  id: itemTimelineEvents.id,
  tenantId: itemTimelineEvents.tenantId,
  eventId: itemTimelineEvents.eventId,
  itemId: itemTimelineEvents.itemId,
  shareId: itemTimelineEvents.shareId,
  customerId: itemTimelineEvents.customerId,
  assigneeId: itemTimelineEvents.assigneeId,
  lineIndex: itemTimelineEvents.lineIndex,
  source: itemTimelineEvents.source,
  createdAt: itemTimelineEvents.createdAt,
  handledAt: itemTimelineEvents.handledAt,
  handledBy: itemTimelineEvents.handledBy,
};

function toItemTimelineEvent(row: {
  id: string;
  tenantId: string;
  eventId: string;
  itemId: string | null;
  shareId: string;
  customerId: string;
  assigneeId: string;
  lineIndex: number | null;
  source: string;
  createdAt: Date;
  handledAt: Date | null;
  handledBy: string | null;
}): ItemTimelineEvent {
  return ItemTimelineEvent.parse({
    id: row.id,
    tenantId: row.tenantId,
    eventId: row.eventId,
    itemId: row.itemId,
    shareId: row.shareId,
    customerId: row.customerId,
    assigneeId: row.assigneeId,
    lineIndex: row.lineIndex,
    source: row.source,
    createdAt: toIso(row.createdAt),
    handledAt: toIsoOrNull(row.handledAt),
    handledBy: row.handledBy,
  });
}

/**
 * 从留言事件的 `meta` 取正文。
 *
 * `meta` 是 jsonb，历史行与坏数据都可能不是对象；收件箱读路径宁可用空串，
 * 也不能因为一行脏 meta 让整个列表 500（正文缺失只影响展示，事实仍在）。
 */
function messageTextOf(meta: unknown): string {
  if (meta === null || typeof meta !== "object" || Array.isArray(meta)) return "";
  const value = (meta as Record<string, unknown>).message;
  return typeof value === "string" ? value : "";
}

export class ShareDeliveryService {
  constructor(
    private readonly db: Db,
    private readonly tenantId: string,
  ) {}

  /**
   * 跑一轮投递。
   *
   * 逐条处理：单条失败不影响其余行。返回的计数可直接打日志或告警。
   */
  async runRound(options: ShareDeliveryOptions = {}): Promise<DeliveryRoundResult> {
    const limit = options.limit ?? DELIVERY_BATCH_LIMIT;
    const maxAttempts = options.maxAttempts ?? DELIVERY_MAX_ATTEMPTS;
    const backoffBaseMs = options.backoffBaseMs ?? DELIVERY_BACKOFF_BASE_MS;
    const now = options.now ?? (() => new Date());
    const result: DeliveryRoundResult = { attempted: 0, delivered: 0, failed: 0, dead: 0 };

    const claimed = await this.claimDue(limit);
    if (claimed.length === 0) return result;

    const routes = await this.resolveRoutes(claimed);
    const routeById = new Map(routes.map((route) => [route.id, route]));

    for (const job of claimed) {
      result.attempted += 1;
      const route = routeById.get(job.id);
      if (!route) {
        // 领取到之后这行就没了（并发删除）：按投递行丢失处理。
        await this.recordFailure(
          job,
          "ROUTE_SHARE_NOT_FOUND",
          null,
          maxAttempts,
          backoffBaseMs,
          now(),
          options,
          result,
        );
        continue;
      }
      const routeError = routeFailureCode(route);
      if (routeError) {
        await this.recordFailure(
          job,
          routeError,
          null,
          maxAttempts,
          backoffBaseMs,
          now(),
          options,
          result,
        );
        continue;
      }
      try {
        await this.project(route);
        if (await this.markDelivered(job.id, now())) result.delivered += 1;
      } catch (error) {
        await this.recordFailure(
          job,
          "PROJECTION_INSERT_FAILED",
          error instanceof Error ? error.message : String(error),
          maxAttempts,
          backoffBaseMs,
          now(),
          options,
          result,
        );
      }
    }
    return result;
  }

  /**
   * 记一次投递失败：回写次数与退避，并更新本轮计数。
   *
   * 退避耗尽即转 `DEAD` 并告警——需要人工介入，不允许再自动重试。
   */
  private async recordFailure(
    job: ClaimedDelivery,
    code: DeliveryErrorCode,
    detail: string | null,
    maxAttempts: number,
    backoffBaseMs: number,
    at: Date,
    options: ShareDeliveryOptions,
    result: DeliveryRoundResult,
  ): Promise<void> {
    const dead = await this.markFailure(job, code, detail, maxAttempts, backoffBaseMs, at);
    if (dead) {
      result.dead += 1;
      options.onDead?.(
        { id: job.id, eventId: job.eventId, shareId: job.shareId, assigneeId: job.assigneeId },
        code,
      );
      return;
    }
    result.failed += 1;
  }

  /**
   * 领取到期待投的投递行（原子领取 + 租约）。
   *
   * 三件事在同一个事务里完成：
   * 1. `SELECT … FOR UPDATE SKIP LOCKED`：锁定这一批行；第二个消费者撞上锁时
   *    直接跳过（不排队、不阻塞），绝不会认领到同一行；
   * 2. 把锁到的行 `next_attempt_at` 推到「租约到期」（`now() + 租约`）：事务提交、
   *    行锁释放之后，第二个消费者再查这一批行时时间条件已不满足——租约接手保护。
   *    行锁与租约在同一事务里写下，提交前后没有空窗。
   * 3. 两个时间点都取**数据库时钟**（SQL 的 `now()`）：租约的作用是跨进程互斥，
   *    API 容器与 cron 主机之间存在时钟漂移，用各自的进程时钟写/读租约会让
   *    「写入方以为还没到期、读取方以为已经到期」；退避时间沿用应用时钟
   *    （`now` 注入，测试断言用），但会不会被领取一律以库时钟为准。
   *
   * 过滤条件与 outbox 索引 `(tenant_id, status, next_attempt_at)` 对齐：
   * `(租户, 状态)` 收窄后由索引条目自己过滤时间（与本文件既有口径一致）。
   */
  private async claimDue(limit: number): Promise<ClaimedDelivery[]> {
    return this.db.transaction(async (tx) => {
      const rows = await tx
        .select({
          id: quoteShareMessageOutbox.id,
          eventId: quoteShareMessageOutbox.eventId,
          shareId: quoteShareMessageOutbox.shareId,
          customerId: quoteShareMessageOutbox.customerId,
          assigneeId: quoteShareMessageOutbox.assigneeId,
          lineIndex: quoteShareMessageOutbox.lineIndex,
          attempts: quoteShareMessageOutbox.attempts,
        })
        .from(quoteShareMessageOutbox)
        .where(
          and(
            eq(quoteShareMessageOutbox.tenantId, this.tenantId),
            eq(quoteShareMessageOutbox.status, "PENDING"),
            sql`${quoteShareMessageOutbox.nextAttemptAt} <= now()`,
          ),
        )
        .orderBy(asc(quoteShareMessageOutbox.nextAttemptAt))
        .limit(limit)
        .for("update", { skipLocked: true });
      if (rows.length === 0) return [];

      await tx
        .update(quoteShareMessageOutbox)
        .set({ nextAttemptAt: claimLeaseExpiry() })
        .where(
          and(
            eq(quoteShareMessageOutbox.tenantId, this.tenantId),
            inArray(
              quoteShareMessageOutbox.id,
              rows.map((row) => row.id),
            ),
          ),
        );
      return rows;
    });
  }

  /**
   * 解析路由：`share → quote → item` 与留言事实时间。
   *
   * 用 LEFT JOIN 而不是逐行查询：一轮查询解出全部投递行的路由，
   * 缺哪一环也能从各表自己的主键是否为 NULL 直接读出来，
   * 失败码才说得准（`ROUTE_SHARE_NOT_FOUND` 还是 `ROUTE_QUOTE_NOT_FOUND`）。
   */
  private async resolveRoutes(claimed: ClaimedDelivery[]): Promise<ResolvedRoute[]> {
    if (claimed.length === 0) return [];
    const rows = await this.db
      .select({
        id: quoteShareMessageOutbox.id,
        eventId: quoteShareMessageOutbox.eventId,
        shareId: quoteShareMessageOutbox.shareId,
        customerId: quoteShareMessageOutbox.customerId,
        assigneeId: quoteShareMessageOutbox.assigneeId,
        lineIndex: quoteShareMessageOutbox.lineIndex,
        attempts: quoteShareMessageOutbox.attempts,
        shareRowId: quoteShares.id,
        quoteRowId: quotes.id,
        factRowId: quoteShareEvents.id,
        itemId: quotes.itemId,
        factCreatedAt: quoteShareEvents.createdAt,
      })
      .from(quoteShareMessageOutbox)
      .leftJoin(
        quoteShares,
        and(
          eq(quoteShares.id, quoteShareMessageOutbox.shareId),
          eq(quoteShares.tenantId, quoteShareMessageOutbox.tenantId),
        ),
      )
      .leftJoin(
        quotes,
        and(
          eq(quotes.id, quoteShares.quoteId),
          eq(quotes.tenantId, quoteShareMessageOutbox.tenantId),
        ),
      )
      .leftJoin(
        quoteShareEvents,
        and(
          eq(quoteShareEvents.id, quoteShareMessageOutbox.eventId),
          eq(quoteShareEvents.tenantId, quoteShareMessageOutbox.tenantId),
        ),
      )
      .where(
        inArray(
          quoteShareMessageOutbox.id,
          claimed.map((job) => job.id),
        ),
      );

    return rows.map((row) => ({
      id: row.id,
      eventId: row.eventId,
      shareId: row.shareId,
      customerId: row.customerId,
      assigneeId: row.assigneeId,
      lineIndex: row.lineIndex,
      attempts: row.attempts,
      shareFound: row.shareRowId !== null,
      quoteFound: row.quoteRowId !== null,
      factFound: row.factRowId !== null,
      itemId: row.itemId,
      factCreatedAt: row.factCreatedAt,
    }));
  }

  /**
   * 追加投影行。
   *
   * `ON CONFLICT (tenant_id, event_id) DO NOTHING`：同一 `event_id` 重复投递只留一行。
   * `created_at` 取留言事实时间而非落库时间——批量补投时同一批留言的时间线
   * 不应该塌成一格。
   */
  private async project(route: ResolvedRoute): Promise<void> {
    // 事实时间先落到局部变量：闭包里对 `route.factCreatedAt` 的收窄不成立。
    const factCreatedAt = route.factCreatedAt;
    if (!factCreatedAt) {
      throw new Error("ROUTE_FACT_NOT_FOUND");
    }
    await this.db.transaction(async (tx) => {
      await tx
        .insert(itemTimelineEvents)
        .values({
          tenantId: this.tenantId,
          eventId: route.eventId,
          itemId: route.itemId,
          shareId: route.shareId,
          customerId: route.customerId,
          assigneeId: route.assigneeId,
          lineIndex: route.lineIndex,
          source: PROJECTION_SOURCE,
          createdAt: factCreatedAt,
        })
        .onConflictDoNothing({
          target: [itemTimelineEvents.tenantId, itemTimelineEvents.eventId],
        });
    });
  }

  /**
   * 投影落库成功后回写投递行 `DELIVERED`。
   *
   * `next_attempt_at` 回写成投递时刻：领取时写下的租约到期时间对一条已投递的行
   * 没有意义，留着只会让「崩溃窗口 / 手工退回 PENDING」的行白等一个租约才重新可投。
   *
   * 条件带 `status='PENDING'`：租约万一超时、另一个消费者已经投完并回写时，
   * 后到的一次不再覆盖 `delivered_at`；返回是否真的由这次调用完成了状态迁移，
   * 调用方据此计数，避免 `delivered` 被两个消费者各记一次。
   */
  private async markDelivered(id: string, at: Date): Promise<boolean> {
    const updated = await this.db
      .update(quoteShareMessageOutbox)
      .set({ status: "DELIVERED", deliveredAt: at, lastError: null, nextAttemptAt: at })
      .where(
        and(
          eq(quoteShareMessageOutbox.id, id),
          eq(quoteShareMessageOutbox.tenantId, this.tenantId),
          eq(quoteShareMessageOutbox.status, "PENDING"),
        ),
      )
      .returning({ id: quoteShareMessageOutbox.id });
    return updated.length > 0;
  }

  /**
   * 记录一次投递失败：次数 +1、退避、写机器可读失败码。
   *
   * 只改仍处于 `PENDING` 的行：并发下另一轮已经投成功时，不允许把 `DELIVERED`
   * 退回 `PENDING` / `DEAD`。返回是否已耗尽退避（耗尽即转 `DEAD`）。
   */
  private async markFailure(
    job: ClaimedDelivery,
    code: DeliveryErrorCode,
    detail: string | null,
    maxAttempts: number,
    backoffBaseMs: number,
    at: Date,
  ): Promise<boolean> {
    const attempts = job.attempts + 1;
    const dead = attempts >= maxAttempts;
    const nextAttemptAt = new Date(at.getTime() + backoffBaseMs * 5 ** (attempts - 1));
    const updated = await this.db
      .update(quoteShareMessageOutbox)
      .set({
        status: dead ? "DEAD" : "PENDING",
        attempts,
        nextAttemptAt,
        lastError: formatDeliveryError(code, detail),
      })
      .where(
        and(
          eq(quoteShareMessageOutbox.id, job.id),
          eq(quoteShareMessageOutbox.tenantId, this.tenantId),
          eq(quoteShareMessageOutbox.status, "PENDING"),
        ),
      )
      .returning({ id: quoteShareMessageOutbox.id });
    return dead && updated.length > 0;
  }

  /**
   * 小织收件箱（读模型，无独立表、无独立屏幕）。
   *
   * 口径严格按契约：投影 JOIN 投递队列、`status='DELIVERED'`、
   * 收件人 = `assignee_id`、`handled_at IS NULL`、按事实时间倒序。
   *
   * JOIN 命中投递队列的 `UNIQUE(tenant_id, event_id)`，不会行放大；
   * 索引沿用投影表 `(tenant_id, assignee_id, handled_at, created_at)`。
   */
  async listInbox(assigneeId: string, limit = 50): Promise<ItemTimelineEvent[]> {
    const rows = await this.db
      .select(projectionColumns)
      .from(itemTimelineEvents)
      .innerJoin(
        quoteShareMessageOutbox,
        and(
          eq(quoteShareMessageOutbox.tenantId, itemTimelineEvents.tenantId),
          eq(quoteShareMessageOutbox.eventId, itemTimelineEvents.eventId),
        ),
      )
      .where(
        and(
          eq(itemTimelineEvents.tenantId, this.tenantId),
          eq(quoteShareMessageOutbox.status, "DELIVERED"),
          eq(itemTimelineEvents.assigneeId, assigneeId),
          isNull(itemTimelineEvents.handledAt),
        ),
      )
      .orderBy(desc(itemTimelineEvents.createdAt))
      .limit(limit);
    return rows.map((row) => toItemTimelineEvent(row));
  }

  /**
   * 收件箱读接口的完整行（`GET /api/messages/inbox`）。
   *
   * 与 `listInbox` 同一条 JOIN 口径，只多做三件事，都是**读**：
   * - JOIN 留言事件取 `meta.message`：正文唯一归属事件表，投影与投递表都不复制，
   *   所以不在读路径上把它抄进任何表；
   * - JOIN 客户与事项，给出「谁问的 / 跳到哪」的展示字段；
   * - 由服务端判定 `canHandle`（收件人本人 + `quote.write`），前端不推角色。
   *
   * 只返回当前 actor 自己的未处理行：收件行本就按 `assignee_id` 归属，
   * 不需要再做一次数据范围过滤，也不会把别人的留言读出来。
   */
  async listInboxMessages(ctx: KernelContext, limit = 50): Promise<InboxMessage[]> {
    requireHumanWithCapability(ctx, "quote.write", "查看收件箱需要报价写权限（quote.write）");
    const actorId = ctx.actor.id;
    const rows = await this.db
      .select({
        id: itemTimelineEvents.id,
        eventId: itemTimelineEvents.eventId,
        customerId: itemTimelineEvents.customerId,
        customerName: customers.name,
        itemId: itemTimelineEvents.itemId,
        itemStage: items.currentStage,
        lineIndex: itemTimelineEvents.lineIndex,
        message: quoteShareEvents.meta,
        createdAt: itemTimelineEvents.createdAt,
        handledAt: itemTimelineEvents.handledAt,
        assigneeId: itemTimelineEvents.assigneeId,
      })
      .from(itemTimelineEvents)
      .innerJoin(
        quoteShareMessageOutbox,
        and(
          eq(quoteShareMessageOutbox.tenantId, itemTimelineEvents.tenantId),
          eq(quoteShareMessageOutbox.eventId, itemTimelineEvents.eventId),
        ),
      )
      .innerJoin(
        quoteShareEvents,
        and(
          eq(quoteShareEvents.tenantId, itemTimelineEvents.tenantId),
          eq(quoteShareEvents.id, itemTimelineEvents.eventId),
        ),
      )
      .innerJoin(
        customers,
        and(
          eq(customers.tenantId, itemTimelineEvents.tenantId),
          eq(customers.id, itemTimelineEvents.customerId),
        ),
      )
      .leftJoin(
        items,
        and(
          eq(items.tenantId, itemTimelineEvents.tenantId),
          eq(items.id, itemTimelineEvents.itemId),
        ),
      )
      .where(
        and(
          eq(itemTimelineEvents.tenantId, this.tenantId),
          eq(quoteShareMessageOutbox.status, "DELIVERED"),
          eq(itemTimelineEvents.assigneeId, actorId),
          isNull(itemTimelineEvents.handledAt),
        ),
      )
      .orderBy(desc(itemTimelineEvents.createdAt))
      .limit(limit);

    return rows.map((row) =>
      InboxMessage.parse({
        id: row.id,
        eventId: row.eventId,
        customerId: row.customerId,
        customerName: row.customerName,
        itemId: row.itemId,
        itemStage: row.itemStage ?? null,
        lineIndex: row.lineIndex,
        message: messageTextOf(row.message),
        createdAt: toIso(row.createdAt),
        handledAt: toIsoOrNull(row.handledAt),
        // actor 已被 quote.write 放行，且列表只含自己的行，所以恒为 true；
        // 保留服务端判定，未来若放宽「代看」也不必让前端另算一遍所有权。
        canHandle: row.assigneeId === actorId,
      }),
    );
  }

  /**
   * 事项时间线：某事项上挂载的留言投影。
   *
   * 与收件箱同一条 JOIN 口径：投影里可能有「已写入但投递行仍是 `PENDING`」的
   * 崩溃窗口行，这类行不算投递给业务员看过，不进时间线。
   * 报价无 `itemId` 的留言 `item_id` 为 NULL，查不到任何事项时间线。
   */
  async listItemTimeline(itemId: string, limit = 50): Promise<ItemTimelineEvent[]> {
    const rows = await this.db
      .select(projectionColumns)
      .from(itemTimelineEvents)
      .innerJoin(
        quoteShareMessageOutbox,
        and(
          eq(quoteShareMessageOutbox.tenantId, itemTimelineEvents.tenantId),
          eq(quoteShareMessageOutbox.eventId, itemTimelineEvents.eventId),
        ),
      )
      .where(
        and(
          eq(itemTimelineEvents.tenantId, this.tenantId),
          eq(itemTimelineEvents.itemId, itemId),
          eq(quoteShareMessageOutbox.status, "DELIVERED"),
        ),
      )
      .orderBy(desc(itemTimelineEvents.createdAt))
      .limit(limit);
    return rows.map((row) => toItemTimelineEvent(row));
  }

  /**
   * 标记已处理（`POST /api/messages/:eventId/handle`，C-001 v7）。
   *
   * 四条纪律，前两条落在数据库谓词上，不靠先读后写：
   * - **只有人 + `quote.write` 能标**（C-001「操作矩阵」）：与「生成/撤回客户报价链接」
   *   同一把闸（`requireHumanWithCapability`）。带 role 的智能体同样拒绝——写入方
   *   契约是「人」，只判 role 会让「能看见的 agent」拥有和销售同等的收件箱写权。
   * - **只有收件人自己能标**：条件里带 `assignee_id = actor`；数据范围内其他
   *   `quote.write` 成员只读，代标返回 403 且不改任何列。
   * - **只写两列**：`handled_at` / `handled_by`；事实列与 `items.status` /
   *   `nextAction` 零改动（投影账本「唯一可更新列」纪律）。
   * - **幂等**：`WHERE handled_at IS NULL` 让第二次标记 0 行，读回返回**首次**
   *   `handled_at`，不新增事实行、不写第二条审计。
   *
   * 不写 `audit_log`：契约明确本表不替代审计、标记不改变事项状态机，标记人已由
   * `handled_by` 落库；新增 `AuditAction` 枚举只会扩大契约面而没有消费方。
   */
  async markHandled(eventId: string, ctx: KernelContext): Promise<ItemTimelineEvent> {
    requireHumanWithCapability(ctx, "quote.write", "标记已处理需要报价写权限（quote.write）");
    const actorId = ctx.actor.id;
    const whereOwn = and(
      eq(itemTimelineEvents.tenantId, this.tenantId),
      eq(itemTimelineEvents.eventId, eventId),
    );

    // 两轮足够：第二轮只会在「读到未处理、但并发提交先赢」时用上。
    for (let attempt = 0; attempt < 2; attempt += 1) {
      const updated = await this.db
        .update(itemTimelineEvents)
        .set({ handledAt: new Date(), handledBy: actorId })
        .where(
          and(
            whereOwn,
            eq(itemTimelineEvents.assigneeId, actorId),
            isNull(itemTimelineEvents.handledAt),
          ),
        )
        .returning(projectionColumns);
      if (updated[0]) return toItemTimelineEvent(updated[0]);

      // 0 行：读回判定「不存在 / 不是我的 / 已处理过」。
      const rows = await this.db
        .select(projectionColumns)
        .from(itemTimelineEvents)
        .where(whereOwn)
        .limit(1);
      const row = rows[0];
      if (!row) {
        throw new KernelError("RESOURCE_NOT_FOUND", "留言不存在", {
          resourceType: "item_timeline_event",
          resourceId: eventId,
        });
      }
      if (row.assigneeId !== actorId) {
        throw new KernelError("PERMISSION_DENIED", "只有收件人本人可以标记已处理");
      }
      // 幂等：返回首次标记时间，不覆盖、不新增事实行。
      if (row.handledAt) return toItemTimelineEvent(row);
    }

    throw new KernelError("KERNEL_REJECTED", "标记已处理并发冲突，请重试", {
      reason: "CONCURRENT_MODIFICATION",
    });
  }
}
