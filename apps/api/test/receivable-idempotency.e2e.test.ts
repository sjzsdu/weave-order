import type { AddressInfo } from "node:net";
import type { Server } from "node:http";
import { NestFactory } from "@nestjs/core";
import type { INestApplication } from "@nestjs/common";
import { createDb } from "@weave-order/db";
import type { Db } from "@weave-order/db";
import { Pool } from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { DatabaseProbe } from "@weave-order/test-support";
import { probeDatabase } from "@weave-order/test-support";
import { AppModule } from "../src/app.module";
import { createKernel } from "../src/kernel";
import type { KernelContext } from "../src/kernel";

/**
 * 应收写入口的幂等语义（HTTP 面端到端：真起 Nest、真连 PG）。
 *
 * 覆盖三条对外契约：
 * - `Idempotency-Key` 头与请求体 `idempotencyKey` 都能透传，两处不一致 → 400；
 * - 同键同事件重放 → 返回首次回执（事件 ID / 回执 ID / 指纹一致），不重复入账；
 * - 同键不同指纹 → 409，且不写任何行。
 */

const DATABASE_URL =
  process.env.DATABASE_URL ?? "postgres://weave:weave@localhost:5433/weave_order";

const SYSTEM: KernelContext = { actor: { type: "SYSTEM", id: "receivable-idempotency-e2e" } };

let app: INestApplication | null = null;
let baseUrl = "";
let db: Db | null = null;
let pool: Pool | null = null;
let databaseProbe!: DatabaseProbe;
const suffix = () => `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 7)}`;

interface Fixture {
  token: string;
  orderId: string;
  customerId: string;
}

/** 回执：事件 ID、指纹、首次确认时间、投影版本。 */
interface ReceiptBody {
  receiptId: string;
  eventId: string;
  idempotencyKey: string;
  fingerprintHash: string;
  confirmedAt: string;
  projectionVersion: number;
}

interface ReceivableBody {
  id: string;
}

interface PaymentBody {
  id: string;
}

interface CreateResponseBody {
  receivable: ReceivableBody;
  receipt: ReceiptBody;
}

interface PaymentResponseBody {
  receivable: ReceivableBody;
  payment: PaymentBody;
  receipt: ReceiptBody;
}

async function post(
  path: string,
  body: unknown,
  token: string,
  headers: Record<string, string> = {},
): Promise<{ status: number; json: unknown }> {
  const response = await fetch(`${baseUrl}${path}`, {
    method: "POST",
    headers: {
      "content-type": "application/json",
      Authorization: `Bearer ${token}`,
      ...headers,
    },
    body: JSON.stringify(body),
  });
  return { status: response.status, json: await response.json() };
}

beforeAll(async () => {
  databaseProbe = await probeDatabase({
    envVar: "DATABASE_URL",
    label: "业务库 weave_order",
    url: DATABASE_URL,
    checkSql:
      "SELECT to_regclass('public.receivables') IS NOT NULL AND to_regclass('public.receivable_event_keys') IS NOT NULL AS exists",
    hint: "先 `docker compose up -d`，再跑 `pnpm db:migrate`",
  });
  if (!databaseProbe.available) return;
  db = createDb(DATABASE_URL).db;
  pool = new Pool({ connectionString: DATABASE_URL, max: 3 });
  app = await NestFactory.create(AppModule, { logger: false });
  await app.listen(0);
  const address = (app.getHttpServer() as Server).address() as AddressInfo;
  baseUrl = `http://127.0.0.1:${address.port}`;
});

afterAll(async () => {
  await app?.close();
  await pool?.end();
});

async function fixture(): Promise<Fixture> {
  const database = db;
  if (!database) throw new Error("数据库不可用");
  const id = `ri-${suffix()}`;
  const org = `ri-org-${id}`;
  const subject = `ri-user-${id}`;
  const bootstrap = createKernel(database);
  const tenant = await bootstrap.tenancy.createTenant(
    { slug: `ri-${id}`, name: `应收幂等租户 ${id}`, casdoorOrg: org },
    SYSTEM,
  );
  await bootstrap.tenancy.createMembership(
    { tenantId: tenant.id, subject, casdoorOrg: org, role: "OWNER", dataScope: "ALL" },
    SYSTEM,
  );
  const scoped = createKernel(database, undefined, { tenantId: tenant.id });
  const customer = await scoped.customers.create(
    { code: `RIC-${id}`, name: `应收幂等客户 ${id}` },
    SYSTEM,
  );
  const sample = await scoped.samples.create(
    {
      code: `RIS-${id}`,
      name: `应收幂等面料 ${id}`,
      unit: "meter",
      costFloor: { amount: 1, currency: "CNY" },
    },
    SYSTEM,
  );
  const order = await scoped.orders.create(
    {
      customerId: customer.id,
      code: `RIO-${id}`,
      currency: "CNY",
      items: [
        {
          sampleId: sample.id,
          quantity: { value: 1, unit: "meter" },
          unitPrice: { amount: 10000, currency: "CNY" },
        },
      ],
    },
    SYSTEM,
  );
  // 订单确认必须由人拍板：建夹具时用 HUMAN 身份确认订单。
  await scoped.orders.confirm(order.id, { actor: { type: "HUMAN", id: "ri-fixture" } });
  return { token: `dev:${subject}:${org}`, orderId: order.id, customerId: customer.id };
}

describe("应收写入口的幂等语义（HTTP e2e）", () => {
  it("Idempotency-Key 头：同键重放返回首次回执，同键不同内容 409", async (ctx) => {
    if (!databaseProbe.require(ctx)) return;
    const f = await fixture();
    const key = `http-create-${suffix()}`;
    const body = { amount: { amount: 5000, currency: "CNY" }, dueDate: "2026-12-31T00:00:00.000Z" };

    const first = await post("/api/receivables", { ...body, orderId: f.orderId }, f.token, {
      "Idempotency-Key": key,
    });
    expect(first.status).toBe(201);
    const firstBody = first.json as CreateResponseBody;
    expect(firstBody.receipt.idempotencyKey).toBe(key);
    expect(firstBody.receipt.eventId).toBeTruthy();

    // 同键同内容重放：同一张应收、同一张回执。
    const replay = await post("/api/receivables", { ...body, orderId: f.orderId }, f.token, {
      "Idempotency-Key": key,
    });
    expect(replay.status).toBe(201);
    const replayBody = replay.json as CreateResponseBody;
    expect(replayBody.receivable.id).toBe(firstBody.receivable.id);
    expect(replayBody.receipt.receiptId).toBe(firstBody.receipt.receiptId);
    expect(replayBody.receipt.eventId).toBe(firstBody.receipt.eventId);
    expect(replayBody.receipt.confirmedAt).toBe(firstBody.receipt.confirmedAt);

    const rows = await pool!.query<{ count: string }>(
      "SELECT count(*)::text AS count FROM receivables WHERE order_id = $1",
      [f.orderId],
    );
    expect(Number(rows.rows[0]?.count)).toBe(1);

    // 同键不同内容：409，且不新建应收。
    const conflict = await post(
      "/api/receivables",
      { ...body, orderId: f.orderId, amount: { amount: 6000, currency: "CNY" } },
      f.token,
      { "Idempotency-Key": key },
    );
    expect(conflict.status).toBe(409);
    const after = await pool!.query<{ count: string }>(
      "SELECT count(*)::text AS count FROM receivables WHERE order_id = $1",
      [f.orderId],
    );
    expect(Number(after.rows[0]?.count)).toBe(1);
  });

  it("请求体 idempotencyKey 同样生效；与头不一致时 400", async (ctx) => {
    if (!databaseProbe.require(ctx)) return;
    const f = await fixture();
    const body = { amount: { amount: 5000, currency: "CNY" }, dueDate: "2026-12-31T00:00:00.000Z" };
    const bodyKey = `body-key-${suffix()}`;

    const first = await post(
      "/api/receivables",
      { ...body, orderId: f.orderId, idempotencyKey: bodyKey },
      f.token,
    );
    expect(first.status).toBe(201);
    const firstBody = first.json as CreateResponseBody;
    expect(firstBody.receipt.idempotencyKey).toBe(bodyKey);

    // 同一个键再发一次：同一张应收、同一张回执。
    const replay = await post(
      "/api/receivables",
      { ...body, orderId: f.orderId, idempotencyKey: bodyKey },
      f.token,
    );
    expect(replay.status).toBe(201);
    const replayBody = replay.json as CreateResponseBody;
    expect(replayBody.receivable.id).toBe(firstBody.receivable.id);
    expect(replayBody.receipt.receiptId).toBe(firstBody.receipt.receiptId);

    // 头与体给了两个不同的键：静默挑一个会让客户端误判，400 更安全。
    const mismatch = await post(
      "/api/receivables",
      { ...body, orderId: f.orderId, idempotencyKey: "body-key-another" },
      f.token,
      { "Idempotency-Key": "header-key-another" },
    );
    expect(mismatch.status).toBe(400);
  });

  it("登记回款：同键重放只入账一次，同键不同金额 409", async (ctx) => {
    if (!databaseProbe.require(ctx)) return;
    const f = await fixture();
    const created = await post(
      "/api/receivables",
      {
        amount: { amount: 10000, currency: "CNY" },
        dueDate: "2026-12-31T00:00:00.000Z",
        orderId: f.orderId,
      },
      f.token,
    );
    const receivableId = (created.json as CreateResponseBody).receivable.id;
    const key = `http-pay-${suffix()}`;
    const body = { amount: { amount: 3000, currency: "CNY" } };

    const first = await post(`/api/receivables/${receivableId}/payments`, body, f.token, {
      "Idempotency-Key": key,
    });
    expect(first.status).toBe(201);
    const firstBody = first.json as PaymentResponseBody;
    expect(firstBody.receipt.idempotencyKey).toBe(key);

    const replay = await post(`/api/receivables/${receivableId}/payments`, body, f.token, {
      "Idempotency-Key": key,
    });
    expect(replay.status).toBe(201);
    const replayBody = replay.json as PaymentResponseBody;
    expect(replayBody.receipt.receiptId).toBe(firstBody.receipt.receiptId);
    expect(replayBody.payment.id).toBe(firstBody.payment.id);

    const payments = await pool!.query<{ count: string }>(
      "SELECT count(*)::text AS count FROM receivable_payments WHERE receivable_id = $1",
      [receivableId],
    );
    expect(Number(payments.rows[0]?.count)).toBe(1);

    const conflict = await post(
      `/api/receivables/${receivableId}/payments`,
      { amount: { amount: 4000, currency: "CNY" } },
      f.token,
      { "Idempotency-Key": key },
    );
    expect(conflict.status).toBe(409);

    const after = await pool!.query<{ count: string; paid: string }>(
      "SELECT count(*)::text AS count, (SELECT paid_amount::text FROM receivables WHERE id = $1) AS paid FROM receivable_payments WHERE receivable_id = $1",
      [receivableId],
    );
    expect(Number(after.rows[0]?.count)).toBe(1);
    expect(Number(after.rows[0]?.paid)).toBe(3000);
  });
});
