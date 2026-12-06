import type { AddressInfo } from "node:net";
import type { Server } from "node:http";
import type { INestApplication } from "@nestjs/common";
import { NestFactory } from "@nestjs/core";
import { createDb, quotes } from "@weave-order/db";
import type { Db } from "@weave-order/db";
import { eq } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { AppModule } from "../src/app.module";
import { createKernel } from "../src/kernel";
import type { KernelContext } from "../src/kernel";

/**
 * `POST /api/agents/quote` 的契约校验出口（WAN-357）。
 *
 * WAN-352 复核记录的现象是「ZodError 冒泡成 500」。在 `cd28d13` 上实测不是：
 * `QuoteAgentService.run` 里裸 `parse` 确实不在 try 内，但契约包的 ZodError 会被
 * AppModule 注册的 `ZodExceptionFilter`（WAN-328）收敛成 400 + `INVALID_INPUT`。
 * 因此本单**不改运行时**，只把这条出口钉进用例：谁摘掉/绕过过滤器，或把 parse
 * 挪到过滤器覆盖不到的地方，都必须转红（实测摘下 APP_FILTER 即回到 500）。
 *
 * 走真实认证链（Bearer dev 凭据 → membership → 租户会话）而不是无凭据回退：
 * 这样「不落库」可以只数本用例租户的报价，不会被并行文件的行带偏。
 */
type DbHandle = ReturnType<typeof createDb>;

const DATABASE_URL =
  process.env.DATABASE_URL ?? "postgres://weave:weave@localhost:5433/weave_order";

const SYSTEM: KernelContext = { actor: { type: "SYSTEM", id: "quote-agent-http-system" } };

let handle: DbHandle | null = null;
let db: Db | null = null;
let app: INestApplication | null = null;
let baseUrl = "";

const suffix = () => `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`;

beforeAll(async () => {
  const created = createDb(DATABASE_URL);
  try {
    const probe = await created.pool.query<{ quotes: string | null }>(
      "SELECT to_regclass('public.quotes')::text AS quotes",
    );
    if (probe.rows[0]?.quotes === null) {
      throw new Error("缺少 quotes 表，迁移尚未执行");
    }
  } catch (error) {
    await created.pool.end();
    throw new Error(
      `[报价 agent HTTP] 需要 PostgreSQL（${DATABASE_URL}）才能运行，但探测失败：${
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
  if (!db) throw new Error("[报价 agent HTTP] 前置失败：PostgreSQL 不可用，本用例不静默跳过");
  return db;
}

/** 独立租户 + 一名 MANAGER 成员：只用来隔离「本租户有没有落库」。 */
async function seedWorld(): Promise<{ tenantId: string; token: string }> {
  const conn = requireDb();
  const tag = suffix();
  const org = `quote-agent-http-${tag}`;
  const bootstrap = createKernel(conn);
  const tenant = await bootstrap.tenancy.createTenant(
    {
      slug: `quote-agent-http-${tag}`.slice(0, 64),
      name: "报价 agent HTTP 测试公司",
      casdoorOrg: org,
    },
    SYSTEM,
  );
  const subject = `manager-${tag}`;
  await bootstrap.tenancy.createMembership(
    { tenantId: tenant.id, subject, casdoorOrg: org, role: "MANAGER", dataScope: "ALL" },
    SYSTEM,
  );
  return { tenantId: tenant.id, token: `Bearer dev:${subject}:${org}` };
}

describe("POST /api/agents/quote 坏 body（HTTP 面，真凭据）", () => {
  it("缺 rawText → 400 且 body.message 可读，本租户零报价", async () => {
    const conn = requireDb();
    const world = await seedWorld();

    const response = await fetch(`${baseUrl}/api/agents/quote`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: world.token },
      body: JSON.stringify({ currency: "CNY" }),
    });
    const raw = await response.text();

    expect(response.status, `坏 body 返回 ${response.status}（契约要求 400）：${raw}`).toBe(400);
    const body = JSON.parse(raw) as {
      statusCode?: number;
      error?: { code?: string; message?: string; issues?: Array<{ path: string[] }> };
    };
    // 必须是契约校验的 400，而不是「500 Internal server error」。当前实现由全局
    // `ZodExceptionFilter` 收口（WAN-328）；本用例守它不要被摘掉/绕过。
    expect(body.statusCode).toBe(400);
    expect(body.error?.code).toBe("INVALID_INPUT");
    expect(body.error?.issues?.[0]?.path).toEqual(["rawText"]);

    // 解析在进入内核之前就失败：本租户一行报价都没有。
    const rows = await conn
      .select({ id: quotes.id })
      .from(quotes)
      .where(eq(quotes.tenantId, world.tenantId));
    expect(rows).toHaveLength(0);
  }, 60_000);
});
