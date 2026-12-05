import { auditLog, createDb, quoteShareEvents, quoteShares, tenants } from "@weave-order/db";
import type { Db } from "@weave-order/db";
import { and, eq } from "drizzle-orm";
import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createKernel } from "../src/kernel";
import type { Kernel, KernelContext } from "../src/kernel";

/**
 * 分享撤销的原子幂等（WAN-304）：并发双撤销不得撞 `0045` 的
 * `quote_share_events_singleton_event_idx`（UNIQUE(tenant_id, share_id, event)
 * WHERE event IN ('GENERATED','SENT','REVOKED')）而报 23505。
 *
 * 与仓库既有集成测试的差别：**不允许 `ctx.skip()`** —— 竞态用例一旦被静默跳过
 * 就是假绿，本文件让「库不可用」直接抛错，CI 与本地都一眼看到用例没跑。
 *
 * 隔离写法：每轮用例建**独立租户**，客户 / 样品 / 报价 code 全带唯一后缀，
 * 不依赖「库里只有本用例数据」，与其它并行用例互不干扰。
 */
type DbHandle = ReturnType<typeof createDb>;

const DATABASE_URL =
  process.env.DATABASE_URL ?? "postgres://weave:weave@localhost:5433/weave_order";

const HUMAN: KernelContext = {
  actor: { type: "HUMAN", id: "revoke-atomicity-sales", role: "OWNER" },
};
const AGENT: KernelContext = { actor: { type: "AGENT", id: "revoke-atomicity-agent" } };

/** 并发轮次：竞态带概率，多轮把「溜过 CI」的概率压到接近 0。 */
const RACE_ROUNDS = 6;

let primary: DbHandle | null = null;
/** 第二条独立连接（独立连接池）：并发撤销必须来自两条真实连接，而不是同一条复用。 */
let secondary: DbHandle | null = null;
let db: Db | null = null;

beforeAll(async () => {
  const created = createDb(DATABASE_URL);
  try {
    const probe = await created.pool.query<{ shares: boolean; events: boolean; index: boolean }>(
      `SELECT to_regclass('public.quote_shares') IS NOT NULL AS shares,
              to_regclass('public.quote_share_events') IS NOT NULL AS events,
              to_regclass('public.quote_share_events_singleton_event_idx') IS NOT NULL AS index`,
    );
    if (probe.rows[0]?.shares !== true || probe.rows[0]?.events !== true) {
      throw new Error("缺少 quote_shares / quote_share_events 表，迁移尚未执行");
    }
    if (probe.rows[0]?.index !== true) {
      throw new Error(
        "缺少 quote_share_events_singleton_event_idx（0045 的部分唯一索引），本用例的前提不成立",
      );
    }
  } catch (error) {
    await created.pool.end();
    throw new Error(
      `[撤销原子性] 需要 PostgreSQL（${DATABASE_URL}）才能运行，但探测失败：${
        error instanceof Error ? error.message : String(error)
      }。本用例禁止静默跳过（不允许 ctx.skip()）——请先 docker compose up -d && pnpm db:migrate。`,
    );
  }
  primary = created;
  secondary = createDb(DATABASE_URL);
  db = created.db;
});

afterAll(async () => {
  await primary?.pool.end();
  await secondary?.pool.end();
  primary = null;
  secondary = null;
  db = null;
});

function requireDb(): Db {
  if (!db) throw new Error("[撤销原子性] 前置失败：PostgreSQL 不可用，本用例不静默跳过");
  return db;
}

function requireHandles(): { first: DbHandle; second: DbHandle } {
  if (!primary || !secondary) {
    throw new Error("[撤销原子性] 前置失败：PostgreSQL 不可用，本用例不静默跳过");
  }
  return { first: primary, second: secondary };
}

const suffix = () => `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`;

/** 独立租户：并行用例之间不共享任何一行。 */
async function createIsolatedTenant(conn: Db, tag: string): Promise<string> {
  const tenantId = randomUUID();
  await conn.insert(tenants).values({
    id: tenantId,
    slug: `revoke-atomicity-${tag}-${suffix()}`.slice(0, 64),
    name: "撤销原子性测试公司",
    settings: {},
  });
  return tenantId;
}

/** 建一条已批准的报价，返回 quoteId（轮次之间共用，每轮另开一条链接）。 */
async function seedApprovedQuote(kernel: Kernel, tag: string): Promise<string> {
  const customer = await kernel.customers.create(
    { code: `RA-C-${tag}`, name: "撤销原子性客户" },
    HUMAN,
  );
  const sample = await kernel.samples.create(
    {
      code: `RA-S-${tag}`,
      name: "撤销原子性面料",
      unit: "meter",
      costFloor: { amount: 1000, currency: "CNY" },
    },
    HUMAN,
  );
  const draft = await kernel.quotes.generateDraft(
    {
      customerId: customer.id,
      currency: "CNY",
      validityDays: 30,
      items: [
        {
          fabricSampleId: sample.id,
          quantity: { value: 500, unit: "meter" },
          unitPrice: { amount: 1520, currency: "CNY" },
        },
      ],
    },
    AGENT,
  );
  await kernel.quotes.confirmDraft(draft.id, HUMAN);
  return draft.id;
}

/** 给已批准的报价再开一条分享链接，返回 shareId。 */
async function createShare(kernel: Kernel, quoteId: string): Promise<string> {
  const created = await kernel.shares.createForQuote(quoteId, {}, HUMAN);
  return created.share.id;
}

async function revokedEvents(conn: Db, tenantId: string, shareId: string) {
  return conn
    .select()
    .from(quoteShareEvents)
    .where(
      and(
        eq(quoteShareEvents.tenantId, tenantId),
        eq(quoteShareEvents.shareId, shareId),
        eq(quoteShareEvents.event, "REVOKED"),
      ),
    );
}

async function revokeAudits(conn: Db, tenantId: string, shareId: string) {
  return conn
    .select()
    .from(auditLog)
    .where(
      and(
        eq(auditLog.tenantId, tenantId),
        eq(auditLog.entityId, shareId),
        eq(auditLog.action, "QUOTE_SHARE_REVOKED"),
      ),
    );
}

/**
 * 把 Postgres 的原始错误码挖出来：23505 = unique_violation。
 *
 * Drizzle 会把驱动错误包进 `DrizzleQueryError`，原始错误在 `cause` 上，
 * 所以两层都要翻。
 */
function postgresCode(error: unknown): string | null {
  if (typeof error !== "object" || error === null) return null;
  const direct = (error as { code?: unknown }).code;
  if (typeof direct === "string") return direct;
  const cause = (error as { cause?: unknown }).cause;
  if (typeof cause === "object" && cause !== null) {
    const nested = (cause as { code?: unknown }).code;
    if (typeof nested === "string") return nested;
  }
  return null;
}

describe("分享撤销原子性（真实 PostgreSQL）", () => {
  it(`并发双撤销：两个请求都成功、REVOKED 事实恰好一条、revoked_at 只写一次（${RACE_ROUNDS} 轮）`, async () => {
    const conn = requireDb();
    const { first, second } = requireHandles();
    const tenantId = await createIsolatedTenant(conn, `RACE`);
    const kernelA = createKernel(first.db, undefined, { tenantId });
    const kernelB = createKernel(second.db, undefined, { tenantId });
    const quoteId = await seedApprovedQuote(kernelA, `race-${suffix()}`);

    for (let round = 1; round <= RACE_ROUNDS; round += 1) {
      // 两条独立连接 → 两个独立连接池 → 并发时必然落在不同的后端连接上。
      const shareId = await createShare(kernelA, quoteId);

      const attempts = await Promise.allSettled([
        kernelA.shares.revoke(shareId, HUMAN),
        kernelB.shares.revoke(shareId, HUMAN),
      ]);
      const succeeded = attempts.filter((entry) => entry.status === "fulfilled");
      const rejected = attempts.filter(
        (entry): entry is PromiseRejectedResult => entry.status === "rejected",
      );
      const detail =
        `第 ${round}/${RACE_ROUNDS} 轮：回执成功 ${succeeded.length}/2 次，` +
        `失败 ${rejected.length} 次` +
        (rejected.length > 0
          ? `（${rejected.map((entry) => String(postgresCode(entry.reason))).join(",")}）`
          : "");

      // 核心不变式：两个并发请求都必须成功 —— 撤销是幂等操作，不是「谁先谁赢」。
      expect(
        rejected.length,
        `并发撤销对外报错：${detail} —— 后到的一方撞上唯一索引报 23505，` +
          `链接其实已撤销，客户却看到「撤销失败」`,
      ).toBe(0);
      expect(succeeded.length, `并发撤销失败：${detail}`).toBe(2);

      // 23505 不得冒出到接口层。
      for (const entry of rejected) {
        expect(
          postgresCode(entry.reason),
          `唯一约束冲突外泄：${detail} —— 23505 说明撤销仍不是原子幂等的`,
        ).not.toBe("23505");
      }

      // 数据库里始终只有一条 REVOKED 事实。
      const events = await revokedEvents(conn, tenantId, shareId);
      expect(
        events.length,
        `REVOKED 事实条数错误：${detail} —— 事实链上只能有一条 REVOKED 终态事实`,
      ).toBe(1);

      // 只有真正完成状态转移的那一次写审计。
      const audits = await revokeAudits(conn, tenantId, shareId);
      expect(
        audits.length,
        `审计条数错误：${detail} —— 成功 ${succeeded.length} 次却写了 ${audits.length} 条撤销审计`,
      ).toBe(1);

      // revoked_at 只写一次：两个回执必须是同一个时间戳，且与库里一致。
      const stats = succeeded.map((entry) => entry.value);
      expect(stats[0]?.revokedAt, `撤销时间缺失：${detail}`).toBeTruthy();
      expect(
        stats[0]?.revokedAt,
        `撤销时间不一致：${detail} —— 两个回执报了不同的 revokedAt，说明 revoked_at 被写了两次`,
      ).toBe(stats[1]?.revokedAt);

      const rows = await conn
        .select()
        .from(quoteShares)
        .where(and(eq(quoteShares.id, shareId), eq(quoteShares.tenantId, tenantId)))
        .limit(1);
      expect(rows[0]?.revokedAt?.toISOString(), `库里撤销时间与回执不一致：${detail}`).toBe(
        stats[0]?.revokedAt,
      );
    }
  }, 120_000);

  it("顺序重复撤销：幂等成功，不新增事实、不新增审计", async () => {
    const conn = requireDb();
    const tenantId = await createIsolatedTenant(conn, `SEQ`);
    const kernel = createKernel(conn, undefined, { tenantId });
    const quoteId = await seedApprovedQuote(kernel, `seq-${suffix()}`);
    const shareId = await createShare(kernel, quoteId);

    const first = await kernel.shares.revoke(shareId, HUMAN);
    const second = await kernel.shares.revoke(shareId, HUMAN);

    // 幂等：第二次不再改写撤销时间。
    expect(second.revokedAt).toBe(first.revokedAt);
    expect(first.revokedAt).toBeTruthy();

    expect(await revokedEvents(conn, tenantId, shareId)).toHaveLength(1);
    expect(await revokeAudits(conn, tenantId, shareId)).toHaveLength(1);
  }, 60_000);

  it("撤销不存在 / 不属于本租户的链接：仍返回 404 语义", async () => {
    const conn = requireDb();
    const tenantId = await createIsolatedTenant(conn, `NF`);
    const otherTenantId = await createIsolatedTenant(conn, `NF-OTHER`);
    const kernel = createKernel(conn, undefined, { tenantId });
    const otherKernel = createKernel(conn, undefined, { tenantId: otherTenantId });
    const quoteId = await seedApprovedQuote(kernel, `nf-${suffix()}`);
    const shareId = await createShare(kernel, quoteId);

    // 不存在的链接。
    await expect(kernel.shares.revoke(randomUUID(), HUMAN)).rejects.toMatchObject({
      code: "RESOURCE_NOT_FOUND",
      details: { resourceType: "quote_share" },
    });

    // 存在但属于别的租户：越权按「不存在」处理，不得变成 200。
    await expect(otherKernel.shares.revoke(shareId, HUMAN)).rejects.toMatchObject({
      code: "RESOURCE_NOT_FOUND",
      details: { resourceType: "quote_share", resourceId: shareId },
    });

    // 被判「不存在」的链接不能留下任何事实或审计。
    expect(await revokedEvents(conn, tenantId, shareId)).toHaveLength(0);
    expect(await revokeAudits(conn, tenantId, shareId)).toHaveLength(0);
  }, 60_000);
});
