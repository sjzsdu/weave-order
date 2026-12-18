import { and, eq, inArray, isNull } from "drizzle-orm";
import { opportunityMiningConfig, opportunityMiningState, opportunities } from "@weave-order/db";
import type { Db } from "@weave-order/db";
import { MiningLead, OPPORTUNITY_MINING_LEAD_LIMIT } from "@weave-order/schema";
import type {
  MiningLead as MiningLeadType,
  MiningSearchPage as MiningSearchPageType,
} from "@weave-order/schema";
import { KernelError } from "./errors";

/**
 * 商机挖掘管道（s-020 闭环第二环）。
 *
 * 职责只有一条：把「租户关键词 → 公开页面 → LLM 抽取 → 去重 → opportunities」
 * 这条流水线跑完，并把每一步反映进 `opportunity_mining_state` 的状态机。
 * 入队（并发闸 / 配置校验）在 `OpportunityService.startMining`；这里只管执行。
 *
 * 合规边界：只处理 provider 给到的公开页面摘要，不抓正文、不抽取联系方式；
 * 单轮上限 `OPPORTUNITY_MINING_LEAD_LIMIT` 条，超时强制结算为 error。
 */

/** 搜索渠道接口：换实现 / 加渠道时只需要换这个实现，管道逻辑不动。 */
export interface OpportunitySearchProvider {
  readonly name: string;
  search(input: { keyword: string }): Promise<MiningSearchPageType[]>;
}

/** 管道执行依赖：搜索渠道 + 线索抽取（由组合根接到 LLM provider）。 */
export interface OpportunityMiningDeps {
  search: OpportunitySearchProvider;
  extract: (input: { keyword: string; pages: MiningSearchPageType[] }) => Promise<MiningLeadType[]>;
}

export interface OpportunityMiningOptions {
  /** 单轮硬超时（毫秒）；默认 5 分钟，超时强制结算为 error。 */
  timeoutMs?: number;
  now?: () => Date;
}

/** 默认 5 分钟：与设计文档 flow.md 的「超 5 分钟强制 error」一致。 */
export const MINING_TIMEOUT_MS = 5 * 60 * 1000;

/**
 * 未接入搜索渠道时的默认实现：显式失败，不返回假结果。
 *
 * 挖掘的价值全在「真的搜到公开页面」；一个静默返回空列表的渠道会把
 * 「渠道没配」伪装成「本轮没挖到」，用户会误以为关键词不对。
 */
export class UnconfiguredSearchProvider implements OpportunitySearchProvider {
  readonly name = "unconfigured";

  search(_input: { keyword: string }): Promise<MiningSearchPageType[]> {
    return Promise.reject(
      new KernelError("KERNEL_REJECTED", "挖掘渠道尚未配置：请先接入公开搜索渠道后再开始挖掘", {
        reason: "MINING_CHANNEL_NOT_CONFIGURED",
      }),
    );
  }
}

/** 运行态快照：结算时写回状态行用。 */
interface MiningStateRow {
  active: boolean;
  found: number;
}

export class OpportunityMiningExecutor {
  private readonly timeoutMs: number;
  private readonly now: () => Date;
  /** 入队时的 lastRunAt 是本轮的运行令牌：陈旧执行器不得改写新一轮的状态或线索。 */
  private runToken: Date | null = null;
  /** 结算后迟到的 provider 结果必须丢弃，不能在结算之后继续写库 / 递增 found。 */
  private settled = false;

  constructor(
    private readonly db: Db,
    private readonly tenantId: string,
    private readonly deps: OpportunityMiningDeps,
    options: OpportunityMiningOptions = {},
  ) {
    this.timeoutMs = options.timeoutMs ?? MINING_TIMEOUT_MS;
    this.now = options.now ?? (() => new Date());
  }

  /**
   * 执行一轮挖掘。入队时状态行已是 active=true；本方法负责跑完并结算。
   *
   * 任何失败（渠道 / 模型 / 超时）都结算为 error 并保留已发现条目，
   * 绝不把 active 留成无出口的终态；error 文案用业务语言，不透网关原文。
   */
  async run(): Promise<void> {
    const deadline = this.now().getTime() + this.timeoutMs;
    let found = 0;
    let error: string | null = null;
    try {
      const { keywords, token } = await this.readState();
      this.runToken = token;
      for (const keyword of keywords) {
        // 触顶后不再为剩余关键词付搜索/模型成本（建议项）。
        if (found >= OPPORTUNITY_MINING_LEAD_LIMIT) break;
        this.assertBeforeDeadline(deadline, found);
        const pages = await this.withDeadline(
          this.deps.search.search({ keyword }),
          deadline,
          found,
        );
        this.assertBeforeDeadline(deadline, found);
        const leads = MiningLead.array().parse(
          await this.withDeadline(this.deps.extract({ keyword, pages }), deadline, found),
        );
        found = await this.persistLeads(leads, found);
        await this.writeProgress(found);
      }
    } catch (caught) {
      error = this.humanizeFailure(caught, found);
      // 先封住写入，再结算；超时后迟到的 provider 结果不能再改库。
      this.settled = true;
    }
    this.settled = true;
    await this.settle({ active: false, found, error });
  }

  /** 入队时已校验配置；这里读不到配置只可能是不一致，按失败结算而不是抛出。 */
  private async readState(): Promise<{ keywords: string[]; token: Date | null }> {
    const stateRows = await this.db
      .select()
      .from(opportunityMiningState)
      .where(eq(opportunityMiningState.tenantId, this.tenantId))
      .limit(1);
    if (!stateRows[0]?.active) {
      throw new Error("挖掘任务已不在运行中，本轮结果不再写入");
    }
    const configRows = await this.db
      .select()
      .from(opportunityMiningConfig)
      .where(eq(opportunityMiningConfig.tenantId, this.tenantId))
      .limit(1);
    return { keywords: configRows[0]?.keywords ?? [], token: stateRows[0].lastRunAt };
  }

  /** 剩余时间用 Promise.race 打断挂起的 provider 调用，到点立即进入结算。 */
  private async withDeadline<T>(work: Promise<T>, deadline: number, found: number): Promise<T> {
    const remaining = deadline - this.now().getTime();
    if (remaining <= 0) throw new MiningTimeoutError(found);
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      return await Promise.race([
        work,
        new Promise<never>((_, reject) => {
          timer = setTimeout(() => reject(new MiningTimeoutError(found)), remaining);
        }),
      ]);
    } finally {
      if (timer) clearTimeout(timer);
    }
  }

  /** 本轮写入都带运行令牌：旧执行器不会覆盖新一轮入队后的状态。 */
  private get runWhere() {
    const tokenCheck = this.runToken
      ? eq(opportunityMiningState.lastRunAt, this.runToken)
      : isNull(opportunityMiningState.lastRunAt);
    return and(eq(opportunityMiningState.tenantId, this.tenantId), tokenCheck);
  }

  /** 超时判定：只在新步骤开始前检查，不打断进行中的渠道调用。 */
  private assertBeforeDeadline(deadline: number, found: number): void {
    if (this.now().getTime() >= deadline) {
      throw new MiningTimeoutError(found);
    }
  }

  /** 去重 + 落库：同租户 open/converted 同名跳过，且不重复计 found。 */
  private async persistLeads(leads: MiningLeadType[], foundSoFar: number): Promise<number> {
    if (this.settled) return foundSoFar;
    const remaining = OPPORTUNITY_MINING_LEAD_LIMIT - foundSoFar;
    if (remaining <= 0) return foundSoFar;

    // 批内去重（trim 后同名只留一条）；名称统一 trim，防止「同名带空格」绕过查重。
    const seen = new Set<string>();
    const candidates: MiningLeadType[] = [];
    for (const lead of leads) {
      const name = lead.companyName.trim();
      if (!name || seen.has(name)) continue;
      seen.add(name);
      candidates.push({ ...lead, companyName: name });
      if (candidates.length >= remaining) break;
    }
    if (candidates.length === 0) return foundSoFar;

    const existing = await this.db
      .select({ companyName: opportunities.companyName })
      .from(opportunities)
      .where(
        and(
          eq(opportunities.tenantId, this.tenantId),
          inArray(opportunities.status, ["open", "converted"]),
          inArray(
            opportunities.companyName,
            candidates.map((lead) => lead.companyName),
          ),
        ),
      );
    const duplicated = new Set(existing.map((row) => row.companyName));
    const fresh = candidates.filter((lead) => !duplicated.has(lead.companyName));
    if (fresh.length === 0 || this.settled || !(await this.stillCurrent())) return foundSoFar;

    await this.db.insert(opportunities).values(
      fresh.map((lead) => ({
        tenantId: this.tenantId,
        companyName: lead.companyName,
        source: lead.source,
        reason: lead.reason,
        status: "open" as const,
      })),
    );
    return foundSoFar + fresh.length;
  }

  /** 运行中递增 found：前端进度条轮询的就是这一列。 */
  private async writeProgress(found: number): Promise<void> {
    if (this.settled) return;
    await this.db
      .update(opportunityMiningState)
      .set({ found, updatedAt: this.now() })
      .where(this.runWhere);
  }

  /** 终态结算：error 文案已收成人话，绝不把网关 / 渠道原文透给前端。 */
  private async settle(state: MiningStateRow & { error: string | null }): Promise<void> {
    await this.db
      .update(opportunityMiningState)
      .set({ ...state, lastRunAt: this.now(), updatedAt: this.now() })
      .where(this.runWhere);
  }

  /** 写库前再读一次令牌：陈旧执行器发现新一轮已入队就停手。 */
  private async stillCurrent(): Promise<boolean> {
    const rows = await this.db
      .select({ lastRunAt: opportunityMiningState.lastRunAt })
      .from(opportunityMiningState)
      .where(eq(opportunityMiningState.tenantId, this.tenantId))
      .limit(1);
    const current = rows[0]?.lastRunAt ?? null;
    return current?.getTime() === this.runToken?.getTime();
  }

  private humanizeFailure(caught: unknown, found: number): string {
    return humanizeMiningFailure(caught, found);
  }
}

/**
 * 渠道 / 模型 / 超时失败统一收口成业务语言：不透内部地址、请求 id 与网关原文。
 * HTTP 组合根在「管道还没进 executor 就失败」时也用这一函数结算 error。
 */
export function humanizeMiningFailure(caught: unknown, found: number): string {
  if (caught instanceof MiningTimeoutError) {
    return found > 0
      ? `本轮挖掘超时，已保留发现的 ${found} 条线索，请稍后重试`
      : "本轮挖掘超时，请稍后重试";
  }
  if (caught instanceof KernelError) return caught.message;
  const raw = caught instanceof Error ? caught.message : String(caught);
  // 渠道 / 网关原文可能带内部地址与请求 id：只保留「哪一环失败」。
  if (/HTTP \d{3}/.test(raw)) return "挖掘渠道暂时不可用，请稍后重试";
  return "本轮挖掘没有完成，已发现的线索已保留，请稍后重试";
}

/** 超时是预期的失败路径，单独建类型以便结算文案区分「超时」与「故障」。 */
export class MiningTimeoutError extends Error {
  constructor(readonly foundAtTimeout: number) {
    super("挖掘超时");
    this.name = "MiningTimeoutError";
  }
}
