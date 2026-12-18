import { auditLog, DEFAULT_TENANT_ID } from "@weave-order/db";
import type { Db, Tx } from "@weave-order/db";
import { AuditLogEntry } from "@weave-order/schema";
import type { AuditAction, DataScope, JsonValue, MemberRole } from "@weave-order/schema";
import { and, desc, eq, gte, inArray, sql } from "drizzle-orm";

/** 谁在写账本：智能体 / 人类 / 系统任务。 */
export type ActorType = "AGENT" | "HUMAN" | "SYSTEM";

export interface KernelContext {
  actor: {
    type: ActorType;
    id: string;
    /**
     * 人类成员角色。缺省 = 未鉴权完成：写闸一律拒（`capability-gate.ts` 两把闸都要求
     * 人必须有 role）。读路径缺 role 视为全量——PII / 成本掩码只对带 role 的受限席位
     * 生效（`contact-read.ts` / `mappers.ts` 均为 `if (!role) return true`），另单处理。
     */
    role?: MemberRole;
    /** 成员级审批额度（整数分）；null/缺省表示未配置，回落到公司级阈值。 */
    approvalLimitAmount?: number | null;
  };
  /** 同一次业务动作引发的多条审计记录用同一个 correlationId 串起来。 */
  correlationId?: string;
  /** 网关注入的租户；内核调用不传时使用内核绑定的租户（仅演示/测试路径）。 */
  tenantId?: string;
  /** 应用层数据范围；仅 HUMAN 请求由网关注入，缺省 = 不受限（系统 / 智能体内部）。 */
  dataScope?: DataScope;
  /** 归属人 = memberships.id；OWN 范围据此过滤，写入时作为默认负责人。 */
  ownerId?: string | null;
  /** 成员所属团队；TEAM 范围据此取同组负责人。 */
  teamId?: string | null;
}

export interface AuditWrite {
  action: AuditAction;
  entityType: string;
  entityId: string;
  before?: JsonValue | null;
  after?: JsonValue | null;
  /** 操作人姓名快照（成员名 / 「智能体」「系统」）；缺省不写，前端回退「成员」。 */
  actorName?: string | null;
  /** 对象名称快照（客户名 / 报价号等）；缺省不写，前端回退「业务记录」。 */
  entityLabel?: string | null;
}

/**
 * 在写业务表的同一事务内追加审计记录。
 * 审计写入失败 => 整个事务回滚，账本不会出现「改了但没有记录」的状态。
 *
 * `actor_role` 是动作发生时的角色快照（员工调岗后仍能还原当时权限），
 * 不是指向成员表的引用。迁移 `0007_young_sprite` 之前写入的历史行
 * 该列为 NULL，语义是「升级前未采集角色」，不做猜测性回填。
 */
export async function appendAudit(
  tx: Db | Tx,
  ctx: KernelContext,
  entry: AuditWrite,
  tenantId: string = ctx.tenantId ?? DEFAULT_TENANT_ID,
): Promise<void> {
  await tx.insert(auditLog).values({
    tenantId,
    actorType: ctx.actor.type,
    actorId: ctx.actor.id,
    actorRole: ctx.actor.role ?? null,
    actorName: entry.actorName ?? null,
    entityLabel: entry.entityLabel ?? null,
    action: entry.action,
    entityType: entry.entityType,
    entityId: entry.entityId,
    before: entry.before ?? null,
    after: entry.after ?? null,
    correlationId: ctx.correlationId ?? null,
  });
}

/** 读取审计日志（最新在前），并用契约 Schema 校验读取模型。可按 entityId 过滤。 */
/**
 * 读取一批单据最近一次驳回说明（WAN-424）。
 *
 * 驳回原因只存在审计的 `after.note`（账本实体没有 reasons 列），所以读模型要
 * 把真实写进去的 note 取出来，绝不在前端按 status 编一个「原因」。一次 inArray
 * 查完所有 id，避免审批列表 N+1；没有 note 的历史行返回空串，调用方按状态给
 * 中性说明。
 */
export async function latestRejectNotes(
  db: Db,
  tenantId: string,
  entityType: string,
  action: AuditAction,
  ids: readonly string[],
): Promise<Map<string, string>> {
  if (ids.length === 0) return new Map();
  const rows = await db
    .select({ entityId: auditLog.entityId, after: auditLog.after })
    .from(auditLog)
    .where(
      and(
        eq(auditLog.tenantId, tenantId),
        eq(auditLog.entityType, entityType),
        eq(auditLog.action, action),
        inArray(auditLog.entityId, [...ids]),
      ),
    )
    .orderBy(desc(auditLog.seq));
  const notes = new Map<string, string>();
  for (const row of rows) {
    if (notes.has(row.entityId)) continue;
    const after = row.after;
    if (after && typeof after === "object" && !Array.isArray(after)) {
      const note = (after as Record<string, unknown>).note;
      if (typeof note === "string" && note.trim() !== "") notes.set(row.entityId, note);
    }
  }
  return notes;
}

export async function listAuditLog(
  db: Db,
  limit = 20,
  tenantId: string = DEFAULT_TENANT_ID,
  entityId?: string,
): Promise<AuditLogEntry[]> {
  const conditions = [eq(auditLog.tenantId, tenantId)];
  if (entityId !== undefined) conditions.push(eq(auditLog.entityId, entityId));
  const rows = await db
    .select()
    .from(auditLog)
    .where(and(...conditions))
    .orderBy(desc(auditLog.seq))
    .limit(limit);
  return rows.map((row) => toAuditEntry(row, tenantId));
}

type AuditRow = Awaited<ReturnType<typeof queryAuditRows>>[number];

function queryAuditRows(db: Db, tenantId: string, limit: number, actions: AuditAction[]) {
  return db
    .select()
    .from(auditLog)
    .where(and(eq(auditLog.tenantId, tenantId), inArray(auditLog.action, actions)))
    .orderBy(desc(auditLog.seq))
    .limit(limit);
}

function toAuditEntry(row: AuditRow, tenantId: string): AuditLogEntry {
  return AuditLogEntry.parse({
    id: row.id,
    tenantId: row.tenantId ?? tenantId,
    seq: row.seq,
    actorType: row.actorType,
    actorId: row.actorId,
    actorRole: row.actorRole ?? null,
    actorName: row.actorName ?? null,
    entityLabel: row.entityLabel ?? null,
    action: row.action,
    entityType: row.entityType,
    entityId: row.entityId,
    before: row.before ?? null,
    after: row.after ?? null,
    correlationId: row.correlationId,
    createdAt: row.createdAt.toISOString(),
  });
}

/**
 * 只读业务动作的最近审计（动态流投影的输入）。
 *
 * 在 SQL 里按动作白名单过滤，而不是先拉 200 条最近审计再在内存里挑：
 * 新租户的前几十条几乎全是系统初始化事件，拉多了会白占带宽。
 */
export async function listBusinessAuditLog(
  db: Db,
  limit: number,
  tenantId: string,
  actions: AuditAction[],
): Promise<AuditLogEntry[]> {
  if (actions.length === 0) return [];
  const rows = await queryAuditRows(db, tenantId, limit, actions);
  return rows.map((row) => toAuditEntry(row, tenantId));
}

export interface AuditCountFilter {
  /** 只统计这个时刻（含）之后写入的记录。 */
  since: Date;
  actorType?: ActorType;
  /** 只统计这些动作；空数组 = 不额外过滤动作。 */
  actions?: AuditAction[];
}

/**
 * 审计计数（只读聚合）。
 *
 * 为什么必须下推到 SQL：`listAuditLog(20)` 只返回最近 20 条，
 * 把它 `.length` 当「今天做了几件事」在忙碌的租户里会永远是 20。
 */
export async function countAuditLog(
  db: Db,
  tenantId: string,
  filter: AuditCountFilter,
): Promise<number> {
  const conditions = [eq(auditLog.tenantId, tenantId), gte(auditLog.createdAt, filter.since)];
  if (filter.actorType) conditions.push(eq(auditLog.actorType, filter.actorType));
  if (filter.actions && filter.actions.length > 0) {
    conditions.push(inArray(auditLog.action, filter.actions));
  }
  const rows = await db
    .select({ count: sql<number>`count(*)::int` })
    .from(auditLog)
    .where(and(...conditions));
  return rows[0]?.count ?? 0;
}
