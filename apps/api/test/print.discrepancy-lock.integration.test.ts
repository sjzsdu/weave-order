import { Client, Pool } from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  auditLog,
  createDb,
  orderBoxItems,
  orderBoxes,
  scanEvents,
  tenants,
} from "@weave-order/db";
import type { Db } from "@weave-order/db";
import { statusForFailureCode } from "@weave-order/schema";
import type { Unit } from "@weave-order/schema";
import { and, eq } from "drizzle-orm";
import { createKernel, isKernelError } from "../src/kernel";
import type { Kernel, KernelContext } from "../src/kernel";
import { requirePrintTestEnv } from "./support/print-env";

/**
 * 差异写路径共用发货单父锁（C-002 规则 3）。
 *
 * 契约依据：
 *   - C-002 规则 3「箱、拣货、复核、作废箱、处理差异、补打共用父锁」；
 *   - C-002 规则 1「锁序 订单 → 发货单 → 箱」；
 *   - 产品模块 04-orders-shipping 规则 7/8/9（复核数量必须等于箱内应有量，
 *     差异未核对前禁止打印与确认发货）。
 *
 * 修复前的缺口：`hasDiscrepancy` 是打印闸（print-view 的 printBlockedReason）与
 * 确认发货闸（assertShippable）的唯一驱动标记，但三条写路径没有拿发货单父锁：
 *   1. `resolveDiscrepancy` 事务内只 UPDATE 箱、不锁发货单、不重读；
 *   2. `pickScan` 无事务、无锁，先读累计再写，并发双扫都读到同一 prior；
 *   3. `verifyScan` 的「商品码不在本单」早退分支走 `this.db` 直写，不复查作废箱、
 *      也不置 `hasDiscrepancy`——扫错货的箱仍可打印、可发货。
 *
 * 真 PostgreSQL + 真内核，用例用行锁控制交错点（不 mock 时间、不 sleep 猜时序）：
 * 事务 L 先锁住箱行，被测写路径在被锁住后启动，再提交 L 决定它看到什么状态。
 */

const DATABASE_URL =
  process.env.DATABASE_URL ?? "postgres://weave:weave@localhost:5433/weave_order";
const HUMAN: KernelContext = {
  actor: { type: "HUMAN", id: "print-discrepancy-lock-owner", role: "OWNER" },
};

let probe: Pool | null = null;
let available = false;
let db: Db | null = null;
let tenantId = "";

const suffix = () => `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;

beforeAll(async () => {
  probe = new Pool({ connectionString: DATABASE_URL, connectionTimeoutMillis: 1500, max: 2 });
  try {
    const table = await probe.query<{ exists: boolean }>(
      `SELECT to_regclass('public.order_boxes') IS NOT NULL
          AND to_regclass('public.order_box_items') IS NOT NULL
          AND to_regclass('public.shipment_items') IS NOT NULL
          AND to_regclass('public.scan_events') IS NOT NULL
          AND to_regclass('public.audit_log') IS NOT NULL
          AND to_regclass('public.print_jobs') IS NOT NULL AS exists`,
    );
    available = table.rows[0]?.exists === true;
  } catch {
    available = false;
  } finally {
    await probe?.end();
    probe = null;
  }
  if (!available) return;
  // 独立租户：父锁统计与审计行数都按租户过滤，共用默认租户会被别的用例污染。
  const handle = createDb(DATABASE_URL);
  db = handle.db;
  const rows = await handle.db
    .insert(tenants)
    .values({ slug: `print-diff-lock-${suffix()}`, name: "差异父锁测试租户" })
    .returning();
  tenantId = rows[0]!.id;
});

afterAll(async () => {
  await probe?.end();
});

function database(): Db {
  if (!db) throw new Error("数据库不可用");
  return db;
}

function kernelOf(): Kernel {
  return createKernel(database(), undefined, { tenantId });
}

interface Seeded {
  orderId: string;
  shipmentId: string;
  orderItemId: string;
  /** 不属于本单的样品码：复核扫错货时用它。 */
  foreignItemCode: string;
}

/** 建客户 + 本单样品 + 一个无关样品 + 已确认订单 + 发货单。 */
async function seedShipment(
  kernel: Kernel,
  prefix: string,
  quantity = 10,
  unit: Unit = "meter",
): Promise<Seeded> {
  const id = suffix();
  const customer = await kernel.customers.create(
    { code: `${prefix}-C-${id}`, name: `差异父锁客户 ${id}` },
    HUMAN,
  );
  const sample = await kernel.samples.create(
    {
      code: `${prefix}-S-${id}`,
      name: "40S 精梳棉汗布",
      category: "cotton",
      unit,
      costFloor: { amount: 300, currency: "CNY" },
    },
    HUMAN,
  );
  const foreign = await kernel.samples.create(
    {
      code: `${prefix}-F-${id}`,
      name: "不属于本单的面料",
      category: "cotton",
      unit,
      costFloor: { amount: 300, currency: "CNY" },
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
          quantity: { value: quantity, unit },
          unitPrice: { amount: 1000, currency: "CNY" },
        },
      ],
    },
    HUMAN,
  );
  await kernel.orders.confirm(order.id, HUMAN);
  const confirmed = await kernel.orders.getById(order.id);
  const shipment = await kernel.orderShipments.create(
    {
      orderId: order.id,
      carrier: "顺丰",
      trackingNumber: `SF${id}`,
      address: "绍兴市柯桥区创意路 8 号",
      items: [
        {
          orderItemId: confirmed.items[0]!.id,
          quantity: { value: quantity, unit },
        },
      ],
    },
    HUMAN,
  );
  return {
    orderId: order.id,
    shipmentId: shipment.id,
    orderItemId: confirmed.items[0]!.id,
    foreignItemCode: foreign.code,
  };
}

/** 断言内核拒绝，并校验业务 reason 与 HTTP 口径。 */
async function expectRejected(run: Promise<unknown>, reason: string): Promise<void> {
  try {
    await run;
  } catch (error) {
    expect(isKernelError(error)).toBe(true);
    if (isKernelError(error)) {
      expect(error.details.reason).toBe(reason);
      expect(statusForFailureCode(error.code, error.details.reason)).toBe(422);
    }
    return;
  }
  throw new Error(`期望内核拒绝（${reason}），但调用成功了`);
}

/** 箱维度的账本行数：scan_events 与 audit_log。 */
async function ledgerRows(boxId: string): Promise<{ scans: number; audits: number }> {
  const rows = database();
  const scans = await rows
    .select({ id: scanEvents.id })
    .from(scanEvents)
    .where(and(eq(scanEvents.tenantId, tenantId), eq(scanEvents.boxId, boxId)));
  const audits = await rows
    .select({ id: auditLog.id })
    .from(auditLog)
    .where(and(eq(auditLog.tenantId, tenantId), eq(auditLog.entityId, boxId)));
  return { scans: scans.length, audits: audits.length };
}

async function scanRowsOf(boxId: string) {
  return database()
    .select()
    .from(scanEvents)
    .where(and(eq(scanEvents.tenantId, tenantId), eq(scanEvents.boxId, boxId)));
}

async function auditActionsOf(boxId: string): Promise<string[]> {
  const rows = await database()
    .select({ action: auditLog.action })
    .from(auditLog)
    .where(and(eq(auditLog.tenantId, tenantId), eq(auditLog.entityId, boxId)));
  return rows.map((row) => row.action);
}

/**
 * 交错点控制器：一条独占连接先 BEGIN 并锁住目标行，
 * 被测写路径在锁被持有期间启动，最后由 `release()` 决定它看到什么状态。
 */
async function holdRow(
  table: "order_boxes" | "shipments",
  rowId: string,
): Promise<{ release: (sql?: string) => Promise<void>; rollback: () => Promise<void> }> {
  const client = new Client({ connectionString: DATABASE_URL });
  await client.connect();
  await client.query("BEGIN");
  await client.query(`SELECT 1 FROM ${table} WHERE id = $1 FOR UPDATE`, [rowId]);
  return {
    release: async (sql?: string) => {
      if (sql) await client.query(sql, [rowId]);
      await client.query("COMMIT");
      await client.end();
    },
    rollback: async () => {
      await client.query("ROLLBACK");
      await client.end();
    },
  };
}

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

/** 让被测写路径先走到「等锁」位置，再由调用方释放锁。 */
const LOCK_WAIT_MS = 300;

/**
 * 锁上启动：先把 Promise 的两种结局都接住再返回，避免它在我们释放锁时
 * 以「未处理拒绝」的形式逃出用例（vitest 会把它记成 unhandled error）。
 */
function settle<T>(
  run: Promise<T>,
): Promise<{ ok: true; value: T } | { ok: false; error: unknown }> {
  return run.then(
    (value) => ({ ok: true as const, value }),
    (error: unknown) => ({ ok: false as const, error }),
  );
}

/** 断言已接住的结局是内核拒绝，并校验业务 reason。 */
function expectRejectedOutcome(
  outcome: { ok: true; value: unknown } | { ok: false; error: unknown },
  reason: string,
): void {
  expect(outcome.ok).toBe(false);
  if (outcome.ok) throw new Error(`期望内核拒绝（${reason}），但调用成功了`);
  expect(isKernelError(outcome.error)).toBe(true);
  if (isKernelError(outcome.error)) {
    expect(outcome.error.details.reason).toBe(reason);
    expect(statusForFailureCode(outcome.error.code, outcome.error.details.reason)).toBe(422);
  }
}

describe("处理差异：锁内重读箱的四条分支", () => {
  it("验收 4：无未处理差异 → 幂等返回，scan_events 与 audit_log 零新增", async (ctx) => {
    if (!available || !db) {
      requirePrintTestEnv(ctx, "缺少 order_boxes / scan_events / audit_log（PostgreSQL 未迁移）");
      return;
    }
    const kernel = kernelOf();
    const { shipmentId } = await seedShipment(kernel, "RD-IDEMPOTENT");
    await kernel.print.jobs.createBoxes({ shipmentId, count: 1, autoAssign: true }, HUMAN);
    const before = await kernel.print.views.getShipmentView(shipmentId);
    const boxId = before.boxes[0]!.id;
    expect(before.boxes[0]!.hasDiscrepancy).toBe(false);
    const beforeLedger = await ledgerRows(boxId);

    const after = await kernel.print.jobs.resolveDiscrepancy(boxId, "无差异也点了核对", HUMAN);

    expect(await ledgerRows(boxId)).toEqual(beforeLedger);
    const box = after.boxes.find((candidate) => candidate.id === boxId)!;
    expect(box.hasDiscrepancy).toBe(false);
    expect(box.note).toBeNull();
    expect(after.printBlockedReason).toBe(before.printBlockedReason);
    expect(after.scans).toHaveLength(before.scans.length);
  }, 30_000);

  it("验收 3：已作废箱 → 422（BOX_ALREADY_VOIDED），scan_events 与 audit_log 零新增", async (ctx) => {
    if (!available || !db) {
      requirePrintTestEnv(ctx, "缺少 order_boxes / scan_events / audit_log（PostgreSQL 未迁移）");
      return;
    }
    const kernel = kernelOf();
    const { shipmentId } = await seedShipment(kernel, "RD-VOID");
    await kernel.print.jobs.createBoxes({ shipmentId, count: 1, autoAssign: true }, HUMAN);
    const view = await kernel.print.views.getShipmentView(shipmentId);
    const boxId = view.boxes[0]!.id;
    await kernel.print.jobs.voidBox(boxId, "作废后核对差异", HUMAN);
    const beforeLedger = await ledgerRows(boxId);

    await expectRejected(
      kernel.print.jobs.resolveDiscrepancy(boxId, "作废箱仍被核对", HUMAN),
      "BOX_ALREADY_VOIDED",
    );
    expect(await ledgerRows(boxId)).toEqual(beforeLedger);
    const rows = await database().select().from(orderBoxes).where(eq(orderBoxes.id, boxId));
    expect(rows[0]!.status).toBe("VOIDED");
  }, 30_000);

  it("验收 2：核对的前置读与写之间箱被并发作废 → 核对拒绝且零写入", async (ctx) => {
    if (!available || !db) {
      requirePrintTestEnv(ctx, "缺少 order_boxes / scan_events / audit_log（PostgreSQL 未迁移）");
      return;
    }
    const kernel = kernelOf();
    const { shipmentId } = await seedShipment(kernel, "RD-LOCK-VOID");
    await kernel.print.jobs.createBoxes({ shipmentId, count: 1, autoAssign: true }, HUMAN);
    const view = await kernel.print.views.getShipmentView(shipmentId);
    const boxId = view.boxes[0]!.id;
    // 先造出真实的未处理差异（复核少扫 → MISMATCH + hasDiscrepancy）。
    await kernel.print.jobs.verifyScan(
      { shipmentId, boxQr: view.boxes[0]!.qr, itemCode: view.items[0]!.sampleCode, quantity: 8 },
      HUMAN,
    );
    const flagged = await database().select().from(orderBoxes).where(eq(orderBoxes.id, boxId));
    expect(flagged[0]!.hasDiscrepancy).toBe(true);
    const beforeLedger = await ledgerRows(boxId);

    // 交错点：锁住箱行 → 启动核对（卡在读锁处）→ 并发方提交 VOIDED → 放锁。
    // 修复前核对用的是锁外的旧读（OPEN + 有差异），放锁后照写 false 与核对事件，
    // 于是差异标记连同「已核对」结论一起落到一个已作废的箱上。
    const lock = await holdRow("order_boxes", boxId);
    const resolved = settle(kernel.print.jobs.resolveDiscrepancy(boxId, "并发作废下核对", HUMAN));
    await sleep(LOCK_WAIT_MS);
    await lock.release(
      `UPDATE order_boxes SET status = 'VOIDED', updated_at = now() WHERE id = $1`,
    );

    expectRejectedOutcome(await resolved, "BOX_ALREADY_VOIDED");
    // 核对没有写任何账：作废箱不参与复核（产品规则 11）。
    expect(await ledgerRows(boxId)).toEqual(beforeLedger);
    const after = await database().select().from(orderBoxes).where(eq(orderBoxes.id, boxId));
    expect(after[0]!.status).toBe("VOIDED");
    expect(after[0]!.hasDiscrepancy).toBe(true);
  }, 30_000);
});

describe("处理差异：与并发复核共用父锁", () => {
  it("验收 2/8：父锁被别的写路径占用时，核对必须等锁而不是抢跑", async (ctx) => {
    if (!available || !db) {
      requirePrintTestEnv(ctx, "缺少 order_boxes / order_shipments（PostgreSQL 未迁移）");
      return;
    }
    const kernel = kernelOf();
    const { shipmentId } = await seedShipment(kernel, "RD-PARENT-LOCK");
    await kernel.print.jobs.createBoxes({ shipmentId, count: 1, autoAssign: true }, HUMAN);
    const view = await kernel.print.views.getShipmentView(shipmentId);
    const box = view.boxes[0]!;
    await kernel.print.jobs.verifyScan(
      { shipmentId, boxQr: box.qr, itemCode: view.items[0]!.sampleCode, quantity: 8 },
      HUMAN,
    );

    // 发货单父锁被占用（模拟另一个写路径正在事务里改这单）。
    // C-002 规则 3：处理差异也必须在这把锁内，因此核对必须卡在锁上。
    const lock = await holdRow("shipments", shipmentId);
    const resolved = settle(kernel.print.jobs.resolveDiscrepancy(box.id, "等父锁再核对", HUMAN));
    const settledWhileLocked = await Promise.race([
      resolved.then(() => true),
      sleep(500).then(() => false),
    ]);
    await lock.release();

    // 修复前：核对不拿父锁，锁被占期间照样把差异清掉并记账。
    expect(settledWhileLocked).toBe(false);
    const outcome = await resolved;
    expect(outcome.ok).toBe(true);
    const after = await kernel.print.views.getShipmentView(shipmentId);
    expect(after.boxes.find((candidate) => candidate.id === box.id)?.hasDiscrepancy).toBe(false);
  }, 30_000);

  it("验收 2：并发复核写入 MISMATCH 与人工核对交错 → 无差异核对零写入，并发差异不被吞掉", async (ctx) => {
    if (!available || !db) {
      requirePrintTestEnv(ctx, "缺少 order_boxes / scan_events / audit_log（PostgreSQL 未迁移）");
      return;
    }
    const kernel = kernelOf();
    const { shipmentId } = await seedShipment(kernel, "RD-RACE");
    await kernel.print.jobs.createBoxes({ shipmentId, count: 1, autoAssign: true }, HUMAN);
    const view = await kernel.print.views.getShipmentView(shipmentId);
    const box = view.boxes[0]!;
    expect(box.hasDiscrepancy).toBe(false);

    // 交错点：锁住箱行；先启动「人工核对」（此刻箱无差异 → 幂等分支），
    // 再启动「并发复核」写 MISMATCH，最后放锁让两者按锁序落地。
    // 修复前核对不拿父锁、不重读：它按锁外旧读照写 hasDiscrepancy=false
    // 与一条核对事件（箱本来无差异），并发复核的差异标记随后又被这条 false 覆盖。
    const lock = await holdRow("order_boxes", box.id);
    const resolved = settle(
      kernel.print.jobs.resolveDiscrepancy(box.id, "并发复核下的核对", HUMAN),
    );
    await sleep(LOCK_WAIT_MS);
    const verified = settle(
      kernel.print.jobs.verifyScan(
        { shipmentId, boxQr: box.qr, itemCode: view.items[0]!.sampleCode, quantity: 8 },
        HUMAN,
      ),
    );
    await sleep(LOCK_WAIT_MS);
    await lock.release();

    const [resolvedOutcome, verifiedOutcome] = await Promise.all([resolved, verified]);
    // 核对请求本身是合法的（箱当时无差异）→ 幂等返回。
    expect(resolvedOutcome.ok).toBe(true);
    // 并发复核确实判了差异（箱内应有 10，实扫 8）。
    if (!verifiedOutcome.ok) throw verifiedOutcome.error;
    expect(verifiedOutcome.value.result).toBe("MISMATCH");

    const scans = await scanRowsOf(box.id);
    // 无差异箱上的核对不得留账：只有复核那一条 MISMATCH。
    const resolutionEvents = scans.filter((row) => row.message?.startsWith("人工核对差异"));
    expect(resolutionEvents).toHaveLength(0);
    expect(
      scans.filter((row) => row.result === "MISMATCH" && row.orderItemId === null),
    ).toHaveLength(0);
    const audits = await auditActionsOf(box.id);
    expect(audits).toEqual(["PRINT_BOX_CREATED", "PRINT_DISCREPANCY_FLAGGED"]);

    // 并发复核写下的差异必须活着：打印闸与发货闸都被拦住。
    const after = await kernel.print.views.getShipmentView(shipmentId);
    expect(after.boxes.find((candidate) => candidate.id === box.id)?.hasDiscrepancy).toBe(true);
    expect(after.printBlockedReason).toBe("DISCREPANCY");
    await expectRejected(
      kernel.print.jobs.enqueueBundle(
        { shipmentId, pickingListCopies: 1, deliveryNoteCopies: 1, boxLabelCopies: 1 },
        HUMAN,
      ),
      "PRINT_DISCREPANCY_UNRESOLVED",
    );
    await expectRejected(
      kernel.orderShipments.markShipped(shipmentId, HUMAN),
      "SHIPMENT_DISCREPANCY_UNRESOLVED",
    );
  }, 30_000);
});

describe("拣货扫码：锁内重读累计", () => {
  it("验收 5：并发同码扫描不越过发货量（10 米只放行两次 5 米）", async (ctx) => {
    if (!available || !db) {
      requirePrintTestEnv(ctx, "缺少 scan_events（PostgreSQL 未迁移）");
      return;
    }
    const kernel = kernelOf();
    const { shipmentId, orderItemId } = await seedShipment(kernel, "PICK-RACE");
    const view = await kernel.print.views.getShipmentView(shipmentId);
    const itemCode = view.items[0]!.sampleCode;

    const scans = await Promise.all(
      Array.from({ length: 4 }, () =>
        kernel.print.jobs.pickScan({ shipmentId, code: itemCode, quantity: 5 }, HUMAN),
      ),
    );

    // 修复前：四条并发都读到同一 prior=0，全部判 ok → 拣货 20 > 发货 10。
    expect(scans.filter((scan) => scan.ok)).toHaveLength(2);
    expect(scans.filter((scan) => scan.result === "MISMATCH")).toHaveLength(2);

    const rows = await database()
      .select({ result: scanEvents.result, quantityMilli: scanEvents.quantityMilli })
      .from(scanEvents)
      .where(
        and(
          eq(scanEvents.tenantId, tenantId),
          eq(scanEvents.shipmentId, shipmentId),
          eq(scanEvents.type, "PICK"),
          eq(scanEvents.orderItemId, orderItemId),
        ),
      );
    const picked = rows
      .filter((row) => row.result === "OK")
      .reduce((sum, row) => sum + (row.quantityMilli ?? 0), 0);
    expect(picked).toBe(10_000);
    // 超拣只写 MISMATCH 事件，不改箱状态（C-002 差异处理口径）。
    expect(rows.filter((row) => row.result === "MISMATCH")).toHaveLength(2);
  }, 30_000);
});

describe("复核早退分支：商品码不在本单也是箱差异", () => {
  it("验收 6：错码 → 箱置差异 + 一条审计，打印闸与发货闸立即拦住", async (ctx) => {
    if (!available || !db) {
      requirePrintTestEnv(ctx, "缺少 order_boxes / scan_events / audit_log（PostgreSQL 未迁移）");
      return;
    }
    const kernel = kernelOf();
    const { shipmentId, foreignItemCode } = await seedShipment(kernel, "VERIFY-WRONG-CODE");
    await kernel.print.jobs.createBoxes({ shipmentId, count: 1, autoAssign: true }, HUMAN);
    const view = await kernel.print.views.getShipmentView(shipmentId);
    const box = view.boxes[0]!;
    const beforeLedger = await ledgerRows(box.id);
    expect(view.printBlockedReason).toBeNull();

    const scanned = await kernel.print.jobs.verifyScan(
      { shipmentId, boxQr: box.qr, itemCode: foreignItemCode, quantity: 1 },
      HUMAN,
    );
    expect(scanned.ok).toBe(false);
    expect(scanned.result).toBe("MISMATCH");
    expect(scanned.message).toContain("不在本单");

    // 写一条 orderItemId = null 的 MISMATCH 复核事件 + 一条 PRINT_DISCREPANCY_FLAGGED 审计。
    const afterLedger = await ledgerRows(box.id);
    expect(afterLedger.scans).toBe(beforeLedger.scans + 1);
    expect(afterLedger.audits).toBe(beforeLedger.audits + 1);
    const scans = await scanRowsOf(box.id);
    const wrongCode = scans.filter((row) => row.orderItemId === null && row.type === "VERIFY");
    expect(wrongCode).toHaveLength(1);
    expect(wrongCode[0]!.result).toBe("MISMATCH");
    expect(scanned.shipment.printBlockedReason).toBe("DISCREPANCY");

    // 修复前：错码只留一条扫码记录、不置 hasDiscrepancy，箱照常可打印可发货。
    const rows = await database().select().from(orderBoxes).where(eq(orderBoxes.id, box.id));
    expect(rows[0]!.hasDiscrepancy).toBe(true);
    await expectRejected(
      kernel.print.jobs.enqueueBundle(
        { shipmentId, pickingListCopies: 1, deliveryNoteCopies: 1, boxLabelCopies: 1 },
        HUMAN,
      ),
      "PRINT_DISCREPANCY_UNRESOLVED",
    );
    await expectRejected(
      kernel.orderShipments.markShipped(shipmentId, HUMAN),
      "SHIPMENT_DISCREPANCY_UNRESOLVED",
    );
  }, 30_000);

  it("验收 6：已作废箱扫错码 → WRONG_BOX，scan_events 与 audit_log 零新增", async (ctx) => {
    if (!available || !db) {
      requirePrintTestEnv(ctx, "缺少 order_boxes / scan_events / audit_log（PostgreSQL 未迁移）");
      return;
    }
    const kernel = kernelOf();
    const { shipmentId, foreignItemCode } = await seedShipment(kernel, "VERIFY-WRONG-VOID");
    await kernel.print.jobs.createBoxes({ shipmentId, count: 1, autoAssign: true }, HUMAN);
    const view = await kernel.print.views.getShipmentView(shipmentId);
    const box = view.boxes[0]!;
    await kernel.print.jobs.voidBox(box.id, "作废后扫错码", HUMAN);
    const beforeLedger = await ledgerRows(box.id);

    const scanned = await kernel.print.jobs.verifyScan(
      { shipmentId, boxQr: box.qr, itemCode: foreignItemCode, quantity: 1 },
      HUMAN,
    );
    expect(scanned.ok).toBe(false);
    expect(scanned.result).toBe("WRONG_BOX");
    expect(await ledgerRows(box.id)).toEqual(beforeLedger);
  }, 30_000);
});

describe("数量不一致的负向分支（包公 WAN-305 R1 遗留）", () => {
  it("验收 7：箱内数量与发货数量不符 → 打印闸 QUANTITY_MISMATCH 与发货闸同时拦住", async (ctx) => {
    if (!available || !db) {
      requirePrintTestEnv(ctx, "缺少 order_box_items / print_jobs（PostgreSQL 未迁移）");
      return;
    }
    const kernel = kernelOf();
    const { shipmentId } = await seedShipment(kernel, "QTY-MISMATCH");
    await kernel.print.jobs.createBoxes({ shipmentId, count: 1, autoAssign: true }, HUMAN);
    const view = await kernel.print.views.getShipmentView(shipmentId);
    const boxId = view.boxes[0]!.id;
    expect(view.printBlockedReason).toBeNull();

    // 箱里只装 8 米，发货单是 10 米。
    await database()
      .update(orderBoxItems)
      .set({ quantityMilli: 8_000 })
      .where(eq(orderBoxItems.boxId, boxId));

    const after = await kernel.print.views.getShipmentView(shipmentId);
    expect(after.boxQuantity).toBe(8);
    expect(after.totalQuantity).toBe(10);
    expect(after.printBlockedReason).toBe("QUANTITY_MISMATCH");

    await expectRejected(
      kernel.print.jobs.enqueue({ kind: "BOX_LABEL", shipmentId, boxId, copies: 1 }, HUMAN),
      "PRINT_QUANTITY_MISMATCH",
    );
    await expectRejected(
      kernel.print.jobs.enqueueBundle(
        { shipmentId, pickingListCopies: 1, deliveryNoteCopies: 1, boxLabelCopies: 1 },
        HUMAN,
      ),
      "PRINT_QUANTITY_MISMATCH",
    );
    await expectRejected(
      kernel.orderShipments.markShipped(shipmentId, HUMAN),
      "SHIPMENT_QUANTITY_MISMATCH",
    );
  }, 30_000);
});
