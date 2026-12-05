import type { Server } from "node:http";
import type { AddressInfo } from "node:net";
import { NestFactory } from "@nestjs/core";
import type { INestApplication } from "@nestjs/common";
import { createDb, orderBoxItems, orderShipments, quotes } from "@weave-order/db";
import type { Db } from "@weave-order/db";
import { eq } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { AppModule } from "../src/app.module";
import { createKernel } from "../src/kernel";
import type { Kernel, KernelContext } from "../src/kernel";

/**
 * 失败语义回归（WAN-280 复核返工）。
 *
 * 守的是「文档写 422、接口给 400/409」那组缺陷：
 *   - 报价已过期 → 422（C-001：已过期 422，提示重新确认有效期）
 *   - 回款超过未收余额 → 422
 *   - 发货差异 / 数量不一致 / 无箱 / 缺地址 → 422
 *   - 应收与回款金额必须大于 0（产品 05-receivables），0 额按入参非法 400
 *
 * 没有本地 PostgreSQL 时整组跳过（`pnpm test` 离线仍全绿）。
 */
const DATABASE_URL =
  process.env.DATABASE_URL ?? "postgres://weave:weave@localhost:5433/weave_order";
const HUMAN: KernelContext = {
  actor: { type: "HUMAN", id: "failure-status-human", role: "OWNER" },
};

let app: INestApplication | null = null;
let baseUrl = "";
let db: Db | null = null;
let available = false;

beforeAll(async () => {
  try {
    const handle = createDb(DATABASE_URL);
    const check = await handle.pool.query<{ exists: boolean }>(
      "SELECT to_regclass('public.receivables') IS NOT NULL AS exists",
    );
    db = handle.db;
    available = check.rows[0]?.exists === true;
    if (!available) {
      await handle.pool.end();
      return;
    }
    app = await NestFactory.create(AppModule, { logger: false });
    await app.listen(0);
    const server = app.getHttpServer() as Server;
    const address = server.address() as AddressInfo;
    baseUrl = `http://127.0.0.1:${address.port}`;
  } catch {
    available = false;
  }
});

afterAll(async () => {
  await app?.close();
});

const suffix = () => `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`;

function kernelOf(): Kernel {
  if (!db) throw new Error("数据库不可用");
  return createKernel(db);
}

function postJson(path: string, body: unknown) {
  return fetch(`${baseUrl}${path}`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
}

/** 建客户 + 样品 + 已确认订单，返回订单与订单行 id。 */
async function seedConfirmedOrder(
  kernel: Kernel,
  prefix: string,
): Promise<{ orderId: string; orderItemId: string; customerId: string }> {
  const id = suffix();
  const customer = await kernel.customers.create(
    { code: `${prefix}-C-${id}`, name: "失败语义客户" },
    HUMAN,
  );
  const sample = await kernel.samples.create(
    {
      code: `${prefix}-S-${id}`,
      name: "失败语义面料",
      unit: "meter",
      costFloor: { amount: 100, currency: "CNY" },
    },
    HUMAN,
  );
  const order = await kernel.orders.create(
    {
      customerId: customer.id,
      code: `${prefix}-O-${id}`,
      currency: "CNY",
      items: [
        {
          sampleId: sample.id,
          quantity: { value: 10, unit: "meter" },
          unitPrice: { amount: 1000, currency: "CNY" },
        },
      ],
    },
    HUMAN,
  );
  await kernel.orders.confirm(order.id, HUMAN);
  return { orderId: order.id, orderItemId: order.items[0]!.id, customerId: customer.id };
}

describe("失败语义（HTTP e2e）", () => {
  it("报价已过期 → 422（不是 409）：C-001 要求提示重新确认有效期", async (ctx) => {
    const database = db;
    if (!available || !database) {
      ctx.skip();
      return;
    }
    const kernel = kernelOf();
    const id = suffix();
    const customer = await kernel.customers.create(
      { code: `FS-C-${id}`, name: "过期报价客户" },
      HUMAN,
    );
    const sample = await kernel.samples.create(
      {
        code: `FS-S-${id}`,
        name: "过期报价面料",
        unit: "meter",
        costFloor: { amount: 100, currency: "CNY" },
      },
      HUMAN,
    );
    const draft = await postJson("/api/tools/generate-quote-draft", {
      customerId: customer.id,
      currency: "CNY",
      items: [
        {
          fabricSampleId: sample.id,
          quantity: { value: 100, unit: "meter" },
          unitPrice: { amount: 1800, currency: "CNY" },
        },
      ],
    });
    expect(draft.status).toBe(201);
    const draftBody = (await draft.json()) as { ok: boolean; data?: { draft: { id: string } } };
    const quoteId = draftBody.data?.draft.id;
    expect(quoteId).toBeDefined();

    await database
      .update(quotes)
      .set({ expiresAt: new Date(Date.now() - 60_000) })
      .where(eq(quotes.id, quoteId!));

    const confirm = await postJson(`/api/quotes/${quoteId}/confirm`, {});
    const text = await confirm.text();
    expect(confirm.status, text).toBe(422);
    expect(text).toContain("过期");
  }, 30_000);

  it("回款超过未收余额 → 422；0 额回款 → 400 入参非法", async (ctx) => {
    const database = db;
    if (!available || !database) {
      ctx.skip();
      return;
    }
    const kernel = kernelOf();
    const { orderId } = await seedConfirmedOrder(kernel, "FS-PAY");
    // main 上 PR #202 落地 C-003 应收事件表后，create 返回 { receivable, receipt }，
    // 不再直接返回应收本体：这里取返回里的那张应收。
    const { receivable } = await kernel.receivables.create(
      {
        orderId,
        amount: { amount: 5000, currency: "CNY" },
        dueDate: new Date(Date.now() + 7 * 24 * 3600 * 1000).toISOString(),
      },
      HUMAN,
    );

    const over = await postJson(`/api/receivables/${receivable.id}/payments`, {
      amount: { amount: 5001, currency: "CNY" },
    });
    const overText = await over.text();
    expect(over.status, overText).toBe(422);
    expect(overText).toContain("未收余额");

    const zero = await postJson(`/api/receivables/${receivable.id}/payments`, {
      amount: { amount: 0, currency: "CNY" },
    });
    const zeroText = await zero.text();
    expect(zero.status, zeroText).toBe(400);
    expect(zeroText).toContain("大于 0");
  }, 30_000);

  it("0 额应收 → 400 入参非法（金额必须大于 0）", async (ctx) => {
    const database = db;
    if (!available || !database) {
      ctx.skip();
      return;
    }
    const kernel = kernelOf();
    const { orderId } = await seedConfirmedOrder(kernel, "FS-REC");
    const created = await postJson("/api/receivables", {
      orderId,
      amount: { amount: 0, currency: "CNY" },
      dueDate: new Date(Date.now() + 7 * 24 * 3600 * 1000).toISOString(),
    });
    const text = await created.text();
    expect(created.status, text).toBe(400);
    expect(text).toContain("大于 0");
  }, 30_000);

  it("确认发货的硬闸：无箱 / 数量不一致 / 缺收货地址 → 422", async (ctx) => {
    const database = db;
    if (!available || !database) {
      ctx.skip();
      return;
    }
    const kernel = kernelOf();
    const { orderId, orderItemId } = await seedConfirmedOrder(kernel, "FS-SHIP");
    const shipment = await kernel.orderShipments.create(
      {
        orderId,
        address: "失败语义测试地址",
        items: [{ orderItemId, quantity: { value: 10, unit: "meter" } }],
      },
      HUMAN,
    );

    // 还没装箱：禁止发货。
    const noBoxes = await postJson(`/api/shipments/${shipment.id}/ship`, {});
    const noBoxesText = await noBoxes.text();
    expect(noBoxes.status, noBoxesText).toBe(422);
    expect(noBoxesText).toContain("装箱");

    // 装箱后把箱内数量改小：数量与发货明细对不上，禁止发货。
    await kernel.print.jobs.createBoxes({ shipmentId: shipment.id, count: 1 }, HUMAN);
    const view = await kernel.print.views.getShipmentView(shipment.id);
    const boxId = view.boxes[0]!.id;
    await database
      .update(orderBoxItems)
      .set({ quantityMilli: 5000 })
      .where(eq(orderBoxItems.boxId, boxId));
    const mismatch = await postJson(`/api/shipments/${shipment.id}/ship`, {});
    const mismatchText = await mismatch.text();
    expect(mismatch.status, mismatchText).toBe(422);
    expect(mismatchText).toContain("数量");

    // 数量改回来，但地址置空、客户也没有联系电话：送货单没有落点，仍然禁止发货。
    await database
      .update(orderBoxItems)
      .set({ quantityMilli: 10_000 })
      .where(eq(orderBoxItems.boxId, boxId));
    await database
      .update(orderShipments)
      .set({ address: null })
      .where(eq(orderShipments.id, shipment.id));
    const noAddress = await postJson(`/api/shipments/${shipment.id}/ship`, {});
    const noAddressText = await noAddress.text();
    expect(noAddress.status, noAddressText).toBe(422);
    expect(noAddressText).toContain("收货地址");
  }, 60_000);
});
