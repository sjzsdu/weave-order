import {
  auditLog,
  createDb,
  DEFAULT_TENANT_ID,
  quoteShareEvents,
  quoteShareMessageOutbox,
  quoteShares,
} from "@weave-order/db";
import type { Db } from "@weave-order/db";
import { and, eq } from "drizzle-orm";
import { randomUUID } from "node:crypto";
import { Pool } from "pg";
import type { PoolClient } from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createKernel } from "../src/kernel";
import type { Kernel, KernelContext } from "../src/kernel";
import { CustomerService } from "../src/kernel/customers.service";
import { ImportService } from "../src/kernel/import.service";
import { SampleIndexService } from "../src/kernel/sample-index.service";
import { SampleService } from "../src/kernel/samples.service";
import { createEmbeddingProvider } from "../src/platform/embedding";
import { PublicShareService } from "../src/shares/public-share.service";

/**
 * C-001 v5：分享事实链的「生成事实」与「客户留言投递」落库。
 *
 * 守四条不可退让的底线：
 * 1. 生成链接与 `GENERATED` 事实同事务——不允许「链接建了但没有事实」；
 * 2. 同一链接不可能有第二条 `GENERATED`（数据库唯一索引拒绝，不靠应用自觉）；
 * 3. 客户留言与投递行同事务——不允许「客户问了但没人知道要投」；
 * 4. 投递行受租户 RLS 约束，跨租户读不到。
 *
 * 真连 PostgreSQL：这些性质都在数据库约束上，应用层 mock 测不出来。
 */
const DATABASE_URL =
  process.env.DATABASE_URL ?? "postgres://weave:weave@localhost:5433/weave_order";
const APP_URL =
  process.env.APP_DATABASE_URL ?? DATABASE_URL.replace("weave:weave@", "weave_app:weave_app@");

/** 造数 + 生成链接：需要 `sample.write` 与 `quote.write`（WAN-328 能力闸），取 MANAGER。 */
const HUMAN: KernelContext = { actor: { type: "HUMAN", id: "outbox-sales", role: "MANAGER" } };
/**
 * 导入删重导的写入方：`resetExisting` 自 WAN-366 起走 `resource.merge`（仅 OWNER）。
 * 这里验的是「删报价时显式清理投递行，不发生 23503」，与「谁有权删」无关，所以单独取老板。
 */
const IMPORT_RESET_HUMAN: KernelContext = {
  actor: { type: "HUMAN", id: "outbox-import-reset", role: "OWNER" },
};
const AGENT: KernelContext = { actor: { type: "AGENT", id: "outbox-agent" } };
const VISITOR = { ip: "203.0.113.77", userAgent: "vitest-outbox" };

let available = false;
let db: Db | null = null;
let publicPool: Pool | null = null;
let owner: Pool | null = null;
let app: Pool | null = null;
let usesAppRole = false;

const suffix = () => `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`;

beforeAll(async () => {
  const probe = new Pool({ connectionString: DATABASE_URL, connectionTimeoutMillis: 1500, max: 2 });
  try {
    const table = await probe.query<{ exists: boolean }>(
      "SELECT to_regclass('public.quote_share_message_outbox') IS NOT NULL AS exists",
    );
    available = table.rows[0]?.exists === true;
    if (available) {
      db = createDb(DATABASE_URL).db;
      publicPool = new Pool({ connectionString: DATABASE_URL, max: 4 });
      owner = new Pool({ connectionString: DATABASE_URL, max: 2 });
      app = new Pool({ connectionString: APP_URL, max: 2 });
      const role = await app.query<{ bypass: boolean }>(
        "SELECT rolbypassrls AS bypass FROM pg_roles WHERE rolname = current_user",
      );
      usesAppRole = role.rows[0]?.bypass === false;
    }
  } catch {
    available = false;
  } finally {
    await probe.end();
  }
});

afterAll(async () => {
  await publicPool?.end();
  await owner?.end();
  await app?.end();
});

function kernelOf(): Kernel {
  if (!db) throw new Error("数据库不可用");
  return createKernel(db);
}

/** 一张已确认的报价 + 它的客户 id。 */
async function approvedQuote(kernel: Kernel): Promise<{ quoteId: string; customerId: string }> {
  const id = suffix();
  const customer = await kernel.customers.create(
    {
      code: `OB-C-${id}`,
      name: "绍兴云裳",
      contactName: "陈曦",
      contactPhone: "13905718888",
    },
    HUMAN,
  );
  const sample = await kernel.samples.create(
    {
      code: `OB-S-${id}`,
      name: "60S 精梳棉弹力府绸",
      unit: "meter",
      costFloor: { amount: 1500, currency: "CNY" },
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
          quantity: { value: 300, unit: "meter" },
          unitPrice: { amount: 1880, currency: "CNY" },
        },
      ],
    },
    AGENT,
  );
  await kernel.quotes.confirmDraft(draft.id, HUMAN);
  return { quoteId: draft.id, customerId: customer.id };
}

/** 以 weave_app 身份、指定租户执行一段 SQL（真正触发 RLS）。 */
async function asTenant(
  pool: Pool,
  tenantId: string,
  fn: (client: PoolClient) => Promise<void>,
): Promise<void> {
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    await client.query("SELECT set_config('app.tenant_id', $1, true)", [tenantId]);
    await fn(client);
    await client.query("ROLLBACK");
  } catch (error) {
    await client.query("ROLLBACK");
    throw error;
  } finally {
    client.release();
  }
}

/**
 * 自建一个专属租户，供「装触发器造失败」的用例使用。
 *
 * 与 `share-delivery.integration.test.ts` 里的同名 helper 同形状：vitest 让测试文件
 * 并行跑，触发器只在这个租户内生效，别的文件照常写事实。两处各有一份而不是抽到
 * `packages/test-support`，是因为跨文件复用要连带改那份已 tenant 化的用例。
 */
async function isolatedTenant(pool: Pool, label: string): Promise<string> {
  const tenantId = randomUUID();
  await pool.query("INSERT INTO tenants (id, slug, name, status) VALUES ($1, $2, $3, 'ACTIVE')", [
    tenantId,
    `test-${label}-${tenantId.slice(0, 8)}`,
    `分享事实用例租户 ${label}`,
  ]);
  return tenantId;
}

/** drizzle 会把 PG 错误包一层 DrizzleQueryError，SQLSTATE 在 cause 链上。 */
function pgErrorCode(error: unknown): string | undefined {
  let current: unknown = error;
  for (let depth = 0; depth < 5 && current; depth += 1) {
    const candidate = (current as { code?: unknown }).code;
    if (typeof candidate === "string") return candidate;
    current = (current as { cause?: unknown }).cause;
  }
  return undefined;
}

describe("分享事实链：生成事实与留言投递（集成）", () => {
  it("生成链接与 GENERATED 事实同事务落库", async (ctx) => {
    if (!available) ctx.skip();
    const database = db;
    if (!database) throw new Error("数据库不可用");
    const kernel = kernelOf();
    const { quoteId } = await approvedQuote(kernel);

    const created = await kernel.shares.createForQuote(quoteId, {}, HUMAN);

    const generated = await database
      .select()
      .from(quoteShareEvents)
      .where(
        and(
          eq(quoteShareEvents.shareId, created.share.id),
          eq(quoteShareEvents.event, "GENERATED"),
        ),
      );
    expect(generated).toHaveLength(1);
    // 事实里带得上「这个链接是怎么来的」：报价、锁定的版本、收件联系人。
    expect(generated[0]?.meta).toMatchObject({
      quoteId,
      version: created.share.version,
      contactId: created.share.contactId,
    });
    // 链接行与事实行同时可见：不存在只有一半的中间态。
    const shareRows = await database
      .select()
      .from(quoteShares)
      .where(eq(quoteShares.id, created.share.id));
    expect(shareRows).toHaveLength(1);
  }, 30_000);

  it("同一链接不可能有第二条 GENERATED：唯一索引直接拒绝", async (ctx) => {
    if (!available) ctx.skip();
    const database = db;
    if (!database) throw new Error("数据库不可用");
    const kernel = kernelOf();
    const { quoteId } = await approvedQuote(kernel);
    const created = await kernel.shares.createForQuote(quoteId, {}, HUMAN);

    let duplicate: string | undefined;
    try {
      await database.insert(quoteShareEvents).values({
        tenantId: DEFAULT_TENANT_ID,
        shareId: created.share.id,
        event: "GENERATED",
        meta: null,
      });
    } catch (error) {
      duplicate = pgErrorCode(error);
    }
    expect(duplicate).toBe("23505");

    const count = await database
      .select()
      .from(quoteShareEvents)
      .where(
        and(
          eq(quoteShareEvents.shareId, created.share.id),
          eq(quoteShareEvents.event, "GENERATED"),
        ),
      );
    expect(count).toHaveLength(1);
  }, 30_000);

  it("GENERATED 写不进去时整笔回滚：不会留下「链接建了但无事实」", async (ctx) => {
    if (!available) ctx.skip();
    const database = db;
    const pool = owner;
    if (!database || !pool) throw new Error("数据库不可用");
    // 专属租户：这一轮会装上「GENERATED 必定失败」的触发器，全局触发器会连累同时段
    // 并行跑的其它测试文件（它们也在写分享事实），所以只在自建租户里造失败。
    const tenantId = await isolatedTenant(pool, "generated-rollback");
    const kernel = createKernel(database, undefined, { tenantId });
    const { quoteId } = await approvedQuote(kernel);

    // 用触发器把 GENERATED 的写入打断，模拟「事实写失败」。
    const client = await pool.connect();
    try {
      // 已经装过就换新的：中断的上一轮可能把触发器留在库里。
      await client.query(
        "DROP TRIGGER IF EXISTS test_reject_generated_event_trg ON quote_share_events",
      );
      await client.query(
        `CREATE OR REPLACE FUNCTION test_reject_generated_event() RETURNS trigger
         LANGUAGE plpgsql AS $$
         BEGIN
           IF NEW.tenant_id = '${tenantId}'::uuid AND NEW.event = 'GENERATED' THEN
             RAISE EXCEPTION 'forced: GENERATED event rejected';
           END IF;
           RETURN NEW;
         END $$`,
      );
      await client.query(
        `CREATE TRIGGER test_reject_generated_event_trg
         BEFORE INSERT ON quote_share_events
         FOR EACH ROW EXECUTE FUNCTION test_reject_generated_event()`,
      );
    } finally {
      client.release();
    }

    try {
      await expect(kernel.shares.createForQuote(quoteId, {}, HUMAN)).rejects.toThrow();

      // 整笔回滚：链接行也没留下。
      const shareRows = await database
        .select()
        .from(quoteShares)
        .where(and(eq(quoteShares.quoteId, quoteId), eq(quoteShares.tenantId, tenantId)));
      expect(shareRows).toHaveLength(0);
      const generated = await database
        .select()
        .from(quoteShareEvents)
        .where(
          and(eq(quoteShareEvents.tenantId, tenantId), eq(quoteShareEvents.event, "GENERATED")),
        );
      expect(generated).toHaveLength(0);
    } finally {
      const cleanup = await pool.connect();
      try {
        await cleanup.query(
          "DROP TRIGGER IF EXISTS test_reject_generated_event_trg ON quote_share_events",
        );
        await cleanup.query("DROP FUNCTION IF EXISTS test_reject_generated_event()");
      } catch {
        // 触发器只作用于本用例那个用完即弃的租户，残留不再殃及并行文件；
        // 这里不抛，免得清理失败盖住主体断言的真实错误。
      } finally {
        cleanup.release();
      }
    }
  }, 30_000);

  it("客户留言与投递行同事务落库，且投递表不复制留言正文", async (ctx) => {
    if (!available || !publicPool) ctx.skip();
    const database = db;
    const pool = publicPool;
    if (!database || !pool) throw new Error("数据库不可用");
    const kernel = kernelOf();
    const publicShare = new PublicShareService(pool);
    const { quoteId, customerId } = await approvedQuote(kernel);
    const created = await kernel.shares.createForQuote(quoteId, {}, HUMAN);

    const message = "第 2 行的克重能确认到 220g 吗？";
    const asked = await publicShare.ask(created.token, { message, lineIndex: 1 }, VISITOR);

    // 事件行：正文与行号在 meta 里。
    const events = await database
      .select()
      .from(quoteShareEvents)
      .where(
        and(eq(quoteShareEvents.id, asked.eventId), eq(quoteShareEvents.event, "QUESTION_ASKED")),
      );
    expect(events).toHaveLength(1);
    expect(events[0]?.meta).toMatchObject({ message, lineIndex: 1 });

    // 投递行：路由与投递状态齐全，默认 PENDING / attempts=0 / 立即可领。
    const deliveries = await kernel.shares.listDeliveriesForShare(created.share.id);
    expect(deliveries).toHaveLength(1);
    expect(deliveries[0]).toMatchObject({
      eventId: asked.eventId,
      shareId: created.share.id,
      customerId,
      assigneeId: HUMAN.actor.id,
      lineIndex: 1,
      status: "PENDING",
      attempts: 0,
      lastError: null,
      deliveredAt: null,
    });
    expect(new Date(deliveries[0]!.nextAttemptAt).getTime()).toBeLessThanOrEqual(Date.now() + 1000);

    // 正文唯一归属是事件：投递表里一个字都不该有。
    const raw = await database
      .select()
      .from(quoteShareMessageOutbox)
      .where(eq(quoteShareMessageOutbox.eventId, asked.eventId));
    expect(JSON.stringify(raw)).not.toContain(message);
  }, 30_000);

  it("同一 event_id 只可能有一条投递行：UNIQUE(tenant_id, event_id) 生效", async (ctx) => {
    if (!available) ctx.skip();
    const database = db;
    if (!database) throw new Error("数据库不可用");
    const kernel = kernelOf();
    const pool = publicPool;
    if (!pool) throw new Error("数据库不可用");
    const publicShare = new PublicShareService(pool);
    const { quoteId, customerId } = await approvedQuote(kernel);
    const created = await kernel.shares.createForQuote(quoteId, {}, HUMAN);
    const asked = await publicShare.ask(created.token, { message: "重复投递？" }, VISITOR);

    let duplicate: string | undefined;
    try {
      await database.insert(quoteShareMessageOutbox).values({
        tenantId: DEFAULT_TENANT_ID,
        eventId: asked.eventId,
        shareId: created.share.id,
        customerId,
        assigneeId: HUMAN.actor.id,
        lineIndex: null,
        status: "PENDING",
        attempts: 0,
        nextAttemptAt: new Date(),
      });
    } catch (error) {
      duplicate = pgErrorCode(error);
    }
    expect(duplicate).toBe("23505");
  }, 30_000);

  it("投递行受租户 RLS 约束：跨租户读不到", async (ctx) => {
    if (!available || !owner || !app) ctx.skip();
    if (!usesAppRole) ctx.skip();
    const pool = owner;
    const appPool = app;
    const kernel = kernelOf();
    const publicPool_ = publicPool;
    if (!pool || !appPool || !publicPool_) throw new Error("数据库不可用");
    const publicShare = new PublicShareService(publicPool_);
    const { quoteId, customerId } = await approvedQuote(kernel);
    const created = await kernel.shares.createForQuote(quoteId, {}, HUMAN);
    const asked = await publicShare.ask(created.token, { message: "租户隔离检查" }, VISITOR);

    const tenantA = DEFAULT_TENANT_ID;
    const tenantB = randomUUID();
    // 用 owner 连接（BYPASSRLS）造一条属于租户 B 的投递行。
    // 事件 id 与租户 A 那条相同是故意的：只有 RLS 能挡住它，唯一索引挡不住。
    const inserted = await pool.query<{ id: string }>(
      `INSERT INTO quote_share_message_outbox
         (tenant_id, event_id, share_id, customer_id, assignee_id, status, attempts, next_attempt_at)
       VALUES ($1, $2, $3, $4, 'other-tenant', 'PENDING', 0, now())
       RETURNING id`,
      [tenantB, asked.eventId, created.share.id, customerId],
    );
    const tenantBRowId = inserted.rows[0]?.id;
    expect(tenantBRowId).toBeTruthy();

    // 租户 A 读：看不见租户 B 那条。
    await asTenant(appPool, tenantA, async (client) => {
      const result = await client.query<{ count: string }>(
        "SELECT count(*)::text AS count FROM quote_share_message_outbox WHERE id = $1",
        [tenantBRowId],
      );
      expect(result.rows[0]?.count).toBe("0");
    });
    // 租户 B 读：看得见自己那一条。
    await asTenant(appPool, tenantB, async (client) => {
      const result = await client.query<{ count: string }>(
        "SELECT count(*)::text AS count FROM quote_share_message_outbox WHERE id = $1",
        [tenantBRowId],
      );
      expect(result.rows[0]?.count).toBe("1");
    });
  }, 30_000);

  it("worker 领取失败投递行时走 (tenant_id, status, next_attempt_at) 索引", async (ctx) => {
    if (!available || !owner) ctx.skip();
    const pool = owner;
    if (!pool) throw new Error("数据库不可用");
    const kernel = kernelOf();
    const { quoteId, customerId } = await approvedQuote(kernel);
    const created = await kernel.shares.createForQuote(quoteId, {}, HUMAN);
    const tenant = randomUUID();
    const client = await pool.connect();
    try {
      await client.query("BEGIN");
      // 造一个贴近生产的形状：同租户下两万条投递行，绝大部分已投完，
      // 只剩几十条「投递失败、退避已到期」的 PENDING 行等着 worker 领取。
      //
      // 另外两条索引（按 share / 按 event）在这个查询上只能用到 tenant_id 前缀，
      // 会把两万行全捞出来再过滤；只有 (tenant_id, status, next_attempt_at) 能
      // 把 status 直接下推到索引里。
      //
      // 注：next_attempt_at <= now() 里的 now() 是 STABLE 而不是 IMMUTABLE，
      // PostgreSQL 不能拿它当索引边界——索引负责把 (租户, 状态) 收窄，
      // 时间条件在这一步由索引条目本身过滤掉。
      await client.query(
        `WITH new_events AS (
           INSERT INTO quote_share_events (tenant_id, share_id, event, meta)
           SELECT $1, $2, 'QUESTION_ASKED', NULL FROM generate_series(1, 20000)
           RETURNING id
         )
         INSERT INTO quote_share_message_outbox
           (tenant_id, event_id, share_id, customer_id, assignee_id, status, attempts, next_attempt_at, delivered_at)
         SELECT $1, e.id, $2, $3, 'seed',
                CASE WHEN e.n <= 50 THEN 'PENDING' ELSE 'DELIVERED' END,
                CASE WHEN e.n <= 50 THEN 2 ELSE 0 END,
                now() - interval '1 minute',
                CASE WHEN e.n <= 50 THEN NULL ELSE now() END
         FROM (SELECT id, row_number() OVER (ORDER BY id) AS n FROM new_events) e`,
        [tenant, created.share.id, customerId],
      );
      await client.query("ANALYZE quote_share_message_outbox");

      const plan = await client.query<{ "QUERY PLAN": string }>(
        `EXPLAIN (COSTS OFF)
         SELECT id FROM quote_share_message_outbox
         WHERE tenant_id = $1 AND status = 'PENDING' AND next_attempt_at <= now()`,
        [tenant],
      );
      const planText = plan.rows.map((row) => row["QUERY PLAN"]).join("\n");
      expect(planText).toContain("quote_share_message_outbox_tenant_status_next_idx");
      expect(planText).not.toContain("Seq Scan on quote_share_message_outbox");
    } finally {
      await client.query("ROLLBACK").catch(() => undefined);
      client.release();
    }
  }, 60_000);

  it("内核只读方法按 share_id 返回投递行，别的链接读不到", async (ctx) => {
    if (!available) ctx.skip();
    const kernel = kernelOf();
    const publicPool_ = publicPool;
    if (!publicPool_) throw new Error("数据库不可用");
    const publicShare = new PublicShareService(publicPool_);
    const { quoteId } = await approvedQuote(kernel);
    const created = await kernel.shares.createForQuote(quoteId, {}, HUMAN);
    await publicShare.ask(created.token, { message: "按链接查投递" }, VISITOR);

    const own = await kernel.shares.listDeliveriesForShare(created.share.id);
    expect(own).toHaveLength(1);
    const other = await kernel.shares.listDeliveriesForShare(randomUUID());
    expect(other).toHaveLength(0);
  }, 30_000);

  it("import reset 显式清理投递行并留审计，不让 RESTRICT 撞死删报价", async (ctx) => {
    if (!available || !publicPool) ctx.skip();
    const database = db;
    const pool = publicPool;
    if (!database || !pool) throw new Error("数据库不可用");
    const kernel = kernelOf();
    const publicShare = new PublicShareService(pool);
    const id = suffix();
    const customerCode = `OB-IMP-${id}`;

    // 老客户 + 老报价 + 老分享 + 一条客户留言（产生一条投递行）。
    const customer = await kernel.customers.create(
      { code: customerCode, name: "导入重置客户" },
      HUMAN,
    );
    const sample = await kernel.samples.create(
      {
        code: `OB-IMP-S-${id}`,
        name: "导入重置面料",
        unit: "meter",
        costFloor: { amount: 1500, currency: "CNY" },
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
            quantity: { value: 100, unit: "meter" },
            unitPrice: { amount: 1880, currency: "CNY" },
          },
        ],
      },
      AGENT,
    );
    await kernel.quotes.confirmDraft(draft.id, HUMAN);
    const created = await kernel.shares.createForQuote(draft.id, {}, HUMAN);
    const asked = await publicShare.ask(created.token, { message: "导入重置前留的留言" }, VISITOR);

    const before = await database
      .select()
      .from(quoteShareMessageOutbox)
      .where(eq(quoteShareMessageOutbox.eventId, asked.eventId));
    expect(before).toHaveLength(1);

    // import reset：同 code 重导，旧的报价（含分享与投递行）被替换掉。
    const importer = new ImportService(
      database,
      new CustomerService(database, DEFAULT_TENANT_ID),
      new SampleService(
        database,
        createEmbeddingProvider(),
        DEFAULT_TENANT_ID,
        undefined,
        new SampleIndexService(database, createEmbeddingProvider(), DEFAULT_TENANT_ID),
      ),
      new SampleIndexService(database, createEmbeddingProvider(), DEFAULT_TENANT_ID),
      DEFAULT_TENANT_ID,
    );
    const result = await importer.execute(
      { customers: [{ code: customerCode, name: "导入重置后客户" }] },
      IMPORT_RESET_HUMAN,
      { resetExisting: true },
    );
    expect(result.committed).toBe(true);

    // 投递行被显式删掉了（不是被级联静默抹掉）。
    const after = await database
      .select()
      .from(quoteShareMessageOutbox)
      .where(eq(quoteShareMessageOutbox.eventId, asked.eventId));
    expect(after).toHaveLength(0);

    // 逐条 IMPORT_RESET 审计记录了被删的投递行与 eventId。
    const audits = await database
      .select()
      .from(auditLog)
      .where(
        and(
          eq(auditLog.action, "IMPORT_RESET"),
          eq(auditLog.entityType, "quote_share_message_outbox"),
        ),
      );
    const mine = audits.filter((row) => JSON.stringify(row.before ?? {}).includes(asked.eventId));
    expect(mine.length).toBeGreaterThanOrEqual(1);
  }, 60_000);
});
