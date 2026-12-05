import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { Pool } from "pg";
import { eq } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  auditLog,
  createDb,
  customers,
  DEFAULT_TENANT_ID,
  openTenantSession,
  samples,
} from "@weave-order/db";
import type { Db, TenantSession } from "@weave-order/db";
import type { DatabaseProbe } from "@weave-order/test-support";
import { probeDatabase } from "@weave-order/test-support";
import { FOLLOWUP_AGENT_CONTEXT } from "../src/agent/context";
import { createKernel, isKernelError } from "../src/kernel";
import type { Kernel, KernelContext } from "../src/kernel";
import { LocalStubEmbeddingProvider } from "../src/platform/embedding";

/**
 * 能力闸第二批收编（WAN-358，WAN-348 后续）：两类写入方口径不能混。
 *
 * 1. **「人 + 能力」**（`requireHumanWithCapability`）——只用于不可逆或改变权限边界的
 *    人工动作：客户合并（`resource.merge`）、成员角色/数据范围/审批额度调整
 *    （`member.invite` / `member.owner.grant`）。带 role 的智能体也一律拒。
 * 2. **「Agent 可写 + 能力」**（`requireCapabilityOfActor`）——样品写（`sample.write`）
 *    是寄样跟进智能体的正式能力，缺 role 的 `AGENT` / `SYSTEM` 必须放行；
 *    但缺 role 的 `HUMAN` 是鉴权异常，必须拒。
 *
 * 这个文件同时守两件事，缺一件就会出生产事故：
 * - 把「只判 role」的旧形状收回来（带 OWNER role 的智能体不能合并客户/改成员）；
 * - 别把「Agent 可写」一起堵死（`FOLLOWUP_AGENT_CONTEXT` 仍然能写样品）。
 *
 * 两个维度各跑一份：owner 连接（逻辑正确性）与 `weave_app`（NOSUPERUSER /
 * NOBYPASSRLS，生产真实角色 + RLS）。后者才是「生产角色下也成立」的证据。
 */
const DATABASE_URL =
  process.env.DATABASE_URL ?? "postgres://weave:weave@localhost:5433/weave_order";
const APP_URL =
  process.env.APP_DATABASE_URL ?? "postgres://weave_app:weave_app@localhost:5433/weave_order";

const OWNER_HUMAN: KernelContext = {
  actor: { type: "HUMAN", id: "gate-owner", role: "OWNER" },
  dataScope: "ALL",
};
const MANAGER_HUMAN: KernelContext = {
  actor: { type: "HUMAN", id: "gate-manager", role: "MANAGER" },
  dataScope: "ALL",
};
const SAMPLE_ADMIN_HUMAN: KernelContext = {
  actor: { type: "HUMAN", id: "gate-sample-admin", role: "SAMPLE_ADMIN" },
  dataScope: "ALL",
};
const SALES_HUMAN: KernelContext = {
  actor: { type: "HUMAN", id: "gate-sales", role: "SALES" },
  dataScope: "ALL",
};
const VIEWER_HUMAN: KernelContext = {
  actor: { type: "HUMAN", id: "gate-viewer", role: "VIEWER" },
  dataScope: "ALL",
};
/** 缺 role 的人类：鉴权异常形状（没拿到 membership 就走到写路径），不能当放行。 */
const ROLELESS_HUMAN: KernelContext = { actor: { type: "HUMAN", id: "gate-roleless-human" } };
/**
 * 带最高角色的智能体：能力表上它满足 `resource.merge` / `member.invite` /
 * `sample.write`，但契约上「客户合并 / 成员调整」的写入方是人。
 */
const AGENT_WITH_OWNER_ROLE: KernelContext = {
  actor: { type: "AGENT", id: "gate-agent-owner", role: "OWNER" },
  dataScope: "ALL",
};
/** 带只读角色的智能体：有 role 就必须回到能力表，不能靠 type=AGENT 越权。 */
const AGENT_WITH_VIEWER_ROLE: KernelContext = {
  actor: { type: "AGENT", id: "gate-agent-viewer", role: "VIEWER" },
  dataScope: "ALL",
};
const SYSTEM_KERNEL: KernelContext = { actor: { type: "SYSTEM", id: "gate-bootstrap" } };

let databaseProbe!: DatabaseProbe;
let appDatabaseProbe!: DatabaseProbe;
let ownerDb: Db | null = null;
let ownerPool: Pool | null = null;
let appPool: Pool | null = null;
const createdTenants: string[] = [];

const suffix = () => `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`;

beforeAll(async () => {
  databaseProbe = await probeDatabase({
    envVar: "DATABASE_URL",
    label: "业务库 weave_order",
    url: DATABASE_URL,
    checkSql:
      "SELECT to_regclass('public.customers') IS NOT NULL AND to_regclass('public.memberships') IS NOT NULL AS exists",
    hint: "先 `docker compose up -d`，再跑 `pnpm db:migrate`",
    connectTimeoutMs: 5000,
  });
  // 受限角色维度：探到「当前用户确实没有 SUPERUSER / BYPASSRLS」才算证据成立。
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

  ownerDb = createDb(DATABASE_URL).db;
  ownerPool = new Pool({ connectionString: DATABASE_URL, max: 4 });
  if (appDatabaseProbe.available) {
    appPool = new Pool({ connectionString: APP_URL, max: 4 });
  }
});

afterAll(async () => {
  if (ownerPool && createdTenants.length > 0) {
    // audit_log 只追加（触发器禁止 DELETE），测试记录保留。
    await ownerPool.query("DELETE FROM sample_embeddings WHERE tenant_id = ANY($1::uuid[])", [
      createdTenants,
    ]);
    await ownerPool.query("DELETE FROM samples WHERE tenant_id = ANY($1::uuid[])", [
      createdTenants,
    ]);
    await ownerPool.query("DELETE FROM customer_contacts WHERE tenant_id = ANY($1::uuid[])", [
      createdTenants,
    ]);
    await ownerPool.query("DELETE FROM customer_contexts WHERE tenant_id = ANY($1::uuid[])", [
      createdTenants,
    ]);
    await ownerPool.query("DELETE FROM customers WHERE tenant_id = ANY($1::uuid[])", [
      createdTenants,
    ]);
    await ownerPool.query("DELETE FROM memberships WHERE tenant_id = ANY($1::uuid[])", [
      createdTenants,
    ]);
    await ownerPool.query("DELETE FROM tenants WHERE id = ANY($1::uuid[])", [createdTenants]);
  }
  await ownerPool?.end();
  await appPool?.end();
});

function requireOwnerDb(): Db {
  if (!ownerDb) throw new Error("数据库不可用");
  return ownerDb;
}

function ownerKernel(tenantId: string): Kernel {
  return createKernel(requireOwnerDb(), new LocalStubEmbeddingProvider(), { tenantId });
}

/** 独立租户：每个用例不共享任何一行，互不干扰（也避免撞唯一索引）。 */
async function isolatedTenant(label: string): Promise<string> {
  const pool = ownerPool;
  if (!pool) throw new Error("数据库不可用");
  const tenant = await ownerKernel(DEFAULT_TENANT_ID).tenancy.createTenant(
    { slug: `gate-${label}-${suffix()}`.slice(0, 64), name: `能力闸 ${label}` },
    SYSTEM_KERNEL,
  );
  createdTenants.push(tenant.id);
  return tenant.id;
}

/** 受限角色会话：独占一条 weave_app 连接并 `set_config('app.tenant_id')`。 */
async function appTenant(tenantId: string): Promise<{ session: TenantSession; kernel: Kernel }> {
  if (!appPool) throw new Error("应用连接池不可用（APP_DATABASE_URL 未配置或库不可用）");
  const session = await openTenantSession(appPool, tenantId);
  return {
    session,
    kernel: createKernel(session.db, new LocalStubEmbeddingProvider(), { tenantId }),
  };
}

async function expectDenied(promise: Promise<unknown>, code = "PERMISSION_DENIED"): Promise<void> {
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

async function seedCustomer(kernel: Kernel, code: string): Promise<string> {
  const customer = await kernel.customers.create({ code, name: `客户 ${code}` }, OWNER_HUMAN);
  return customer.id;
}

async function seedMembership(
  kernel: Kernel,
  tenantId: string,
  subject: string,
  role: "OWNER" | "MANAGER" | "SALES" | "SAMPLE_ADMIN",
  dataScope: "OWN" | "TEAM" | "ALL" = "OWN",
) {
  return kernel.tenancy.createMembership({ tenantId, subject, role, dataScope }, SYSTEM_KERNEL);
}

async function tenantAudits(tenantId: string) {
  return requireOwnerDb().select().from(auditLog).where(eq(auditLog.tenantId, tenantId));
}

async function customerRows(tenantId: string) {
  return requireOwnerDb().select().from(customers).where(eq(customers.tenantId, tenantId));
}

async function sampleRows(tenantId: string) {
  return requireOwnerDb().select().from(samples).where(eq(samples.tenantId, tenantId));
}

// ---------------------------------------------------------------------------
// owner 连接维度：内核逻辑正确性
// ---------------------------------------------------------------------------

describe("能力闸收编（owner 连接）", () => {
  it("带 OWNER role 的 AGENT 合并客户 → PERMISSION_DENIED，客户行与合并审计零写入", async (ctx) => {
    if (!databaseProbe.require(ctx)) return;
    const tenantId = await isolatedTenant("merge-owner");
    const kernel = ownerKernel(tenantId);
    const sourceId = await seedCustomer(kernel, `C-SRC-${suffix()}`);
    const targetId = await seedCustomer(kernel, `C-TGT-${suffix()}`);

    // 人类拿到的那张预览票据是合法的：拒绝必须来自「写入方不是人」，不是票据校验。
    const preview = await kernel.customers.previewMerge(sourceId, targetId, OWNER_HUMAN);
    expect(preview.previewToken.length).toBeGreaterThan(0);

    const auditBefore = await tenantAudits(tenantId);
    const customersBefore = await customerRows(tenantId);

    await expectDenied(kernel.customers.previewMerge(sourceId, targetId, AGENT_WITH_OWNER_ROLE));
    await expectDenied(
      kernel.customers.merge(
        sourceId,
        { targetCustomerId: targetId, previewToken: preview.previewToken },
        AGENT_WITH_OWNER_ROLE,
      ),
    );

    expect(await customerRows(tenantId)).toEqual(customersBefore);
    const mergeAudits = (await tenantAudits(tenantId)).filter((row) =>
      String(row.action).startsWith("CUSTOMER_MERGE"),
    );
    const mergeAuditsBefore = auditBefore.filter((row) =>
      String(row.action).startsWith("CUSTOMER_MERGE"),
    );
    expect(mergeAudits).toHaveLength(mergeAuditsBefore.length);
    expect(mergeAudits).toHaveLength(0);
    // 源客户仍可用、单据没被搬走：越权请求留下的是零副作用，而不只是零审计。
    expect((await customerRows(tenantId)).find((row) => row.id === sourceId)?.status).toBe(
      "AVAILABLE",
    );
  }, 60_000);

  it("带 OWNER role 的 AGENT 调整成员权限 → PERMISSION_DENIED，成员角色未变、审计不增", async (ctx) => {
    if (!databaseProbe.require(ctx)) return;
    const tenantId = await isolatedTenant("member-owner");
    const kernel = ownerKernel(tenantId);
    await seedMembership(kernel, tenantId, "gate-owner", "OWNER");
    const target = await seedMembership(kernel, tenantId, "gate-target", "SALES");

    const auditBefore = await tenantAudits(tenantId);

    await expectDenied(
      kernel.tenancy.updateMembership(
        { tenantId, membershipId: target.id, role: "MANAGER" },
        AGENT_WITH_OWNER_ROLE,
      ),
    );

    const after = await kernel.tenancy.findMembershipById(tenantId, target.id);
    expect(after?.role).toBe("SALES");
    expect(await tenantAudits(tenantId)).toHaveLength(auditBefore.length);
  }, 60_000);

  it("无 role 的 FOLLOWUP_AGENT_CONTEXT 写样品仍然成功（采样跟进流水线回归）", async (ctx) => {
    if (!databaseProbe.require(ctx)) return;
    const tenantId = await isolatedTenant("agent-sample");
    const kernel = ownerKernel(tenantId);

    // 这就是寄样跟进智能体的正式身份：FOLLOWUP_AGENT_CONTEXT 不带 role。
    const created = await kernel.samples.create(
      { code: `AG-S-${suffix()}`, name: "智能体建的样品", unit: "meter" },
      FOLLOWUP_AGENT_CONTEXT,
    );
    expect(created.id.length).toBeGreaterThan(0);
    expect(created.status).toBe("AVAILABLE");

    // 写路径不止 create：update 也在同一把闸后面，一起守着。
    const updated = await kernel.samples.update(
      created.id,
      { name: "智能体改的样品" },
      FOLLOWUP_AGENT_CONTEXT,
    );
    expect(updated.name).toBe("智能体改的样品");

    // 内核 SYSTEM 路径（导入/接单等后台任务）同样是「无 role 但合法」。
    const fromSystem = await kernel.samples.create(
      { code: `AG-SYS-${suffix()}`, name: "系统建的样品", unit: "meter" },
      SYSTEM_KERNEL,
    );
    expect(fromSystem.id.length).toBeGreaterThan(0);
  }, 60_000);

  it("无 role 的 HUMAN 写样品 → PERMISSION_DENIED，且不留样品行", async (ctx) => {
    if (!databaseProbe.require(ctx)) return;
    const tenantId = await isolatedTenant("roleless-human");
    const kernel = ownerKernel(tenantId);
    const code = `H-NONE-${suffix()}`;
    const before = await sampleRows(tenantId);

    await expectDenied(
      kernel.samples.create({ code, name: "没有角色的人", unit: "meter" }, ROLELESS_HUMAN),
    );

    expect(await sampleRows(tenantId)).toHaveLength(before.length);
    expect((await sampleRows(tenantId)).some((row) => row.code === code)).toBe(false);
  }, 60_000);

  it("有 role 一律走能力表：OWNER / MANAGER / SAMPLE_ADMIN 可写，SALES / VIEWER / 只读 AGENT 不可写", async (ctx) => {
    if (!databaseProbe.require(ctx)) return;
    const tenantId = await isolatedTenant("sample-caps");
    const kernel = ownerKernel(tenantId);

    for (const actor of [OWNER_HUMAN, MANAGER_HUMAN, SAMPLE_ADMIN_HUMAN]) {
      const created = await kernel.samples.create(
        { code: `CAP-${actor.actor.id}-${suffix()}`, name: "能力内的人", unit: "meter" },
        actor,
      );
      expect(created.id, `${actor.actor.role} 应当能写样品`).toBeTruthy();
    }

    // 能力表上 `sample.write` 只给 OWNER / MANAGER / SAMPLE_ADMIN：
    // 「缺 role 放行」的旧形状改成显式判定后，这条边界不能反向放宽。
    for (const actor of [SALES_HUMAN, VIEWER_HUMAN, AGENT_WITH_VIEWER_ROLE]) {
      await expectDenied(
        kernel.samples.create(
          { code: `NOCAP-${actor.actor.id}-${suffix()}`, name: "能力外", unit: "meter" },
          actor,
        ),
      );
    }
  }, 60_000);

  it("人类正向路径：OWNER 能合并客户、能调整成员；MANAGER 不能改 OWNER / 不能授予 OWNER", async (ctx) => {
    if (!databaseProbe.require(ctx)) return;
    const tenantId = await isolatedTenant("human-ok");
    const kernel = ownerKernel(tenantId);
    const sourceId = await seedCustomer(kernel, `C-OK-SRC-${suffix()}`);
    const targetId = await seedCustomer(kernel, `C-OK-TGT-${suffix()}`);

    const preview = await kernel.customers.previewMerge(sourceId, targetId, OWNER_HUMAN);
    const merged = await kernel.customers.merge(
      sourceId,
      { targetCustomerId: targetId, previewToken: preview.previewToken },
      OWNER_HUMAN,
    );
    expect(merged.customer.id).toBe(targetId);

    await seedMembership(kernel, tenantId, "gate-owner", "OWNER");
    const boss = await seedMembership(kernel, tenantId, "gate-boss-2", "OWNER");
    const staff = await seedMembership(kernel, tenantId, "gate-staff", "SALES");

    // OWNER 改普通成员：通过。
    const promoted = await kernel.tenancy.updateMembership(
      { tenantId, membershipId: staff.id, role: "MANAGER" },
      OWNER_HUMAN,
    );
    expect(promoted.role).toBe("MANAGER");
    // OWNER 改另一位 OWNER：通过（只有老板能改老板）。
    const bossUpdated = await kernel.tenancy.updateMembership(
      { tenantId, membershipId: boss.id, dataScope: "ALL" },
      OWNER_HUMAN,
    );
    expect(bossUpdated.dataScope).toBe("ALL");

    // MANAGER 有 member.invite，但没有 member.owner.grant：两个方向都拒。
    await expectDenied(
      kernel.tenancy.updateMembership(
        { tenantId, membershipId: boss.id, approvalLimitAmount: 100000 },
        MANAGER_HUMAN,
      ),
    );
    await expectDenied(
      kernel.tenancy.updateMembership(
        { tenantId, membershipId: staff.id, role: "OWNER" },
        MANAGER_HUMAN,
      ),
    );
    // MANAGER 改普通成员仍允许（没有连带收紧既有正向路径）。
    const managerChanged = await kernel.tenancy.updateMembership(
      { tenantId, membershipId: staff.id, dataScope: "TEAM" },
      MANAGER_HUMAN,
    );
    expect(managerChanged.dataScope).toBe("TEAM");
  }, 60_000);

  it("能力闸只有一处实现：本单收编的四个文件不再内联判定（验收 1）", () => {
    // 不靠人眼 grep：旧形状一旦被复制回来，这条用例直接转红。
    //
    // 历史「只判 role」的三种形状：
    //   1. `role && !hasCapability(...)`            —— 缺 role 直接放行（fail-open，最危险）
    //   2. `!ctx.actor.role || !hasCapability(...)` —— 缺 role 拒，但漏了 actor.type
    //   3. `!role || !hasCapability(...)`          —— 同上，短变量写法
    //
    // 本单只收编指向「不可逆 / 改变权限边界」与样品写的那几处（见 issue 范围）。
    // 形状 2 / 3 在 settings / pricing / quote.confirm 等其它入口仍然存在（fail-closed，
    // 只缺 actor.type 一层），不属本单范围——改动它们会超出验收边界，已在回帖里
    // 列为后续单的建议。
    const files: Array<{ name: string; source: string }> = [];
    const roots = [join(__dirname, "..", "src"), join(__dirname, "..", "..", "..", "packages")];
    const walk = (dir: string): void => {
      for (const entry of readdirSync(dir, { withFileTypes: true })) {
        if (entry.name === "node_modules" || entry.name === "dist") continue;
        const full = join(dir, entry.name);
        if (entry.isDirectory()) {
          walk(full);
          continue;
        }
        if (!entry.name.endsWith(".ts")) continue;
        files.push({ name: entry.name, source: readFileSync(full, "utf8") });
      }
    };
    for (const root of roots) walk(root);

    // 1) fail-open 形状全仓绝迹。
    const failOpen = files
      .filter((file) => /role && !hasCapability/.test(file.source))
      .map((file) => file.name);
    expect(failOpen).toEqual([]);

    // 2) 本单收编的四个文件不再自己调能力表：判定只走 helper。
    //    唯一例外是 customers 的 PII 读路径（`contact.pii.view` 掩码，另单处理）。
    for (const name of [
      "customers.service.ts",
      "tenancy.service.ts",
      "samples.service.ts",
      "media.service.ts",
    ]) {
      const file = files.find((entry) => entry.name === name);
      expect(file, `${name} 应当存在`).toBeTruthy();
      const directCalls = (file?.source.match(/[^\n]*hasCapability\([^\n]*/g) ?? []).filter(
        (line) => !line.includes("contact.pii.view"),
      );
      expect(directCalls, `${name} 仍在用内联 hasCapability 判定`).toEqual([]);
    }

    // 3) 两把闸都在唯一实现处，且差异（actor.type）写在那里而不是调用点。
    const gate = files.find((entry) => entry.name === "capability-gate.ts");
    expect(gate?.source).toContain("requireHumanWithCapability");
    expect(gate?.source).toContain("requireCapabilityOfActor");
  });
});

// ---------------------------------------------------------------------------
// weave_app 受限角色 + RLS 维度（WAN-323 口径）
// ---------------------------------------------------------------------------

describe("能力闸收编（weave_app 受限角色 + RLS）", () => {
  it("受限角色证据：current_user = weave_app 且 rolbypassrls = false", async (ctx) => {
    if (!appDatabaseProbe.require(ctx)) return;
    const pool = appPool;
    if (!pool) throw new Error("应用连接池未初始化");
    const rows = await pool.query<{ current_user: string; rolbypassrls: boolean }>(
      "SELECT current_user, (SELECT rolbypassrls FROM pg_roles WHERE rolname = current_user) AS rolbypassrls",
    );
    expect(rows.rows[0]).toEqual({ current_user: "weave_app", rolbypassrls: false });
  }, 60_000);

  it("带 OWNER role 的 AGENT 合并客户 → PERMISSION_DENIED，客户行与合并审计零写入（受限角色）", async (ctx) => {
    if (!databaseProbe.require(ctx)) return;
    if (!appDatabaseProbe.require(ctx)) return;
    const tenantId = await isolatedTenant("app-merge");
    const seed = ownerKernel(tenantId);
    const sourceId = await seedCustomer(seed, `C-A-SRC-${suffix()}`);
    const targetId = await seedCustomer(seed, `C-A-TGT-${suffix()}`);
    const preview = await seed.customers.previewMerge(sourceId, targetId, OWNER_HUMAN);

    const { session, kernel } = await appTenant(tenantId);
    try {
      const customersBefore = await customerRows(tenantId);
      const auditBefore = await tenantAudits(tenantId);

      await expectDenied(kernel.customers.previewMerge(sourceId, targetId, AGENT_WITH_OWNER_ROLE));
      await expectDenied(
        kernel.customers.merge(
          sourceId,
          { targetCustomerId: targetId, previewToken: preview.previewToken },
          AGENT_WITH_OWNER_ROLE,
        ),
      );

      expect(await customerRows(tenantId)).toEqual(customersBefore);
      expect(
        (await tenantAudits(tenantId)).filter((row) =>
          String(row.action).startsWith("CUSTOMER_MERGE"),
        ),
      ).toHaveLength(0);
      expect(
        auditBefore.filter((row) => String(row.action).startsWith("CUSTOMER_MERGE")),
      ).toHaveLength(0);
    } finally {
      await session.release();
    }
  }, 60_000);

  it("带 OWNER role 的 AGENT 调整成员权限 → PERMISSION_DENIED，角色未变、审计不增（受限角色）", async (ctx) => {
    if (!databaseProbe.require(ctx)) return;
    if (!appDatabaseProbe.require(ctx)) return;
    const tenantId = await isolatedTenant("app-member");
    const seed = ownerKernel(tenantId);
    await seedMembership(seed, tenantId, "gate-owner", "OWNER");
    const target = await seedMembership(seed, tenantId, "gate-target", "SALES");

    const { session, kernel } = await appTenant(tenantId);
    try {
      const auditBefore = await tenantAudits(tenantId);
      await expectDenied(
        kernel.tenancy.updateMembership(
          { tenantId, membershipId: target.id, role: "OWNER" },
          AGENT_WITH_OWNER_ROLE,
        ),
      );
      expect((await kernel.tenancy.findMembershipById(tenantId, target.id))?.role).toBe("SALES");
      expect(await tenantAudits(tenantId)).toHaveLength(auditBefore.length);
    } finally {
      await session.release();
    }
  }, 60_000);

  it("无 role 的 FOLLOWUP_AGENT_CONTEXT 在受限角色下写样品仍然成功（核心回归）", async (ctx) => {
    if (!databaseProbe.require(ctx)) return;
    if (!appDatabaseProbe.require(ctx)) return;
    const tenantId = await isolatedTenant("app-agent-sample");
    const { session, kernel } = await appTenant(tenantId);
    try {
      const created = await kernel.samples.create(
        { code: `APP-AG-${suffix()}`, name: "智能体样品", unit: "meter" },
        FOLLOWUP_AGENT_CONTEXT,
      );
      expect(created.id.length).toBeGreaterThan(0);
      // 事实真的落库了（RLS 允许本租户写入），不是被包装成「成功」的空操作。
      expect((await sampleRows(tenantId)).some((row) => row.id === created.id)).toBe(true);

      const updated = await kernel.samples.update(
        created.id,
        { name: "智能体在受限角色下改的样品" },
        FOLLOWUP_AGENT_CONTEXT,
      );
      expect(updated.name).toBe("智能体在受限角色下改的样品");
    } finally {
      await session.release();
    }
  }, 60_000);

  it("无 role 的 HUMAN 在受限角色下写样品 → PERMISSION_DENIED，且不留样品行", async (ctx) => {
    if (!databaseProbe.require(ctx)) return;
    if (!appDatabaseProbe.require(ctx)) return;
    const tenantId = await isolatedTenant("app-roleless");
    const { session, kernel } = await appTenant(tenantId);
    try {
      const code = `APP-NONE-${suffix()}`;
      await expectDenied(
        kernel.samples.create({ code, name: "没有角色的人", unit: "meter" }, ROLELESS_HUMAN),
      );
      expect((await sampleRows(tenantId)).some((row) => row.code === code)).toBe(false);
    } finally {
      await session.release();
    }
  }, 60_000);

  it("人类正向路径在受限角色下照常：OWNER 写样品、改成员、预览合并", async (ctx) => {
    if (!databaseProbe.require(ctx)) return;
    if (!appDatabaseProbe.require(ctx)) return;
    const tenantId = await isolatedTenant("app-human-ok");
    const seed = ownerKernel(tenantId);
    const mineId = await seedCustomer(seed, `C-A-OK-${suffix()}`);
    const otherId = await seedCustomer(seed, `C-A-OK-OTHER-${suffix()}`);
    await seedMembership(seed, tenantId, "gate-owner", "OWNER");
    const staff = await seedMembership(seed, tenantId, "gate-staff", "SALES");

    const { session, kernel } = await appTenant(tenantId);
    try {
      const sample = await kernel.samples.create(
        { code: `APP-OWNER-${suffix()}`, name: "老板建的样品", unit: "meter" },
        OWNER_HUMAN,
      );
      expect(sample.id.length).toBeGreaterThan(0);

      const promoted = await kernel.tenancy.updateMembership(
        { tenantId, membershipId: staff.id, role: "MANAGER" },
        OWNER_HUMAN,
      );
      expect(promoted.role).toBe("MANAGER");

      const preview = await kernel.customers.previewMerge(mineId, otherId, OWNER_HUMAN);
      expect(preview.counts.quotes).toBe(0);
    } finally {
      await session.release();
    }
  }, 60_000);
});
