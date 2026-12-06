import type { AddressInfo } from "node:net";
import type { Server } from "node:http";
import type { INestApplication } from "@nestjs/common";
import { NestFactory } from "@nestjs/core";
import { auditLog, createDb, tenants } from "@weave-order/db";
import type { Db } from "@weave-order/db";
import { and, eq } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { AppModule } from "../src/app.module";
import { createKernel } from "../src/kernel";
import type { KernelContext } from "../src/kernel";

/**
 * 设置写入口的 HTTP 错误映射（WAN-347）。
 *
 * 根因：`shares.controllers.ts` 的 `updateSharingSettings` / `updateSalesContact` 没包
 * `rethrowHttp`，内核抛 `KernelError("PERMISSION_DENIED")` 时冒泡成 Nest 默认 500。
 * 拒绝本身成立（内核零写入），但客户端与网关读不到「无权限」语义。
 *
 * 这里走真实认证链（Bearer dev 凭据 → membership → 租户会话 → 内核），断言三件事：
 * 无 `settings.edit` 是 403 而不是 500、`body.message` 保留内核原因、库里零写入。
 * 同时覆盖同一根因的另外三处（`PATCH /api/settings/measure-units` 写入口、
 * `GET /api/settings/{quote-sharing,sales-contact}` 读入口）——它们读/写同一个设置面，
 * 留一处不包就等于留一个 500。
 *
 * 不允许 `ctx.skip()`：403 一旦被静默跳过，这道映射是否真的存在就没人知道。
 */
type DbHandle = ReturnType<typeof createDb>;

const DATABASE_URL =
  process.env.DATABASE_URL ?? "postgres://weave:weave@localhost:5433/weave_order";

const SYSTEM: KernelContext = { actor: { type: "SYSTEM", id: "settings-http-system" } };

/** 403 的内核原因：客户端要能看出是「角色没这个能力」，而不是笼统的 500。 */
const DENIED_REASON = "不能修改公司设置";

let handle: DbHandle | null = null;
let db: Db | null = null;
let app: INestApplication | null = null;
let baseUrl = "";

const suffix = () => `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`;

beforeAll(async () => {
  const created = createDb(DATABASE_URL);
  try {
    const probe = await created.pool.query<{ tenants: string | null }>(
      "SELECT to_regclass('public.tenants')::text AS tenants",
    );
    if (probe.rows[0]?.tenants === null) {
      throw new Error("缺少 tenants 表，迁移尚未执行");
    }
  } catch (error) {
    await created.pool.end();
    throw new Error(
      `[设置写入口 HTTP] 需要 PostgreSQL（${DATABASE_URL}）才能运行，但探测失败：${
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
  if (!db) throw new Error("[设置写入口 HTTP] 前置失败：PostgreSQL 不可用，本用例不静默跳过");
  return db;
}

interface ApiWorld {
  tenantId: string;
  /** 该成员的 Bearer 凭据：走 dev 验签 → membership 解析 → 租户 RLS 会话。 */
  token: string;
}

/**
 * 建一个只有本用例数据的租户 + 一名指定角色的成员。
 * `dev:<sub>:<org>` 是 `AUTH_MODE=dev` 下验签器发的真实 claims，
 * 认证链（membership 解析、租户会话、RLS）与 OIDC 完全同一条，不绕过任何一层。
 */
async function seedWorld(role: "VIEWER" | "MANAGER"): Promise<ApiWorld> {
  const conn = requireDb();
  const tag = suffix();
  const org = `settings-http-${tag}`;
  const bootstrap = createKernel(conn);
  const tenant = await bootstrap.tenancy.createTenant(
    {
      slug: `settings-http-${tag}`.slice(0, 64),
      name: "设置写入口 HTTP 测试公司",
      casdoorOrg: org,
    },
    SYSTEM,
  );
  const subject = `${role.toLowerCase()}-${tag}`;
  await bootstrap.tenancy.createMembership(
    { tenantId: tenant.id, subject, casdoorOrg: org, role, dataScope: "ALL" },
    SYSTEM,
  );
  return { tenantId: tenant.id, token: `Bearer dev:${subject}:${org}` };
}

interface HttpOutcome {
  status: number;
  body: { message?: string; data?: Record<string, unknown> } | null;
  raw: string;
}

async function call(
  method: "GET" | "PATCH" | "POST",
  path: string,
  token: string | null,
  payload?: Record<string, unknown>,
): Promise<HttpOutcome> {
  const response = await fetch(`${baseUrl}${path}`, {
    method,
    headers: {
      "Content-Type": "application/json",
      ...(token ? { Authorization: token } : {}),
    },
    ...(payload === undefined ? {} : { body: JSON.stringify(payload) }),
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

async function tenantSettings(conn: Db, tenantId: string): Promise<Record<string, unknown>> {
  const rows = await conn
    .select({ settings: tenants.settings })
    .from(tenants)
    .where(eq(tenants.id, tenantId))
    .limit(1);
  const value = rows[0]?.settings;
  return typeof value === "object" && value !== null && !Array.isArray(value) ? value : {};
}

async function audits(conn: Db, tenantId: string, action: string) {
  return conn
    .select({ id: auditLog.id })
    .from(auditLog)
    .where(and(eq(auditLog.tenantId, tenantId), eq(auditLog.action, action)));
}

describe("设置写入口权限（HTTP 面，真凭据）", () => {
  it("VIEWER 打 PATCH /api/settings/quote-sharing → 403（不是 500），设置零写入", async () => {
    const conn = requireDb();
    const world = await seedWorld("VIEWER");

    const outcome = await call("PATCH", "/api/settings/quote-sharing", world.token, {
      enabled: false,
    });

    expect(
      outcome.status,
      `VIEWER 改导入开关返回 ${outcome.status}（契约要求 403）：${outcome.raw}`,
    ).toBe(403);
    // 拒绝理由必须指向能力闸本身，而不是碰巧被别的错误挡住。
    expect(outcome.body?.message ?? "").toContain(DENIED_REASON);

    const settings = await tenantSettings(conn, world.tenantId);
    expect(settings.quoteSharingEnabled).toBeUndefined();
    expect(await audits(conn, world.tenantId, "QUOTE_SHARING_UPDATED")).toHaveLength(0);
  }, 60_000);

  it("VIEWER 打 PATCH /api/settings/sales-contact → 403（不是 500），设置零写入", async () => {
    const conn = requireDb();
    const world = await seedWorld("VIEWER");

    const outcome = await call("PATCH", "/api/settings/sales-contact", world.token, {
      name: "越权业务员",
      phone: "13900000000",
    });

    expect(
      outcome.status,
      `VIEWER 改业务员名片返回 ${outcome.status}（契约要求 403）：${outcome.raw}`,
    ).toBe(403);
    expect(outcome.body?.message ?? "").toContain(DENIED_REASON);

    const settings = await tenantSettings(conn, world.tenantId);
    expect(settings.salesContact).toBeUndefined();
    expect(await audits(conn, world.tenantId, "SALES_CONTACT_UPDATED")).toHaveLength(0);
  }, 60_000);

  it("VIEWER 打 PATCH /api/settings/measure-units → 403（不是 500），设置零写入", async () => {
    const conn = requireDb();
    const world = await seedWorld("VIEWER");

    const outcome = await call("PATCH", "/api/settings/measure-units", world.token, {
      weight: "oz",
    });

    expect(
      outcome.status,
      `VIEWER 改默认单位返回 ${outcome.status}（契约要求 403）：${outcome.raw}`,
    ).toBe(403);
    expect(outcome.body?.message ?? "").toContain(DENIED_REASON);

    const settings = await tenantSettings(conn, world.tenantId);
    expect(settings.measureUnits).toBeUndefined();
    expect(await audits(conn, world.tenantId, "TENANT_MEASURE_UNITS_UPDATED")).toHaveLength(0);
  }, 60_000);

  it("VIEWER 打 GET /api/settings/{quote-sharing,sales-contact} → 403（读入口同一根因）", async () => {
    const world = await seedWorld("VIEWER");

    for (const path of ["/api/settings/quote-sharing", "/api/settings/sales-contact"]) {
      const outcome = await call("GET", path, world.token);
      expect(
        outcome.status,
        `VIEWER 读 ${path} 返回 ${outcome.status}（契约要求 403）：${outcome.raw}`,
      ).toBe(403);
      expect(outcome.body?.message ?? "").toContain(DENIED_REASON);
    }
  }, 60_000);

  it("MANAGER 打 POST /api/field-options/merge/preview 传不存在 id → 404（不是 500）", async () => {
    const world = await seedWorld("MANAGER");
    const missing = "00000000-0000-0000-0000-000000000000";

    // WAN-352 复核指出这条入口的 `rethrowHttp` 修复零用例守护：把 catch 改回裸
    // `throw error` 时旧用例全绿。这里断 404 + 可读原因，服务端漏映射就会退回 500。
    const outcome = await call("POST", "/api/field-options/merge/preview", world.token, {
      sourceId: missing,
      targetId: missing,
    });

    expect(
      outcome.status,
      `合并预览传不存在 id 返回 ${outcome.status}（契约要求 404）：${outcome.raw}`,
    ).toBe(404);
    expect(outcome.body?.message ?? "").toContain("选项不存在");
  }, 60_000);

  it("正向对照：MANAGER 持真凭据改三项设置 → 200 且落库 + 各一条审计", async () => {
    const conn = requireDb();
    const world = await seedWorld("MANAGER");

    const sharing = await call("PATCH", "/api/settings/quote-sharing", world.token, {
      enabled: false,
    });
    expect(sharing.status, `MANAGER 改导入开关返回 ${sharing.status}：${sharing.raw}`).toBe(200);
    expect(sharing.body?.data?.enabled).toBe(false);

    const contact = await call("PATCH", "/api/settings/sales-contact", world.token, {
      name: "王业务",
      phone: "13900008888",
    });
    expect(contact.status, `MANAGER 改业务员名片返回 ${contact.status}：${contact.raw}`).toBe(200);
    expect(contact.body?.data?.name).toBe("王业务");

    const units = await call("PATCH", "/api/settings/measure-units", world.token, {
      weight: "oz",
    });
    expect(units.status, `MANAGER 改默认单位返回 ${units.status}：${units.raw}`).toBe(200);
    expect(units.body?.data?.weight).toBe("oz");

    const settings = await tenantSettings(conn, world.tenantId);
    expect(settings.quoteSharingEnabled).toBe(false);
    expect(settings.salesContact).toEqual({ name: "王业务", phone: "13900008888" });
    expect(settings.measureUnits).toEqual({ weight: "oz", width: "cm" });

    expect(await audits(conn, world.tenantId, "QUOTE_SHARING_UPDATED")).toHaveLength(1);
    expect(await audits(conn, world.tenantId, "SALES_CONTACT_UPDATED")).toHaveLength(1);
    expect(await audits(conn, world.tenantId, "TENANT_MEASURE_UNITS_UPDATED")).toHaveLength(1);

    // 读入口正向：MANAGER 有 settings.edit，读回来的就是刚写的值。
    const readSharing = await call("GET", "/api/settings/quote-sharing", world.token);
    expect(
      readSharing.status,
      `MANAGER 读导入开关返回 ${readSharing.status}：${readSharing.raw}`,
    ).toBe(200);
    expect(readSharing.body?.data?.enabled).toBe(false);
  }, 60_000);
});
