import { auditLog, createDb, DEFAULT_TENANT_ID, itemTimelineEvents } from "@weave-order/db";
import type { Db } from "@weave-order/db";
import { and, eq } from "drizzle-orm";
import type { AddressInfo } from "node:net";
import type { Server } from "node:http";
import { randomUUID } from "node:crypto";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { Pool } from "pg";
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
/** HTTP 面在无凭据（本地/测试）路径下的 actor，见 `DEV_HUMAN_CONTEXT`。 */
const HTTP_ACTOR_ID = "web-approver";
const HTTP_HUMAN: KernelContext = {
  actor: { type: "HUMAN", id: HTTP_ACTOR_ID, role: "OWNER" },
  dataScope: "ALL",
};
const VISITOR = { ip: "203.0.113.77", userAgent: "vitest-handle" };

let available = false;
let db: Db | null = null;
let publicPool: Pool | null = null;
let app: INestApplication | null = null;
let baseUrl = "";

const suffix = () => `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`;

beforeAll(async () => {
  const probe = new Pool({ connectionString: DATABASE_URL, connectionTimeoutMillis: 1500, max: 2 });
  try {
    const table = await probe.query<{ exists: boolean }>(
      "SELECT to_regclass('public.item_timeline_events') IS NOT NULL AS exists",
    );
    available = table.rows[0]?.exists === true;
    if (available) {
      db = createDb(DATABASE_URL).db;
      publicPool = new Pool({ connectionString: DATABASE_URL, max: 4 });
      app = await NestFactory.create(AppModule, { logger: false });
      await app.listen(0);
      const server = app.getHttpServer() as Server;
      baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    }
  } catch {
    available = false;
  } finally {
    await probe.end();
  }
});

afterAll(async () => {
  await app?.close();
  await publicPool?.end();
});

function kernelOf(): Kernel {
  if (!db) throw new Error("数据库不可用");
  return createKernel(db);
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
): Promise<{ eventId: string; shareId: string }> {
  const pool = publicPool;
  if (!pool) throw new Error("数据库不可用");
  const publicShare = new PublicShareService(pool);
  const { quoteId } = await approvedQuote(kernel);
  const created = await kernel.shares.createForQuote(quoteId, {}, as);
  const asked = await publicShare.ask(created.token, { message: "这条留言的门幅？" }, VISITOR);
  const round = await kernel.shareDelivery.runRound();
  expect(round.delivered).toBeGreaterThanOrEqual(1);
  return { eventId: asked.eventId, shareId: created.share.id };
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
    if (!available || !db) ctx.skip();
    const database = db;
    if (!database) throw new Error("数据库不可用");
    const kernel = kernelOf();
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
    if (!available || !db) ctx.skip();
    const database = db;
    if (!database) throw new Error("数据库不可用");
    const kernel = kernelOf();
    const { eventId } = await pendingInboxRow(kernel, SALES);

    const first = await kernel.shareDelivery.markHandled(eventId, SALES);
    const auditAfterFirst = await database
      .select()
      .from(auditLog)
      .where(and(eq(auditLog.tenantId, DEFAULT_TENANT_ID), eq(auditLog.entityId, eventId)));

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
      .where(and(eq(auditLog.tenantId, DEFAULT_TENANT_ID), eq(auditLog.entityId, eventId)));
    expect(auditAfterSecond).toHaveLength(auditAfterFirst.length);
  }, 60_000);

  it("非收件人的 quote.write 成员代标 → 403 且不写入", async (ctx) => {
    if (!available || !db) ctx.skip();
    const database = db;
    if (!database) throw new Error("数据库不可用");
    const kernel = kernelOf();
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
    if (!available || !db || !publicPool) ctx.skip();
    const database = db;
    if (!database) throw new Error("数据库不可用");
    const kernel = kernelOf();
    const { eventId } = await pendingInboxRow(kernel, SALES);

    // 角色被降级成只读、但历史投影里仍是收件人：权限闸必须挡在收件人判定之前。
    await publicPool!.query("UPDATE item_timeline_events SET assignee_id = $1 WHERE event_id = $2", [
      VIEWER.actor.id,
      eventId,
    ]);
    try {
      await expectDenied(kernel.shareDelivery.markHandled(eventId, VIEWER), "PERMISSION_DENIED");

      const rows = await database
        .select()
        .from(itemTimelineEvents)
        .where(eq(itemTimelineEvents.eventId, eventId));
      expect(rows[0]?.handledAt).toBeNull();
      expect(rows[0]?.handledBy).toBeNull();
    } finally {
      await publicPool!.query("UPDATE item_timeline_events SET assignee_id = $1 WHERE event_id = $2", [
        SALES.actor.id,
        eventId,
      ]);
    }
  }, 60_000);

  it("eventId 不存在 → 404；跨租户 → 404 且无写入", async (ctx) => {
    if (!available || !db || !publicPool) ctx.skip();
    const database = db;
    if (!database) throw new Error("数据库不可用");
    const kernel = kernelOf();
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
      await publicPool!.query("UPDATE item_timeline_events SET tenant_id = $1 WHERE event_id = $2", [
        DEFAULT_TENANT_ID,
        eventId,
      ]);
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
    expect(hits.map((file) => file.split("/").slice(-1)[0])).toEqual([
      "share-delivery.service.ts",
    ]);
  });
});

describe("标记已处理（HTTP 面）", () => {
  it("POST /api/messages/:eventId/handle → 200，重复请求幂等", async (ctx) => {
    if (!available || !db) ctx.skip();
    const kernel = kernelOf();
    const { eventId } = await pendingInboxRow(kernel, HTTP_HUMAN);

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
    if (!available || !db) ctx.skip();
    const kernel = kernelOf();
    const { eventId } = await pendingInboxRow(kernel, SALES);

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
