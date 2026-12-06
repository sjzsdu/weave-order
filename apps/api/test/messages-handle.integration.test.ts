import { auditLog, createDb, itemTimelineEvents, openTenantSession } from "@weave-order/db";
import type { Db, TenantSession } from "@weave-order/db";
import { and, eq } from "drizzle-orm";
import type { AddressInfo } from "node:net";
import type { Server } from "node:http";
import { randomUUID } from "node:crypto";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { Client, Pool } from "pg";
import type { DatabaseProbe } from "@weave-order/test-support";
import { probeDatabase } from "@weave-order/test-support";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { NestFactory } from "@nestjs/core";
import type { INestApplication } from "@nestjs/common";
import { AppModule } from "../src/app.module";
import { createKernel, isKernelError } from "../src/kernel";
import type { Kernel, KernelContext } from "../src/kernel";
import { PublicShareService } from "../src/shares/public-share.service";

/**
 * WAN-310 / C-001 v7「小织收件箱」的写通道：`POST /api/messages/:eventId/handle`。
 *
 * 守六条不可退让的底线：
 * 1. 只有收件人本人能标（`assignee_id = actor`），数据范围内其他 `quote.write` 成员代标 403；
 * 2. 只写 `handled_at` / `handled_by`，事实列与 `items.status` 零改动；
 * 3. 幂等：重复标记返回**首次** `handled_at`，不新增事实行、不写第二条审计；
 * 4. 不存在 / 跨租户 → 404，且无任何写入；
 * 5. 无 `quote.write` 的成员 → 403（不放宽既有权限映射）；
 * 6. 标记后收件箱读模型不再返回该行，但投影事实行仍在（`handled_at` 非空）。
 *
 * 真连 PostgreSQL、真起 Nest：这些性质一半在数据库谓词上、一半在 HTTP 语义上，
 * mock 都测不出来。
 */
const DATABASE_URL =
  process.env.DATABASE_URL ?? "postgres://weave:weave@localhost:5433/weave_order";
/**
 * 生产应用角色（NOBYPASSRLS）：`weave_app` 只能看到 `app.tenant_id` 对应的行。
 * 本文件的受限角色用例必须跑在这条连接上——owner 连接会绕过 RLS，
 * 「代码全绿、生产角色下被 RLS/GRANT 拒绝」的缺陷一张证据都抓不住。
 */
const APP_URL =
  process.env.APP_DATABASE_URL ?? "postgres://weave_app:weave_app@localhost:5433/weave_order";

const OWNER: KernelContext = {
  actor: { type: "HUMAN", id: "handle-owner", role: "OWNER" },
  dataScope: "ALL",
};
const SALES: KernelContext = {
  actor: { type: "HUMAN", id: "handle-sales", role: "SALES" },
  dataScope: "ALL",
};
const OTHER_SALES: KernelContext = {
  actor: { type: "HUMAN", id: "handle-other-sales", role: "MANAGER" },
  dataScope: "ALL",
};
const VIEWER: KernelContext = {
  actor: { type: "HUMAN", id: "handle-viewer", role: "VIEWER" },
  dataScope: "ALL",
};
/**
 * 带最高角色（OWNER）的智能体：能力表上它有 `quote.write`，契约上它仍不是「人」。
 *
 * C-001 把「标记已处理」的写入方写成「人 + `quote.write`」，所以这类 actor 必须在
 * 收件人判定之前就被拒——只判 role 的闸会放它过去（WAN-348 的缺陷形状）。
 */
const AGENT_WITH_ROLE: KernelContext = {
  actor: { type: "AGENT", id: "handle-agent-owner", role: "OWNER" },
  dataScope: "ALL",
};
/** HTTP 面在无凭据（本地/测试）路径下的 actor，见 `DEV_HUMAN_CONTEXT`。 */
const HTTP_ACTOR_ID = "web-approver";
const HTTP_HUMAN: KernelContext = {
  actor: { type: "HUMAN", id: HTTP_ACTOR_ID, role: "OWNER" },
  dataScope: "ALL",
};
const VISITOR = { ip: "203.0.113.77", userAgent: "vitest-handle" };

let databaseProbe!: DatabaseProbe;
let appDatabaseProbe!: DatabaseProbe;
let db: Db | null = null;
let publicPool: Pool | null = null;
/** 应用角色连接池：受限角色会话都从这里借连接（每条会话独占一条）。 */
let appPool: Pool | null = null;
let app: INestApplication | null = null;
let baseUrl = "";
/** 本文件造出来的隔离租户：收尾统一删除，失败路径也不留残行（WAN-353 / WAN-359）。 */
const createdTenants: string[] = [];
/**
 * owner 连接用例的专属租户（WAN-353）。
 *
 * `pendingInboxRow` 会断言「本轮至少投出 1 条」，而投递领取是按租户的：与
 * `share-delivery` 共用 DEFAULT 租户时会互相抢行。HTTP 用例必须留在 DEFAULT
 * （应用回退内核绑死默认租户），它们改用等待投影行的判定（`allowOtherWorker`）。
 */
let ownerTenantId: string | null = null;

const suffix = () => `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`;

beforeAll(async () => {
  databaseProbe = await probeDatabase({
    envVar: "DATABASE_URL",
    label: "业务库 weave_order",
    url: DATABASE_URL,
    checkSql: "SELECT to_regclass('public.item_timeline_events') IS NOT NULL AS exists",
    hint: "先 `docker compose up -d`，再跑 `pnpm db:migrate`",
    connectTimeoutMs: 5000,
  });
  // 受限角色维度：探测「当前用户确实没有 SUPERUSER / BYPASSRLS」，否则证据不成立。
  appDatabaseProbe = await probeDatabase({
    envVar: "APP_DATABASE_URL",
    label: "业务库应用角色 weave_app",
    url: APP_URL,
    checkSql:
      "SELECT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = current_user AND NOT rolsuper AND NOT rolbypassrls) AS exists",
    hint: "迁移会创建 weave_app 角色（`pnpm db:migrate`），并确认 APP_DATABASE_URL 指向同一库",
    connectTimeoutMs: 5000,
  });
  if (!databaseProbe.available) return;

  db = createDb(DATABASE_URL).db;
  publicPool = new Pool({ connectionString: DATABASE_URL, max: 4 });
  if (appDatabaseProbe.available) {
    appPool = new Pool({ connectionString: APP_URL, max: 4 });
  }
  app = await NestFactory.create(AppModule, { logger: false });
  await app.listen(0);
  const server = app.getHttpServer() as Server;
  baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  // WAN-353：owner 连接用例统一跑在这个专属租户里，避免与 share-delivery 抢行。
  ownerTenantId = await isolatedTenant("owner");
});

afterAll(async () => {
  await app?.close();
  if (publicPool && createdTenants.length > 0) {
    await publicPool.query("DELETE FROM tenants WHERE id = ANY($1::uuid[])", [createdTenants]);
  }
  await publicPool?.end();
  await appPool?.end();
});

function kernelOf(): Kernel {
  if (!db) throw new Error("数据库不可用");
  return createKernel(db);
}

/** owner 连接 + 本文件专属租户：投递领取不会与另一个测试文件互相抢行。 */
function ownerKernel(): Kernel {
  if (!db || !ownerTenantId) throw new Error("数据库或隔离租户不可用");
  return createKernel(db, undefined, { tenantId: ownerTenantId });
}

/** 一张已确认的报价（确认需 `quote.confirm`，用 OWNER）。 */
async function approvedQuote(kernel: Kernel): Promise<{ quoteId: string; customerId: string }> {
  const id = suffix();
  const customer = await kernel.customers.create(
    { code: `MH-C-${id}`, name: "绍兴柯桥", contactName: "李工", contactPhone: "13905710000" },
    OWNER,
  );
  const sample = await kernel.samples.create(
    {
      code: `MH-S-${id}`,
      name: "32S 全棉府绸",
      unit: "meter",
      costFloor: { amount: 1100, currency: "CNY" },
    },
    OWNER,
  );
  const draft = await kernel.quotes.generateDraft(
    {
      customerId: customer.id,
      currency: "CNY",
      validityDays: 30,
      items: [
        {
          fabricSampleId: sample.id,
          quantity: { value: 120, unit: "meter" },
          unitPrice: { amount: 1890, currency: "CNY" },
        },
      ],
    },
    OWNER,
  );
  await kernel.quotes.confirmDraft(draft.id, OWNER);
  return { quoteId: draft.id, customerId: customer.id };
}

/**
 * 造一条「已投递、未处理」的收件箱行。
 *
 * 收件人 = `quote_shares.createdBy`，也就是创建链接的那个人；
 * 所以要让某人成为收件人，就用他的上下文创建分享链接。
 */
async function pendingInboxRow(
  kernel: Kernel,
  as: KernelContext,
  options: { allowOtherWorker?: boolean } = {},
): Promise<{ eventId: string; shareId: string }> {
  const pool = publicPool;
  if (!pool) throw new Error("数据库不可用");
  const publicShare = new PublicShareService(pool);
  const { quoteId } = await approvedQuote(kernel);
  const created = await kernel.shares.createForQuote(quoteId, {}, as);
  const asked = await publicShare.ask(created.token, { message: "这条留言的门幅？" }, VISITOR);
  const round = await kernel.shareDelivery.runRound();
  if (options.allowOtherWorker) {
    // HTTP 用例必须留在 DEFAULT 租户（应用回退内核绑死默认租户），而 share-delivery
    // 的其他用例也在同一队列里跑 runRound：这一行可能先被对方领走，那同样是投递成功。
    // 所以这里等投影行出现，而不是数「本轮 delivered」——数出来只反映谁先抢到。
    await waitForProjection(asked.eventId);
  } else {
    expect(round.delivered).toBeGreaterThanOrEqual(1);
  }
  return { eventId: asked.eventId, shareId: created.share.id };
}

/** 等到投影行真出现（被任一 worker 投递都算），超时即失败。 */
async function waitForProjection(eventId: string): Promise<void> {
  const pool = publicPool;
  if (!pool) throw new Error("数据库不可用");
  for (let attempt = 0; attempt < 40; attempt += 1) {
    const landed = await pool.query("SELECT 1 FROM item_timeline_events WHERE event_id = $1", [
      eventId,
    ]);
    if ((landed.rowCount ?? 0) > 0) return;
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
  throw new Error(`投递投影未出现：${eventId}`);
}

async function expectDenied(promise: Promise<unknown>, code: string): Promise<void> {
  try {
    await promise;
  } catch (error) {
    expect(isKernelError(error)).toBe(true);
    if (!isKernelError(error)) throw error;
    expect(error.code).toBe(code);
    return;
  }
  throw new Error(`期望内核拒绝 ${code}，但调用成功了`);
}

describe("标记已处理（内核 + 真 PG）", () => {
  it("本人标记 → handled_at/handled_by 落库，事实列零改动，收件箱不再返回", async (ctx) => {
    if (!databaseProbe.require(ctx)) return;
    const database = db;
    if (!database) throw new Error("数据库不可用");
    const kernel = ownerKernel();
    const { eventId } = await pendingInboxRow(kernel, SALES);

    const before = await database
      .select()
      .from(itemTimelineEvents)
      .where(eq(itemTimelineEvents.eventId, eventId));
    expect(before).toHaveLength(1);
    expect(before[0]?.handledAt).toBeNull();
    expect(before[0]?.handledBy).toBeNull();

    const handled = await kernel.shareDelivery.markHandled(eventId, SALES);
    expect(handled.eventId).toBe(eventId);
    expect(handled.handledBy).toBe(SALES.actor.id);
    expect(handled.handledAt).not.toBeNull();
    expect(new Date(handled.handledAt as string).getTime()).toBeGreaterThan(0);

    // 事实列逐列不变，只有两列被写。
    const after = await database
      .select()
      .from(itemTimelineEvents)
      .where(eq(itemTimelineEvents.eventId, eventId));
    expect(after).toHaveLength(1);
    const factsOf = (row: NonNullable<(typeof after)[number]>) => ({
      id: row.id,
      tenantId: row.tenantId,
      eventId: row.eventId,
      itemId: row.itemId,
      shareId: row.shareId,
      customerId: row.customerId,
      assigneeId: row.assigneeId,
      lineIndex: row.lineIndex,
      source: row.source,
      createdAt: row.createdAt.toISOString(),
    });
    expect(factsOf(after[0]!)).toEqual(factsOf(before[0]!));
    expect(after[0]?.handledBy).toBe(SALES.actor.id);

    // 收件箱读模型不再返回；按 event_id 直查仍可见。
    const inbox = await kernel.shareDelivery.listInbox(SALES.actor.id);
    expect(inbox.some((row) => row.eventId === eventId)).toBe(false);
    const byEvent = await database
      .select()
      .from(itemTimelineEvents)
      .where(eq(itemTimelineEvents.eventId, eventId));
    expect(byEvent[0]?.handledAt).not.toBeNull();
  }, 60_000);

  it("重复标记幂等：返回首次 handled_at，行数与审计都不增", async (ctx) => {
    if (!databaseProbe.require(ctx)) return;
    const database = db;
    if (!database) throw new Error("数据库不可用");
    const kernel = ownerKernel();
    const { eventId } = await pendingInboxRow(kernel, SALES);

    const first = await kernel.shareDelivery.markHandled(eventId, SALES);
    const auditAfterFirst = await database
      .select()
      .from(auditLog)
      .where(and(eq(auditLog.tenantId, ownerTenantId!), eq(auditLog.entityId, eventId)));

    // 隔开一点时间，确保「第二次时间 != 第一次」可判别。
    await new Promise((resolve) => setTimeout(resolve, 15));
    const second = await kernel.shareDelivery.markHandled(eventId, SALES);

    expect(second.handledAt).toBe(first.handledAt);
    expect(second.handledBy).toBe(first.handledBy);

    const rows = await database
      .select()
      .from(itemTimelineEvents)
      .where(eq(itemTimelineEvents.eventId, eventId));
    expect(rows).toHaveLength(1);
    expect(rows[0]?.handledAt?.toISOString()).toBe(first.handledAt);

    // 本切片不写 audit_log：契约明确投影表不替代审计、标记不改变事项状态机。
    const auditAfterSecond = await database
      .select()
      .from(auditLog)
      .where(and(eq(auditLog.tenantId, ownerTenantId!), eq(auditLog.entityId, eventId)));
    expect(auditAfterSecond).toHaveLength(auditAfterFirst.length);
  }, 60_000);

  it("非收件人的 quote.write 成员代标 → 403 且不写入", async (ctx) => {
    if (!databaseProbe.require(ctx)) return;
    const database = db;
    if (!database) throw new Error("数据库不可用");
    const kernel = ownerKernel();
    const { eventId } = await pendingInboxRow(kernel, SALES);

    await expectDenied(kernel.shareDelivery.markHandled(eventId, OTHER_SALES), "PERMISSION_DENIED");

    const rows = await database
      .select()
      .from(itemTimelineEvents)
      .where(eq(itemTimelineEvents.eventId, eventId));
    expect(rows[0]?.handledAt).toBeNull();
    expect(rows[0]?.handledBy).toBeNull();
  }, 60_000);

  it("无 quote.write 的角色（VIEWER）即使是收件人也 → 403", async (ctx) => {
    if (!databaseProbe.require(ctx)) return;
    const database = db;
    if (!database) throw new Error("数据库不可用");
    const kernel = ownerKernel();
    const { eventId } = await pendingInboxRow(kernel, SALES);

    // 角色被降级成只读、但历史投影里仍是收件人：权限闸必须挡在收件人判定之前。
    await publicPool!.query(
      "UPDATE item_timeline_events SET assignee_id = $1 WHERE event_id = $2",
      [VIEWER.actor.id, eventId],
    );
    try {
      await expectDenied(kernel.shareDelivery.markHandled(eventId, VIEWER), "PERMISSION_DENIED");

      const rows = await database
        .select()
        .from(itemTimelineEvents)
        .where(eq(itemTimelineEvents.eventId, eventId));
      expect(rows[0]?.handledAt).toBeNull();
      expect(rows[0]?.handledBy).toBeNull();
    } finally {
      await publicPool!.query(
        "UPDATE item_timeline_events SET assignee_id = $1 WHERE event_id = $2",
        [SALES.actor.id, eventId],
      );
    }
  }, 60_000);

  it("带 role 的 AGENT（OWNER）即使是收件人也 → 403，且 handled_at / 审计零写入", async (ctx) => {
    if (!databaseProbe.require(ctx)) return;
    const database = db;
    if (!database) throw new Error("数据库不可用");
    const kernel = ownerKernel();
    const { eventId } = await pendingInboxRow(kernel, SALES);

    // 收件人改成「带 OWNER role 的智能体」：能力上够、身份上不够。
    await publicPool!.query(
      "UPDATE item_timeline_events SET assignee_id = $1 WHERE event_id = $2",
      [AGENT_WITH_ROLE.actor.id, eventId],
    );
    try {
      const auditOf = () =>
        database
          .select()
          .from(auditLog)
          .where(and(eq(auditLog.tenantId, ownerTenantId!), eq(auditLog.entityId, eventId)));
      const auditBefore = await auditOf();

      await expectDenied(
        kernel.shareDelivery.markHandled(eventId, AGENT_WITH_ROLE),
        "PERMISSION_DENIED",
      );

      const rows = await database
        .select()
        .from(itemTimelineEvents)
        .where(eq(itemTimelineEvents.eventId, eventId));
      expect(rows).toHaveLength(1);
      expect(rows[0]?.handledAt).toBeNull();
      expect(rows[0]?.handledBy).toBeNull();
      expect(await auditOf()).toHaveLength(auditBefore.length);
      // 被拒的写没有留下半成品状态：收件箱仍把它算作未处理。
      const inbox = await kernel.shareDelivery.listInbox(AGENT_WITH_ROLE.actor.id);
      expect(inbox.some((row) => row.eventId === eventId)).toBe(true);
    } finally {
      await publicPool!.query(
        "UPDATE item_timeline_events SET assignee_id = $1 WHERE event_id = $2",
        [SALES.actor.id, eventId],
      );
    }
  }, 60_000);

  it("SALES 与 OWNER 两个合法写入方各自标记自己的收件行都成功", async (ctx) => {
    if (!databaseProbe.require(ctx)) return;
    if (!db) throw new Error("数据库不可用");
    const kernel = ownerKernel();

    for (const actor of [SALES, OWNER]) {
      const { eventId } = await pendingInboxRow(kernel, actor);
      const handled = await kernel.shareDelivery.markHandled(eventId, actor);
      expect(handled.eventId, `${actor.actor.role} 未能标记已处理`).toBe(eventId);
      expect(handled.handledBy).toBe(actor.actor.id);
      expect(handled.handledAt).not.toBeNull();
    }
  }, 120_000);

  it("eventId 不存在 → 404；跨租户 → 404 且无写入", async (ctx) => {
    if (!databaseProbe.require(ctx)) return;
    const database = db;
    if (!database) throw new Error("数据库不可用");
    const kernel = ownerKernel();
    await expectDenied(kernel.shareDelivery.markHandled(randomUUID(), SALES), "RESOURCE_NOT_FOUND");

    const { eventId } = await pendingInboxRow(kernel, SALES);
    // 把投影行搬到别的租户：等价于「这条留言不属于当前租户」。
    const otherTenant = randomUUID();
    await publicPool!.query("UPDATE item_timeline_events SET tenant_id = $1 WHERE event_id = $2", [
      otherTenant,
      eventId,
    ]);
    try {
      await expectDenied(kernel.shareDelivery.markHandled(eventId, SALES), "RESOURCE_NOT_FOUND");
      const moved = await publicPool!.query<{ handled_at: Date | null; handled_by: string | null }>(
        "SELECT handled_at, handled_by FROM item_timeline_events WHERE event_id = $1",
        [eventId],
      );
      expect(moved.rows[0]?.handled_at).toBeNull();
      expect(moved.rows[0]?.handled_by).toBeNull();
    } finally {
      await publicPool!.query(
        "UPDATE item_timeline_events SET tenant_id = $1 WHERE event_id = $2",
        [ownerTenantId!, eventId],
      );
    }
  }, 60_000);

  it("全仓只有一处写 handled_at/handled_by（唯一可更新列纪律）", () => {
    // 验收 8：不靠人眼 grep。事实列的「只追加」纪律一旦被第二处写入打开，
    // 这里直接转红，逼作者把新路径收回到内核这一条通道上。
    const roots = [join(__dirname, "..", "src"), join(__dirname, "..", "..", "..", "packages")];
    const hits: string[] = [];
    const walk = (dir: string): void => {
      for (const entry of readdirSync(dir, { withFileTypes: true })) {
        if (entry.name === "node_modules" || entry.name === "dist") continue;
        const full = join(dir, entry.name);
        if (entry.isDirectory()) {
          walk(full);
          continue;
        }
        if (!entry.name.endsWith(".ts")) continue;
        const source = readFileSync(full, "utf8");
        if (/handledAt:\s*new Date\(\)/.test(source)) hits.push(full);
      }
    };
    for (const root of roots) walk(root);
    expect(hits.map((file) => file.split("/").slice(-1)[0])).toEqual(["share-delivery.service.ts"]);
  });
});

describe("标记已处理（HTTP 面）", () => {
  it("POST /api/messages/:eventId/handle → 200，重复请求幂等", async (ctx) => {
    if (!databaseProbe.require(ctx)) return;
    const kernel = kernelOf();
    const { eventId } = await pendingInboxRow(kernel, HTTP_HUMAN, { allowOtherWorker: true });

    const response = await fetch(`${baseUrl}/api/messages/${eventId}/handle`, { method: "POST" });
    expect(response.status).toBe(200);
    const body = (await response.json()) as {
      ok: boolean;
      data: { eventId: string; handledAt: string; handledBy: string };
    };
    expect(body.ok).toBe(true);
    expect(body.data.eventId).toBe(eventId);
    expect(body.data.handledBy).toBe(HTTP_ACTOR_ID);
    expect(Number.isNaN(new Date(body.data.handledAt).getTime())).toBe(false);

    const again = await fetch(`${baseUrl}/api/messages/${eventId}/handle`, { method: "POST" });
    expect(again.status).toBe(200);
    const againBody = (await again.json()) as { data: { handledAt: string } };
    expect(againBody.data.handledAt).toBe(body.data.handledAt);
  }, 60_000);

  it("非收件人 → 403；不存在 → 404；非法 UUID → 400", async (ctx) => {
    if (!databaseProbe.require(ctx)) return;
    const kernel = kernelOf();
    const { eventId } = await pendingInboxRow(kernel, SALES, { allowOtherWorker: true });

    const forbidden = await fetch(`${baseUrl}/api/messages/${eventId}/handle`, { method: "POST" });
    expect(forbidden.status).toBe(403);

    const missing = await fetch(`${baseUrl}/api/messages/${randomUUID()}/handle`, {
      method: "POST",
    });
    expect(missing.status).toBe(404);

    const invalid = await fetch(`${baseUrl}/api/messages/not-a-uuid/handle`, { method: "POST" });
    expect(invalid.status).toBe(400);

    // 403 路径没有写入。
    const rows = await db!
      .select()
      .from(itemTimelineEvents)
      .where(eq(itemTimelineEvents.eventId, eventId));
    expect(rows[0]?.handledAt).toBeNull();
  }, 60_000);
});

// ---------------------------------------------------------------------------
// weave_app 受限角色维度（WAN-323）
//
// 上面的用例都跑在 owner 连接（BYPASSRLS）上：能证明内核逻辑对，却证明不了
// 「生产角色下也成立」。生产业务连接是 `weave_app`（NOSUPERUSER / NOBYPASSRLS）
// + 每条请求独占连接上的 `app.tenant_id`（INV-05），RLS 与 GRANT 才真正生效。
// 这里把同一批断言搬到受限角色会话：跨租户必须 404、代标必须 403、
// 并发双标只能落一次 `handled_at`，且这些性质在变异后必定转红。
// ---------------------------------------------------------------------------

/** 独立租户：受限角色用例不共享任何一行，跨租户用例另有对照租户。 */
async function isolatedTenant(label: string): Promise<string> {
  const pool = publicPool;
  if (!pool) throw new Error("数据库不可用");
  const rows = await pool.query<{ id: string }>(
    "INSERT INTO tenants (slug, name) VALUES ($1, $2) RETURNING id",
    [`mh-app-${label}-${suffix()}`.slice(0, 64), "收件箱受限角色测试公司"],
  );
  createdTenants.push(rows.rows[0]!.id);
  return rows.rows[0]!.id;
}

/** owner 连接 + 显式 tenantId：只用于**造数据**，被测写路径不经过它。 */
function tenantBoundOwnerKernel(tenantId: string): Kernel {
  return createKernel(requireOwnerDb(), undefined, { tenantId });
}

function requireOwnerDb(): Db {
  if (!db) throw new Error("数据库不可用");
  return db;
}

/** 受限角色会话：独占一条 weave_app 连接并 `set_config('app.tenant_id')`。 */
async function appTenant(tenantId: string): Promise<{
  session: TenantSession;
  kernel: Kernel;
}> {
  if (!appPool) throw new Error("应用连接池不可用（APP_DATABASE_URL 未配置或库不可用）");
  const session = await openTenantSession(appPool, tenantId);
  return { session, kernel: createKernel(session.db, undefined, { tenantId }) };
}

/** 投影行的事实列（唯一可更新列之外的所有列），用于「只追加」比对。 */
function factColumns(row: typeof itemTimelineEvents.$inferSelect) {
  return {
    id: row.id,
    tenantId: row.tenantId,
    eventId: row.eventId,
    itemId: row.itemId,
    shareId: row.shareId,
    customerId: row.customerId,
    assigneeId: row.assigneeId,
    lineIndex: row.lineIndex,
    source: row.source,
    createdAt: row.createdAt.toISOString(),
  };
}

async function eventRows(eventId: string) {
  return requireOwnerDb()
    .select()
    .from(itemTimelineEvents)
    .where(eq(itemTimelineEvents.eventId, eventId));
}

/** 把 PG 原始错误码挖出来（23505 = unique_violation），Drizzle 会包一层 cause。 */
function postgresCode(error: unknown): string | null {
  let cursor: unknown = error;
  for (let depth = 0; depth < 4 && cursor; depth += 1) {
    const code = (cursor as { code?: unknown }).code;
    if (typeof code === "string") return code;
    cursor = (cursor as { cause?: unknown }).cause;
  }
  return null;
}

function settle<T>(
  run: Promise<T>,
): Promise<{ ok: true; value: T } | { ok: false; error: unknown }> {
  return run.then(
    (value) => ({ ok: true as const, value }),
    (error: unknown) => ({ ok: false as const, error }),
  );
}

/**
 * 交错点控制器：一条独占连接先锁住投影行，让两条并发标记都卡在行锁上，
 * 再放锁决定它们看到什么状态。真实行锁，不 mock、不 sleep 猜时序。
 */
const LOCK_WAIT_MS = 400;

async function holdEventRow(eventId: string): Promise<{ release: () => Promise<void> }> {
  const client = new Client({ connectionString: DATABASE_URL });
  await client.connect();
  await client.query("BEGIN");
  await client.query("SELECT 1 FROM item_timeline_events WHERE event_id = $1 FOR UPDATE", [
    eventId,
  ]);
  return {
    release: async () => {
      await client.query("COMMIT");
      await client.end();
    },
  };
}

describe("标记已处理（weave_app 受限角色 + RLS）", () => {
  it("受限角色证据：current_user = weave_app 且 rolbypassrls = false", async (ctx) => {
    if (!appDatabaseProbe.require(ctx)) return;
    const pool = appPool;
    if (!pool) throw new Error("应用连接池未初始化");
    const rows = await pool.query<{ current_user: string; rolbypassrls: boolean }>(
      "SELECT current_user, (SELECT rolbypassrls FROM pg_roles WHERE rolname = current_user) AS rolbypassrls",
    );
    expect(rows.rows[0]).toEqual({ current_user: "weave_app", rolbypassrls: false });
  }, 60_000);

  it("本人首次标记：handled_at/handled_by 落库，事实列零改动（受限角色会话）", async (ctx) => {
    if (!databaseProbe.require(ctx)) return;
    if (!appDatabaseProbe.require(ctx)) return;
    const tenantId = await isolatedTenant("first");
    const { eventId } = await pendingInboxRow(tenantBoundOwnerKernel(tenantId), SALES);
    const before = await eventRows(eventId);
    expect(before).toHaveLength(1);
    expect(before[0]?.handledAt).toBeNull();

    const { session, kernel } = await appTenant(tenantId);
    try {
      const handled = await kernel.shareDelivery.markHandled(eventId, SALES);
      expect(handled.eventId).toBe(eventId);
      expect(handled.handledBy).toBe(SALES.actor.id);
      expect(handled.handledAt).not.toBeNull();

      const after = await eventRows(eventId);
      expect(after).toHaveLength(1);
      expect(factColumns(after[0]!)).toEqual(factColumns(before[0]!));
      expect(after[0]?.handledBy).toBe(SALES.actor.id);
      expect(after[0]?.handledAt?.toISOString()).toBe(handled.handledAt);

      // 同一受限角色会话里读收件箱：该行已不再返回（RLS 下仍看得到自己租户）。
      const inbox = await kernel.shareDelivery.listInbox(SALES.actor.id);
      expect(inbox.some((row) => row.eventId === eventId)).toBe(false);
    } finally {
      await session.release();
    }
  }, 60_000);

  it("重复标记幂等：返回首次 handled_at，(tenant_id, event_id) 只有一条事实（受限角色）", async (ctx) => {
    if (!databaseProbe.require(ctx)) return;
    if (!appDatabaseProbe.require(ctx)) return;
    const tenantId = await isolatedTenant("idem");
    const { eventId } = await pendingInboxRow(tenantBoundOwnerKernel(tenantId), SALES);

    const { session, kernel } = await appTenant(tenantId);
    try {
      const first = await kernel.shareDelivery.markHandled(eventId, SALES);
      const auditAfterFirst = await requireOwnerDb()
        .select()
        .from(auditLog)
        .where(and(eq(auditLog.tenantId, tenantId), eq(auditLog.entityId, eventId)));
      await new Promise((resolve) => setTimeout(resolve, 15));
      const second = await kernel.shareDelivery.markHandled(eventId, SALES);

      expect(second.handledAt).toBe(first.handledAt);
      expect(second.handledBy).toBe(first.handledBy);

      const rows = await eventRows(eventId);
      expect(rows).toHaveLength(1);
      expect(rows[0]?.handledAt?.toISOString()).toBe(first.handledAt);

      const auditAfterSecond = await requireOwnerDb()
        .select()
        .from(auditLog)
        .where(and(eq(auditLog.tenantId, tenantId), eq(auditLog.entityId, eventId)));
      expect(auditAfterSecond).toHaveLength(auditAfterFirst.length);
    } finally {
      await session.release();
    }
  }, 60_000);

  it("同租户非收件人（有 quote.write）代标 → 403 且不写入（受限角色）", async (ctx) => {
    if (!databaseProbe.require(ctx)) return;
    if (!appDatabaseProbe.require(ctx)) return;
    const tenantId = await isolatedTenant("deny");
    const { eventId } = await pendingInboxRow(tenantBoundOwnerKernel(tenantId), SALES);

    const { session, kernel } = await appTenant(tenantId);
    try {
      // 同租户、数据范围内可见（MANAGER 有 quote.write），但不是 assignee 本人。
      await expectDenied(
        kernel.shareDelivery.markHandled(eventId, OTHER_SALES),
        "PERMISSION_DENIED",
      );
      const rows = await eventRows(eventId);
      expect(rows[0]?.handledAt).toBeNull();
      expect(rows[0]?.handledBy).toBeNull();
    } finally {
      await session.release();
    }
  }, 60_000);

  it("带 role 的 AGENT 标记自己的收件行 → 403 且零写入（受限角色 + RLS）", async (ctx) => {
    if (!databaseProbe.require(ctx)) return;
    if (!appDatabaseProbe.require(ctx)) return;
    const tenantId = await isolatedTenant("agent");
    const { eventId } = await pendingInboxRow(tenantBoundOwnerKernel(tenantId), SALES);
    // 收件人是「带 OWNER role 的智能体」：闸必须在 RLS 之下也给出同一个 403。
    await publicPool!.query(
      "UPDATE item_timeline_events SET assignee_id = $1 WHERE event_id = $2",
      [AGENT_WITH_ROLE.actor.id, eventId],
    );

    const { session, kernel } = await appTenant(tenantId);
    try {
      // WAN-359：与 owner 连接用例同口径的三项零写入断言。被拒的写不能留下
      // 半成品状态，也不能悄悄写一条审计——只断 handled_at 为 NULL 不够。
      const auditOf = () =>
        requireOwnerDb()
          .select()
          .from(auditLog)
          .where(and(eq(auditLog.tenantId, tenantId), eq(auditLog.entityId, eventId)));
      const auditBefore = await auditOf();

      await expectDenied(
        kernel.shareDelivery.markHandled(eventId, AGENT_WITH_ROLE),
        "PERMISSION_DENIED",
      );
      const rows = await eventRows(eventId);
      expect(rows[0]?.handledAt).toBeNull();
      expect(rows[0]?.handledBy).toBeNull();
      expect(await auditOf()).toHaveLength(auditBefore.length);
      // 收件箱仍把它算作未处理：拒绝没有把投影行从读模型里摘掉。
      const inbox = await kernel.shareDelivery.listInbox(AGENT_WITH_ROLE.actor.id);
      expect(inbox.some((row) => row.eventId === eventId)).toBe(true);
    } finally {
      await session.release();
    }
  }, 60_000);

  it("跨租户 eventId → 404（RESOURCE_NOT_FOUND）且无写入（受限角色 + RLS）", async (ctx) => {
    if (!databaseProbe.require(ctx)) return;
    if (!appDatabaseProbe.require(ctx)) return;
    const ownerTenant = await isolatedTenant("own");
    const otherTenant = await isolatedTenant("other");
    const { eventId } = await pendingInboxRow(tenantBoundOwnerKernel(ownerTenant), SALES);

    // 另一个租户的受限角色会话：RLS 让这行根本不可见，语义必须是 404。
    const { session, kernel } = await appTenant(otherTenant);
    try {
      await expectDenied(kernel.shareDelivery.markHandled(eventId, SALES), "RESOURCE_NOT_FOUND");
    } finally {
      await session.release();
    }

    const rows = await eventRows(eventId);
    expect(rows[0]?.tenantId).toBe(ownerTenant);
    expect(rows[0]?.handledAt).toBeNull();
    expect(rows[0]?.handledBy).toBeNull();
  }, 60_000);

  it("真并发双标记（两条独立 weave_app 连接）：handled_at 只落一次，无未捕获 23505", async (ctx) => {
    if (!databaseProbe.require(ctx)) return;
    if (!appDatabaseProbe.require(ctx)) return;
    const tenantId = await isolatedTenant("race");
    const ownerKernel = tenantBoundOwnerKernel(tenantId);

    const first = await appTenant(tenantId);
    const second = await appTenant(tenantId);
    try {
      for (let round = 1; round <= 3; round += 1) {
        const { eventId } = await pendingInboxRow(ownerKernel, SALES);
        // 交错点：锁住投影行 → 两条并发标记都卡在行锁上 → 放锁让它们正面相撞。
        const lock = await holdEventRow(eventId);
        const a = settle(first.kernel.shareDelivery.markHandled(eventId, SALES));
        // 错开 60ms 再起第二路：`handledAt` 在发 SQL 前求值，一旦谓词失效、
        // 后到的一方真的覆写，两路回执的时间戳必然不同（这个差异可判别）。
        await new Promise((resolve) => setTimeout(resolve, 60));
        const b = settle(second.kernel.shareDelivery.markHandled(eventId, SALES));
        await new Promise((resolve) => setTimeout(resolve, LOCK_WAIT_MS));
        await lock.release();

        const [outcomeA, outcomeB] = await Promise.all([a, b]);
        const detail = `第 ${round} 轮`;
        if (!outcomeA.ok) {
          expect(postgresCode(outcomeA.error), `${detail} A 路冒出未捕获错误`).not.toBe("23505");
          throw outcomeA.error;
        }
        if (!outcomeB.ok) {
          expect(postgresCode(outcomeB.error), `${detail} B 路冒出未捕获错误`).not.toBe("23505");
          throw outcomeB.error;
        }

        // 两路都必须成功（标记是幂等的），且报同一个首次处理时间。
        expect(outcomeA.value.handledAt, `${detail} A 路缺 handled_at`).toBeTruthy();
        expect(outcomeB.value.handledAt, `${detail} handled_at 被写了两次：两路报了不同时间`).toBe(
          outcomeA.value.handledAt,
        );
        expect(outcomeA.value.handledBy).toBe(SALES.actor.id);
        expect(outcomeB.value.handledBy).toBe(SALES.actor.id);

        const rows = await eventRows(eventId);
        expect(rows, `${detail} (tenant_id, event_id) 事实行数不等于 1`).toHaveLength(1);
        expect(
          rows[0]?.handledAt?.toISOString(),
          `${detail} 库里的 handled_at 与回执不一致（说明被二次覆盖）`,
        ).toBe(outcomeA.value.handledAt);
      }
    } finally {
      await first.session.release();
      await second.session.release();
    }
  }, 120_000);
});

// ---------------------------------------------------------------------------
// 收件箱读接口（WAN-369）：`GET /api/messages/inbox`
//
// 读模型的三条口径必须一起成立，缺一条就会让业务员看到不该看的东西：
// 只返回当前 actor 自己的行、只返回投递成功的行、只返回未处理的行。
// ---------------------------------------------------------------------------

/** 只提问、不投递：用来证明 `PENDING` 的投影行不进收件箱。 */
async function askedInboxRow(kernel: Kernel, as: KernelContext): Promise<string> {
  const pool = publicPool;
  if (!pool) throw new Error("数据库不可用");
  const publicShare = new PublicShareService(pool);
  const { quoteId } = await approvedQuote(kernel);
  const created = await kernel.shares.createForQuote(quoteId, {}, as);
  const asked = await publicShare.ask(created.token, { message: "袖口能不能做罗纹？" }, VISITOR);
  return asked.eventId;
}

describe("收件箱读接口（HTTP + 内核）", () => {
  it("GET /api/messages/inbox 返回当前 actor 的未处理行：正文、客户与事项跳转都在", async (ctx) => {
    if (!databaseProbe.require(ctx)) return;
    const kernel = kernelOf();
    const { eventId } = await pendingInboxRow(kernel, HTTP_HUMAN, { allowOtherWorker: true });

    const response = await fetch(`${baseUrl}/api/messages/inbox`);
    expect(response.status).toBe(200);
    const body = (await response.json()) as {
      messages: Array<{
        eventId: string;
        message: string;
        customerName: string;
        itemId: string | null;
        handledAt: string | null;
        canHandle: boolean;
      }>;
    };
    const row = body.messages.find((item) => item.eventId === eventId);
    expect(row).toBeTruthy();
    expect(row?.message).toBe("这条留言的门幅？");
    expect(row?.customerName.trim().length).toBeGreaterThan(0);
    expect(row?.handledAt).toBeNull();
    expect(row?.canHandle).toBe(true);

    // 标记之后同一接口不再返回 —— 收件箱读的是「未处理」，不是全部投影。
    const handled = await fetch(`${baseUrl}/api/messages/${eventId}/handle`, { method: "POST" });
    expect(handled.status).toBe(200);
    const after = (await (await fetch(`${baseUrl}/api/messages/inbox`)).json()) as {
      messages: Array<{ eventId: string }>;
    };
    expect(after.messages.some((item) => item.eventId === eventId)).toBe(false);
  }, 60_000);

  it("别人的留言既不出现也不可代标；403 之后行仍原样留在收件箱", async (ctx) => {
    if (!databaseProbe.require(ctx)) return;
    const kernel = kernelOf();
    const { eventId } = await pendingInboxRow(kernel, SALES, { allowOtherWorker: true });

    // 当前 HTTP actor 不是收件人：读不到，也标不了。
    const inbox = (await (await fetch(`${baseUrl}/api/messages/inbox`)).json()) as {
      messages: Array<{ eventId: string }>;
    };
    expect(inbox.messages.some((item) => item.eventId === eventId)).toBe(false);

    const forbidden = await fetch(`${baseUrl}/api/messages/${eventId}/handle`, { method: "POST" });
    expect(forbidden.status).toBe(403);

    // 失败不误删：收件人自己的读模型里它还在，库里的 handled_at 仍是空。
    const ownerView = await kernel.shareDelivery.listInboxMessages(SALES);
    expect(ownerView.some((item) => item.eventId === eventId)).toBe(true);
    const rows = await db!
      .select()
      .from(itemTimelineEvents)
      .where(eq(itemTimelineEvents.eventId, eventId));
    expect(rows[0]?.handledAt).toBeNull();

    // 没有 quote.write 的席位连读都不行（收件箱与「标记已发送」同一把闸）。
    await expectDenied(kernel.shareDelivery.listInboxMessages(VIEWER), "PERMISSION_DENIED");
  }, 60_000);

  it("投递中的行不进收件箱，投递成功后才出现", async (ctx) => {
    if (!databaseProbe.require(ctx)) return;
    const kernel = ownerKernel();
    const eventId = await askedInboxRow(kernel, SALES);

    // 投影行可能还没写（worker 未领取）；无论有没有，都不该出现在收件箱。
    const before = await kernel.shareDelivery.listInboxMessages(SALES);
    expect(before.some((item) => item.eventId === eventId)).toBe(false);

    const round = await kernel.shareDelivery.runRound();
    expect(round.delivered).toBeGreaterThanOrEqual(1);

    const after = await kernel.shareDelivery.listInboxMessages(SALES);
    const row = after.find((item) => item.eventId === eventId);
    expect(row).toBeTruthy();
    expect(row?.message).toBe("袖口能不能做罗纹？");
    expect(Number.isNaN(new Date(row!.createdAt).getTime())).toBe(false);
  }, 60_000);

  it("limit 非法或越界 → 400，不静默截断", async (ctx) => {
    if (!databaseProbe.require(ctx)) return;
    for (const query of ["0", "101", "abc", "1.5"]) {
      const response = await fetch(`${baseUrl}/api/messages/inbox?limit=${query}`);
      expect(response.status, `limit=${query}`).toBe(400);
    }
    const ok = await fetch(`${baseUrl}/api/messages/inbox?limit=10`);
    expect(ok.status).toBe(200);
  }, 60_000);
});
