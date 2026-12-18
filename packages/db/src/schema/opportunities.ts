import {
  boolean,
  index,
  integer,
  jsonb,
  pgTable,
  text,
  timestamp,
  uuid,
  varchar,
} from "drizzle-orm/pg-core";
import { customers } from "./customers";
import { opportunityStatusEnum } from "./enums";

/**
 * 商机条目（s-016 O 区）。
 *
 * v1 只存「挖掘出来的潜在客户」结果：来源渠道 + 匹配理由 + 处理状态 + 去向客户。
 * 挖掘管道本身（抓取 / 大模型 / 调度）不在此表，只由 `opportunityMiningState`
 * 暴露任务运行态与「已发现 N 条」，供页面顶部进度条读。
 *
 * status 三态，DB 只存事实；「挖掘中」是任务态不是条目态，不落库为 status。
 */
export const opportunities = pgTable(
  "opportunities",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    tenantId: uuid("tenant_id").notNull(),
    companyName: varchar("company_name", { length: 255 }).notNull(),
    /** 来源渠道名（公开信息 / 客户推荐 / 行业名录 …），不建字典外键。 */
    source: varchar("source", { length: 64 }).notNull(),
    /** 匹配理由；长度交给契约层，这里只留足够放的 text。 */
    reason: text("reason").notNull().default(""),
    status: opportunityStatusEnum("status").notNull().default("open"),
    /** 转客户后指向新建客户；未转 / 已忽略为 null。restrict：客户不可删除。 */
    customerId: uuid("customer_id").references(() => customers.id, { onDelete: "restrict" }),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    // 页签计数即 GROUP BY status；复合索引让计数与筛选走同一份数据。
    index("opportunities_tenant_status_idx").on(table.tenantId, table.status),
    index("opportunities_tenant_created_idx").on(table.tenantId, table.createdAt),
  ],
);

export type OpportunityRow = typeof opportunities.$inferSelect;

/**
 * 每租户一行挖掘任务状态：挖掘管道尚未立项，v1 只提供状态读法与写入口。
 *
 * `active=true` 表示任务运行中；`found` 是本次已发现条目数；`error` 失败原因。
 * 条目本身不因任务失败而改变（已发现的 open 条目保留），与状态矩阵一致。
 */
export const opportunityMiningState = pgTable("opportunity_mining_state", {
  tenantId: uuid("tenant_id").primaryKey(),
  active: boolean("active").notNull().default(false),
  found: integer("found").notNull().default(0),
  error: text("error"),
  lastRunAt: timestamp("last_run_at", { withTimezone: true }),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
});

export type OpportunityMiningStateRow = typeof opportunityMiningState.$inferSelect;

/**
 * 每租户一行挖掘关键词配置（s-020 商机挖掘闭环第一环）。
 *
 * 关键词是「去哪里找线索」的唯一口径：挖掘任务按这组词搜索公开渠道，
 * 前端页头的「挖掘范围 N 个关键词」也读这一行。
 * 空数组 = 尚未配置，前端据此先弹配置面板而不是直接发任务。
 *
 * 数量与长度由契约层（@weave-order/schema）把关，这里只存已校验、去重后的值。
 */
export const opportunityMiningConfig = pgTable("opportunity_mining_config", {
  tenantId: uuid("tenant_id").primaryKey(),
  keywords: jsonb("keywords").$type<string[]>().notNull().default([]),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
});

export type OpportunityMiningConfigRow = typeof opportunityMiningConfig.$inferSelect;
