import {
  auditLog,
  createDb,
  openTenantSession,
  quoteShareEvents,
  quoteShares,
  tenants,
} from "@weave-order/db";
import type { Db, TenantSession } from "@weave-order/db";
import { and, eq } from "drizzle-orm";
import { randomUUID } from "node:crypto";
import { Pool } from "pg";
import type { DatabaseProbe } from "@weave-order/test-support";
import { probeDatabase } from "@weave-order/test-support";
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
/**
 * 生产应用角色（NOBYPASSRLS）：受限角色维度的撤销必须跑在这条连接上（INV-05）。
 * owner 连接绕过 RLS/GRANT，「代码全绿、生产角色下被拒」这一类缺陷它抓不住。
 */
const APP_URL =
  process.env.APP_DATABASE_URL ?? "postgres://weave_app:weave_app@localhost:5433/weave_order";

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
/** 应用角色连接池：每条受限角色会话独占一条连接。 */
let appPool: Pool | null = null;
let appDatabaseProbe!: DatabaseProbe;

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
  // 受限角色探测：库不可用时 CI 直接红（probe.require），本地离线才允许跳过。
  appDatabaseProbe = await probeDatabase({
    envVar: "APP_DATABASE_URL",
    label: "业务库应用角色 weave_app",
    url: APP_URL,
    checkSql:
      "SELECT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = current_user AND NOT rolsuper AND NOT rolbypassrls) AS exists",
    hint: "迁移会创建 weave_app 角色（`pnpm db:migrate`），并确认 APP_DATABASE_URL 指向同一库",
    connectTimeoutMs: 5000,
  });
  if (appDatabaseProbe.available) {
    appPool = new Pool({ connectionString: APP_URL, max: 4 });
  }
});

afterAll(async () => {
  await primary?.pool.end();
  await secondary?.pool.end();
  await appPool?.end();
  primary = null;
  secondary = null;
  appPool = null;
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

/**
 * 把两种结局都接住再返回：并发用例里任何一路的拒绝都必须由用例自己断言，
 * 不能以「未处理拒绝」的形式逃出去（vitest 会记成套件级 unhandled error）。
 */
function settle<T>(
  run: Promise<T>,
): Promise<{ ok: true; value: T } | { ok: false; error: unknown }> {
  return run.then(
    (value) => ({ ok: true as const, value }),
    (error: unknown) => ({ ok: false as const, error }),
  );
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

// ---------------------------------------------------------------------------
// weave_app 受限角色维度（WAN-323）
//
// 上面的并发用例跑在 owner 连接（BYPASSRLS）上：条件 UPDATE 的形状对了，
// 却证明不了「生产角色下也成立」。生产业务连接是 `weave_app`（NOBYPASSRLS）
// + `app.tenant_id`（INV-05），唯一索引、行锁与 RLS 都在这条连接上真正生效。
// ---------------------------------------------------------------------------

/** 受限角色会话：独占一条 weave_app 连接 + `set_config('app.tenant_id')`。 */
async function appTenant(tenantId: string): Promise<{ session: TenantSession; kernel: Kernel }> {
  if (!appPool) throw new Error("应用连接池不可用（APP_DATABASE_URL 未配置或库不可用）");
  const session = await openTenantSession(appPool, tenantId);
  return { session, kernel: createKernel(session.db, undefined, { tenantId }) };
}

describe("分享撤销（weave_app 受限角色 + RLS）", () => {
  it("受限角色证据：current_user = weave_app 且 rolbypassrls = false", async (ctx) => {
    if (!appDatabaseProbe.require(ctx)) return;
    const pool = appPool;
    if (!pool) throw new Error("应用连接池未初始化");
    const rows = await pool.query<{ current_user: string; rolbypassrls: boolean }>(
      "SELECT current_user, (SELECT rolbypassrls FROM pg_roles WHERE rolname = current_user) AS rolbypassrls",
    );
    expect(rows.rows[0]).toEqual({ current_user: "weave_app", rolbypassrls: false });
  }, 30_000);

  it("受限角色并发双撤销（两条独立 weave_app 连接）：都成功、REVOKED 一条、审计一条、无 23505", async (ctx) => {
    if (!appDatabaseProbe.require(ctx)) return;
    const conn = requireDb();
    const tenantId = await createIsolatedTenant(conn, "APP-RACE");
    // 造数据用 owner 连接（BYPASSRLS），被测撤销走受限角色会话。
    const ownerKernel = createKernel(conn, undefined, { tenantId });
    const quoteId = await seedApprovedQuote(ownerKernel, `app-race-${suffix()}`);

    const first = await appTenant(tenantId);
    const second = await appTenant(tenantId);
    try {
      for (let round = 1; round <= 4; round += 1) {
        const shareId = await createShare(ownerKernel, quoteId);
        const [outcomeA, outcomeB] = await Promise.all([
          settle(first.kernel.shares.revoke(shareId, HUMAN)),
          settle(second.kernel.shares.revoke(shareId, HUMAN)),
        ]);
        const detail =
          `第 ${round}/4 轮：A ${outcomeA.ok ? "成功" : "失败"}、` +
          `B ${outcomeB.ok ? "成功" : "失败"}`;

        // 23505 不得冒出到接口层：撤销是原子幂等的终态迁移。
        for (const outcome of [outcomeA, outcomeB]) {
          if (!outcome.ok) {
            expect(
              postgresCode(outcome.error),
              `唯一约束冲突外泄：${detail} —— 撤销仍不是原子幂等的`,
            ).not.toBe("23505");
            throw outcome.error;
          }
        }
        if (!outcomeA.ok || !outcomeB.ok) throw new Error(`并发撤销失败：${detail}`);

        const stats = [outcomeA.value, outcomeB.value];
        expect(stats[0]?.revokedAt, `撤销时间缺失：${detail}`).toBeTruthy();
        expect(stats[1]?.revokedAt, `撤销时间被写了两次：${detail} —— 两路报了不同 revokedAt`).toBe(
          stats[0]?.revokedAt,
        );

        expect(await revokedEvents(conn, tenantId, shareId)).toHaveLength(1);
        expect(await revokeAudits(conn, tenantId, shareId)).toHaveLength(1);
        const rows = await conn
          .select()
          .from(quoteShares)
          .where(and(eq(quoteShares.id, shareId), eq(quoteShares.tenantId, tenantId)))
          .limit(1);
        expect(rows[0]?.revokedAt?.toISOString()).toBe(stats[0]?.revokedAt);
      }
    } finally {
      await first.session.release();
      await second.session.release();
    }
  }, 120_000);

  it("跨租户 share → 404 且不写任何事实与审计（受限角色 + RLS）", async (ctx) => {
    if (!appDatabaseProbe.require(ctx)) return;
    const conn = requireDb();
    const ownerTenant = await createIsolatedTenant(conn, "APP-XTENANT");
    const otherTenant = await createIsolatedTenant(conn, "APP-XTENANT-OTHER");
    const ownerKernel = createKernel(conn, undefined, { tenantId: ownerTenant });
    const quoteId = await seedApprovedQuote(ownerKernel, `app-xt-${suffix()}`);
    const shareId = await createShare(ownerKernel, quoteId);

    const { session, kernel } = await appTenant(otherTenant);
    try {
      await expect(kernel.shares.revoke(shareId, HUMAN)).rejects.toMatchObject({
        code: "RESOURCE_NOT_FOUND",
        details: { resourceType: "quote_share", resourceId: shareId },
      });
    } finally {
      await session.release();
    }

    expect(await revokedEvents(conn, ownerTenant, shareId)).toHaveLength(0);
    expect(await revokeAudits(conn, ownerTenant, shareId)).toHaveLength(0);
    const rows = await conn
      .select()
      .from(quoteShares)
      .where(and(eq(quoteShares.id, shareId), eq(quoteShares.tenantId, ownerTenant)))
      .limit(1);
    expect(rows[0]?.revokedAt).toBeNull();
  }, 60_000);

  /**
   * 能力闸（WAN-328）：C-001「事实枚举」/「操作矩阵」把 `GENERATED` 与 `REVOKED`
   * 的写入方都定义成「内核，人 + `quote.write`」。
   *
   * WAN-323 曾把这条缺口钉成「现实现行为」（VIEWER 也能撤销），那是把缺陷当预言机：
   * 现在内核入口有闸，用例翻转为契约断言——**生成与撤销都被 PERMISSION_DENIED 拦住，
   * 且零写入**：不写 `REVOKED` 事实、不写撤销审计、`revoked_at` 保持 NULL。
   * 跑在 `weave_app`（NOBYPASSRLS）连接上，保证生产角色下同样成立（INV-05）。
   */
  it("VIEWER（无 quote.write）生成与撤销都被 PERMISSION_DENIED 拦住，零写入", async (ctx) => {
    if (!appDatabaseProbe.require(ctx)) return;
    const conn = requireDb();
    const tenantId = await createIsolatedTenant(conn, "APP-VIEWER");
    const ownerKernel = createKernel(conn, undefined, { tenantId });
    const quoteId = await seedApprovedQuote(ownerKernel, `app-viewer-${suffix()}`);
    const shareId = await createShare(ownerKernel, quoteId);
    const viewer: KernelContext = {
      actor: { type: "HUMAN", id: "revoke-viewer", role: "VIEWER" },
    };

    const { session, kernel } = await appTenant(tenantId);
    try {
      await expect(kernel.shares.revoke(shareId, viewer)).rejects.toMatchObject({
        code: "PERMISSION_DENIED",
      });
      await expect(kernel.shares.createForQuote(quoteId, {}, viewer)).rejects.toMatchObject({
        code: "PERMISSION_DENIED",
      });
      // 角色缺失的智能体上下文被拦；即便它带上 role，非人身份也不得写（契约是「人 + quote.write」）。
      await expect(kernel.shares.revoke(shareId, AGENT)).rejects.toMatchObject({
        code: "PERMISSION_DENIED",
      });
      await expect(
        kernel.shares.revoke(shareId, {
          actor: { type: "AGENT", id: "revoke-atomicity-agent", role: "SALES" },
        }),
      ).rejects.toMatchObject({ code: "PERMISSION_DENIED" });
    } finally {
      await session.release();
    }

    // 零写入：撤销是终态不可逆，被拒的请求不能在任何一张表上留痕。
    expect(await revokedEvents(conn, tenantId, shareId)).toHaveLength(0);
    expect(await revokeAudits(conn, tenantId, shareId)).toHaveLength(0);
    const rows = await conn
      .select()
      .from(quoteShares)
      .where(and(eq(quoteShares.id, shareId), eq(quoteShares.tenantId, tenantId)))
      .limit(1);
    expect(rows[0]?.revokedAt).toBeNull();
    // 生成路径同样零写入：链接条数不变（只有前面那条 owner 建的）。
    const shares = await conn
      .select({ id: quoteShares.id })
      .from(quoteShares)
      .where(and(eq(quoteShares.quoteId, quoteId), eq(quoteShares.tenantId, tenantId)));
    expect(shares).toHaveLength(1);
  }, 60_000);
});
