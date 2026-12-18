import { z } from "zod";

/**
 * 商机页（s-016 O 区）的读模型与数据契约。
 *
 * v1 只定义界面与数据读法：挖掘管道（抓取 / 大模型 / 调度）由后端另行立项，
 * 本契约只保留挖掘任务状态读法与「已发现条目」列表，不描述pipeline本身。
 *
 * 商机条目状态只有三态；「挖掘中」不是条目状态，而是挖掘任务的运行态，
 * 对应 `OpportunityMiningStatus.active`。这样计数与条目能同源：列表 status
 * 过滤就是数据库 status 过滤，页签徽章来自同一份 counts。
 */

export const OpportunityStatus = z.enum(["open", "converted", "ignored"]);
export type OpportunityStatus = z.infer<typeof OpportunityStatus>;

/** 单条商机：公司名 / 来源 / 匹配理由 / 状态 / 去向客户 id。 */
export const Opportunity = z.object({
  id: z.string().uuid(),
  companyName: z.string().min(1),
  /** 来源渠道名（公开信息 / 客户推荐 / 行业名录 …），前端按原文展示。 */
  source: z.string().min(1),
  /** 一句话匹配理由；完整文本入前端 title，列表里截断。 */
  reason: z.string(),
  status: OpportunityStatus,
  /** 转客户后指向新建的客户；未转 / 已忽略为 null。 */
  customerId: z.string().uuid().nullable(),
  createdAt: z.string(),
});
export type Opportunity = z.infer<typeof Opportunity>;

/**
 * 四个页签的计数，与列表来自同一份聚合（拒绝「徽章 4 / 列表 3」两套口径）。
 * `mining` 是本次挖掘发现的 open 条目数，由任务状态提供，不落库为条目 status。
 */
export const OpportunityCounts = z.object({
  open: z.number().int().nonnegative(),
  mining: z.number().int().nonnegative(),
  converted: z.number().int().nonnegative(),
  ignored: z.number().int().nonnegative(),
});
export type OpportunityCounts = z.infer<typeof OpportunityCounts>;

export const OpportunityListResponse = z.object({
  opportunities: z.array(Opportunity),
  counts: OpportunityCounts,
});
export type OpportunityListResponse = z.infer<typeof OpportunityListResponse>;

/** 列表查询：按状态筛选；不传即查全部（页签切换只换视图，不换数据源）。 */
export const OpportunityListQuery = z.object({
  status: OpportunityStatus.optional(),
});
export type OpportunityListQuery = z.infer<typeof OpportunityListQuery>;

/** 挖掘任务状态读法：active / found 计数 / 错误文本。 */
export const OpportunityMiningStatus = z.object({
  active: z.boolean(),
  found: z.number().int().nonnegative(),
  error: z.string().nullable(),
  lastRunAt: z.string().nullable(),
});
export type OpportunityMiningStatus = z.infer<typeof OpportunityMiningStatus>;

/** 忽略无需请求体（二次确认在前端完成）。 */
export const IgnoreOpportunityInput = z.object({}).strict();
export type IgnoreOpportunityInput = z.infer<typeof IgnoreOpportunityInput>;

/** 转客户绑定：新建客户成功后，把商机指向该客户。 */
export const ConvertOpportunityInput = z.object({
  customerId: z.string().uuid(),
});
export type ConvertOpportunityInput = z.infer<typeof ConvertOpportunityInput>;

/** 手动触发挖掘（v1 只落任务状态，不执行真实管道）。 */
export const StartMiningInput = z.object({}).strict();
export type StartMiningInput = z.infer<typeof StartMiningInput>;
