import { createDb, printJobs, quoteItems, quotes, tenants } from "@weave-order/db";
import type { Db } from "@weave-order/db";
import { eq } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createKernel, isKernelError } from "../src/kernel";
import type { Kernel, KernelContext } from "../src/kernel";
import { compileLayout, defaultLayoutFor } from "../src/kernel/print/template-layout";
import type { PrintTemplateLayout } from "@weave-order/schema";
import { requirePrintTestEnv } from "./support/print-env";

/**
 * 本批次修复的数据库集成回归（真连 PG）：
 *   P0-1 系统模板 staticPreview（HTML 正文 / 标签图元）
 *   P0-2 预览降级渲染（缺必填 → 占位 + warning，入队仍硬拦）
 *   P1-2 报价行越界给可读错误
 *   P1-4 / P0-3 publishVersion 编译期拒绝重复字段 / 非法字段
 *   P1-7 入队写入 templateVersion（系统兜底记 v1、公司模板记真实版本）+ 日志展示
 *
 * 画布按版面 / 重复字段的纯函数部分见 print.fixes.unit.test.ts。
 */

const DATABASE_URL =
  process.env.DATABASE_URL ?? "postgres://weave:weave@localhost:5433/weave_order";
const HUMAN: KernelContext = {
  actor: { type: "HUMAN", id: "print-fixes-owner", role: "OWNER" },
};
const OPERATOR = "print-fixes-op";

let db: Db | null = null;
let available = false;
const suffix = () => `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`;

beforeAll(async () => {
  try {
    const handle = createDb(DATABASE_URL);
    const check = await handle.pool.query<{ exists: boolean }>(
      "SELECT to_regclass('public.print_jobs') IS NOT NULL AS exists",
    );
    available = check.rows[0]?.exists === true;
    db = handle.db;
    if (!available) await handle.pool.end();
  } catch {
    available = false;
  }
});

afterAll(async () => {
  // 连接池由进程退出回收。
});

function kernelOf(tenantId: string): Kernel {
  if (!db) throw new Error("数据库不可用");
  return createKernel(db, undefined, { tenantId });
}

async function makeTenant(name: string, settings: Record<string, unknown> = {}) {
  if (!db) throw new Error("数据库不可用");
  const rows = await db
    .insert(tenants)
    .values({ slug: `fix-${suffix()}`, name, settings })
    .returning();
  return rows[0]!.id;
}

/** 造一份 SENT 报价 + 两行样品，返回 quoteId。 */
async function seedSentQuote(kernel: Kernel, tenantId: string) {
  if (!db) throw new Error("数据库不可用");
  const tag = suffix();
  const customer = await kernel.customers.create(
    { code: `FX-C-${tag}`, name: `修复客户 ${tag}` },
    HUMAN,
  );
  const sampleA = await kernel.samples.create(
    {
      code: `FX-S-A-${tag}`,
      name: "40S 精梳棉汗布",
      category: "cotton",
      unit: "meter",
      costFloor: { amount: 300, currency: "CNY" },
    },
    HUMAN,
  );
  const sampleB = await kernel.samples.create(
    {
      code: `FX-S-B-${tag}`,
      name: "32S 涤棉",
      category: "blend",
      unit: "meter",
      costFloor: { amount: 200, currency: "CNY" },
    },
    HUMAN,
  );
  const quoteRows = await db
    .insert(quotes)
    .values({
      tenantId,
      customerId: customer.id,
      status: "SENT",
      currency: "CNY",
      subtotalAmount: 240_000,
      totalAmount: 240_000,
      validityDays: 30,
      expiresAt: new Date(Date.now() + 30 * 86400_000),
    })
    .returning();
  const quoteId = quoteRows[0]!.id;
  await db.insert(quoteItems).values([
    {
      tenantId,
      quoteId,
      sampleId: sampleA.id,
      position: 0,
      description: "第一行",
      quantityMilli: 1000,
      unit: "meter",
      unitPriceAmount: 100_000,
      lineTotalAmount: 100_000,
    },
    {
      tenantId,
      quoteId,
      sampleId: sampleB.id,
      position: 1,
      description: "第二行",
      quantityMilli: 1000,
      unit: "meter",
      unitPriceAmount: 140_000,
      lineTotalAmount: 140_000,
    },
  ]);
  return quoteId;
}

/** 造一张可打印的发货单 + 一个箱子，返回 boxId/shipmentId（用于入队箱唛）。 */
async function seedBox(kernel: Kernel) {
  const tag = suffix();
  const customer = await kernel.customers.create(
    { code: `FX-B-${tag}`, name: `箱唛客户 ${tag}` },
    HUMAN,
  );
  const sample = await kernel.samples.create(
    {
      code: `FX-BS-${tag}`,
      name: "帆布",
      category: "cotton",
      unit: "meter",
      costFloor: { amount: 100, currency: "CNY" },
    },
    HUMAN,
  );
  const order = await kernel.orders.create(
    {
      customerId: customer.id,
      code: `FX-WO-${tag}`,
      currency: "CNY",
      items: [{ sampleId: sample.id, quantity: { value: 10, unit: "meter" }, unitPrice: { amount: 1000, currency: "CNY" } }],
    },
    HUMAN,
  );
  await kernel.orders.confirm(order.id, HUMAN);
  const confirmed = await kernel.orders.getById(order.id);
  const shipment = await kernel.orderShipments.create(
    {
      orderId: order.id,
      carrier: "顺丰",
      trackingNumber: `FX${tag}`,
      address: "绍兴",
      items: [{ orderItemId: confirmed.items[0]!.id, quantity: { value: 10, unit: "meter" } }],
    },
    HUMAN,
  );
  const boxResult = await kernel.print.jobs.createBoxes(
    { shipmentId: shipment.id, count: 1, autoAssign: true },
    HUMAN,
  );
  return { boxId: boxResult.boxes[0]!.id, shipmentId: shipment.id };
}

function layoutWith(
  blocks: PrintTemplateLayout["blocks"],
  qrSizeMm = 30,
): PrintTemplateLayout {
  return { version: 1, blocks, qr: { visible: true, position: "RIGHT", sizeMm: qrSizeMm } };
}

describe("打印模板修复（集成）", () => {
  it("P0-1：系统模板 staticPreview 返回 HTML 正文与标签图元", async (ctx) => {
    if (!available || !db) {
      requirePrintTestEnv(ctx, "缺少打印表（PostgreSQL 未迁移）");
      return;
    }
    const kernel = kernelOf(await makeTenant("预览租户"));

    const html = await kernel.print.templates.staticPreview("system/picking-list/classic");
    expect(html.format).toBe("HTML");
    expect(html.isSystem).toBe(true);
    expect(html.html).toBeTruthy();
    expect(html.html).toContain("{{"); // Mustache 模板正文

    const box = await kernel.print.templates.staticPreview("system/box-label/zpl");
    expect(box.format).toBe("ZPL");
    expect(box.labelPreview).not.toBeNull();
    expect(box.labelPreview?.width).toBe(800); // 100×100 → 800 点
    expect(box.labelPreview?.elements.some((e) => e.type === "qr")).toBe(true);
  });

  it("P0-2：预览缺必填 → 占位 + warning（不阻断）；补齐后无 warning", async (ctx) => {
    if (!available || !db) {
      requirePrintTestEnv(ctx, "缺少打印表（PostgreSQL 未迁移）");
      return;
    }
    // 租户 A：没配业务员电话 → 预览降级。
    const tenantA = await makeTenant("降级租户");
    const kernelA = kernelOf(tenantA);
    const quoteA = await seedSentQuote(kernelA, tenantA);

    const degraded = await kernelA.print.sampleCards.preview(
      { kind: "SAMPLE_LABEL", quoteId: quoteA, lineIndex: 0, format: "ZPL" },
      OPERATOR,
    );
    expect(degraded.warnings).toContain("正式打印前需补：业务员电话");
    expect(degraded.text).toContain("—"); // salesperson.phone 被占位

    // 行越界：给可读错误而不是 500。
    const outOfRange = await kernelA.print.sampleCards
      .preview({ kind: "SAMPLE_LABEL", quoteId: quoteA, lineIndex: 5, format: "ZPL" }, OPERATOR)
      .catch((error: unknown) => error);
    expect(isKernelError(outOfRange)).toBe(true);
    if (isKernelError(outOfRange)) {
      expect(outOfRange.details.resourceType).toBe("quote");
    }

    // 租户 B：配了电话 → 预览无 warning。
    const tenantB = await makeTenant("齐全租户", {
      salesContact: { name: "业务员", phone: "13800138000" },
    });
    const kernelB = kernelOf(tenantB);
    const quoteB = await seedSentQuote(kernelB, tenantB);
    const complete = await kernelB.print.sampleCards.preview(
      { kind: "SAMPLE_LABEL", quoteId: quoteB, lineIndex: 1, format: "ZPL" },
      OPERATOR,
    );
    expect(complete.warnings).toHaveLength(0);
  });

  it("P0-2：缺必填时正式入队仍硬拦（与预览降级分级）", async (ctx) => {
    if (!available || !db) {
      requirePrintTestEnv(ctx, "缺少打印表（PostgreSQL 未迁移）");
      return;
    }
    const tenantId = await makeTenant("硬拦租户");
    const kernel = kernelOf(tenantId);
    const quoteId = await seedSentQuote(kernel, tenantId);

    const blocked = await kernel.print.jobs
      .enqueue({ kind: "SAMPLE_LABEL", quoteId, lineIndex: 0, format: "ZPL", copies: 1 }, HUMAN)
      .catch((error: unknown) => error);
    // 入队硬拦抛的是 PrintError（内核层），控制器会归一；这里只认消息口径。
    const blockedMessage =
      typeof blocked === "object" && blocked
        ? String((blocked as { message?: unknown }).message ?? "")
        : "";
    expect(blockedMessage).toContain("salesperson.phone");
    expect((blocked as { job?: unknown } | null)?.job).toBeUndefined();
  });

  it("P1-4 / P0-3：publishVersion 编译期拒绝重复字段与非法字段", async (ctx) => {
    if (!available || !db) {
      requirePrintTestEnv(ctx, "缺少打印表（PostgreSQL 未迁移）");
      return;
    }
    const kernel = kernelOf(await makeTenant("发布校验租户"));

    const valid = compileLayout(defaultLayoutFor("ZPL"), "SAMPLE_LABEL", "ZPL");
    const template = await kernel.print.templates.publish(
      {
        kind: "SAMPLE_LABEL",
        scope: "COMPANY",
        name: `样卡版式 ${suffix()}`,
        format: "ZPL",
        body: valid.body,
        pageSize: "80x50",
      },
      HUMAN,
    );

    const duplicate = await kernel.print.templates
      .publishVersion({
        templateId: template.id,
        layout: layoutWith([
          { field: "sample.code", label: null, visible: true, fontSize: 12, bold: true },
          { field: "sample.code", label: "编号", visible: true, fontSize: 12, bold: false },
        ]),
      }, HUMAN)
      .catch((error: unknown) => error);
    expect(isKernelError(duplicate)).toBe(true);
    if (isKernelError(duplicate)) {
      expect(duplicate.details.reason).toBe("PRINT_LAYOUT_DUPLICATE_FIELD");
      expect(duplicate.message).toContain("sample.code");
    }

    const invalid = await kernel.print.templates
      .publishVersion({
        templateId: template.id,
        layout: layoutWith([
          { field: "order.doesNotExist", label: null, visible: true, fontSize: 12, bold: true },
        ]),
      }, HUMAN)
      .catch((error: unknown) => error);
    expect(isKernelError(invalid)).toBe(true);
    if (isKernelError(invalid)) {
      expect(invalid.message).toContain("不支持的字段");
    }
  });

  it("P1-7：入队写入 templateVersion，系统兜底记 v1、公司模板记真实版本，日志展示", async (ctx) => {
    if (!available || !db) {
      requirePrintTestEnv(ctx, "缺少打印表（PostgreSQL 未迁移）");
      return;
    }
    // 公司模板：发布 v1 → 入队用真实版本号。
    const companyTenant = await makeTenant("版本溯源租户");
    const kernel = kernelOf(companyTenant);
    const company = await kernel.print.templates.publish(
      {
        kind: "BOX_LABEL",
        scope: "COMPANY",
        name: `箱唛版式 ${suffix()}`,
        format: "ZPL",
        body: "^XA^FO20,20^FD{{shipment.no}}^FS^XZ",
        pageSize: "100x100",
      },
      HUMAN,
    );
    expect(company.activeVersion?.version).toBe(1);
    const { boxId } = await seedBox(kernel);
    const companyJob = await kernel.print.jobs.enqueue(
      { kind: "BOX_LABEL", boxId, copies: 1 },
      HUMAN,
    );
    expect(companyJob.job.templateVersion).toBe(1);
    // mapJob 只返回版本号；版本 id 溯源写在库里，直查证明落库了。
    const companyRow = (
      await db!
        .select({
          templateVersion: printJobs.templateVersion,
          templateVersionId: printJobs.templateVersionId,
        })
        .from(printJobs)
        .where(eq(printJobs.id, companyJob.job.id))
    )[0]!;
    expect(companyRow.templateVersion).toBe(1);
    expect(companyRow.templateVersionId).toBe(company.activeVersion?.id);

    // 日志带上 templateVersion，记录页可追「这单打了哪一版」。
    const logs = await kernel.print.jobs.logs(20);
    expect(logs.some((entry) => entry.templateVersion === 1)).toBe(true);

    // 系统兜底：全新租户没发过箱唛，解析到系统模板（version 为 null），
    // 入队时记 v1 —— 修复前这里是 null，队列里看不到任何版本。
    const systemTenant = await makeTenant("系统兜底租户");
    const kernelSys = kernelOf(systemTenant);
    const box = await seedBox(kernelSys);
    const systemJob = await kernelSys.print.jobs.enqueue(
      { kind: "BOX_LABEL", boxId: box.boxId, copies: 1 },
      HUMAN,
    );
    expect(systemJob.job.templateVersion).toBe(1);
    const systemRow = (
      await db!
        .select({ templateVersionId: printJobs.templateVersionId })
        .from(printJobs)
        .where(eq(printJobs.id, systemJob.job.id))
    )[0]!;
    expect(systemRow.templateVersionId).toBeNull();
  });
});
