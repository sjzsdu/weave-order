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

/** 手动触发挖掘：入队真实任务，无请求体（权限与配置在服务端判）。 */
export const StartMiningInput = z.object({}).strict();
export type StartMiningInput = z.infer<typeof StartMiningInput>;

/**
 * 单轮挖掘的线索条数上限。
 * 后端按它截断一轮任务的产出，前端进度条按同一常量显示「N / 20」。
 */
export const OPPORTUNITY_MINING_LEAD_LIMIT = 20;

/**
 * 搜索 provider 返回的一条公开页面摘要。
 * 只带标题 / 链接 / 摘要，不抓正文、不含联系方式（s-020 合规边界）。
 */
export const MiningSearchPage = z.object({
  title: z.string(),
  url: z.string(),
  snippet: z.string(),
});
export type MiningSearchPage = z.infer<typeof MiningSearchPage>;

/**
 * LLM 从公开页面里抽出的线索：写入 opportunities 前的中间表示。
 *
 * companyName / source / reason 与商机列一一对应；模型多给的字段在
 * parse 时被丢弃，缺字段的条目整条丢弃——宁可少一条，不落半行脏数据。
 */
export const MiningLead = z.object({
  companyName: z.string().trim().min(1).max(255),
  /** 来源渠道名，如「公开搜索」；与 opportunities.source 同宽（64）。 */
  source: z.string().trim().min(1).max(64),
  reason: z.string().trim().min(1).max(2000),
});
export type MiningLead = z.infer<typeof MiningLead>;

/**
 * 挖掘关键词上限（1-10 个）。前后端共用同一个常量：
 * 后端按它拒超限请求，前端按它在行内就拦，不让用户走到弹层才知道填多了。
 */
export const OPPORTUNITY_MINING_KEYWORD_LIMIT = 10;

/** 单个关键词长度上限；挡住「把一整段话塞进一个关键词」。 */
export const OPPORTUNITY_MINING_KEYWORD_MAX_LENGTH = 64;

/**
 * 挖掘关键词配置（租户级，s-020 闭环第一环）。
 *
 * `keywords` 为空 = 该租户还没配置过：前端据此先弹配置面板，而不是直接发挖掘任务。
 * 读模型允许空数组，写入模型不允许——「没配过」与「配了 0 个」不是一回事。
 */
export const OpportunityMiningConfig = z.object({
  keywords: z.array(z.string().min(1)).max(OPPORTUNITY_MINING_KEYWORD_LIMIT),
});
export type OpportunityMiningConfig = z.infer<typeof OpportunityMiningConfig>;

/**
 * 保存挖掘关键词配置：至少 1 个、最多 10 个。
 *
 * 空白词先 trim 再判空，所以「回车多打了一个空格」不会被存成一个空关键词。
 * 报错文案用业务语言，前端行内提示与后端 400 用的是同一句话。
 */
export const SaveOpportunityMiningConfigInput = z.object({
  keywords: z
    .array(
      z
        .string()
        .trim()
        .min(1, "关键词不能为空")
        .max(OPPORTUNITY_MINING_KEYWORD_MAX_LENGTH, "关键词太长"),
    )
    .min(1, "至少填写 1 个挖掘关键词")
    .max(
      OPPORTUNITY_MINING_KEYWORD_LIMIT,
      "挖掘关键词最多 " + OPPORTUNITY_MINING_KEYWORD_LIMIT + " 个",
    ),
});
export type SaveOpportunityMiningConfigInput = z.infer<typeof SaveOpportunityMiningConfigInput>;
