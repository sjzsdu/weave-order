import { Pool } from "pg";
import { inArray } from "drizzle-orm";
import { parse } from "csv-parse/sync";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  createDb,
  customerContacts,
  customerContexts,
  customers,
  fieldOptions,
  memberships,
  orders,
  receivables,
  tenants,
} from "@weave-order/db";
import type { Db } from "@weave-order/db";
import type { CustomerFilter, DataScope, MemberRole } from "@weave-order/schema";
import { createKernel } from "../src/kernel";
import type { Kernel, KernelContext } from "../src/kernel";

/**
 * 联系人导出按当前筛选范围（WAN-285）。
 *
 * 产品要求「导出联系人：CSV，按当前筛选范围导出」——导出范围必须等于用户
 * 当前在列表里看到的范围。改前导出只按数据范围过滤，页面上的负责人 / 等级 /
 * 仅看逾期 / 搜索全部失效，导出带出用户根本没在看的客户联系方式。
 *
 * 需要本地 PostgreSQL（docker compose up -d && pnpm db:migrate）。
 * 没有数据库时整组跳过，纯离线环境仍全绿。
 */
const DATABASE_URL =
  process.env.DATABASE_URL ?? "postgres://weave:weave@localhost:5433/weave_order";

const SYSTEM: KernelContext = { actor: { type: "SYSTEM", id: "export-it-bootstrap" } };

let probe: Pool | null = null;
let available = false;
let db: Db | null = null;
const createdTenantIds: string[] = [];

beforeAll(async () => {
  probe = new Pool({ connectionString: DATABASE_URL, connectionTimeoutMillis: 1500, max: 2 });
  try {
    const table = await probe.query<{ exists: boolean }>(
      "SELECT to_regclass('public.customer_contacts') IS NOT NULL AS exists",
    );
    available = table.rows[0]?.exists === true;
    if (available) db = createDb(DATABASE_URL).db;
  } catch {
    available = false;
  } finally {
    await probe.end();
    probe = null;
  }
});

afterAll(async () => {
  if (db && createdTenantIds.length > 0) {
    const ids = [...createdTenantIds];
    // 按外键顺序清理；audit_log 只追加，不清理（与其它集成测试一致）。
    await db.delete(receivables).where(inArray(receivables.tenantId, ids));
    await db.delete(orders).where(inArray(orders.tenantId, ids));
    await db.delete(customerContacts).where(inArray(customerContacts.tenantId, ids));
    await db.delete(customerContexts).where(inArray(customerContexts.tenantId, ids));
    await db.delete(customers).where(inArray(customers.tenantId, ids));
    await db.delete(fieldOptions).where(inArray(fieldOptions.tenantId, ids));
    await db.delete(memberships).where(inArray(memberships.tenantId, ids));
    await db.delete(tenants).where(inArray(tenants.id, ids));
  }
});

const suffix = () => `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`;

function humanCtx(role: MemberRole, membershipId: string, dataScope: DataScope): KernelContext {
  return {
    actor: { type: "HUMAN", id: `subject-${membershipId}`, role },
    dataScope,
    ownerId: membershipId,
    teamId: null,
  };
}

/** CSV → 行数组（表头用中文列名，导出契约的列序固定）。 */
function csvRows(csv: string): Array<Record<string, string>> {
  return parse<Record<string, string>>(csv, {
    columns: true,
    bom: true,
    skip_empty_lines: true,
  });
}

/** 导出里的客户编号集合（去重）：导出是联系人粒度，列表是客户粒度。 */
function csvCustomerCodes(csv: string): string[] {
  return [...new Set(csvRows(csv).map((row) => row["客户编号"] ?? ""))].sort();
}

/**
 * 固定数据集：
 * - C-VIP-A   负责人 salesA / VIP / 无逾期
 * - C-VIP-B   负责人 salesA / VIP / 有逾期应收
 * - C-REG-C   负责人 salesB / REGULAR / 无逾期
 * - C-NEW-D   负责人 manager / NEW / 无逾期
 */
interface Fixture {
  kernel: Kernel;
  tenantId: string;
  asSalesA: KernelContext;
  asSalesB: KernelContext;
  asManager: KernelContext;
  codes: { vipA: string; vipB: string; regC: string; newD: string };
}

async function buildFixture(): Promise<Fixture> {
  const database = db;
  if (!database) throw new Error("数据库不可用");
  const id = suffix();
  const bootstrap = createKernel(database);
  const tenant = await bootstrap.tenancy.createTenant(
    { slug: `it-export-${id}`, name: `Contacts Export IT ${id}`, casdoorOrg: `it-export-${id}` },
    SYSTEM,
  );
  createdTenantIds.push(tenant.id);
  const kernel = createKernel(database, undefined, { tenantId: tenant.id });

  const salesA = await kernel.tenancy.createMembership(
    {
      tenantId: tenant.id,
      subject: `export-sales-a-${id}`,
      casdoorOrg: `it-export-${id}`,
      role: "SALES",
      dataScope: "OWN",
    },
    SYSTEM,
  );
  const salesB = await kernel.tenancy.createMembership(
    {
      tenantId: tenant.id,
      subject: `export-sales-b-${id}`,
      casdoorOrg: `it-export-${id}`,
      role: "SALES",
      dataScope: "OWN",
    },
    SYSTEM,
  );
  const manager = await kernel.tenancy.createMembership(
    {
      tenantId: tenant.id,
      subject: `export-manager-${id}`,
      casdoorOrg: `it-export-${id}`,
      role: "MANAGER",
      dataScope: "ALL",
    },
    SYSTEM,
  );

  const asSalesA = humanCtx("SALES", salesA.id, "OWN");
  const asSalesB = humanCtx("SALES", salesB.id, "OWN");
  const asManager = humanCtx("MANAGER", manager.id, "ALL");

  const vipA = await kernel.customers.create(
    {
      code: `CT-VIP-A-${id}`,
      name: "杭州青禾",
      tier: "VIP",
      contactName: "周敏",
      contactPhone: "13800138001",
      contactEmail: "zhou@qinghe.com",
    },
    asSalesA,
  );
  const vipB = await kernel.customers.create(
    {
      code: `CT-VIP-B-${id}`,
      name: "绍兴云锦",
      tier: "VIP",
      contactName: "林工",
      contactPhone: "13800138002",
      contactEmail: "lin@yunjin.com",
    },
    asSalesA,
  );
  const regC = await kernel.customers.create(
    {
      code: `CT-REG-C-${id}`,
      name: "宁波华纺",
      tier: "REGULAR",
      contactName: "陈采购",
      contactPhone: "13800138003",
    },
    asSalesB,
  );
  const newD = await kernel.customers.create(
    {
      code: `CT-NEW-D-${id}`,
      name: "温州轻纺",
      tier: "NEW",
      contactName: "吴小总",
      contactPhone: "13800138004",
    },
    asManager,
  );

  // 给 VIP-B 挂一笔已过到期日的未结清应收 → 「只看有逾期」只应命中它。
  const now = new Date();
  const orderRows = await database
    .insert(orders)
    .values({
      tenantId: tenant.id,
      customerId: vipB.id,
      code: `SO-EXPORT-${id}`,
      status: "CONFIRMED",
      currency: "CNY",
      totalAmount: 500_000,
      confirmedAt: new Date(now.getTime() - 10 * 86400_000),
      createdAt: new Date(now.getTime() - 10 * 86400_000),
      updatedAt: new Date(now.getTime() - 10 * 86400_000),
    })
    .returning({ id: orders.id });
  await database.insert(receivables).values({
    tenantId: tenant.id,
    orderId: orderRows[0]!.id,
    customerId: vipB.id,
    amount: 500_000,
    paidAmount: 0,
    currency: "CNY",
    dueDate: new Date(now.getTime() - 3 * 86400_000),
    status: "PENDING",
    createdAt: now,
    updatedAt: now,
  });

  return {
    kernel,
    tenantId: tenant.id,
    asSalesA,
    asSalesB,
    asManager,
    codes: { vipA: vipA.code, vipB: vipB.code, regC: regC.code, newD: newD.code },
  };
}

describe("联系人导出按当前筛选范围（集成）", () => {
  it("不传参数：导出范围与改前一致（数据范围内全部联系人，不做筛选收窄）", async (ctx) => {
    if (!available) ctx.skip();
    const { kernel, asManager, codes } = await buildFixture();
    const all = [codes.vipA, codes.vipB, codes.regC, codes.newD].sort();

    // 不传 filter 与传空 filter 必须等价。
    const withoutFilter = await kernel.contacts.exportCsv(asManager);
    const withEmptyFilter = await kernel.contacts.exportCsv(asManager, {});
    expect(csvCustomerCodes(withEmptyFilter.csv)).toEqual(all);
    expect(csvCustomerCodes(withoutFilter.csv)).toEqual(all);
    expect(withoutFilter.rowCount).toBe(withEmptyFilter.rowCount);
  });

  it("owner=mine 只含本人负责的客户；owner=all 含数据范围内全部", async (ctx) => {
    if (!available) ctx.skip();
    const { kernel, asManager, asSalesA, codes } = await buildFixture();

    const mine = await kernel.contacts.exportCsv(asManager, { owner: "mine" });
    expect(csvCustomerCodes(mine.csv)).toEqual([codes.newD]);

    const all = await kernel.contacts.exportCsv(asManager, { owner: "all" });
    expect(csvCustomerCodes(all.csv)).toEqual(
      [codes.vipA, codes.vipB, codes.regC, codes.newD].sort(),
    );

    // OWN 范围下 owner=all 也不能越过数据范围：仍只看得到自己的客户。
    const ownScope = await kernel.contacts.exportCsv(asSalesA, { owner: "all" });
    expect(csvCustomerCodes(ownScope.csv)).toEqual([codes.vipA, codes.vipB].sort());
  });

  it("tier 按客户等级精确过滤", async (ctx) => {
    if (!available) ctx.skip();
    const { kernel, asManager, codes } = await buildFixture();

    const vip = await kernel.contacts.exportCsv(asManager, { tier: "VIP" });
    expect(csvCustomerCodes(vip.csv)).toEqual([codes.vipA, codes.vipB].sort());

    const regular = await kernel.contacts.exportCsv(asManager, { tier: "REGULAR" });
    expect(csvCustomerCodes(regular.csv)).toEqual([codes.regC]);
  });

  it("overdueOnly 只导出存在逾期应收的客户", async (ctx) => {
    if (!available) ctx.skip();
    const { kernel, asManager, codes } = await buildFixture();

    const overdue = await kernel.contacts.exportCsv(asManager, { overdueOnly: true });
    expect(csvCustomerCodes(overdue.csv)).toEqual([codes.vipB]);
  });

  it("query 与列表同口径：命中客户名 / 编号 / 联系人姓名", async (ctx) => {
    if (!available) ctx.skip();
    const { kernel, asManager, codes } = await buildFixture();

    const byCustomerName = await kernel.contacts.exportCsv(asManager, { query: "青禾" });
    expect(csvCustomerCodes(byCustomerName.csv)).toEqual([codes.vipA]);

    const byContactName = await kernel.contacts.exportCsv(asManager, { query: "陈采购" });
    expect(csvCustomerCodes(byContactName.csv)).toEqual([codes.regC]);

    const byPhone = await kernel.contacts.exportCsv(asManager, { query: "13800138004" });
    expect(csvCustomerCodes(byPhone.csv)).toEqual([codes.newD]);

    const byCode = await kernel.contacts.exportCsv(asManager, { query: codes.regC });
    expect(csvCustomerCodes(byCode.csv)).toEqual([codes.regC]);
  });

  it("四个参数可组合：组合后的集合与列表页同筛选条件一致", async (ctx) => {
    if (!available) ctx.skip();
    const { kernel, asManager, asSalesA, codes } = await buildFixture();

    const combined: CustomerFilter = {
      owner: "all",
      tier: "VIP",
      overdueOnly: true,
      query: "云锦",
    };
    const exported = await kernel.contacts.exportCsv(asManager, combined);
    expect(csvCustomerCodes(exported.csv)).toEqual([codes.vipB]);

    // 对照断言：同一租户先调列表拿筛选结果，再调导出，比客户编号集合。
    const listed = await kernel.customers.list(combined, asManager);
    expect(csvCustomerCodes(exported.csv)).toEqual(listed.map((row) => row.code).sort());

    // 组合出空集：CSV 只剩表头。
    const empty = await kernel.contacts.exportCsv(asManager, {
      ...combined,
      tier: "REGULAR",
    });
    expect(empty.rowCount).toBe(0);
    expect(empty.csv.trim()).toBe("客户编号,客户名称,姓名,角色,手机,邮箱,微信,主要,备注");

    // OWN 范围 + owner=mine：只剩本人负责且匹配其余条件的客户。
    const own = await kernel.contacts.exportCsv(asSalesA, {
      owner: "mine",
      tier: "VIP",
    });
    expect(csvCustomerCodes(own.csv)).toEqual([codes.vipA, codes.vipB].sort());
  });

  it("筛选后无结果：导出空 CSV（只有表头）", async (ctx) => {
    if (!available) ctx.skip();
    const { kernel, asManager } = await buildFixture();

    const empty = await kernel.contacts.exportCsv(asManager, { query: "不存在的客户" });
    expect(empty.rowCount).toBe(0);
    expect(empty.csv).toBe("客户编号,客户名称,姓名,角色,手机,邮箱,微信,主要,备注");
  });

  it("筛选不改变 PII 掩码与审计行为（VIEWER 仍掩码，且写一条 AUDIT_EXPORTED）", async (ctx) => {
    if (!available) ctx.skip();
    const { kernel, asManager, codes } = await buildFixture();

    const ownerExport = await kernel.contacts.exportCsv(asManager, { tier: "VIP" });
    expect(ownerExport.masked).toBe(false);
    expect(ownerExport.csv).toContain("13800138001");

    const viewerCtx: KernelContext = {
      actor: { type: "HUMAN", id: "export-it-viewer", role: "VIEWER" },
      dataScope: "ALL",
      ownerId: null,
      teamId: null,
    };
    const viewerExport = await kernel.contacts.exportCsv(viewerCtx, { tier: "VIP" });
    expect(viewerExport.masked).toBe(true);
    expect(viewerExport.csv).toContain("138****8001");
    expect(viewerExport.csv).not.toContain("13800138001");
    expect(csvCustomerCodes(viewerExport.csv)).toEqual([codes.vipA, codes.vipB].sort());

    const audit = await kernel.audit.list(5);
    expect(audit.some((entry) => entry.action === "AUDIT_EXPORTED")).toBe(true);
  });
});
