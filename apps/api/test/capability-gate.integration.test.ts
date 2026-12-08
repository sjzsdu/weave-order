import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { Pool } from "pg";
import * as ts from "typescript";
import { and, eq } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  auditLog,
  createDb,
  customers,
  DEFAULT_TENANT_ID,
  openTenantSession,
  quotes,
  receivablePayments,
  receivables,
  sampleShipments,
  samples,
} from "@weave-order/db";
import type { Db, TenantSession } from "@weave-order/db";
import { isProductionLike } from "@weave-order/schema";
import type { ImportBatchResult } from "@weave-order/schema";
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
 *
 * WAN-355 把剩下的 7 处「只判 role」写闸与 print-templates 的第三种写法（正向
 * `type === "HUMAN" && role && hasCapability` 才放行）一并收编进来。这些入口当下只挂在
 * HTTP 面（actor 恒为 HUMAN），但每多一处内联，`capability-gate.ts` 就不再是唯一实现处：
 * 任何一次 helper 语义调整都会在那里悄悄分叉。本文件用 `WAN355_PROBES` 一张表把它们
 * 逐条钉住：带 role 的 AGENT 必须被拒（文案逐字一致），人类正向路径必须照常通过。
 */
const DATABASE_URL =
  process.env.DATABASE_URL ?? "postgres://weave:weave@localhost:5433/weave_order";
const APP_URL =
  process.env.APP_DATABASE_URL ?? "postgres://weave_app:weave_app@localhost:5433/weave_order";

/**
 * 对外契约文案（WAN-355 验收 4）。
 *
 * WAN-360 复核确认：这几条文案全仓只在实现处出现，没有一条测试断言过它们——改一个字
 * 不会有任何用例转红。句子里带着「需要什么权限」，是使用者判断「该找谁开权限」的唯一
 * 线索，所以这里逐字钉住：改文案必须同时改断言，不能当作无关紧要的措辞漂移。
 */
const MERGE_NOT_HUMAN = "当前角色不能合并客户（需要老板权限）";
const MEMBER_NOT_HUMAN = "只有老板或主管可以调整成员权限";
const MEMBER_OWNER_TARGET = "只有老板可以调整老板的权限";
const MEMBER_OWNER_GRANT = "只有老板可以授予老板角色";
const SAMPLE_WRITE_DENIED = "当前角色没有样品写权限（需要样品管理员 / 经理 / 老板）";
/**
 * WAN-361：导入入口的样品写闸文案。
 *
 * 不复用 `SAMPLE_WRITE_DENIED`：动作是「导入」而不是「新建样品」，
 * 使用者要能从文案分辨是哪条入口拒的（同义不同入口的文案一律各自一条）。
 */
const SAMPLE_IMPORT_DENIED = "当前角色没有导入样品的权限（需要样品管理员 / 经理 / 老板）";
const SAMPLE_IMPORT_RESET_DENIED = "重置导入会删除库中同 code 的旧行，必须由具备样品写权限的人发起";
/** 既有的入口闸（非 HUMAN 一律拒）：WAN-361 不动它，这里逐字钉住防止被顺手放宽。 */
const IMPORT_NOT_HUMAN = "数据导入必须由人类发起（HUMAN 上下文）";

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
/** 财务席位：能看成本底线（`sample.cost.view`），但没有样品写权限。 */
const FINANCE_HUMAN: KernelContext = {
  actor: { type: "HUMAN", id: "gate-finance", role: "FINANCE" },
  dataScope: "ALL",
};
/** 跟单席位：有订单漏斗读权限，但没有报价工作台（`quote.workbench.view`）。 */
const MERCHANDISER_HUMAN: KernelContext = {
  actor: { type: "HUMAN", id: "gate-merchandiser", role: "MERCHANDISER" },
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
    // WAN-355 起本文件会生成报价草稿（确认报价的正向用例）：quote_items 对 samples /
    // customers 都是 RESTRICT，必须先按明细 → 报价 → 样品/客户 的顺序清。
    await ownerPool.query("DELETE FROM quote_items WHERE tenant_id = ANY($1::uuid[])", [
      createdTenants,
    ]);
    await ownerPool.query("DELETE FROM quotes WHERE tenant_id = ANY($1::uuid[])", [createdTenants]);
    // WAN-368 起本文件会造应收与回款：流水与幂等键先删，receivable_events 只追加
    // （触发器拒绝 DELETE），测试库临时关触发器清自建数据；线上不会执行这段代码。
    await ownerPool.query("DELETE FROM receivable_payments WHERE tenant_id = ANY($1::uuid[])", [
      createdTenants,
    ]);
    await ownerPool.query("DELETE FROM receivable_event_keys WHERE tenant_id = ANY($1::uuid[])", [
      createdTenants,
    ]);
    await ownerPool.query(
      "ALTER TABLE receivable_events DISABLE TRIGGER weave_receivable_events_no_delete",
    );
    await ownerPool.query("DELETE FROM receivable_events WHERE tenant_id = ANY($1::uuid[])", [
      createdTenants,
    ]);
    await ownerPool.query(
      "ALTER TABLE receivable_events ENABLE TRIGGER weave_receivable_events_no_delete",
    );
    await ownerPool.query("DELETE FROM receivables WHERE tenant_id = ANY($1::uuid[])", [
      createdTenants,
    ]);
    // 订单明细随主单 CASCADE，但主单对 samples / customers 是 RESTRICT。
    await ownerPool.query("DELETE FROM orders WHERE tenant_id = ANY($1::uuid[])", [createdTenants]);
    // WAN-366 起本文件会造寄样单（客户删重导的夹具）：`sample_shipment_items.sample_id`
    // 对 samples 是 RESTRICT，只能先按主单删（明细随主单 CASCADE）。
    await ownerPool.query("DELETE FROM sample_shipments WHERE tenant_id = ANY($1::uuid[])", [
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

async function expectDenied(
  promise: Promise<unknown>,
  code = "PERMISSION_DENIED",
  message?: string,
): Promise<void> {
  try {
    await promise;
  } catch (error) {
    expect(isKernelError(error)).toBe(true);
    if (!isKernelError(error)) throw error;
    expect(error.code).toBe(code);
    // 文案是调用方契约的一部分（WAN-355）：逐字断言，改一个字符就该转红。
    if (message !== undefined) expect(error.message).toBe(message);
    return;
  }
  throw new Error(
    `期望内核拒绝 ${code}${message === undefined ? "" : `（${message}）`}，但调用成功了`,
  );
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
// WAN-355：其余 8 处写闸的收编点（两种维度共用同一张表）
// ---------------------------------------------------------------------------

interface GateFixtures {
  quoteId?: string;
}

interface GateProbe {
  /** 收编点定位：文件 + 入口。失败信息里直接可读，不用回头翻 issue。 */
  where: string;
  /** 触发的业务动作（人话）。 */
  action: string;
  /** 对外文案：逐字断言，改一个字符就该转红。 */
  message: string;
  invoke: (kernel: Kernel, ctx: KernelContext, fixtures: GateFixtures) => Promise<unknown>;
  /** 拒绝前必须先有业务数据的入口（确认报价要有一份草稿）。 */
  seed?: (kernel: Kernel) => Promise<GateFixtures>;
}

/** 一份 DRAFT 报价：报价草稿本来就是智能体产出的，所以用 AGENT 上下文生成。 */
async function seedDraftQuote(kernel: Kernel): Promise<string> {
  const tag = suffix();
  const customer = await kernel.customers.create(
    { code: `Q-C-${tag}`, name: `确认客户 ${tag}` },
    OWNER_HUMAN,
  );
  const sample = await kernel.samples.create(
    {
      code: `Q-S-${tag}`,
      name: "40S 精梳棉",
      unit: "meter",
      costFloor: { amount: 100, currency: "CNY" },
    },
    OWNER_HUMAN,
  );
  const draft = await kernel.quotes.generateDraft(
    {
      customerId: customer.id,
      currency: "CNY",
      items: [
        {
          fabricSampleId: sample.id,
          quantity: { value: 10, unit: "meter" },
          unitPrice: { amount: 1_000, currency: "CNY" },
        },
      ],
    },
    { actor: { type: "AGENT", id: "gate-quote-drafter" } },
  );
  return draft.id;
}

/**
 * 本单收编的 8 个入口。
 *
 * 期望文案全部来自实现处的字面量：收编只换判定的写法，不给对外契约换词。
 * #7（`confirmDraft`）的两段式保留——智能体的文案与「角色不够」的文案不同，
 * 合并成一句会改变对外行为，所以只有第二段进了 helper。
 */
const WAN355_PROBES: GateProbe[] = [
  {
    where: "pricing.service.ts assertCanManage",
    action: "维护公司层定价策略",
    message: "只有 OWNER / MANAGER 可以维护定价策略",
    invoke: (kernel, ctx) =>
      kernel.pricing.create(
        {
          scopeType: "COMPANY",
          key: "approval.sales.limit",
          value: 1_000_000,
          locked: false,
        },
        ctx,
      ),
  },
  {
    where: "shares.service.ts requireSettingsEdit",
    action: "改公司设置（客户报价分享开关）",
    message: "当前角色不能修改公司设置",
    invoke: (kernel, ctx) => kernel.shares.updateSharingSettings({ enabled: false }, ctx),
  },
  {
    where: "measure-units.service.ts requireSettingsEdit",
    action: "改默认度量单位",
    message: "当前角色不能修改公司设置",
    invoke: (kernel, ctx) => kernel.measureUnits.update({ weight: "oz" }, ctx),
  },
  {
    where: "code-number.service.ts save",
    action: "改编号规则",
    message: "当前角色没有修改编号规则的权限（需要经理 / 老板）",
    invoke: (kernel, ctx) =>
      kernel.codeNumber.save(
        { entityType: "customer", template: "KH-{YYYYMM}-{SEQ:4}", presetKey: null },
        ctx,
      ),
  },
  {
    where: "field-options.service.ts ensureManage",
    action: "管理字段选项",
    message: "当前角色不能管理字段选项",
    invoke: (kernel, ctx) =>
      kernel.fieldOptions.create({ fieldKey: "sample.category", label: `针织-${suffix()}` }, ctx),
  },
  {
    where: "quotes.service.ts listWorkbench",
    action: "读报价工作台",
    message: "当前角色没有报价工作台权限",
    invoke: (kernel, ctx) => kernel.quotes.listWorkbench({ limit: 10 }, ctx),
  },
  {
    where: "quotes.service.ts confirmDraft",
    action: "确认报价",
    message: "报价确认必须由人类执行，智能体无权确认",
    invoke: (kernel, ctx, fixtures) => kernel.quotes.confirmDraft(fixtures.quoteId ?? "", ctx),
    seed: async (kernel) => ({ quoteId: await seedDraftQuote(kernel) }),
  },
  {
    where: "print/print-templates.service.ts assertTemplatePublishAllowed",
    action: "发布 HTML 打印模板",
    message: "HTML 打印模板只能由 OWNER 发布",
    invoke: (kernel, ctx) =>
      kernel.print.templates.publish(
        {
          kind: "SAMPLE_LABEL",
          scope: "COMPANY",
          name: `HTML 模板-${suffix()}`,
          format: "HTML",
          body: "<div>{{sample.code}}</div>",
        },
        ctx,
      ),
  },
];

interface KernelHandle {
  kernel: Kernel;
  release: () => Promise<void>;
}

type KernelFactory = (tenantId: string) => Promise<KernelHandle>;

/** owner 连接：逻辑正确性（不经过 RLS）。 */
const ownerHandle: KernelFactory = (tenantId) =>
  Promise.resolve({ kernel: ownerKernel(tenantId), release: () => Promise.resolve() });

/** `weave_app` 受限角色：生产真实角色 + RLS。 */
const appHandle: KernelFactory = async (tenantId) => {
  const { session, kernel } = await appTenant(tenantId);
  return { kernel, release: () => session.release() };
};

/**
 * 一个收编点 × 一个维度：带最高角色的智能体必须被拒，且拒绝后零副作用。
 *
 * 用 `AGENT_WITH_OWNER_ROLE`（能力表上它满足全部 8 个能力）而不是 VIEWER：
 * 这样才能证明拒绝来自「写入方不是人」，而不是碰巧角色不够。
 */
async function assertAgentDenied(make: KernelFactory, probe: GateProbe): Promise<void> {
  const tenantId = await isolatedTenant("wan355");
  const seedKernel = ownerKernel(tenantId);
  const fixtures = (await probe.seed?.(seedKernel)) ?? {};
  const { kernel, release } = await make(tenantId);
  try {
    const auditsBefore = (await tenantAudits(tenantId)).length;
    await expectDenied(
      probe.invoke(kernel, AGENT_WITH_OWNER_ROLE, fixtures),
      "PERMISSION_DENIED",
      probe.message,
    );
    // 判定必须先于写入：越权请求留下的必须是零副作用，而不只是零审计。
    expect((await tenantAudits(tenantId)).length, `${probe.where} 拒绝后不得留下审计`).toBe(
      auditsBefore,
    );
  } finally {
    await release();
  }
}

function agentDenialSuite(dimension: string, make: KernelFactory, needsAppRole: boolean): void {
  describe(`WAN-355 收编点：带 role 的 AGENT 一律被拒（${dimension}）`, () => {
    for (const probe of WAN355_PROBES) {
      it(`${probe.action} → PERMISSION_DENIED（${probe.where}）`, async (ctx) => {
        if (!databaseProbe.require(ctx)) return;
        if (needsAppRole && !appDatabaseProbe.require(ctx)) return;
        await assertAgentDenied(make, probe);
      }, 60_000);
    }
  });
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

    await expectDenied(
      kernel.customers.previewMerge(sourceId, targetId, AGENT_WITH_OWNER_ROLE),
      "PERMISSION_DENIED",
      MERGE_NOT_HUMAN,
    );
    await expectDenied(
      kernel.customers.merge(
        sourceId,
        { targetCustomerId: targetId, previewToken: preview.previewToken },
        AGENT_WITH_OWNER_ROLE,
      ),
      "PERMISSION_DENIED",
      MERGE_NOT_HUMAN,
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
      "PERMISSION_DENIED",
      MEMBER_NOT_HUMAN,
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
      "PERMISSION_DENIED",
      SAMPLE_WRITE_DENIED,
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
        {
          code: `CAP-${(actor.actor.role ?? "UNKNOWN").slice(0, 4)}-${suffix()}`,
          name: "能力内的人",
          unit: "meter",
        },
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
        "PERMISSION_DENIED",
        SAMPLE_WRITE_DENIED,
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
      "PERMISSION_DENIED",
      MEMBER_OWNER_TARGET,
    );
    await expectDenied(
      kernel.tenancy.updateMembership(
        { tenantId, membershipId: staff.id, role: "OWNER" },
        MANAGER_HUMAN,
      ),
      "PERMISSION_DENIED",
      MEMBER_OWNER_GRANT,
    );
    // SALES 连 member.invite 都没有：文案是「只有老板或主管」那条（越权方不区分差在哪一层）。
    await expectDenied(
      kernel.tenancy.updateMembership(
        { tenantId, membershipId: staff.id, dataScope: "TEAM" },
        SALES_HUMAN,
      ),
      "PERMISSION_DENIED",
      MEMBER_NOT_HUMAN,
    );
    // MANAGER 改普通成员仍允许（没有连带收紧既有正向路径）。
    const managerChanged = await kernel.tenancy.updateMembership(
      { tenantId, membershipId: staff.id, dataScope: "TEAM" },
      MANAGER_HUMAN,
    );
    expect(managerChanged.dataScope).toBe("TEAM");
  }, 60_000);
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

      await expectDenied(
        kernel.customers.previewMerge(sourceId, targetId, AGENT_WITH_OWNER_ROLE),
        "PERMISSION_DENIED",
        MERGE_NOT_HUMAN,
      );
      await expectDenied(
        kernel.customers.merge(
          sourceId,
          { targetCustomerId: targetId, previewToken: preview.previewToken },
          AGENT_WITH_OWNER_ROLE,
        ),
        "PERMISSION_DENIED",
        MERGE_NOT_HUMAN,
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
        "PERMISSION_DENIED",
        MEMBER_NOT_HUMAN,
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
        "PERMISSION_DENIED",
        SAMPLE_WRITE_DENIED,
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

// ---------------------------------------------------------------------------
// WAN-355：8 个收编点在两个维度上的拒绝矩阵
// ---------------------------------------------------------------------------

agentDenialSuite("owner 连接", ownerHandle, false);
agentDenialSuite("weave_app 受限角色", appHandle, true);

// ---------------------------------------------------------------------------
// WAN-355：收编不得改动人类正向路径
// ---------------------------------------------------------------------------

describe("WAN-355 收编后：人类正向路径与文案逐字不变", () => {
  it("定价策略：MANAGER 可维护非公司层，公司/系统层被第二段拒；OWNER 通过", async (ctx) => {
    if (!databaseProbe.require(ctx)) return;
    const tenantId = await isolatedTenant("pricing-human");
    const kernel = ownerKernel(tenantId);

    const managerPolicy = await kernel.pricing.create(
      { scopeType: "CATEGORY", scopeId: "knit", key: "pricing.default_margin_pct", value: 25 },
      MANAGER_HUMAN,
    );
    expect(managerPolicy.scopeType).toBe("CATEGORY");

    // 第二段（公司/系统层只有 OWNER）在收编后仍然是独立判定，文案不变。
    await expectDenied(
      kernel.pricing.create(
        { scopeType: "COMPANY", key: "pricing.default_margin_pct", value: 30 },
        MANAGER_HUMAN,
      ),
      "PERMISSION_DENIED",
      "公司/系统层定价策略只有 OWNER 可以维护",
    );

    const ownerPolicy = await kernel.pricing.create(
      { scopeType: "COMPANY", key: "pricing.default_margin_pct", value: 32 },
      OWNER_HUMAN,
    );
    expect(ownerPolicy.scopeType).toBe("COMPANY");
  }, 60_000);

  it("设置类写入口：MANAGER 通过，SALES 被拒且文案逐字不变", async (ctx) => {
    if (!databaseProbe.require(ctx)) return;
    const tenantId = await isolatedTenant("settings-human");
    const kernel = ownerKernel(tenantId);

    const sharing = await kernel.shares.updateSharingSettings({ enabled: false }, MANAGER_HUMAN);
    expect(sharing.enabled).toBe(false);
    await expectDenied(
      kernel.shares.updateSharingSettings({ enabled: true }, SALES_HUMAN),
      "PERMISSION_DENIED",
      "当前角色不能修改公司设置",
    );

    expect(await kernel.measureUnits.update({ weight: "oz" }, MANAGER_HUMAN)).toEqual({
      weight: "oz",
      width: "cm",
    });
    await expectDenied(
      kernel.measureUnits.update({ weight: "kgm2" }, SALES_HUMAN),
      "PERMISSION_DENIED",
      "当前角色不能修改公司设置",
    );

    const rule = await kernel.codeNumber.save(
      { entityType: "customer", template: "KH-{YYYYMM}-{SEQ:4}", presetKey: null },
      MANAGER_HUMAN,
    );
    expect(rule.entityType).toBe("customer");
    await expectDenied(
      kernel.codeNumber.save(
        { entityType: "customer", template: "KH-{YYMM}-{SEQ:3}", presetKey: null },
        SALES_HUMAN,
      ),
      "PERMISSION_DENIED",
      "当前角色没有修改编号规则的权限（需要经理 / 老板）",
    );

    // 拒稿不写库：SALES 那次没有把规则改成 YYMM。
    const customerRule = (await kernel.codeNumber.list()).find(
      (entry) => entry.entityType === "customer",
    );
    expect(customerRule?.template).toBe("KH-{YYYYMM}-{SEQ:4}");
  }, 60_000);

  it("字段选项：全员能力不被收紧（VIEWER 人类仍能管理公司字典）", async (ctx) => {
    if (!databaseProbe.require(ctx)) return;
    const tenantId = await isolatedTenant("field-options-human");
    const kernel = ownerKernel(tenantId);

    const created = await kernel.fieldOptions.create(
      { fieldKey: "sample.category", label: `梭织-${suffix()}` },
      VIEWER_HUMAN,
    );
    expect(created.fieldKey).toBe("sample.category");
  }, 60_000);

  it("报价工作台：SALES 可读，跟单席位被拒且文案逐字不变", async (ctx) => {
    if (!databaseProbe.require(ctx)) return;
    const tenantId = await isolatedTenant("workbench-human");
    const kernel = ownerKernel(tenantId);

    const page = await kernel.quotes.listWorkbench({ limit: 10 }, SALES_HUMAN);
    expect(Array.isArray(page.items)).toBe(true);

    await expectDenied(
      kernel.quotes.listWorkbench({ limit: 10 }, MERCHANDISER_HUMAN),
      "PERMISSION_DENIED",
      "当前角色没有报价工作台权限",
    );
  }, 60_000);

  it("确认报价：OWNER 通过；非生产态缺 role 的 HUMAN 仍按 OWNER 兜底", async (ctx) => {
    if (!databaseProbe.require(ctx)) return;
    const tenantId = await isolatedTenant("confirm-human");
    const kernel = ownerKernel(tenantId);

    const ownerQuoteId = await seedDraftQuote(kernel);
    const confirmed = await kernel.quotes.confirmDraft(ownerQuoteId, OWNER_HUMAN);
    expect(confirmed.status).toBe("SENT");
    expect(confirmed.confirmedBy).toBe(OWNER_HUMAN.actor.id);

    // 收编不许顺手取消「非生产态 OWNER 兜底」：这只是本地/测试兼容，生产态仍然拒绝。
    const fallbackQuoteId = await seedDraftQuote(kernel);
    if (isProductionLike(process.env)) {
      await expectDenied(
        kernel.quotes.confirmDraft(fallbackQuoteId, ROLELESS_HUMAN),
        "PERMISSION_DENIED",
        "角色 未知 没有确认价格的权限（需要老板/主管）",
      );
    } else {
      const fallback = await kernel.quotes.confirmDraft(fallbackQuoteId, ROLELESS_HUMAN);
      expect(fallback.status).toBe("SENT");
    }
  }, 60_000);

  it("确认报价：VIEWER 人类被第二段角色闸拒绝，文案逐字（WAN-363 REV-362-02）", async (ctx) => {
    if (!databaseProbe.require(ctx)) return;
    const tenantId = await isolatedTenant("confirm-viewer");
    const kernel = ownerKernel(tenantId);
    const quoteId = await seedDraftQuote(kernel);

    // 这条同时覆盖第二段的 role 维度和文案：旧用例只在 isProductionLike 分支断言，
    // 而 CI 是 NODE_ENV=test，那条分支永不执行，文案改一个字符也不会转红。
    await expectDenied(
      kernel.quotes.confirmDraft(quoteId, VIEWER_HUMAN),
      "PERMISSION_DENIED",
      "角色 VIEWER 没有确认价格的权限（需要老板/主管）",
    );
  }, 60_000);

  it("打印模板：OWNER 可发布 HTML，SALES 被拒；非 HTML 早退语义不变", async (ctx) => {
    if (!databaseProbe.require(ctx)) return;
    const tenantId = await isolatedTenant("print-human");
    const kernel = ownerKernel(tenantId);

    const ownerHtml = await kernel.print.templates.publish(
      {
        kind: "SAMPLE_LABEL",
        scope: "COMPANY",
        name: `老板 HTML-${suffix()}`,
        format: "HTML",
        body: "<div>{{sample.code}}</div>",
      },
      OWNER_HUMAN,
    );
    expect(ownerHtml.format).toBe("HTML");

    await expectDenied(
      kernel.print.templates.publish(
        {
          kind: "SAMPLE_LABEL",
          scope: "COMPANY",
          name: `销售 HTML-${suffix()}`,
          format: "HTML",
          body: "<div>{{sample.code}}</div>",
        },
        SALES_HUMAN,
      ),
      "PERMISSION_DENIED",
      "HTML 打印模板只能由 OWNER 发布",
    );

    // 非 HTML 模板仍是模板管理动作：按 final-state 需要 settings.edit，SALES 同样被拒。
    await expectDenied(
      kernel.print.templates.publish(
        {
          kind: "SAMPLE_LABEL",
          scope: "COMPANY",
          name: `销售 ZPL-${suffix()}`,
          format: "ZPL",
          body: "^XA^FO20,20^A0N,30,30^FD{{sample.code}}^FS^XZ",
        },
        SALES_HUMAN,
      ),
      "PERMISSION_DENIED",
      "当前角色不能发布打印模板",
    );
  }, 60_000);

  it("缺 role 的 HUMAN 在收编后的写闸上全部被拒（fail-closed 不回退）", async (ctx) => {
    if (!databaseProbe.require(ctx)) return;
    const tenantId = await isolatedTenant("roleless-gates");
    const kernel = ownerKernel(tenantId);
    const fixtures = { quoteId: await seedDraftQuote(kernel) };

    // 确认报价不在这一组：它保留非生产态 OWNER 兜底（上一条用例单独守）。
    for (const probe of WAN355_PROBES.filter(
      (entry) => entry.where !== "quotes.service.ts confirmDraft",
    )) {
      await expectDenied(
        probe.invoke(kernel, ROLELESS_HUMAN, fixtures),
        "PERMISSION_DENIED",
        probe.message,
      );
    }
  }, 60_000);
});

// ---------------------------------------------------------------------------
// WAN-361：导入是样品写的旁路入口
// ---------------------------------------------------------------------------

/**
 * 导入的拒绝形状是 `batchError` 回执，不是抛 `KernelError`。
 *
 * 与同一函数里既有的「非 HUMAN 一律拒」分支保持同一形状：导入的对外契约是
 * 「整批 + 可判别回执」，被拒时调用方要读到「原因 + 一行没动」，而不是异常。
 */
function expectImportDenied(result: ImportBatchResult, message: string): void {
  expect(result.committed).toBe(false);
  expect(result.batchError?.code).toBe("PERMISSION_DENIED");
  expect(result.batchError?.message).toBe(message);
  // 整批未处理：没有行回执，也不许出现「部分成功」的数字。
  expect(result.rows).toEqual([]);
  expect(result.importedSamples).toBe(0);
  expect(result.importedCustomers).toBe(0);
  expect(result.correlationId).toBeNull();
}

/** 一行最小可用的样品导入（样品导入不带图：`SampleImportRow` 也不许填）。 */
const importSampleRow = (code: string, overrides: Record<string, unknown> = {}) => ({
  code,
  name: `导入面料-${code}`,
  unit: "meter",
  costFloor: { amount: 1200, currency: "CNY" },
  ...overrides,
});
const importCustomerRow = (code: string, overrides: Record<string, unknown> = {}) => ({
  code,
  name: `导入客户-${code}`,
  ...overrides,
});

/** 能力表上 `sample.write` 之外的两个「有 role」席位 + 只读 + 缺 role 的人。 */
const IMPORT_ILLEGAL_ACTORS: KernelContext[] = [
  VIEWER_HUMAN,
  SALES_HUMAN,
  FINANCE_HUMAN,
  ROLELESS_HUMAN,
];

const sampleCodePresent = async (tenantId: string, code: string): Promise<boolean> =>
  (await sampleRows(tenantId)).some((row) => row.code === code);
const customerCodePresent = async (tenantId: string, code: string): Promise<boolean> =>
  (await customerRows(tenantId)).some((row) => row.code === code);

describe("WAN-361 导入旁路：批次带样品按 sample.write 判能力（owner 连接）", () => {
  it("VIEWER / SALES / FINANCE / 缺 role 的 HUMAN 导入样品 → PERMISSION_DENIED，零行零审计", async (ctx) => {
    if (!databaseProbe.require(ctx)) return;
    const tenantId = await isolatedTenant("import-deny");
    const kernel = ownerKernel(tenantId);
    const samplesBefore = (await sampleRows(tenantId)).length;
    const auditsBefore = (await tenantAudits(tenantId)).length;

    const codes: string[] = [];
    for (const actor of IMPORT_ILLEGAL_ACTORS) {
      const code = `IMP-DENY-${actor.actor.role ?? "NONE"}-${suffix()}`;
      codes.push(code);
      expectImportDenied(
        await kernel.importing.execute({ samples: [importSampleRow(code)] }, actor),
        SAMPLE_IMPORT_DENIED,
      );
    }

    // 三条一起断言：行零写入、批次未提交（`committed=false` 已在上面）、审计零新增。
    // 只断 code 不存在是不够的——「拒绝成立」的假绿正是这道闸要挡住的东西。
    expect(await sampleRows(tenantId)).toHaveLength(samplesBefore);
    for (const code of codes) {
      expect(await sampleCodePresent(tenantId, code), `${code} 不该落库`).toBe(false);
    }
    expect((await tenantAudits(tenantId)).length).toBe(auditsBefore);
  }, 60_000);

  it("混合批次：样品闸拒绝时客户行也不落库（闸早于一切写入）", async (ctx) => {
    if (!databaseProbe.require(ctx)) return;
    const tenantId = await isolatedTenant("import-mixed");
    const kernel = ownerKernel(tenantId);
    const sampleCode = `IMP-MIX-S-${suffix()}`;
    const customerCode = `IMP-MIX-C-${suffix()}`;

    // 客户行本身在能力表外也有写权限（本单不收紧 customers），但整批是一条事务：
    // 闸必须比客户写入更早，否则越权批次会留下「客户进去了、样品没进去」的半批。
    expectImportDenied(
      await kernel.importing.execute(
        {
          customers: [importCustomerRow(customerCode)],
          samples: [importSampleRow(sampleCode)],
        },
        VIEWER_HUMAN,
      ),
      SAMPLE_IMPORT_DENIED,
    );

    expect(await customerCodePresent(tenantId, customerCode)).toBe(false);
    expect(await sampleCodePresent(tenantId, sampleCode)).toBe(false);
  }, 60_000);

  it("OWNER / MANAGER / SAMPLE_ADMIN 导入样品仍成功，行真落库", async (ctx) => {
    if (!databaseProbe.require(ctx)) return;
    const tenantId = await isolatedTenant("import-allow");
    const kernel = ownerKernel(tenantId);

    for (const actor of [OWNER_HUMAN, MANAGER_HUMAN, SAMPLE_ADMIN_HUMAN]) {
      const code = `IMP-${actor.actor.role}-${suffix()}`;
      const result = await kernel.importing.execute({ samples: [importSampleRow(code)] }, actor);
      expect(result.committed, `${actor.actor.role} 应当能导入样品`).toBe(true);
      expect(result.batchError).toBeNull();
      expect(result.importedSamples).toBe(1);
      // owner 连接回查：行必须真的在库里，而不是被 RLS 吞掉的空操作。
      expect(await sampleCodePresent(tenantId, code), `${code} 必须落库`).toBe(true);
    }
  }, 60_000);

  it("纯客户批次：SALES 仍可导入（本单只补样品，不收紧其它实体）", async (ctx) => {
    if (!databaseProbe.require(ctx)) return;
    const tenantId = await isolatedTenant("import-customers");
    const kernel = ownerKernel(tenantId);
    const code = `IMP-CUS-${suffix()}`;

    const result = await kernel.importing.execute(
      { customers: [importCustomerRow(code)] },
      SALES_HUMAN,
    );
    expect(result.committed).toBe(true);
    expect(result.importedCustomers).toBe(1);
    expect(await customerCodePresent(tenantId, code)).toBe(true);
  }, 60_000);

  it("resetExisting：MANAGER 重置导入同 code 成功，旧行被真删、新行落库", async (ctx) => {
    if (!databaseProbe.require(ctx)) return;
    const tenantId = await isolatedTenant("import-reset-ok");
    const kernel = ownerKernel(tenantId);
    const code = `IMP-RESET-${suffix()}`;
    const seeded = await kernel.samples.create(
      { code, name: "重置前的旧样品", unit: "meter" },
      OWNER_HUMAN,
    );

    // 正向必须跟着一起守：叠了「人 + 能力」之后，有样品写权限的人照旧能删重导，
    // 否则这条不可逆入口就被堵死了。
    const result = await kernel.importing.execute(
      { samples: [importSampleRow(code, { name: "重置后的新样品" })] },
      MANAGER_HUMAN,
      { resetExisting: true },
    );
    expect(result.committed).toBe(true);
    expect(result.importedSamples).toBe(1);

    const rows = (await sampleRows(tenantId)).filter((row) => row.code === code);
    expect(rows).toHaveLength(1);
    expect(rows[0]?.id).not.toBe(seeded.id);
    expect(rows[0]?.name).toBe("重置后的新样品");
  }, 60_000);

  it("resetExisting：带 OWNER role 的 AGENT 被拒，旧行未被删（不可逆动作只能人来）", async (ctx) => {
    if (!databaseProbe.require(ctx)) return;
    const tenantId = await isolatedTenant("import-reset-agent");
    const kernel = ownerKernel(tenantId);
    const code = `IMP-RESET-AGENT-${suffix()}`;
    const seeded = await kernel.samples.create(
      { code, name: "不能删的旧样品", unit: "meter" },
      OWNER_HUMAN,
    );
    const auditsBefore = (await tenantAudits(tenantId)).length;

    // 注意：`execute` 的第一道闸（必须人类发起）先于样品闸，所以带 role 的 AGENT
    // 今天到不了 `requireHumanWithCapability` 那一段——两条都断言，是为了同时守住
    // 「AGENT 不能删重导」与「本单没有放宽入口闸」这两件事。
    expectImportDenied(
      await kernel.importing.execute({ samples: [importSampleRow(code)] }, AGENT_WITH_OWNER_ROLE, {
        resetExisting: true,
      }),
      IMPORT_NOT_HUMAN,
    );

    const rows = (await sampleRows(tenantId)).filter((row) => row.code === code);
    expect(rows).toHaveLength(1);
    expect(rows[0]?.id).toBe(seeded.id);
    expect((await tenantAudits(tenantId)).length).toBe(auditsBefore);
  }, 60_000);

  it("缺 role 的 AGENT / SYSTEM 仍被入口闸拒（既有「必须人类发起」口径未变）", async (ctx) => {
    if (!databaseProbe.require(ctx)) return;
    const tenantId = await isolatedTenant("import-nonhuman");
    const kernel = ownerKernel(tenantId);

    for (const actor of [SYSTEM_KERNEL, FOLLOWUP_AGENT_CONTEXT]) {
      const code = `IMP-NONHUMAN-${actor.actor.type}-${suffix()}`;
      expectImportDenied(
        await kernel.importing.execute({ samples: [importSampleRow(code)] }, actor),
        IMPORT_NOT_HUMAN,
      );
      expect(await sampleCodePresent(tenantId, code)).toBe(false);
    }
  }, 60_000);
});

/**
 * 受限角色维度：把同一把闸放到 `weave_app`（NOSUPERUSER / NOBYPASSRLS）+ RLS 下再跑一遍。
 *
 * `resetExisting` 的两条只在 owner 维度跑：重置路径会真删行，两条维度各跑一份
 * 只会让夹具互相拖慢，而不增加「闸是否成立」的信息。
 */
describe("WAN-361 导入旁路：批次带样品按 sample.write 判能力（weave_app 受限角色）", () => {
  it("VIEWER / SALES / FINANCE / 缺 role 的 HUMAN 导入样品 → PERMISSION_DENIED，零行零审计（受限角色）", async (ctx) => {
    if (!databaseProbe.require(ctx)) return;
    if (!appDatabaseProbe.require(ctx)) return;
    const tenantId = await isolatedTenant("app-import-deny");
    const { session, kernel } = await appTenant(tenantId);
    try {
      const samplesBefore = (await sampleRows(tenantId)).length;
      const auditsBefore = (await tenantAudits(tenantId)).length;
      const codes: string[] = [];

      for (const actor of IMPORT_ILLEGAL_ACTORS) {
        const code = `APP-IMP-${actor.actor.role ?? "NONE"}-${suffix()}`;
        codes.push(code);
        expectImportDenied(
          await kernel.importing.execute({ samples: [importSampleRow(code)] }, actor),
          SAMPLE_IMPORT_DENIED,
        );
      }

      expect(await sampleRows(tenantId)).toHaveLength(samplesBefore);
      for (const code of codes) expect(await sampleCodePresent(tenantId, code)).toBe(false);
      expect((await tenantAudits(tenantId)).length).toBe(auditsBefore);
    } finally {
      await session.release();
    }
  }, 60_000);

  it("MANAGER 导入样品 → 成功，行真落库（受限角色 + owner 连接回查）", async (ctx) => {
    if (!databaseProbe.require(ctx)) return;
    if (!appDatabaseProbe.require(ctx)) return;
    const tenantId = await isolatedTenant("app-import-ok");
    const { session, kernel } = await appTenant(tenantId);
    const code = `APP-IMP-OK-${suffix()}`;
    try {
      const result = await kernel.importing.execute(
        { samples: [importSampleRow(code)] },
        MANAGER_HUMAN,
      );
      expect(result.committed).toBe(true);
      expect(result.importedSamples).toBe(1);
    } finally {
      await session.release();
    }
    // 会话已释放后仍能在 owner 连接上查到：证明是真写入，不是 RLS 下的空操作。
    expect(await sampleCodePresent(tenantId, code)).toBe(true);
  }, 60_000);
});

// ---------------------------------------------------------------------------
// WAN-366：客户侧的删重导同样要「人 + 能力」
// ---------------------------------------------------------------------------

/**
 * WAN-361 只给样品侧叠了「人 + 能力」：批次只含 customers 且 `resetExisting` 时，
 * 任何 HUMAN（含只读的 VIEWER）都能在同一个事务里不可逆地删掉该客户的报价（含明细、
 * 分享投影与投递行）与寄样单（含明细）。能力键按裁决复用 `resource.merge`
 * （产品定义即「合并客户/样品，不可逆动作，默认只有老板」），不新增 `customer.delete`。
 *
 * 这一组用例守两件事：
 * - 越权方被拒时**一行都没被删**（「旧客户 + 报价 + 寄样」的 owner 连接回查），
 *   否则「拒绝成立」只是回执好看，数据已经没了；
 * - `OWNER` 照旧能删重导，`resetExisting` 这条不可逆入口没有被堵死。
 */
const CUSTOMER_IMPORT_RESET_DENIED =
  "重置导入会删除库中同 code 的客户及其报价、寄样单，必须由具备客户合并权限的人发起";

/** `resource.merge` 之外的全部「有 role」席位：客户删重导只能老板来。 */
const CUSTOMER_RESET_ILLEGAL_ACTORS: KernelContext[] = [
  VIEWER_HUMAN,
  SALES_HUMAN,
  FINANCE_HUMAN,
  MERCHANDISER_HUMAN,
  SAMPLE_ADMIN_HUMAN,
];

interface CustomerHistory {
  customerId: string;
  quoteId: string;
  shipmentId: string;
}

/** 一条「删了就找不回」的客户历史：老客户 + 报价（含明细）+ 寄样单（含明细）。 */
async function seedCustomerWithHistory(kernel: Kernel, code: string): Promise<CustomerHistory> {
  const customer = await kernel.customers.create({ code, name: "不能删的旧客户" }, OWNER_HUMAN);
  const sample = await kernel.samples.create(
    {
      code: `HIST-${code}`.slice(0, 32),
      name: "关联面料",
      unit: "meter",
      costFloor: { amount: 1200, currency: "CNY" },
    },
    OWNER_HUMAN,
  );
  const quote = await kernel.quotes.generateDraft(
    {
      customerId: customer.id,
      currency: "CNY",
      validityDays: 30,
      items: [
        {
          fabricSampleId: sample.id,
          quantity: { value: 2, unit: "meter" },
          unitPrice: { amount: 1500, currency: "CNY" },
        },
      ],
    },
    OWNER_HUMAN,
  );
  const shipment = await kernel.shipments.createDraft(
    {
      customerId: customer.id,
      items: [{ sampleId: sample.id, quantity: { value: 1, unit: "meter" } }],
    },
    OWNER_HUMAN,
  );
  return { customerId: customer.id, quoteId: quote.id, shipmentId: shipment.id };
}

/** 该客户名下的报价与寄样单（owner 连接回查：绕过 RLS，看到的是真实行）。 */
async function customerHistoryIds(
  tenantId: string,
  customerId: string,
): Promise<{ quoteIds: string[]; shipmentIds: string[] }> {
  const db = requireOwnerDb();
  const quoteRows = await db
    .select({ id: quotes.id })
    .from(quotes)
    .where(and(eq(quotes.tenantId, tenantId), eq(quotes.customerId, customerId)));
  const shipmentRows = await db
    .select({ id: sampleShipments.id })
    .from(sampleShipments)
    .where(and(eq(sampleShipments.tenantId, tenantId), eq(sampleShipments.customerId, customerId)));
  return {
    quoteIds: quoteRows.map((row) => row.id).sort(),
    shipmentIds: shipmentRows.map((row) => row.id).sort(),
  };
}

/** 越权拒绝的共同断言：回执形状 + 旧客户 / 报价 / 寄样 / 审计全部原地不动。 */
async function expectCustomerResetUntouched(args: {
  tenantId: string;
  code: string;
  history: CustomerHistory;
  auditsBefore: number;
  historyBefore: { quoteIds: string[]; shipmentIds: string[] };
}): Promise<void> {
  const rows = (await customerRows(args.tenantId)).filter((row) => row.code === args.code);
  // 旧客户行必须还在，且是同一条（id 不变）：删掉再插一条同 code 的新行也算数据丢了。
  expect(rows).toHaveLength(1);
  expect(rows[0]?.id).toBe(args.history.customerId);
  expect(rows[0]?.name).toBe("不能删的旧客户");

  const after = await customerHistoryIds(args.tenantId, args.history.customerId);
  expect(after.quoteIds).toEqual(args.historyBefore.quoteIds);
  expect(after.shipmentIds).toEqual(args.historyBefore.shipmentIds);
  // 夹具必须真的带引用：否则「没被删」是空断言，闸没生效也照样绿。
  expect(after.quoteIds).toContain(args.history.quoteId);
  expect(after.shipmentIds).toContain(args.history.shipmentId);

  // 审计零新增：`resetWithin` 每删一个实体都写 IMPORT_RESET，这条是「什么都没删」的直接证据。
  expect((await tenantAudits(args.tenantId)).length).toBe(args.auditsBefore);
}

/** 越权方逐个尝试删重导，每次都必须整批被拒。 */
async function expectAllCustomerResetDenied(
  kernel: Kernel,
  code: string,
  actors: KernelContext[],
): Promise<void> {
  for (const actor of actors) {
    expectImportDenied(
      await kernel.importing.execute(
        { customers: [importCustomerRow(code, { name: `越权改名-${actor.actor.role}` })] },
        actor,
        { resetExisting: true },
      ),
      CUSTOMER_IMPORT_RESET_DENIED,
    );
  }
}

describe("WAN-366 客户删重导：纯客户批次 + resetExisting 只允许老板（owner 连接）", () => {
  it("VIEWER / SALES / FINANCE / MERCHANDISER / SAMPLE_ADMIN 全被拒，旧客户与其报价/寄样一行未删", async (ctx) => {
    if (!databaseProbe.require(ctx)) return;
    const tenantId = await isolatedTenant("import-cus-reset-deny");
    const kernel = ownerKernel(tenantId);
    const code = `IMP-CUS-RESET-${suffix()}`;
    const history = await seedCustomerWithHistory(kernel, code);
    const auditsBefore = (await tenantAudits(tenantId)).length;
    const historyBefore = await customerHistoryIds(tenantId, history.customerId);

    await expectAllCustomerResetDenied(kernel, code, CUSTOMER_RESET_ILLEGAL_ACTORS);

    await expectCustomerResetUntouched({ tenantId, code, history, auditsBefore, historyBefore });
  }, 60_000);

  it("OWNER 重置成功：旧客户 id 被替换、同 code 只剩 1 行、新 name 生效", async (ctx) => {
    if (!databaseProbe.require(ctx)) return;
    const tenantId = await isolatedTenant("import-cus-reset-ok");
    const kernel = ownerKernel(tenantId);
    const code = `IMP-CUS-RESET-OK-${suffix()}`;
    const history = await seedCustomerWithHistory(kernel, code);

    const result = await kernel.importing.execute(
      { customers: [importCustomerRow(code, { name: "重置后的新客户" })] },
      OWNER_HUMAN,
      { resetExisting: true },
    );
    expect(result.committed).toBe(true);
    expect(result.batchError).toBeNull();
    expect(result.importedCustomers).toBe(1);

    const rows = (await customerRows(tenantId)).filter((row) => row.code === code);
    expect(rows).toHaveLength(1);
    expect(rows[0]?.id).not.toBe(history.customerId);
    expect(rows[0]?.name).toBe("重置后的新客户");
    // 引用旧客户的历史被连带清理（与 `import.integration.test.ts` 的重置口径一致）。
    const after = await customerHistoryIds(tenantId, history.customerId);
    expect(after.quoteIds).toEqual([]);
    expect(after.shipmentIds).toEqual([]);
  }, 60_000);
});

describe("WAN-366 客户删重导：纯客户批次 + resetExisting 只允许老板（weave_app 受限角色）", () => {
  it("VIEWER / SALES / FINANCE / MERCHANDISER / SAMPLE_ADMIN 全被拒，旧客户与其报价/寄样一行未删（受限角色）", async (ctx) => {
    if (!databaseProbe.require(ctx)) return;
    if (!appDatabaseProbe.require(ctx)) return;
    const tenantId = await isolatedTenant("app-import-cus-reset-deny");
    const code = `APP-IMP-CUS-RESET-${suffix()}`;
    // 夹具用 owner 连接建：受限会话只负责跑被拒的那一次调用。
    const history = await seedCustomerWithHistory(ownerKernel(tenantId), code);
    const auditsBefore = (await tenantAudits(tenantId)).length;
    const historyBefore = await customerHistoryIds(tenantId, history.customerId);

    const { session, kernel } = await appTenant(tenantId);
    try {
      await expectAllCustomerResetDenied(kernel, code, CUSTOMER_RESET_ILLEGAL_ACTORS);
    } finally {
      await session.release();
    }

    // 回查一律走 owner 连接：受限会话读不到的行不能当作「没被删」的证据。
    await expectCustomerResetUntouched({ tenantId, code, history, auditsBefore, historyBefore });
  }, 60_000);

  it("OWNER 重置成功：旧客户 id 被替换、同 code 只剩 1 行、新 name 生效（受限角色）", async (ctx) => {
    if (!databaseProbe.require(ctx)) return;
    if (!appDatabaseProbe.require(ctx)) return;
    const tenantId = await isolatedTenant("app-import-cus-reset-ok");
    const code = `APP-IMP-CUS-RESET-OK-${suffix()}`;
    const history = await seedCustomerWithHistory(ownerKernel(tenantId), code);

    const { session, kernel } = await appTenant(tenantId);
    let committed = false;
    try {
      const result = await kernel.importing.execute(
        { customers: [importCustomerRow(code, { name: "重置后的新客户" })] },
        OWNER_HUMAN,
        { resetExisting: true },
      );
      committed = result.committed;
      expect(result.batchError).toBeNull();
      expect(result.importedCustomers).toBe(1);
    } finally {
      await session.release();
    }
    expect(committed).toBe(true);

    const rows = (await customerRows(tenantId)).filter((row) => row.code === code);
    expect(rows).toHaveLength(1);
    expect(rows[0]?.id).not.toBe(history.customerId);
    expect(rows[0]?.name).toBe("重置后的新客户");
    const after = await customerHistoryIds(tenantId, history.customerId);
    expect(after.quoteIds).toEqual([]);
    expect(after.shipmentIds).toEqual([]);
  }, 60_000);
});

describe("WAN-366 补齐 weave_app 维度：OWNER / SAMPLE_ADMIN 导入样品仍成功", () => {
  it("两条正向用例：受限会话导入样品 committed=true、importedSamples=1，释放后 owner 连接可读", async (ctx) => {
    if (!databaseProbe.require(ctx)) return;
    if (!appDatabaseProbe.require(ctx)) return;
    const tenantId = await isolatedTenant("app-import-owner-sample-admin");

    for (const actor of [OWNER_HUMAN, SAMPLE_ADMIN_HUMAN]) {
      const code = `APP-IMP-${(actor.actor.role ?? "UNKNOWN").slice(0, 4)}-${suffix()}`;
      const { session, kernel } = await appTenant(tenantId);
      try {
        const result = await kernel.importing.execute({ samples: [importSampleRow(code)] }, actor);
        expect(result.committed, `${actor.actor.role} 在受限角色下应当能导入样品`).toBe(true);
        expect(result.batchError).toBeNull();
        expect(result.importedSamples).toBe(1);
      } finally {
        await session.release();
      }
      // 会话已释放后仍能在 owner 连接上查到：证明是真写入，不是 RLS 下的空操作。
      expect(await sampleCodePresent(tenantId, code), `${code} 必须落库`).toBe(true);
    }
  }, 60_000);
});

// ---------------------------------------------------------------------------
// WAN-368：登记回款（receivables.recordPayment）走「人 + payment.record」
// ---------------------------------------------------------------------------

/**
 * 回款是不可逆账本动作。旧实现只判 `ctx.actor.type !== "HUMAN"`，于是只读席位
 * VIEWER 能真的把 `paidAmount` 从 0 改到 400、状态推到 PARTIAL、多出一行流水
 * （WAN-364 在真 PG 上实测）。这里按最终态口径 `payment.record = OWNER / MANAGER /
 * FINANCE` 收口，并在两个连接维度上各守一遍：
 * - 越权方被拒，账本（paidAmount / status / receivable_payments / audit_log）零变化；
 * - 有权方记账成功，且变化真的落库（owner 连接回查，不是 RLS 下的空操作）。
 */
const PAYMENT_DENIED = "收款必须由具备回款记账权限的人确认";

/** 能力表上没有 `payment.record` 的席位，外加带 OWNER role 的智能体。 */
const PAYMENT_ILLEGAL_ACTORS: KernelContext[] = [
  VIEWER_HUMAN,
  SALES_HUMAN,
  MERCHANDISER_HUMAN,
  SAMPLE_ADMIN_HUMAN,
  AGENT_WITH_OWNER_ROLE,
];

interface ReceivableFixture {
  receivableId: string;
  orderId: string;
}

/** 一条真实 PENDING 应收：客户 → 样品 → 订单确认 → 建应收（夹具不带真实应收就是空断言）。 */
async function seedPendingReceivable(kernel: Kernel, cents: number): Promise<ReceivableFixture> {
  const tag = suffix();
  const customer = await kernel.customers.create(
    { code: `PAY-C-${tag}`, name: `回款客户 ${tag}` },
    OWNER_HUMAN,
  );
  const sample = await kernel.samples.create(
    {
      code: `PAY-S-${tag}`,
      name: "回款面料",
      unit: "meter",
      costFloor: { amount: 100, currency: "CNY" },
    },
    OWNER_HUMAN,
  );
  const order = await kernel.orders.create(
    {
      customerId: customer.id,
      code: `PAY-O-${tag}`,
      currency: "CNY",
      items: [
        {
          sampleId: sample.id,
          quantity: { value: 1, unit: "meter" },
          unitPrice: { amount: cents, currency: "CNY" },
        },
      ],
    },
    OWNER_HUMAN,
  );
  await kernel.orders.confirm(order.id, OWNER_HUMAN);
  const { receivable } = await kernel.receivables.create(
    {
      orderId: order.id,
      amount: { amount: cents, currency: "CNY" },
      dueDate: "2026-12-31T00:00:00.000Z",
    },
    OWNER_HUMAN,
  );
  return { receivableId: receivable.id, orderId: order.id };
}

/** owner 连接回查：绕过 RLS，看到的是账本真实状态。 */
async function receivableRow(tenantId: string, receivableId: string) {
  const rows = await requireOwnerDb()
    .select()
    .from(receivables)
    .where(and(eq(receivables.tenantId, tenantId), eq(receivables.id, receivableId)));
  return rows[0];
}

async function paymentRows(tenantId: string) {
  return requireOwnerDb()
    .select()
    .from(receivablePayments)
    .where(eq(receivablePayments.tenantId, tenantId));
}

describe("WAN-368 登记回款：只有 OWNER / MANAGER / FINANCE 能记账（owner 连接）", () => {
  it("VIEWER / SALES / MERCHANDISER / SAMPLE_ADMIN / 带 OWNER role 的 AGENT → PERMISSION_DENIED，账本与审计零变化", async (ctx) => {
    if (!databaseProbe.require(ctx)) return;
    const tenantId = await isolatedTenant("payment-deny");
    const kernel = ownerKernel(tenantId);
    const fixture = await seedPendingReceivable(kernel, 1000);

    const before = await receivableRow(tenantId, fixture.receivableId);
    expect(before?.paidAmount).toBe(0);
    expect(before?.status).toBe("PENDING");
    const paymentsBefore = (await paymentRows(tenantId)).length;
    const auditsBefore = (await tenantAudits(tenantId)).length;

    for (const actor of PAYMENT_ILLEGAL_ACTORS) {
      await expectDenied(
        kernel.receivables.recordPayment(
          { receivableId: fixture.receivableId, amount: { amount: 400, currency: "CNY" } },
          actor,
        ),
        "PERMISSION_DENIED",
        PAYMENT_DENIED,
      );
    }

    const after = await receivableRow(tenantId, fixture.receivableId);
    expect(after?.paidAmount, "拒绝后 paidAmount 必须原地不动").toBe(0);
    expect(after?.status).toBe("PENDING");
    // 夹具就是一笔未收应收：流水表「仍然是 0 行」才是账本没被写的证据。
    expect(paymentsBefore).toBe(0);
    expect(await paymentRows(tenantId)).toHaveLength(0);
    expect((await tenantAudits(tenantId)).length).toBe(auditsBefore);
  }, 60_000);

  it("OWNER / MANAGER / FINANCE 记账成功：paidAmount 真增、流水真落库", async (ctx) => {
    if (!databaseProbe.require(ctx)) return;
    const tenantId = await isolatedTenant("payment-allow");
    const kernel = ownerKernel(tenantId);

    for (const actor of [OWNER_HUMAN, MANAGER_HUMAN, FINANCE_HUMAN]) {
      const fixture = await seedPendingReceivable(kernel, 1000);
      const result = await kernel.receivables.recordPayment(
        { receivableId: fixture.receivableId, amount: { amount: 400, currency: "CNY" } },
        actor,
      );
      expect(result.receivable.paidAmount.amount, `${actor.actor.role} 应当能记账`).toBe(400);
      expect(result.receivable.status).toBe("PARTIAL");

      // owner 连接回查：累计值与流水都必须真的落库。
      expect((await receivableRow(tenantId, fixture.receivableId))?.paidAmount).toBe(400);
      const payments = (await paymentRows(tenantId)).filter(
        (row) => row.receivableId === fixture.receivableId,
      );
      expect(payments).toHaveLength(1);
      expect(payments[0]?.amount).toBe(400);
      expect(payments[0]?.recordedBy).toBe(actor.actor.id);
    }
  }, 60_000);
});

describe("WAN-368 登记回款：只有 OWNER / MANAGER / FINANCE 能记账（weave_app 受限角色）", () => {
  it("VIEWER / SALES / MERCHANDISER / SAMPLE_ADMIN / 带 OWNER role 的 AGENT → PERMISSION_DENIED，账本与审计零变化（受限角色）", async (ctx) => {
    if (!databaseProbe.require(ctx)) return;
    if (!appDatabaseProbe.require(ctx)) return;
    const tenantId = await isolatedTenant("app-payment-deny");
    // 夹具用 owner 连接建：受限会话只负责跑被拒的那一次调用。
    const fixture = await seedPendingReceivable(ownerKernel(tenantId), 1000);

    const paymentsBefore = (await paymentRows(tenantId)).length;
    const auditsBefore = (await tenantAudits(tenantId)).length;

    const { session, kernel } = await appTenant(tenantId);
    try {
      for (const actor of PAYMENT_ILLEGAL_ACTORS) {
        await expectDenied(
          kernel.receivables.recordPayment(
            { receivableId: fixture.receivableId, amount: { amount: 400, currency: "CNY" } },
            actor,
          ),
          "PERMISSION_DENIED",
          PAYMENT_DENIED,
        );
      }
    } finally {
      await session.release();
    }

    // 回查一律走 owner 连接：受限会话读不到的账本行不能当作「没被改」的证据。
    const after = await receivableRow(tenantId, fixture.receivableId);
    expect(after?.paidAmount).toBe(0);
    expect(after?.status).toBe("PENDING");
    expect(paymentsBefore).toBe(0);
    expect(await paymentRows(tenantId)).toHaveLength(0);
    expect((await tenantAudits(tenantId)).length).toBe(auditsBefore);
  }, 60_000);

  it("MANAGER / FINANCE 记账成功：受限会话写入后 owner 连接可读、流水真落库", async (ctx) => {
    if (!databaseProbe.require(ctx)) return;
    if (!appDatabaseProbe.require(ctx)) return;
    const tenantId = await isolatedTenant("app-payment-allow");
    const seed = ownerKernel(tenantId);

    for (const actor of [MANAGER_HUMAN, FINANCE_HUMAN]) {
      const fixture = await seedPendingReceivable(seed, 1000);
      const { session, kernel } = await appTenant(tenantId);
      try {
        const result = await kernel.receivables.recordPayment(
          { receivableId: fixture.receivableId, amount: { amount: 400, currency: "CNY" } },
          actor,
        );
        expect(result.receivable.paidAmount.amount, `${actor.actor.role} 应当能记账`).toBe(400);
        expect(result.receivable.status).toBe("PARTIAL");
      } finally {
        await session.release();
      }

      expect((await receivableRow(tenantId, fixture.receivableId))?.paidAmount).toBe(400);
      const payments = (await paymentRows(tenantId)).filter(
        (row) => row.receivableId === fixture.receivableId,
      );
      expect(payments).toHaveLength(1);
      expect(payments[0]?.amount).toBe(400);
    }
  }, 60_000);
});

// ---------------------------------------------------------------------------
// WAN-361：结构断言（闸挂在唯一实现处，导入侧不许内联判定）
// ---------------------------------------------------------------------------

describe("结构断言：导入的两侧写闸都走 capability-gate.ts（WAN-361 / WAN-366）", () => {
  it("import.service.ts 调两把 helper，且不内联能力判定", () => {
    const source = trackedTypeScriptFiles().get("apps/api/src/kernel/import.service.ts") ?? "";
    expect(source, "import.service.ts 未在扫描范围").not.toBe("");

    // 旁路入口的闸必须复用唯一实现：再写一份 `role && hasCapability` 就又分叉了。
    expect(source).toContain("requireCapabilityOfActor");
    expect(source).toContain('"sample.write"');
    expect(source, "导入侧内联了能力判定：请改用 capability-gate.ts 的 helper").not.toContain(
      "hasCapability(",
    );

    // 两侧 `resetExisting` 的「人 + 能力」叠加：删重导不可逆，只能人来。
    // 客户侧固定走既有的 `resource.merge`（裁决：不新增 `customer.delete`）。
    expect(source).toContain("requireHumanWithCapability");
    expect(source).toContain('"resource.merge"');
    for (const message of [
      SAMPLE_IMPORT_DENIED,
      SAMPLE_IMPORT_RESET_DENIED,
      CUSTOMER_IMPORT_RESET_DENIED,
    ]) {
      expect(source, `导入侧文案漂移：${message}`).toContain(message);
    }
  });
});

// ---------------------------------------------------------------------------
// WAN-355：结构断言（验收 1 / 4）
// ---------------------------------------------------------------------------

/** 能力表的三个查询入口。绕过 `hasCapability` 直接查这两个表同样是第二种实现。 */
const CAPABILITY_APIS = ["hasCapability", "rolesWithCapability", "roleCapabilities"] as const;
type CapabilityApi = (typeof CAPABILITY_APIS)[number];

interface CapabilityCall {
  file: string;
  line: number;
  api: CapabilityApi;
  /** 最近的具名函数/方法；模块顶层调用记 `<module>`。 */
  symbol: string;
}

/**
 * 白名单按「文件 + 允许的调用点」放行，而不是按文件整包放行（WAN-363 REV-362-01）。
 *
 * 旧形状只记文件名：白名单文件里再长出一处 `if (!role || !hasCapability(...))`
 * 不会被任何断言发现——而 `customers.service.ts` / `onboarding.service.ts` /
 * `audit-log.service.ts` 正是写闸最可能再长出来的地方。
 *
 * 每个条目把「哪个 API 落在哪个符号里、出现几次」钉死：
 * - 换到新符号 → 不匹配，报 `文件:行号 api@符号`；
 * - 在已允许的符号里多写一次 → 计数不等，同样转红；
 * - 条目删了但代码还在、或代码删了但条目还留着 → 集合相等断言转红。
 *
 * 选这个方案而不是 ESLint `no-restricted-syntax`：它只需要 git 跟踪清单 + TS 语法树，
 * 不依赖编辑器是否装了插件，也不要求每个调用点写 `eslint-disable` 注释；守卫的
 * 事实源仍然只有这一张表，复核时不需要在两个配置文件之间对照。
 */
interface CapabilityCallSiteRule {
  reason: string;
  /** `"<api>@<symbol>" -> 该符号内允许出现的次数`。 */
  allow: Readonly<Record<string, number>>;
}

const CAPABILITY_CALL_SITES: Readonly<Record<string, CapabilityCallSiteRule>> = {
  "packages/schema/src/capabilities.ts": {
    reason: "能力表的定义处：只在自己的组合函数里复用 hasCapability",
    allow: { "hasCapability@roleCapabilities": 1, "hasCapability@approvalLevelForRole": 1 },
  },
  "packages/schema/src/pricing.ts": {
    reason: "纯谓词（hasApprovalCapability 等），不碰 KernelContext",
    allow: {
      "hasCapability@hasApprovalCapability": 1,
      "hasCapability@hasQuoteEditCapability": 1,
    },
  },
  "apps/api/src/onboarding/onboarding.service.ts": {
    reason: "控制面：actor 是 Membership（等价于人），不是 KernelContext",
    allow: {
      "hasCapability@invite": 1,
      "hasCapability@updateMember": 1,
      "hasCapability@revokeInvite": 1,
      "hasCapability@setMemberStatus": 1,
    },
  },
  "apps/api/src/kernel/contact-read.ts": {
    reason: "读路径：联系人 PII 掩码",
    allow: { "hasCapability@mayViewContactPii": 1 },
  },
  "apps/api/src/kernel/mappers.ts": {
    reason: "读路径：样品成本掩码",
    allow: { "hasCapability@mayViewCost": 1 },
  },
  "apps/api/src/kernel/customers.service.ts": {
    reason: "读路径：客户 PII 掩码（contact.pii.view）",
    allow: { "hasCapability@mapCustomer": 1 },
  },
  "apps/api/src/kernel/customer-aggregates.ts": {
    reason: "读路径：客户 360 PII 掩码与应收余额可见性",
    allow: {
      "hasCapability@mapListItem": 2,
      "hasCapability@loadCustomerSummary": 1,
    },
  },
  "apps/api/src/kernel/audit-log.service.ts": {
    reason: "读路径：审计可见范围 / 成本与跨人可见性",
    allow: {
      "hasCapability@viewerFor": 1,
      "hasCapability@detail": 2,
      "hasCapability@buildCsv": 2,
    },
  },
  "apps/api/src/kernel/pricing-scope.ts": {
    reason: "读路径：跨人可见性收窄",
    allow: { "hasCapability@narrowPricingContext": 1 },
  },
  "apps/api/src/gateway/auth.service.ts": {
    reason: "登录后返回能力清单（只读投影，不参与写闸）",
    allow: { "roleCapabilities@contextBody": 1 },
  },
  "apps/mobile/src/lib/mock/server.ts": {
    reason: "移动端 mock：复用能力表而不是手抄角色规则",
    allow: { "roleCapabilities@<module>": 1 },
  },
  "packages/core/src/mock-client.ts": {
    reason: "演示客户端 mock：复用能力表而不是手抄角色规则",
    allow: { "roleCapabilities@mockMe": 1 },
  },
  "apps/api/src/tools/registry.ts": {
    reason: "工具目录只读过滤：按当前角色裁剪可挂载工具，不写入，也不是写闸",
    allow: { "hasCapability@canUse": 1 },
  },
};

const CAPABILITY_GATE = "apps/api/src/kernel/capability-gate.ts";

/**
 * 把一处调用归到最近的具名函数。
 *
 * 回调（`.filter((x) => hasCapability(...))`）不单独成条目：它们属于外层函数，
 * 这样白名单写 `hasCapability@roleCapabilities` 而不是一串匿名符号。
 */
function enclosingSymbol(node: ts.Node): string {
  let cursor: ts.Node | undefined = node.parent;
  while (cursor) {
    if (ts.isFunctionDeclaration(cursor) && cursor.name) return cursor.name.text;
    if (ts.isMethodDeclaration(cursor) && ts.isIdentifier(cursor.name)) return cursor.name.text;
    if (ts.isConstructorDeclaration(cursor)) return "constructor";
    if (ts.isArrowFunction(cursor) || ts.isFunctionExpression(cursor)) {
      const parent = cursor.parent;
      if (ts.isVariableDeclaration(parent) && ts.isIdentifier(parent.name)) return parent.name.text;
      if (ts.isPropertyDeclaration(parent) && ts.isIdentifier(parent.name)) return parent.name.text;
    }
    cursor = cursor.parent;
  }
  return "<module>";
}

/** 解析实现文件里的每一次能力表调用；测试文件不参与（用任意形状探针是断言自由）。 */
function capabilityCalls(files: Map<string, string>): CapabilityCall[] {
  const calls: CapabilityCall[] = [];
  for (const [file, source] of files) {
    if (!isImplementation(file)) continue;
    if (!/hasCapability\s*\(|rolesWithCapability\s*\(|roleCapabilities\s*\(/.test(source)) continue;
    const sourceFile = ts.createSourceFile(
      file,
      source,
      ts.ScriptTarget.Latest,
      true,
      file.endsWith("x") ? ts.ScriptKind.TSX : ts.ScriptKind.TS,
    );
    const visit = (node: ts.Node): void => {
      if (
        ts.isCallExpression(node) &&
        ts.isIdentifier(node.expression) &&
        (CAPABILITY_APIS as readonly string[]).includes(node.expression.text)
      ) {
        calls.push({
          file,
          line: sourceFile.getLineAndCharacterOfPosition(node.getStart(sourceFile)).line + 1,
          api: node.expression.text as CapabilityApi,
          symbol: enclosingSymbol(node),
        });
      }
      ts.forEachChild(node, visit);
    };
    visit(sourceFile);
  }
  return calls;
}

const callKey = (call: CapabilityCall): string => `${call.api}@${call.symbol}`;
const callLabel = (call: CapabilityCall): string =>
  `${call.file}:${call.line} ${call.api}() @ ${call.symbol}`;

/** 曾经被硬编码进断言的文件：现在只断言「扫描范围覆盖到了它们」。 */
const MUST_BE_SCANNED = [
  "apps/api/src/kernel/capability-gate.ts",
  "apps/api/src/kernel/pricing.service.ts",
  "apps/api/src/kernel/shares.service.ts",
  "apps/api/src/kernel/measure-units.service.ts",
  "apps/api/src/kernel/code-number.service.ts",
  "apps/api/src/kernel/field-options.service.ts",
  "apps/api/src/kernel/quotes.service.ts",
  "apps/api/src/kernel/print/print-templates.service.ts",
  "apps/api/src/kernel/customers.service.ts",
  "apps/api/src/kernel/tenancy.service.ts",
  "apps/api/src/kernel/samples.service.ts",
  "apps/api/src/media/media.service.ts",
  // WAN-361：导入是样品写的旁路入口，闸必须在扫描范围内，改名/移走不能悄悄失去覆盖。
  "apps/api/src/kernel/import.service.ts",
];

/**
 * 扫描根用 `git ls-files`，不是 `readdirSync` 爬目录。
 *
 * 旧断言只看 basename + 4 个硬编码文件名，于是 print-templates 的第三种写法
 * （正向 `type === "HUMAN" && role && hasCapability` 才放行）一直逃在外面。
 * 走 git 跟踪清单后：命中报完整路径、新文件自动纳入、改名会让「必须被扫描覆盖」
 * 的断言先红，而不是悄悄失去覆盖。
 */
function trackedTypeScriptFiles(): Map<string, string> {
  const repoRoot = join(__dirname, "..", "..", "..");
  const listed = execFileSync("git", ["ls-files", "*.ts", "*.tsx"], {
    cwd: repoRoot,
    encoding: "utf8",
    maxBuffer: 64 * 1024 * 1024,
  });
  const files = new Map<string, string>();
  for (const line of listed.split("\n")) {
    const relative = line.trim();
    if (!relative) continue;
    files.set(relative, readFileSync(join(repoRoot, relative), "utf8"));
  }
  return files;
}

/**
 * 只看实现文件：测试可以用任意形状去「探」能力表（那是断言，不是写闸）。
 *
 * 排除规则必须覆盖所有常见测试目录，否则新目录（`__tests__/`、`*.spec.ts`）
 * 里的探针会被误报成写闸（WAN-363 REV-362-06）。
 */
function isImplementation(path: string): boolean {
  return (
    !path.includes("/test/") &&
    !path.includes("/__tests__/") &&
    !/\.test\.tsx?$/.test(path) &&
    !/\.spec\.tsx?$/.test(path)
  );
}

describe("结构断言：能力闸只有一处实现（验收 1 / 4 / 5）", () => {
  it("白名单粒度到「文件 + 符号」：命中不在允许范围内的调用即红", () => {
    const files = trackedTypeScriptFiles();
    const calls = capabilityCalls(files);
    expect(calls.length, "全仓没有解析到任何能力表调用：扫描或语法树解析坏了").toBeGreaterThan(10);

    // 1) 每一处调用都必须命中「该文件 + 该 API + 该符号」；报文件 + 行号，便于直接定位。
    const unexpected = calls.filter((call) => {
      if (call.file === CAPABILITY_GATE) return false;
      const rule = CAPABILITY_CALL_SITES[call.file];
      return rule === undefined || !(callKey(call) in rule.allow);
    });
    expect(
      unexpected.map(callLabel),
      "出现了未在白名单里的能力表调用：写闸请收编进 capability-gate.ts；读路径/控制面请在白名单写明理由与允许符号",
    ).toEqual([]);

    // 2) 反向断言：实际调用点与白名单条目严格相等（按文件 + 符号计数）。
    //    少了是「条目腐化成历史允许名单」，多了是「同一个符号里偷偷加了一次判定」。
    //    多出来的调用必须报文件 + 行号，不能只报一个符号名。
    const expectedCounts = new Map<string, number>();
    for (const [file, rule] of Object.entries(CAPABILITY_CALL_SITES)) {
      for (const [key, count] of Object.entries(rule.allow)) {
        expectedCounts.set(`${file}|${key}`, count);
      }
    }
    const seen = new Map<string, number>();
    const discrepancies: string[] = [];
    for (const call of calls) {
      if (call.file === CAPABILITY_GATE) continue;
      const id = `${call.file}|${callKey(call)}`;
      const seenCount = (seen.get(id) ?? 0) + 1;
      seen.set(id, seenCount);
      const allowed = expectedCounts.get(id) ?? 0;
      if (seenCount > allowed) {
        discrepancies.push(
          `多出 ${callLabel(call)}（白名单只允许 ${allowed} 次；新增判定请收编进 capability-gate.ts）`,
        );
      }
    }
    for (const [id, allowed] of expectedCounts) {
      const seenCount = seen.get(id) ?? 0;
      if (seenCount !== allowed) {
        discrepancies.push(`缺少 ${id}（白名单 ${allowed} 次，实际 ${seenCount} 次）`);
      }
    }
    expect(discrepancies, "白名单与实际调用点不一致：删掉冗余条目，或把新增调用写进白名单").toEqual(
      [],
    );

    // 3) 白名单里的文件必须仍在扫描范围（改名/删除不能悄悄失去覆盖）。
    expect(
      Object.keys(CAPABILITY_CALL_SITES).filter((path) => !files.has(path)),
      "白名单里的文件已不在扫描范围内（改名/删除）：白名单要跟着改",
    ).toEqual([]);
  });

  it("全仓没有文件同时判 actor.type 与能力（含解构写法），fail-open 形状绝迹", () => {
    const files = trackedTypeScriptFiles();
    const calls = capabilityCalls(files);
    const callerFiles = [...new Set(calls.map((call) => call.file))];

    // 能力调用与 HUMAN 类型判定不得出现在同一个文件（唯一实现处除外）。
    // `const { type } = ctx.actor; type === "HUMAN"` 是绕过 `actor.type` 正则的第二形状。
    const mixed = callerFiles.filter((path) => {
      if (path === CAPABILITY_GATE) return false;
      const source = files.get(path) ?? "";
      const comparesActorType = /actor\.type\s*[!=]==\s*"HUMAN"/.test(source);
      const destructuresActorType =
        /const\s*\{[^}]*\btype\b[^}]*\}\s*=\s*[\w.]*\.?actor\b/.test(source) &&
        /\btype\s*[!=]==\s*"HUMAN"/.test(source);
      return comparesActorType || destructuresActorType;
    });
    expect(
      mixed,
      "同一文件既判 actor.type 又判能力：这类判定必须收编进 capability-gate.ts",
    ).toEqual([]);

    // fail-open 形状（缺 role 直接放行）全仓绝迹。
    expect(
      [...files]
        .filter(
          ([path, source]) => isImplementation(path) && /role\s*&&\s*!hasCapability/.test(source),
        )
        .map(([path]) => path),
    ).toEqual([]);
  });

  it("扫描覆盖关键文件，且两把闸只在唯一实现处", () => {
    const files = trackedTypeScriptFiles();
    expect(files.size, "git ls-files 扫描结果为空：扫描根配置错了").toBeGreaterThan(100);

    for (const path of MUST_BE_SCANNED) {
      expect(files.has(path), `${path} 没有被 git ls-files 扫描到`).toBe(true);
    }

    const gate = files.get(CAPABILITY_GATE) ?? "";
    expect(gate).toContain("requireHumanWithCapability");
    expect(gate).toContain("requireCapabilityOfActor");
    expect(gate).toContain('ctx.actor.type !== "HUMAN"');
  });
});
