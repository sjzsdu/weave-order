import {
  auditLog,
  createDb,
  DEFAULT_TENANT_ID,
  itemTimelineEvents,
  quoteShareEvents,
  quoteShareMessageOutbox,
} from "@weave-order/db";
import type { Db } from "@weave-order/db";
import { eq, sql } from "drizzle-orm";
import { randomUUID } from "node:crypto";
import { Pool } from "pg";
import type { PoolClient } from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { TestContext } from "vitest";
import { createKernel } from "../src/kernel";
import type { Kernel, KernelContext } from "../src/kernel";
import { CustomerService } from "../src/kernel/customers.service";
import { ImportService } from "../src/kernel/import.service";
import { SampleIndexService } from "../src/kernel/sample-index.service";
import { SampleService } from "../src/kernel/samples.service";
import {
  DELIVERY_CLAIM_LEASE_MS,
  ShareDeliveryService,
} from "../src/kernel/share-delivery.service";
import { createEmbeddingProvider } from "../src/platform/embedding";
import { PublicShareService } from "../src/shares/public-share.service";

/**
 * C-001 v7：客户留言投递的**后段**——投影、worker、收件箱与导入 reset 清理。
 *
 * 守六条不可退让的底线：
 * 1. worker 把投递行投影成 `item_timeline_events` 一行，成功后回写 `DELIVERED`；
 * 2. 同一 `event_id` 重复投递只留一行（`ON CONFLICT` 生效）；
 * 3. 投递失败只退避重试，不删任何行、不改投影事实，耗尽转 `DEAD`；
 * 4. 收件箱只认 `DELIVERED`：投递中 / 死信 / 崩溃窗口的行都不外泄；
 * 5. 报价没有 `itemId` 时投影 `item_id` 为 NULL，不出现在任何事项时间线；
 * 6. import reset 显式清理投影行与投递行，外键不再报 23503，审计留痕。
 *
 * 另守两条（WAN-322）：
 * 7. 同一行在同一时刻只被一个消费者持有：并发双消费者不重复处理、不重复计数；
 * 8. 缺库不等于通过：CI 下没有真库直接失败，本地离线才允许 skip（并由执行数守卫兜底）。
 *
 * 真连 PostgreSQL：这些性质都在数据库约束与行锁上，应用层 mock 测不出来。
 */
const DATABASE_URL =
  process.env.DATABASE_URL ?? "postgres://weave:weave@localhost:5433/weave_order";
const APP_URL =
  process.env.APP_DATABASE_URL ?? DATABASE_URL.replace("weave:weave@", "weave_app:weave_app@");

const HUMAN: KernelContext = { actor: { type: "HUMAN", id: "delivery-sales" } };
const AGENT: KernelContext = { actor: { type: "AGENT", id: "delivery-agent" } };
const VISITOR = { ip: "203.0.113.91", userAgent: "vitest-delivery" };

let available = false;
/** 库不可用的原因（抹掉可能带密码的连接串），缺库时用来把守卫失败说清楚。 */
let unavailableReason = "";
let db: Db | null = null;
let publicPool: Pool | null = null;
let owner: Pool | null = null;
let app: Pool | null = null;
let usesAppRole = false;

/** GitHub Actions 恒为 `CI=true`；本地开发一般不设。 */
const isCi = process.env.CI === "true";

const suffix = () => `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`;

/** 连接故障摘要：保留错误码与消息，抹掉可能带密码的连接串。 */
function describeConnectError(error: unknown): string {
  const code = (error as { code?: unknown } | null | undefined)?.code;
  const message = error instanceof Error ? error.message : String(error);
  const redacted = message.replace(/postgres(?:ql)?:\/\/\S+/gi, "<连接串已隐藏>");
  return typeof code === "string" && code.length > 0 ? `${code}: ${redacted}` : redacted;
}

/** 把 drizzle 包装过的错误摆平：真正的 PG 报错在 `cause` 链上。 */
function failureText(error: unknown): string {
  const parts: string[] = [];
  let cursor: unknown = error;
  for (let depth = 0; depth < 4 && cursor; depth += 1) {
    if (typeof cursor === "string") parts.push(cursor);
    else if (cursor instanceof Error) parts.push(cursor.message);
    else parts.push(...[cursor].map((value) => JSON.stringify(value) ?? ""));
    cursor = (cursor as { cause?: unknown }).cause;
  }
  return parts.join(" | ");
}

beforeAll(async () => {
  const probe = new Pool({ connectionString: DATABASE_URL, connectionTimeoutMillis: 1500, max: 2 });
  try {
    const table = await probe.query<{ exists: boolean }>(
      "SELECT to_regclass('public.item_timeline_events') IS NOT NULL AS exists",
    );
    available = table.rows[0]?.exists === true;
    if (!available) {
      unavailableReason = "连接成功但表 item_timeline_events 不存在（迁移没跑）";
    }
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
  } catch (error) {
    available = false;
    unavailableReason = describeConnectError(error);
  } finally {
    await probe.end();
  }
});

/**
 * 真库前置判定（WAN-322）。
 *
 * 这些性质全在数据库约束与锁上，应用层 mock 测不出来，所以「跳过」等于什么都没验证。
 * - 库可用 → `true`，用例照常跑；
 * - 库不可用 + 本地离线 → 跳过，返回 `false`（调用方需 `return`）；
 * - 库不可用 + CI → 抛错：门禁不允许静默降级成「一行都没验证」的绿色。
 */
function requireRealDatabase(ctx: TestContext): boolean {
  if (available) return true;
  if (!isCi) {
    ctx.skip();
    return false;
  }
  throw new Error(
    [
      "客户留言投递的 PostgreSQL 不可用：CI 环境必须真实验证投递链路，不允许跳过。",
      "检查 DATABASE_URL 与业务库是否就绪；CI 中先跑 `pnpm db:migrate` 再跑测试。",
      `连接失败：${unavailableReason || "未知原因"}`,
    ].join("\n"),
  );
}

/**
 * 应用角色（无 BYPASSRLS）前置判定：跨租户 RLS 用例少了它同样什么都没验证。
 * 口径与 `requireRealDatabase` 一致：本地跳过，CI 抛错。
 */
function requireAppRole(ctx: TestContext): boolean {
  if (usesAppRole) return true;
  if (!isCi) {
    ctx.skip();
    return false;
  }
  throw new Error(
    `APP_DATABASE_URL 指向的角色带 BYPASSRLS：RLS 用例在 CI 下必须真跑。` +
      `当前连接串指向的角色不可用于租户隔离验证（实际角色绕过 RLS）`,
  );
}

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
      code: `DL-C-${id}`,
      name: "湖州织里",
      contactName: "周敏",
      contactPhone: "13905718888",
    },
    HUMAN,
  );
  const sample = await kernel.samples.create(
    {
      code: `DL-S-${id}`,
      name: "80S 粘胶亚麻",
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
 * 造一个「投影写入必定失败」的触发器。
 *
 * 用触发器而不是删数据来制造失败：外键全是 RESTRICT，删不动；
 * 而触发器只影响这一轮写入，测完就摘掉。
 *
 * `onlyTenant`：只拒这个租户的投影行。vitest 让测试文件并行跑，全局触发器会连累
 * 同时段别的文件（它们的投影行也被拒），并发用例因此总是在自己的租户里造失败。
 */
async function withRejectingProjectionTrigger<T>(
  pool: Pool,
  fn: () => Promise<T>,
  options: { onlyTenant?: string } = {},
): Promise<T> {
  const scope = options.onlyTenant
    ? `IF NEW.tenant_id = '${options.onlyTenant}'::uuid THEN
         RAISE EXCEPTION 'forced: item_timeline_events insert rejected';
       END IF;
       RETURN NEW;`
    : `RAISE EXCEPTION 'forced: item_timeline_events insert rejected';`;
  const client = await pool.connect();
  try {
    // 已经装过就换新的：中断的上一轮可能把触发器留在库里。
    await client.query(
      "DROP TRIGGER IF EXISTS test_reject_item_timeline_event_trg ON item_timeline_events",
    );
    await client.query(
      `CREATE OR REPLACE FUNCTION test_reject_item_timeline_event() RETURNS trigger
       LANGUAGE plpgsql AS $$
       BEGIN
         ${scope}
       END $$`,
    );
    await client.query(
      `CREATE TRIGGER test_reject_item_timeline_event_trg
       BEFORE INSERT ON item_timeline_events
       FOR EACH ROW EXECUTE FUNCTION test_reject_item_timeline_event()`,
    );
  } finally {
    client.release();
  }
  try {
    return await fn();
  } finally {
    const cleanup = await pool.connect();
    try {
      await cleanup.query(
        "DROP TRIGGER IF EXISTS test_reject_item_timeline_event_trg ON item_timeline_events",
      );
      await cleanup.query("DROP FUNCTION IF EXISTS test_reject_item_timeline_event()");
    } finally {
      cleanup.release();
    }
  }
}

/**
 * 造一个「回写必定失败」的触发器：拦下改 `status` 或 `attempts` 的 UPDATE。
 *
 * 用来复现「消费者领到行、写下租约，然后在回写前崩掉」：
 * 领取事务只改 `next_attempt_at`（不碰状态与次数），照常提交；
 * 之后 `markDelivered` / `markFailure` 要改 `status` / `attempts` → 抛错 → 整轮失败。
 * 于是行停在「PENDING + 租约」上，正好是崩溃后数据库里的样子。
 */
async function withRejectingWritebackTrigger<T>(
  pool: Pool,
  onlyTenant: string,
  fn: () => Promise<T>,
): Promise<T> {
  const client = await pool.connect();
  try {
    // 已经装过就换新的：中断的上一轮可能把触发器留在库里。
    await client.query(
      "DROP TRIGGER IF EXISTS test_reject_delivery_writeback_trg ON quote_share_message_outbox",
    );
    await client.query(
      `CREATE OR REPLACE FUNCTION test_reject_delivery_writeback() RETURNS trigger
       LANGUAGE plpgsql AS $$
       BEGIN
         IF NEW.tenant_id = '${onlyTenant}'::uuid
            AND (NEW.status <> OLD.status OR NEW.attempts <> OLD.attempts) THEN
           RAISE EXCEPTION 'forced: delivery writeback rejected';
         END IF;
         RETURN NEW;
       END $$`,
    );
    await client.query(
      `CREATE TRIGGER test_reject_delivery_writeback_trg
       BEFORE UPDATE ON quote_share_message_outbox
       FOR EACH ROW EXECUTE FUNCTION test_reject_delivery_writeback()`,
    );
  } finally {
    client.release();
  }
  try {
    return await fn();
  } finally {
    const cleanup = await pool.connect();
    try {
      await cleanup.query(
        "DROP TRIGGER IF EXISTS test_reject_delivery_writeback_trg ON quote_share_message_outbox",
      );
      await cleanup.query("DROP FUNCTION IF EXISTS test_reject_delivery_writeback()");
    } finally {
      cleanup.release();
    }
  }
}

/**
 * 造一个专属租户（WAN-322 并发/租约用例的隔离手段）。
 *
 * 这些用例要断言「合计计数恰为本例的行数」。默认租户的投递队列是共享的：别的测试
 * 文件也在往同一批里塞留言、也在跑 `runRound`，vitest 又让文件并行跑，合计计数会被
 * 它们抢走的行带偏。自己开一个租户，队列就只有这几行。
 *
 * `tenants` 行必须显式建：客户页要读公司名，缺行会被当成「链接无效」。
 */
async function isolatedTenant(pool: Pool, label: string): Promise<string> {
  const tenantId = randomUUID();
  await pool.query(
    "INSERT INTO tenants (id, slug, name, status) VALUES ($1, $2, $3, 'ACTIVE')",
    [tenantId, `test-${label}-${tenantId.slice(0, 8)}`, `投递用例租户 ${label}`],
  );
  return tenantId;
}

/** 造一批已进入投递队列的客户留言，返回各自的 `eventId`。 */
async function pendingMessages(
  kernel: Kernel,
  publicShare: PublicShareService,
  count: number,
): Promise<string[]> {
  const eventIds: string[] = [];
  for (let index = 0; index < count; index += 1) {
    const { quoteId } = await approvedQuote(kernel);
    const created = await kernel.shares.createForQuote(quoteId, {}, HUMAN);
    const asked = await publicShare.ask(
      created.token,
      { message: `并发领取测试第 ${index + 1} 条` },
      VISITOR,
    );
    eventIds.push(asked.eventId);
  }
  return eventIds;
}

/**
 * 两个**独立连接池**上的两个服务实例：这才是两个消费者，
 * 同一个实例上顺序 await 两次装不出并发。
 */
async function withTwoConsumers<T>(
  tenantId: string,
  fn: (first: ShareDeliveryService, second: ShareDeliveryService) => Promise<T>,
): Promise<T> {
  const a = createDb(DATABASE_URL);
  const b = createDb(DATABASE_URL);
  try {
    return await fn(
      new ShareDeliveryService(a.db, tenantId),
      new ShareDeliveryService(b.db, tenantId),
    );
  } finally {
    await a.pool.end();
    await b.pool.end();
  }
}

describe("客户留言投递后段：投影、worker、收件箱（集成）", () => {
  it("worker 领取投递行，写入投影行并回写 DELIVERED", async (ctx) => {
    if (!requireRealDatabase(ctx)) return;
    const database = db;
    const pool = publicPool;
    if (!database || !pool) throw new Error("数据库不可用");
    const kernel = kernelOf();
    const publicShare = new PublicShareService(pool);
    const { quoteId, customerId } = await approvedQuote(kernel);
    const created = await kernel.shares.createForQuote(quoteId, {}, HUMAN);
    const asked = await publicShare.ask(
      created.token,
      { message: "第 1 行的门幅能确认吗？", lineIndex: 0 },
      VISITOR,
    );

    const round = await kernel.shareDelivery.runRound();
    expect(round.delivered).toBeGreaterThanOrEqual(1);

    // 投影行：路由齐全，时间取留言事实时间而不是落库时间。
    const projections = await database
      .select()
      .from(itemTimelineEvents)
      .where(eq(itemTimelineEvents.eventId, asked.eventId));
    expect(projections).toHaveLength(1);
    expect(projections[0]).toMatchObject({
      tenantId: DEFAULT_TENANT_ID,
      shareId: created.share.id,
      customerId,
      assigneeId: HUMAN.actor.id,
      lineIndex: 0,
      source: "QUOTE_SHARE_QUESTION",
      handledAt: null,
      handledBy: null,
    });

    // 事实时间：投影行的 created_at 必须等于 QUESTION_ASKED 的 created_at。
    const facts = await database
      .select()
      .from(quoteShareEvents)
      .where(eq(quoteShareEvents.id, asked.eventId));
    expect(facts[0]?.createdAt.toISOString()).toBe(projections[0]?.createdAt.toISOString());

    // 投递行回写 DELIVERED。
    const deliveries = await database
      .select()
      .from(quoteShareMessageOutbox)
      .where(eq(quoteShareMessageOutbox.eventId, asked.eventId));
    expect(deliveries).toHaveLength(1);
    expect(deliveries[0]?.status).toBe("DELIVERED");
    expect(deliveries[0]?.deliveredAt).not.toBeNull();
    expect(deliveries[0]?.lastError).toBeNull();

    // 收件箱能读到这条（业务员 = share.createdBy）。
    const inbox = await kernel.shareDelivery.listInbox(HUMAN.actor.id);
    expect(inbox.some((row) => row.eventId === asked.eventId)).toBe(true);
  }, 30_000);

  it("重复投递同一 event_id 只产生一条投影行", async (ctx) => {
    if (!requireRealDatabase(ctx)) return;
    const database = db;
    const pool = publicPool;
    if (!database || !pool) throw new Error("数据库不可用");
    const kernel = kernelOf();
    const publicShare = new PublicShareService(pool);
    const { quoteId } = await approvedQuote(kernel);
    const created = await kernel.shares.createForQuote(quoteId, {}, HUMAN);
    const asked = await publicShare.ask(created.token, { message: "重复投递测试" }, VISITOR);

    await kernel.shareDelivery.runRound();
    await kernel.shareDelivery.runRound();

    // 模拟崩溃重投：投递行退回 PENDING 再投一次。
    await database
      .update(quoteShareMessageOutbox)
      .set({ status: "PENDING", deliveredAt: null })
      .where(eq(quoteShareMessageOutbox.eventId, asked.eventId));
    await kernel.shareDelivery.runRound();

    const projections = await database
      .select()
      .from(itemTimelineEvents)
      .where(eq(itemTimelineEvents.eventId, asked.eventId));
    expect(projections).toHaveLength(1);
  }, 30_000);

  it("投递失败：退避重试，次数与失败码正确，且不删任何行", async (ctx) => {
    if (!requireRealDatabase(ctx)) return;
    const database = db;
    const pool = publicPool;
    const ownerPool = owner;
    if (!database || !pool || !ownerPool) throw new Error("数据库不可用");
    // 专属租户：这一轮会把「投影必定失败」的触发器装上，全局触发器会连累同时段
    // 并行跑的其它测试文件；只在自建租户里造失败，别的文件照常投递。
    const tenantId = await isolatedTenant(pool, "backoff");
    const kernel = createKernel(database, undefined, { tenantId });
    const publicShare = new PublicShareService(pool);
    const { quoteId } = await approvedQuote(kernel);
    const created = await kernel.shares.createForQuote(quoteId, {}, HUMAN);
    const asked = await publicShare.ask(created.token, { message: "退避测试" }, VISITOR);

    const clock = new Date("2026-06-01T00:00:00.000Z");
    const round = await withRejectingProjectionTrigger(
      ownerPool,
      () => kernel.shareDelivery.runRound({ now: () => clock, backoffBaseMs: 60_000 }),
      { onlyTenant: tenantId },
    );
    expect(round.failed).toBeGreaterThanOrEqual(1);
    expect(round.delivered).toBe(0);

    const deliveries = await database
      .select()
      .from(quoteShareMessageOutbox)
      .where(eq(quoteShareMessageOutbox.eventId, asked.eventId));
    expect(deliveries).toHaveLength(1);
    expect(deliveries[0]?.status).toBe("PENDING");
    expect(deliveries[0]?.attempts).toBe(1);
    expect(deliveries[0]?.lastError).toMatch(/^PROJECTION_INSERT_FAILED/);
    // 退避：第一次失败推到 1 分钟后。
    expect(deliveries[0]?.nextAttemptAt.toISOString()).toBe(
      new Date(clock.getTime() + 60_000).toISOString(),
    );

    // 失败没有产生投影行，也没有删掉留言事实或投递行。
    const projections = await database
      .select()
      .from(itemTimelineEvents)
      .where(eq(itemTimelineEvents.eventId, asked.eventId));
    expect(projections).toHaveLength(0);
    const facts = await database
      .select()
      .from(quoteShareEvents)
      .where(eq(quoteShareEvents.id, asked.eventId));
    expect(facts).toHaveLength(1);

    // 触发器摘掉后下一轮就投出去了。
    const retry = await kernel.shareDelivery.runRound();
    expect(retry.delivered).toBeGreaterThanOrEqual(1);
    const after = await database
      .select()
      .from(quoteShareMessageOutbox)
      .where(eq(quoteShareMessageOutbox.eventId, asked.eventId));
    expect(after[0]?.status).toBe("DELIVERED");
  }, 30_000);

  it("退避耗尽转 DEAD 并告警，行仍在库里", async (ctx) => {
    if (!requireRealDatabase(ctx)) return;
    const database = db;
    const pool = publicPool;
    const ownerPool = owner;
    if (!database || !pool || !ownerPool) throw new Error("数据库不可用");
    const tenantId = await isolatedTenant(pool, "dead");
    const kernel = createKernel(database, undefined, { tenantId });
    const publicShare = new PublicShareService(pool);
    const { quoteId } = await approvedQuote(kernel);
    const created = await kernel.shares.createForQuote(quoteId, {}, HUMAN);
    const asked = await publicShare.ask(created.token, { message: "死信测试" }, VISITOR);

    const dead: string[] = [];
    const round = await withRejectingProjectionTrigger(
      ownerPool,
      () =>
        kernel.shareDelivery.runRound({
          maxAttempts: 1,
          onDead: (job) => dead.push(job.eventId),
        }),
      { onlyTenant: tenantId },
    );
    expect(round.dead).toBeGreaterThanOrEqual(1);
    expect(dead).toContain(asked.eventId);

    const deliveries = await database
      .select()
      .from(quoteShareMessageOutbox)
      .where(eq(quoteShareMessageOutbox.eventId, asked.eventId));
    expect(deliveries).toHaveLength(1);
    expect(deliveries[0]?.status).toBe("DEAD");
    expect(deliveries[0]?.attempts).toBe(1);
    expect(deliveries[0]?.lastError).toMatch(/^PROJECTION_INSERT_FAILED/);

    // 死信不删行：留言事实与投递行都还在。
    const facts = await database
      .select()
      .from(quoteShareEvents)
      .where(eq(quoteShareEvents.id, asked.eventId));
    expect(facts).toHaveLength(1);
    const projections = await database
      .select()
      .from(itemTimelineEvents)
      .where(eq(itemTimelineEvents.eventId, asked.eventId));
    expect(projections).toHaveLength(0);
  }, 30_000);

  it("收件箱不返回 PENDING / DEAD / 崩溃窗口的投影行", async (ctx) => {
    if (!requireRealDatabase(ctx)) return;
    const database = db;
    const pool = publicPool;
    if (!database || !pool) throw new Error("数据库不可用");
    const kernel = kernelOf();
    const publicShare = new PublicShareService(pool);
    const { quoteId } = await approvedQuote(kernel);
    const created = await kernel.shares.createForQuote(quoteId, {}, HUMAN);
    const asked = await publicShare.ask(created.token, { message: "崩溃窗口测试" }, VISITOR);
    await kernel.shareDelivery.runRound();

    // 崩溃窗口：投影行已入库，投递行还停在 PENDING。
    await database
      .update(quoteShareMessageOutbox)
      .set({ status: "PENDING", deliveredAt: null })
      .where(eq(quoteShareMessageOutbox.eventId, asked.eventId));

    const inbox = await kernel.shareDelivery.listInbox(HUMAN.actor.id);
    expect(inbox.some((row) => row.eventId === asked.eventId)).toBe(false);

    // 死信同样不进收件箱。
    await database
      .update(quoteShareMessageOutbox)
      .set({ status: "DEAD" })
      .where(eq(quoteShareMessageOutbox.eventId, asked.eventId));
    const afterDead = await kernel.shareDelivery.listInbox(HUMAN.actor.id);
    expect(afterDead.some((row) => row.eventId === asked.eventId)).toBe(false);

    // 回到 DELIVERED 才重新可见。
    await database
      .update(quoteShareMessageOutbox)
      .set({ status: "DELIVERED" })
      .where(eq(quoteShareMessageOutbox.eventId, asked.eventId));
    const afterDelivered = await kernel.shareDelivery.listInbox(HUMAN.actor.id);
    expect(afterDelivered.some((row) => row.eventId === asked.eventId)).toBe(true);
  }, 30_000);

  it("报价没有 itemId：投影 item_id 为 NULL，不出现在任何事项时间线", async (ctx) => {
    if (!requireRealDatabase(ctx)) return;
    const database = db;
    const pool = publicPool;
    if (!database || !pool) throw new Error("数据库不可用");
    const kernel = kernelOf();
    const publicShare = new PublicShareService(pool);
    const { quoteId, customerId } = await approvedQuote(kernel);
    const created = await kernel.shares.createForQuote(quoteId, {}, HUMAN);
    const asked = await publicShare.ask(created.token, { message: "整单提问" }, VISITOR);

    await kernel.shareDelivery.runRound();

    const projections = await database
      .select()
      .from(itemTimelineEvents)
      .where(eq(itemTimelineEvents.eventId, asked.eventId));
    expect(projections).toHaveLength(1);
    expect(projections[0]?.itemId).toBeNull();
    expect(projections[0]?.customerId).toBe(customerId);

    // 查不到任何事项时间线。
    const timeline = await kernel.shareDelivery.listItemTimeline(randomUUID());
    expect(timeline).toHaveLength(0);
  }, 30_000);

  it("报价挂在事项上：投影带 item_id，事项时间线能查到", async (ctx) => {
    if (!requireRealDatabase(ctx)) return;
    const database = db;
    const pool = publicPool;
    if (!database || !pool) throw new Error("数据库不可用");
    const kernel = kernelOf();
    const publicShare = new PublicShareService(pool);
    const id = suffix();

    const customer = await kernel.customers.create(
      { code: `DL-IT-${id}`, name: "事项客户" },
      HUMAN,
    );
    const sample = await kernel.samples.create(
      {
        code: `DL-IT-S-${id}`,
        name: "事项面料",
        unit: "meter",
        costFloor: { amount: 1500, currency: "CNY" },
      },
      HUMAN,
    );
    const created = await kernel.items.create(
      {
        customerId: customer.id,
        sampleId: sample.id,
        quantity: { value: 200, unit: "meter" },
      },
      HUMAN,
    );
    const itemId = created.item?.id;
    expect(itemId).toBeTruthy();

    const draft = await kernel.quotes.generateDraft(
      {
        customerId: customer.id,
        itemId: itemId!,
        currency: "CNY",
        validityDays: 30,
        items: [
          {
            fabricSampleId: sample.id,
            quantity: { value: 200, unit: "meter" },
            unitPrice: { amount: 1880, currency: "CNY" },
          },
        ],
      },
      AGENT,
    );
    await kernel.quotes.confirmDraft(draft.id, HUMAN);
    const share = await kernel.shares.createForQuote(draft.id, {}, HUMAN);
    const asked = await publicShare.ask(share.token, { message: "事项内留言" }, VISITOR);

    await kernel.shareDelivery.runRound();

    const projections = await database
      .select()
      .from(itemTimelineEvents)
      .where(eq(itemTimelineEvents.eventId, asked.eventId));
    expect(projections).toHaveLength(1);
    expect(projections[0]?.itemId).toBe(itemId);

    const timeline = await kernel.shareDelivery.listItemTimeline(itemId!);
    expect(timeline.some((row) => row.eventId === asked.eventId)).toBe(true);
  }, 30_000);

  it("投影表受租户 RLS 约束：跨租户读不到", async (ctx) => {
    if (!requireRealDatabase(ctx)) return;
    if (!requireAppRole(ctx)) return;
    const pool = owner;
    const appPool = app;
    if (!pool || !appPool) throw new Error("数据库不可用");
    const kernel = kernelOf();
    const publicShare = new PublicShareService(publicPool!);
    const { quoteId, customerId } = await approvedQuote(kernel);
    const created = await kernel.shares.createForQuote(quoteId, {}, HUMAN);
    await publicShare.ask(created.token, { message: "租户隔离检查" }, VISITOR);
    await kernel.shareDelivery.runRound();

    const projections = await db!
      .select()
      .from(itemTimelineEvents)
      .where(eq(itemTimelineEvents.shareId, created.share.id));
    expect(projections).toHaveLength(1);
    const projectionId = projections[0]!.id;

    const tenantA = DEFAULT_TENANT_ID;
    const tenantB = randomUUID();
    // 用 owner 连接（BYPASSRLS）造一条属于租户 B 的投影行。
    const inserted = await pool.query<{ id: string }>(
      `INSERT INTO item_timeline_events
         (tenant_id, event_id, item_id, share_id, customer_id, assignee_id, source, created_at)
       SELECT $1, e.id, NULL, s.id, $2, 'other-tenant', 'QUOTE_SHARE_QUESTION', now()
         FROM quote_share_events e, quote_shares s
        WHERE s.id = $3 AND e.share_id = s.id
       LIMIT 1
       RETURNING id`,
      [tenantB, customerId, created.share.id],
    );
    const tenantBRowId = inserted.rows[0]?.id;
    expect(tenantBRowId).toBeTruthy();

    // 租户 A 读：看不见租户 B 那条。
    await asTenant(appPool, tenantA, async (client) => {
      const result = await client.query<{ count: string }>(
        "SELECT count(*)::text AS count FROM item_timeline_events WHERE id = $1",
        [tenantBRowId],
      );
      expect(result.rows[0]?.count).toBe("0");
    });
    // 租户 B 读：看得见自己那一条。
    await asTenant(appPool, tenantB, async (client) => {
      const result = await client.query<{ count: string }>(
        "SELECT count(*)::text AS count FROM item_timeline_events WHERE id = $1",
        [tenantBRowId],
      );
      expect(result.rows[0]?.count).toBe("1");
    });
    // 租户 A 也读不到自己那条之外的：只按 tenant 过滤。
    await asTenant(appPool, tenantA, async (client) => {
      const result = await client.query<{ count: string }>(
        "SELECT count(*)::text AS count FROM item_timeline_events WHERE id = $1",
        [projectionId],
      );
      expect(result.rows[0]?.count).toBe("1");
    });
  }, 30_000);

  it("worker 领取走 (tenant_id, status, next_attempt_at) 索引", async (ctx) => {
    if (!requireRealDatabase(ctx)) return;
    const pool = owner;
    if (!pool) throw new Error("数据库不可用");
    const kernel = kernelOf();
    const { quoteId, customerId } = await approvedQuote(kernel);
    const created = await kernel.shares.createForQuote(quoteId, {}, HUMAN);
    const tenant = randomUUID();
    const client = await pool.connect();
    try {
      await client.query("BEGIN");
      // 贴近生产的形状：同租户下两万条投递行，只有几十条 PENDING 等着被领取。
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

  it("回归：报价上留着留言投影行与投递行时，import reset 整笔成功且审计留痕", async (ctx) => {
    if (!requireRealDatabase(ctx)) return;
    const database = db;
    const pool = publicPool;
    if (!database || !pool) throw new Error("数据库不可用");
    const kernel = kernelOf();
    const publicShare = new PublicShareService(pool);
    const id = suffix();
    const customerCode = `DL-IMP-${id}`;

    const customer = await kernel.customers.create(
      { code: customerCode, name: "导入重置客户" },
      HUMAN,
    );
    const sample = await kernel.samples.create(
      {
        code: `DL-IMP-S-${id}`,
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

    // 先投出去：留下投影行 + DELIVERED 投递行。
    await kernel.shareDelivery.runRound();
    const projectionsBefore = await database
      .select()
      .from(itemTimelineEvents)
      .where(eq(itemTimelineEvents.eventId, asked.eventId));
    expect(projectionsBefore).toHaveLength(1);

    // import reset：同 code 重导。外键全是 RESTRICT，没有显式清理就会撞 23503。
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
      HUMAN,
      { resetExisting: true },
    );
    expect(result.committed).toBe(true);

    // 投影行与投递行都被显式删掉了（不是被级联静默抹掉）。
    const projectionsAfter = await database
      .select()
      .from(itemTimelineEvents)
      .where(eq(itemTimelineEvents.eventId, asked.eventId));
    expect(projectionsAfter).toHaveLength(0);
    const deliveriesAfter = await database
      .select()
      .from(quoteShareMessageOutbox)
      .where(eq(quoteShareMessageOutbox.eventId, asked.eventId));
    expect(deliveriesAfter).toHaveLength(0);

    // 逐条 IMPORT_RESET 审计记录了被删的投影行 / 投递行与 eventId。
    const audits = await database
      .select()
      .from(auditLog)
      .where(eq(auditLog.action, "IMPORT_RESET"));
    const projectionAudits = audits.filter(
      (row) =>
        row.entityType === "item_timeline_events" &&
        JSON.stringify(row.before ?? {}).includes(asked.eventId),
    );
    expect(projectionAudits.length).toBeGreaterThanOrEqual(1);
    const deliveryAudits = audits.filter(
      (row) =>
        row.entityType === "quote_share_message_outbox" &&
        JSON.stringify(row.before ?? {}).includes(asked.eventId),
    );
    expect(deliveryAudits.length).toBeGreaterThanOrEqual(1);
  }, 60_000);

  it("除 import reset 外，投影行仍被数据库挡住删除（RESTRICT 不被绕过）", async (ctx) => {
    if (!requireRealDatabase(ctx)) return;
    const pool = owner;
    if (!pool) throw new Error("数据库不可用");
    const kernel = kernelOf();
    const publicShare = new PublicShareService(publicPool!);
    const { quoteId } = await approvedQuote(kernel);
    const created = await kernel.shares.createForQuote(quoteId, {}, HUMAN);
    const asked = await publicShare.ask(created.token, { message: "禁止级联删除" }, VISITOR);
    await kernel.shareDelivery.runRound();

    const client = await pool.connect();
    try {
      await client.query("BEGIN");
      let code: string | undefined;
      try {
        await client.query("DELETE FROM quote_share_events WHERE id = $1", [asked.eventId]);
      } catch (error) {
        code = (error as { code?: string }).code;
      }
      expect(code).toBe("23503");
    } finally {
      await client.query("ROLLBACK").catch(() => undefined);
      client.release();
    }
  }, 30_000);
  /**
   * 并发双消费者（WAN-322 主用例）。
   *
   * 形状取自生产：API 进程内的 30 s 定时器与外部 cron `pnpm deliver:messages`
   * 会同时开火。这里用**两条独立连接池**、两个服务实例 + `Promise.all` 真并发，
   * 不用 mock、不用顺序 await 假装并发。
   *
   * 断言口径：
   * - 合计 `attempted` / `delivered` 恰为该批行数：任何一行被两方各处理一次，
   *   两个计数都会翻倍（行锁 `FOR UPDATE SKIP LOCKED` + 租约各挡一半）；
   * - 每条留言的投影仍只有一行（`ON CONFLICT` 兜底，语义不变）；
   * - 成功投递不动 `attempts`，所以 `attempts` 必须仍是 0。
   */
  it("并发双消费者领取同一批 PENDING 行：同一行只被一方处理", async (ctx) => {
    if (!requireRealDatabase(ctx)) return;
    const database = db;
    const pool = publicPool;
    if (!database || !pool) throw new Error("数据库不可用");
    const tenantId = await isolatedTenant(pool, "concurrent");
    const kernel = createKernel(database, undefined, { tenantId });
    const publicShare = new PublicShareService(pool);

    // 这个租户的队列只有这 5 行：合计计数因此可以被精确断言。
    const eventIds = await pendingMessages(kernel, publicShare, 5);

    const [first, second] = await withTwoConsumers(tenantId, (a, b) =>
      Promise.all([a.runRound({ limit: 5 }), b.runRound({ limit: 5 })]),
    );

    expect(first.attempted + second.attempted).toBe(5);
    expect(first.delivered + second.delivered).toBe(5);
    expect(first.dead + second.dead).toBe(0);

    for (const eventId of eventIds) {
      const projections = await database
        .select()
        .from(itemTimelineEvents)
        .where(eq(itemTimelineEvents.eventId, eventId));
      expect(projections).toHaveLength(1);
      const deliveries = await database
        .select()
        .from(quoteShareMessageOutbox)
        .where(eq(quoteShareMessageOutbox.eventId, eventId));
      expect(deliveries).toHaveLength(1);
      expect(deliveries[0]?.status).toBe("DELIVERED");
      expect(deliveries[0]?.deliveredAt).not.toBeNull();
      expect(deliveries[0]?.attempts).toBe(0);
    }
  }, 60_000);

  /**
   * 并发 + 投影失败：每行只记一次失败。
   *
   * 这是「重复领取」真正会咬人的地方——`attempts` 是绝对值写入（`job.attempts + 1`），
   * 两个消费者都从 0 算，写出来都是 1，看不出翻倍；翻倍的是轮次计数
   * （`failed` 各记一次）、死信判定与告警。所以这里断言合计 `failed` 恰为行数。
   */
  it("并发双消费者遇到投影失败：每行只记一次失败，attempts 只加 1", async (ctx) => {
    if (!requireRealDatabase(ctx)) return;
    const database = db;
    const pool = publicPool;
    const ownerPool = owner;
    if (!database || !pool || !ownerPool) throw new Error("数据库不可用");
    const tenantId = await isolatedTenant(pool, "concurrent-fail");
    const kernel = createKernel(database, undefined, { tenantId });
    const publicShare = new PublicShareService(pool);

    const eventIds = await pendingMessages(kernel, publicShare, 5);

    const [first, second] = await withRejectingProjectionTrigger(
      ownerPool,
      () =>
        withTwoConsumers(tenantId, (a, b) =>
          Promise.all([a.runRound({ limit: 5 }), b.runRound({ limit: 5 })]),
        ),
      { onlyTenant: tenantId },
    );

    expect(first.delivered + second.delivered).toBe(0);
    expect(first.failed + second.failed).toBe(5);
    expect(first.dead + second.dead).toBe(0);

    for (const eventId of eventIds) {
      const deliveries = await database
        .select()
        .from(quoteShareMessageOutbox)
        .where(eq(quoteShareMessageOutbox.eventId, eventId));
      expect(deliveries).toHaveLength(1);
      expect(deliveries[0]?.status).toBe("PENDING");
      expect(deliveries[0]?.attempts).toBe(1);
      expect(deliveries[0]?.lastError).toMatch(/^PROJECTION_INSERT_FAILED/);
    }
  }, 60_000);

  /**
   * 租约：领取写下、窗口内不重复领取、到期可恢复。
   *
   * 分两段取证据：
   * 1. **写端**：让消费者「领到行、写下租约、回写前崩掉」——领取事务只改时间，
   *    回写被触发器挡住，整轮抛错。此时行必须是 `PENDING` + 租约（`now() + 租约`），
   *    正是进程崩溃后数据库里的样子；紧接着的下一轮领不到它。
   * 2. **到期**：把窗口拨到过去，同一行被下一轮领取并投递出去，且投影仍只有一行。
   */
  it("领取写下租约：窗口内不重复领取，到期后同一行可被下一轮重新领取", async (ctx) => {
    if (!requireRealDatabase(ctx)) return;
    const database = db;
    const pool = publicPool;
    const ownerPool = owner;
    if (!database || !pool || !ownerPool) throw new Error("数据库不可用");
    const tenantId = await isolatedTenant(pool, "lease");
    const kernel = createKernel(database, undefined, { tenantId });
    const publicShare = new PublicShareService(pool);

    const [eventId] = await pendingMessages(kernel, publicShare, 1);
    if (!eventId) throw new Error("没有造出投递行");

    // 回写被挡 → 整轮失败，行停在「PENDING + 租约」。
    let roundError: unknown = null;
    await withRejectingWritebackTrigger(ownerPool, tenantId, async () => {
      roundError = await kernel.shareDelivery.runRound().then(
        () => null,
        (error: unknown) => error,
      );
    });
    expect(failureText(roundError)).toMatch(/delivery writeback rejected/);

    const [crashed] = await database
      .select()
      .from(quoteShareMessageOutbox)
      .where(eq(quoteShareMessageOutbox.eventId, eventId));
    expect(crashed?.status).toBe("PENDING");
    expect(crashed?.attempts).toBe(0);
    // 租约已经落在行上，且量级正确：落在常量 ±20 s 内（既没写成「立刻」也没写成「永远」）。
    const lease = await pool.query<{ leased: boolean; bounded: boolean }>(
      `SELECT next_attempt_at >  now() + ($2::int - 20000) * interval '1 millisecond' AS leased,
              next_attempt_at <= now() + ($2::int + 20000) * interval '1 millisecond' AS bounded
         FROM quote_share_message_outbox WHERE event_id = $1`,
      [eventId, DELIVERY_CLAIM_LEASE_MS],
    );
    expect(lease.rows[0]).toMatchObject({ leased: true, bounded: true });

    // 窗口内：同一行对下一轮不可见。
    const insideWindow = await kernel.shareDelivery.runRound();
    expect(insideWindow.attempted).toBe(0);

    // 到期：窗口拨到过去，同一行重新领取并投递出去。
    await database
      .update(quoteShareMessageOutbox)
      .set({ nextAttemptAt: sql`now() - interval '1 second'` })
      .where(eq(quoteShareMessageOutbox.eventId, eventId));
    const afterLease = await kernel.shareDelivery.runRound();
    expect(afterLease.attempted).toBe(1);
    expect(afterLease.delivered).toBe(1);
    const [delivered] = await database
      .select()
      .from(quoteShareMessageOutbox)
      .where(eq(quoteShareMessageOutbox.eventId, eventId));
    expect(delivered?.status).toBe("DELIVERED");
    const projections = await database
      .select()
      .from(itemTimelineEvents)
      .where(eq(itemTimelineEvents.eventId, eventId));
    expect(projections).toHaveLength(1);
  }, 60_000);
});
