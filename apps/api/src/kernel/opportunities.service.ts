import {
  customers,
  opportunityMiningConfig,
  opportunityMiningState,
  opportunities,
} from "@weave-order/db";
import type { Db } from "@weave-order/db";
import {
  ConvertOpportunityInput,
  Opportunity,
  OpportunityListResponse,
  OpportunityMiningConfig,
  OpportunityMiningStatus,
  OpportunityStatus,
  SaveOpportunityMiningConfigInput,
} from "@weave-order/schema";
import type {
  OpportunityCounts,
  OpportunityStatus as OpportunityStatusType,
} from "@weave-order/schema";
import { and, desc, eq, isNull, lt, or } from "drizzle-orm";
import type { KernelContext } from "./audit";
import { actorHasCapability, requireHumanWithCapability } from "./capability-gate";
import { KernelError } from "./errors";
import { toIso, toIsoOrNull } from "./mappers";
import {
  humanizeMiningFailure,
  MINING_TIMEOUT_MS,
  OpportunityMiningExecutor,
} from "./opportunity-mining";
import type { OpportunityMiningDeps, OpportunityMiningOptions } from "./opportunity-mining";

type OpportunityRow = typeof opportunities.$inferSelect;
type MiningStateRow = typeof opportunityMiningState.$inferSelect;

/** 空挖掘状态：表里还没行时也不许界面拿到 undefined，直接按「未开始」渲染。 */
const IDLE_MINING: OpportunityMiningStatus = {
  active: false,
  found: 0,
  error: null,
  lastRunAt: null,
};

function mapOpportunity(row: OpportunityRow): Opportunity {
  return Opportunity.parse({
    id: row.id,
    companyName: row.companyName,
    source: row.source,
    reason: row.reason,
    status: row.status,
    customerId: row.customerId,
    createdAt: toIso(row.createdAt),
  });
}

function mapMiningState(row: MiningStateRow | undefined): OpportunityMiningStatus {
  if (!row) return IDLE_MINING;
  return OpportunityMiningStatus.parse({
    active: row.active,
    found: row.found,
    error: row.error,
    lastRunAt: toIsoOrNull(row.lastRunAt),
  });
}

function mapMiningConfig(keywords: string[] | undefined): OpportunityMiningConfig {
  return OpportunityMiningConfig.parse({ keywords: keywords ?? [] });
}

/**
 * 商机内核服务：opportunities / opportunity_mining_state / opportunity_mining_config
 * 的唯一读写入口。
 *
 * 挖掘管道（s-020）在这里拆成两半：`startMining` 是同步入队（配置校验 + 并发闸 +
 * 置 active），`executeMining` 是管道本体（搜索 / 抽取 / 去重 / 落库 / 结算），
 * 由 HTTP 面在请求外以独立租户会话执行。
 *
 * 权限：
 * - 读需要 `opportunity.read`（全员默认可见，无能力者整页不可达）；
 * - 忽略 / 转客户 / 配置关键词 / 启动挖掘是不可逆或有外部成本的动作，
 *   沿用 `customer.write` 的同一批人（`opportunity.convert`），且必须是人类成员。
 */
export class OpportunityService {
  constructor(
    private readonly db: Db,
    private readonly tenantId: string,
  ) {}

  /** 列表 + 四页签计数：两者由同一份行计算，杜绝「徽章 4 / 列表 3」两套口径。 */
  async list(
    status: OpportunityStatusType | undefined,
    ctx: KernelContext,
  ): Promise<OpportunityListResponse> {
    this.requireRead(ctx);
    const rows = await this.db
      .select()
      .from(opportunities)
      .where(eq(opportunities.tenantId, this.tenantId))
      .orderBy(desc(opportunities.createdAt));

    const all = rows.map(mapOpportunity);
    const openCount = all.filter((row) => row.status === "open").length;
    const mining = await this.miningStatus(ctx);
    /*
     * 「挖掘中」页签展示的是同一批 open 条目（候选池），不是另一个 found 计数：
     * 徽章数必须等于该页签实际渲染的条目数，绝不出现「徽章 0 / 列表 N」。
     * found 是管道进度，只用于顶部进度条文案，不参与页签计数。
     */
    const counts: OpportunityCounts = {
      open: openCount,
      mining: mining.active ? openCount : 0,
      converted: all.filter((row) => row.status === "converted").length,
      ignored: all.filter((row) => row.status === "ignored").length,
    };

    const visible = status === undefined ? all : all.filter((row) => row.status === status);
    return OpportunityListResponse.parse({ opportunities: visible, counts });
  }

  /** 挖掘任务状态读法；没有任务行时按「未开始」返回。 */
  async miningStatus(ctx: KernelContext): Promise<OpportunityMiningStatus> {
    this.requireRead(ctx);
    const rows = await this.db
      .select()
      .from(opportunityMiningState)
      .where(eq(opportunityMiningState.tenantId, this.tenantId))
      .limit(1);
    return mapMiningState(rows[0]);
  }

  /**
   * 挖掘关键词配置读法；没配置过的租户返回空数组（= 未配置，不是「配了 0 个」）。
   *
   * 前端拿它决定两件事：页头「挖掘范围 N 个关键词」写什么，
   * 以及点「开始挖掘」时是直接发任务还是先弹配置面板。
   */
  async miningConfig(ctx: KernelContext): Promise<OpportunityMiningConfig> {
    this.requireRead(ctx);
    const rows = await this.db
      .select()
      .from(opportunityMiningConfig)
      .where(eq(opportunityMiningConfig.tenantId, this.tenantId))
      .limit(1);
    return mapMiningConfig(rows[0]?.keywords);
  }

  /**
   * 保存挖掘关键词配置（1-10 个，契约层把关）。
   *
   * 同一个词重复录入只保留一个：用户从「针织面料、越南采购商」改成
   * 「针织面料、越南采购商、越南采购商」不该让页头显示成 3 个关键词。
   */
  async saveMiningConfig(input: unknown, ctx: KernelContext): Promise<OpportunityMiningConfig> {
    requireHumanWithCapability(ctx, "opportunity.convert", "当前角色不能配置挖掘关键词");
    const { keywords } = SaveOpportunityMiningConfigInput.parse(input);
    const normalized = [...new Set(keywords)];
    const now = new Date();
    await this.db
      .insert(opportunityMiningConfig)
      .values({ tenantId: this.tenantId, keywords: normalized, updatedAt: now })
      .onConflictDoUpdate({
        target: opportunityMiningConfig.tenantId,
        set: { keywords: normalized, updatedAt: now },
      });
    return mapMiningConfig(normalized);
  }

  /** 忽略：二次确认在前端完成，内核只改状态并保证条目存在且是 open。 */
  async ignore(id: string, ctx: KernelContext): Promise<Opportunity> {
    requireHumanWithCapability(ctx, "opportunity.convert", "当前角色不能处理商机");
    await this.findOpen(id);
    // 状态条件并入 WHERE：并发双击时第二次 UPDATE 命中 0 行，不会把 converted 覆盖成 ignored。
    const [updated] = await this.db
      .update(opportunities)
      .set({ status: "ignored", updatedAt: new Date() })
      .where(
        and(
          eq(opportunities.id, id),
          eq(opportunities.tenantId, this.tenantId),
          eq(opportunities.status, "open"),
        ),
      )
      .returning();
    if (!updated) throw new KernelError("RESOURCE_NOT_FOUND", `商机不存在：${id}`);
    return mapOpportunity(updated);
  }

  /**
   * 转客户绑定：客户新建成功后把商机指向它，状态变 converted。
   * 只允许 open → converted；客户必须属于同一租户（RLS 之外再查一次 tenant_id）。
   */
  async convert(id: string, input: unknown, ctx: KernelContext): Promise<Opportunity> {
    requireHumanWithCapability(ctx, "opportunity.convert", "当前角色不能把商机转为客户");
    const { customerId } = ConvertOpportunityInput.parse(input);
    await this.findOpen(id);

    const customerRows = await this.db
      .select({ id: customers.id })
      .from(customers)
      .where(and(eq(customers.id, customerId), eq(customers.tenantId, this.tenantId)))
      .limit(1);
    if (customerRows.length === 0) {
      throw new KernelError("RESOURCE_NOT_FOUND", `客户不存在：${customerId}`, {
        resourceType: "customer",
        resourceId: customerId,
      });
    }

    const [updated] = await this.db
      .update(opportunities)
      .set({ status: "converted", customerId, updatedAt: new Date() })
      .where(
        and(
          eq(opportunities.id, id),
          eq(opportunities.tenantId, this.tenantId),
          eq(opportunities.status, "open"),
        ),
      )
      .returning();
    if (!updated) throw new KernelError("RESOURCE_NOT_FOUND", `商机不存在：${id}`);
    return mapOpportunity(updated);
  }

  /**
   * 入队挖掘任务（s-020 闭环第二环：真实管道的同步入口）。
   *
   * - 未配置关键词：KERNEL_REJECTED / MINING_NOT_CONFIGURED，前端据此先弹配置面板；
   * - 已有 active 任务：KERNEL_REJECTED / MINING_ALREADY_ACTIVE（并发闸）；
   * - 成功：状态行置 active=true / found=0 / error=null 并记 lastRunAt，
   *   管道本体由调用方在请求外执行（`executeMining`）。
   *
   * 并发闸在数据库层收口：ON CONFLICT 更新带 `active=false`（或上一轮已超时陈旧）
   * 条件，并发双击只有一个请求能把状态行置为 active，第二个拿不到返回行即被拒。
   * 陈旧判定兜底进程崩溃：管道会在 5 分钟内强制结算；超过 6 分钟仍是 active 的行
   * 视为崩溃残留，允许重新入队，不留永远无法挖掘的死锁。
   */
  async startMining(ctx: KernelContext): Promise<OpportunityMiningStatus> {
    requireHumanWithCapability(ctx, "opportunity.convert", "当前角色不能启动挖掘");
    const config = await this.readMiningConfig();
    if (config.length === 0) {
      throw new KernelError("KERNEL_REJECTED", "还没有配置挖掘关键词，请先设置挖掘范围", {
        reason: "MINING_NOT_CONFIGURED",
      });
    }
    const now = new Date();
    const staleBefore = new Date(now.getTime() - MINING_TIMEOUT_MS - 60_000);
    const enqueued = await this.db
      .insert(opportunityMiningState)
      .values({
        tenantId: this.tenantId,
        active: true,
        found: 0,
        error: null,
        lastRunAt: now,
        updatedAt: now,
      })
      .onConflictDoUpdate({
        target: opportunityMiningState.tenantId,
        set: { active: true, found: 0, error: null, lastRunAt: now, updatedAt: now },
        setWhere: or(
          eq(opportunityMiningState.active, false),
          // lastRunAt 为空的行同样视为陈旧：正常入队一定带 lastRunAt，
          // 空值只可能来自绕过入队的写入，不该把并发闸锁死。
          isNull(opportunityMiningState.lastRunAt),
          lt(opportunityMiningState.lastRunAt, staleBefore),
        ),
      })
      .returning();
    if (enqueued.length === 0) {
      throw new KernelError("KERNEL_REJECTED", "已有挖掘任务在进行中，请等待本轮结束后再试", {
        reason: "MINING_ALREADY_ACTIVE",
      });
    }
    return mapMiningState(enqueued[0]);
  }

  /**
   * 执行已入队的挖掘管道（搜索 → 抽取 → 去重 → 落库 → 结算）。
   *
   * 必须在请求外调用（HTTP 面用 `HumanActorService.runDetached` 重开租户会话）：
   * 管道要跑几分钟，不能占着请求的 RLS 连接。失败不冒泡，结果全在状态行里。
   */
  async executeMining(
    deps: OpportunityMiningDeps,
    options?: OpportunityMiningOptions,
  ): Promise<void> {
    await new OpportunityMiningExecutor(this.db, this.tenantId, deps, options).run();
  }

  /**
   * 管道还没进 executor 就失败（如模型配置解析失败）时的兜底结算。
   *
   * `runDetached` 会吞异常，组合根必须在自己的 fn 里 catch 后调用本方法：
   * 入队已经把 active 置 true，不结算就会把任务留在运行态直到陈旧自愈。
   * 已发现的条目保持原样；只改 active / error / lastRunAt。
   */
  async settleMiningFailure(caught: unknown): Promise<void> {
    const now = new Date();
    const rows = await this.db
      .select()
      .from(opportunityMiningState)
      .where(eq(opportunityMiningState.tenantId, this.tenantId))
      .limit(1);
    await this.db
      .update(opportunityMiningState)
      .set({
        active: false,
        error: humanizeMiningFailure(caught, rows[0]?.found ?? 0),
        lastRunAt: now,
        updatedAt: now,
      })
      .where(
        and(
          eq(opportunityMiningState.tenantId, this.tenantId),
          eq(opportunityMiningState.active, true),
        ),
      );
  }

  private async readMiningConfig(): Promise<string[]> {
    const rows = await this.db
      .select()
      .from(opportunityMiningConfig)
      .where(eq(opportunityMiningConfig.tenantId, this.tenantId))
      .limit(1);
    return rows[0]?.keywords ?? [];
  }

  private requireRead(ctx: KernelContext): void {
    if (!actorHasCapability(ctx, "opportunity.read")) {
      throw new KernelError("PERMISSION_DENIED", "没有查看商机的权限");
    }
  }

  private async findOpen(id: string): Promise<OpportunityRow> {
    const rows = await this.db
      .select()
      .from(opportunities)
      .where(and(eq(opportunities.id, id), eq(opportunities.tenantId, this.tenantId)))
      .limit(1);
    const row = rows[0];
    if (!row) {
      throw new KernelError("RESOURCE_NOT_FOUND", `商机不存在：${id}`, {
        resourceType: "opportunity",
        resourceId: id,
      });
    }
    if (row.status !== OpportunityStatus.enum.open) {
      throw new KernelError("KERNEL_REJECTED", "该商机已处理，不能重复操作", {
        resourceType: "opportunity",
        resourceId: id,
      });
    }
    return row;
  }
}
