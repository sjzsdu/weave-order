import type { AddressInfo } from "node:net";
import type { Server } from "node:http";
import type { INestApplication } from "@nestjs/common";
import { NestFactory } from "@nestjs/core";
import { auditLog, createDb, quoteShareEvents, quoteShares } from "@weave-order/db";
import type { Db } from "@weave-order/db";
import { and, eq } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { AppModule } from "../src/app.module";
import { createKernel } from "../src/kernel";
import type { KernelContext } from "../src/kernel";

/**
 * 分享写路径的 HTTP 面能力闸（WAN-328）：C-001「操作矩阵」要求生成与撤回都是
 * 「人 + `quote.write`」，控制器只做认证不做授权，所以 403 必须由内核闸 → HTTP 映射落地。
 *
 * 与内核面用例（`share-revoke-atomicity.integration.test.ts`）的分工：那边证明
 * 「闸在内核、weave_app 角色下零写入」；这里证明**真实 HTTP 认证链**（Bearer 凭据 →
 * membership → 租户 RLS 会话 → 内核）把越权拒绝成 403，而且正向路径没被闸误伤。
 *
 * 不允许 `ctx.skip()`：403 一旦被静默跳过，这道闸是否真的存在就没人知道。
 */
type DbHandle = ReturnType<typeof createDb>;

const DATABASE_URL =
  process.env.DATABASE_URL ?? "postgres://weave:weave@localhost:5433/weave_order";

const SYSTEM: KernelContext = { actor: { type: "SYSTEM", id: "revoke-http-system" } };
/** 造数上下文：样品写权限只有样品管理员 / 经理 / 老板有，夹具统一用 OWNER 造数据。 */
const FIXTURE: KernelContext = {
  actor: { type: "HUMAN", id: "revoke-http-owner", role: "OWNER" },
};

let handle: DbHandle | null = null;
let db: Db | null = null;
let app: INestApplication | null = null;
let baseUrl = "";

const suffix = () => `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`;

beforeAll(async () => {
  const created = createDb(DATABASE_URL);
  try {
    const probe = await created.pool.query<{ shares: boolean; events: boolean }>(
      `SELECT to_regclass('public.quote_shares') IS NOT NULL AS shares,
              to_regclass('public.quote_share_events') IS NOT NULL AS events`,
    );
    if (probe.rows[0]?.shares !== true || probe.rows[0]?.events !== true) {
      throw new Error("缺少 quote_shares / quote_share_events 表，迁移尚未执行");
    }
  } catch (error) {
    await created.pool.end();
    throw new Error(
      `[分享撤销 HTTP] 需要 PostgreSQL（${DATABASE_URL}）才能运行，但探测失败：${
        error instanceof Error ? error.message : String(error)
      }。本用例禁止静默跳过——请先 docker compose up -d && pnpm db:migrate。`,
    );
  }
  handle = created;
  db = created.db;
  app = await NestFactory.create(AppModule, { logger: false });
  await app.listen(0);
  const server = app.getHttpServer() as Server;
  baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
}, 60_000);

afterAll(async () => {
  await app?.close();
  await handle?.pool.end();
  app = null;
  handle = null;
  db = null;
});

function requireDb(): Db {
  if (!db) throw new Error("[分享撤销 HTTP] 前置失败：PostgreSQL 不可用，本用例不静默跳过");
  return db;
}

interface ApiWorld {
  tenantId: string;
  quoteId: string;
  shareId: string;
  /** 该成员的 Bearer 凭据：走 dev 验签 → membership 解析 → 租户 RLS 会话。 */
  token: string;
}

/**
 * 建一个只有本用例数据的租户 + 一名指定角色的成员，再造一条已批准报价与一条分享链接。
 *
 * 成员用 `dev:<sub>:<org>` 凭据：`AUTH_MODE=dev` 下的验签器发的就是真实 claims，
 * 认证链（membership 解析、租户会话、RLS）与 OIDC 完全同一条，不绕过任何一层。
 */
async function seedWorld(role: "VIEWER" | "SALES"): Promise<ApiWorld> {
  const conn = requireDb();
  const tag = suffix();
  const org = `revoke-http-${tag}`;
  const bootstrap = createKernel(conn);
  const tenant = await bootstrap.tenancy.createTenant(
    { slug: `revoke-http-${tag}`.slice(0, 64), name: "分享撤销 HTTP 测试公司", casdoorOrg: org },
    SYSTEM,
  );
  const subject = `${role.toLowerCase()}-${tag}`;
  await bootstrap.tenancy.createMembership(
    { tenantId: tenant.id, subject, casdoorOrg: org, role, dataScope: "ALL" },
    SYSTEM,
  );

  const kernel = createKernel(conn, undefined, { tenantId: tenant.id });
  const customer = await kernel.customers.create(
    { code: `RH-C-${tag}`, name: "分享撤销 HTTP 客户" },
    FIXTURE,
  );
  const sample = await kernel.samples.create(
    {
      code: `RH-S-${tag}`,
      name: "分享撤销 HTTP 面料",
      unit: "meter",
      costFloor: { amount: 1000, currency: "CNY" },
    },
    FIXTURE,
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
    FIXTURE,
  );
  await kernel.quotes.confirmDraft(draft.id, FIXTURE);
  const share = await kernel.shares.createForQuote(draft.id, {}, FIXTURE);

  return {
    tenantId: tenant.id,
    quoteId: draft.id,
    shareId: share.share.id,
    token: `Bearer dev:${subject}:${org}`,
  };
}

interface HttpOutcome {
  status: number;
  body: { message?: string; error?: string; statusCode?: number } | null;
  raw: string;
}

async function post(
  path: string,
  token: string | null,
  payload: Record<string, unknown> = {},
): Promise<HttpOutcome> {
  const response = await fetch(`${baseUrl}${path}`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      ...(token ? { Authorization: token } : {}),
    },
    body: JSON.stringify(payload),
  });
  const raw = await response.text();
  let body: HttpOutcome["body"] = null;
  try {
    body = JSON.parse(raw) as HttpOutcome["body"];
  } catch {
    body = null;
  }
  return { status: response.status, body, raw };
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

async function shareRow(conn: Db, tenantId: string, shareId: string) {
  const rows = await conn
    .select()
    .from(quoteShares)
    .where(and(eq(quoteShares.id, shareId), eq(quoteShares.tenantId, tenantId)))
    .limit(1);
  return rows[0];
}

describe("分享写路径权限（HTTP 面，真凭据）", () => {
  it("VIEWER 打 POST /api/shares/:id/revoke → 403，链接与事实链零写入", async () => {
    const conn = requireDb();
    const world = await seedWorld("VIEWER");

    const outcome = await post(`/api/shares/${world.shareId}/revoke`, world.token);

    expect(outcome.status, `VIEWER 撤销返回 ${outcome.status}：${outcome.raw}`).toBe(403);
    // 拒绝理由必须指向能力闸本身，而不是碰巧被别的错误挡住。
    expect(outcome.body?.message ?? "").toContain("quote.write");

    expect(await revokedEvents(conn, world.tenantId, world.shareId)).toHaveLength(0);
    expect(await revokeAudits(conn, world.tenantId, world.shareId)).toHaveLength(0);
    expect((await shareRow(conn, world.tenantId, world.shareId))?.revokedAt).toBeNull();
  }, 60_000);

  it("VIEWER 打 POST /api/quotes/:id/shares → 403，不新增链接", async () => {
    const conn = requireDb();
    const world = await seedWorld("VIEWER");

    const outcome = await post(`/api/quotes/${world.quoteId}/shares`, world.token);
    expect(outcome.status, `VIEWER 生成链接返回 ${outcome.status}：${outcome.raw}`).toBe(403);
    expect(outcome.body?.message ?? "").toContain("quote.write");

    const rows = await conn
      .select({ id: quoteShares.id })
      .from(quoteShares)
      .where(and(eq(quoteShares.quoteId, world.quoteId), eq(quoteShares.tenantId, world.tenantId)));
    expect(rows).toHaveLength(1);
  }, 60_000);

  it("VIEWER 打 T0 兼容入口 POST /api/quote-shares → 403，不新增链接", async () => {
    const conn = requireDb();
    const world = await seedWorld("VIEWER");

    const outcome = await post("/api/quote-shares", world.token, { quoteId: world.quoteId });
    expect(outcome.status, `VIEWER T0 生成链接返回 ${outcome.status}：${outcome.raw}`).toBe(403);
    expect(outcome.body?.message ?? "").toContain("quote.write");

    const rows = await conn
      .select({ id: quoteShares.id })
      .from(quoteShares)
      .where(and(eq(quoteShares.quoteId, world.quoteId), eq(quoteShares.tenantId, world.tenantId)));
    expect(rows).toHaveLength(1);
  }, 60_000);

  it("正向对照：SALES 持真凭据撤销 → 成功且写一条 REVOKED 事实与撤销审计", async () => {
    const conn = requireDb();
    const world = await seedWorld("SALES");

    const outcome = await post(`/api/shares/${world.shareId}/revoke`, world.token);
    expect(outcome.status, `SALES 撤销返回 ${outcome.status}：${outcome.raw}`).toBe(201);

    expect((await shareRow(conn, world.tenantId, world.shareId))?.revokedAt).toBeTruthy();
    expect(await revokedEvents(conn, world.tenantId, world.shareId)).toHaveLength(1);
    expect(await revokeAudits(conn, world.tenantId, world.shareId)).toHaveLength(1);
  }, 60_000);
});
