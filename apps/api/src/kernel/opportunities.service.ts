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
import { and, desc, eq } from "drizzle-orm";
import type { KernelContext } from "./audit";
import { actorHasCapability, requireHumanWithCapability } from "./capability-gate";
import { KernelError } from "./errors";
import { toIso, toIsoOrNull } from "./mappers";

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
 * 商机内核服务：opportunities / opportunity_mining_state 的唯一读写入口。
 *
 * v1 只做界面与数据契约：挖掘管道（抓取 / 大模型 / 调度）由后端另行立项，
 * 这里只暴露挖掘任务状态读法与「已发现条目」列表，不执行任何挖掘动作。
 *
 * 权限：
 * - 读需要 `opportunity.read`（全员默认可见，无能力者整页不可达）；
 * - 忽略 / 转客户是不可逆的商机处分，沿用 `customer.write` 的同一批人
 *   （`opportunity.convert`），且必须是人类成员。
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
   * 触发挖掘任务（v1 只落任务状态，不抓取）。
   *
   * v1 没有挖掘管道，不能把 active=true 留成无出口的终态：这里立即结算为
   * active=false / found=0，只记 lastRunAt，页面据此给出「已提交，管道上线后产出」提示。
   * 真实管道上线后由它接管 active/found/error，本方法再改为真正的入队。
   */
  async startMining(ctx: KernelContext): Promise<OpportunityMiningStatus> {
    requireHumanWithCapability(ctx, "opportunity.convert", "当前角色不能启动挖掘");
    const now = new Date();
    await this.db
      .insert(opportunityMiningState)
      .values({
        tenantId: this.tenantId,
        active: false,
        found: 0,
        error: null,
        lastRunAt: now,
        updatedAt: now,
      })
      .onConflictDoUpdate({
        target: opportunityMiningState.tenantId,
        set: { active: false, found: 0, error: null, lastRunAt: now, updatedAt: now },
      });
    return this.miningStatus(ctx);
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
