import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { inArray } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  createDb,
  fieldOptions,
  opportunityMiningConfig,
  opportunityMiningState,
  opportunities,
  tenants,
} from "@weave-order/db";
import type { Db } from "@weave-order/db";
import type { DatabaseProbe } from "@weave-order/test-support";
import { probeDatabase } from "@weave-order/test-support";
import { createKernel } from "../src/kernel";
import type { Kernel, KernelContext } from "../src/kernel";
import { HttpOpportunitySearchProvider } from "../src/kernel/http-opportunity-search.provider";
import { UnconfiguredSearchProvider } from "../src/kernel/opportunity-mining";

/**
 * 挖掘任务执行管道（s-020 闭环第二环）的内核集成验收（真实 PostgreSQL）。
 *
 * 覆盖：入队 → 状态流转（active/found/lastRunAt）→ 去重 → 单轮上限 →
 * 超时结算 → 并发拒绝 → 无配置拒绝 → 失败保留已发现条目 → 能力闸。
 * 搜索与抽取用假 provider 注入，不外呼；落库、状态机、去重都走真实库。
 * 本地离线可跳过，CI 下库不可用直接失败（WAN-320）。
 */
const DATABASE_URL =
  process.env.DATABASE_URL ?? "postgres://weave:weave@localhost:5433/weave_order";

const OWNER: KernelContext = { actor: { type: "HUMAN", id: "mining-owner", role: "OWNER" } };
const VIEWER: KernelContext = { actor: { type: "HUMAN", id: "mining-viewer", role: "VIEWER" } };
const SYSTEM: KernelContext = { actor: { type: "SYSTEM", id: "mining-bootstrap" } };

let database!: DatabaseProbe;
let handle: ReturnType<typeof createDb> | null = null;
let db: Db | null = null;
const createdTenantIds: string[] = [];
const suffix = () => `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`;

beforeAll(async () => {
  database = await probeDatabase({
    envVar: "DATABASE_URL",
    label: "业务库 weave_order",
    url: DATABASE_URL,
    checkSql: "SELECT to_regclass('public.opportunity_mining_state') IS NOT NULL AS exists",
    hint: "先 `docker compose up -d`，再跑 `pnpm db:migrate`",
  });
  if (database.available) {
    handle = createDb(DATABASE_URL);
    db = handle.db;
  }
});

afterAll(async () => {
  if (db && createdTenantIds.length > 0) {
    const ids = [...createdTenantIds];
    // 按外键与依赖顺序清理：商机 → 任务状态 → 关键词配置 → 租户预置字段选项 → 租户。
    await db.delete(opportunities).where(inArray(opportunities.tenantId, ids));
    await db.delete(opportunityMiningState).where(inArray(opportunityMiningState.tenantId, ids));
    await db.delete(opportunityMiningConfig).where(inArray(opportunityMiningConfig.tenantId, ids));
    await db.delete(fieldOptions).where(inArray(fieldOptions.tenantId, ids));
    await db.delete(tenants).where(inArray(tenants.id, ids));
  }
  await handle?.pool.end();
});

function requireDb(): Db {
  if (!db) throw new Error("数据库不可用");
  return db;
}

async function isolatedKernel(): Promise<{ kernel: Kernel; tenantId: string }> {
  const conn = requireDb();
  const owner = createKernel(conn);
  const tenant = await owner.tenancy.createTenant(
    {
      slug: `mining-run-${suffix()}`,
      name: "挖掘管道集成测试公司",
      casdoorOrg: `mining-run-${suffix()}`,
    },
    SYSTEM,
  );
  createdTenantIds.push(tenant.id);
  return { kernel: createKernel(conn, undefined, { tenantId: tenant.id }), tenantId: tenant.id };
}

/** 假搜索 provider：每个关键词返回固定几条页面摘要。 */
function fakeSearch(pages: { title: string; url: string; snippet: string }[]) {
  return {
    name: "fake-search",
    search: (input: { keyword: string }) =>
      Promise.resolve(
        pages.map((page) => ({ ...page, title: `${page.title}（${input.keyword}）` })),
      ),
  };
}

/** 假抽取 provider：把页面标题里的公司名原样吐回。 */
function fakeExtract(leads: { companyName: string; source: string; reason: string }[]) {
  return (input: { keyword: string; pages: unknown[] }) =>
    Promise.resolve(
      leads.map((lead) => ({ ...lead, reason: `${lead.reason}（${input.keyword}）` })),
    );
}

const PAGE = (name: string) => ({
  title: name,
  url: `https://example.com/${encodeURIComponent(name)}`,
  snippet: `${name} 采购针织面料`,
});

const LEAD = (name: string, reason = "公开求购信息与租户品类匹配") => ({
  companyName: name,
  source: "公开搜索",
  reason,
});

async function saveKeywords(kernel: Kernel, keywords: string[]): Promise<void> {
  await kernel.opportunities.saveMiningConfig({ keywords }, OWNER);
}

async function miningRow(db: Db, tenantId: string) {
  const rows = await db
    .select()
    .from(opportunityMiningState)
    .where(inArray(opportunityMiningState.tenantId, [tenantId]))
    .limit(1);
  return rows[0];
}

async function leadRows(db: Db, tenantId: string) {
  return db
    .select()
    .from(opportunities)
    .where(inArray(opportunities.tenantId, [tenantId]));
}

describe("挖掘任务执行管道（集成）", () => {
  it("入队即 active=true；管道跑完 active=false，线索以 open 落库并带来源与理由", async (ctx) => {
    if (!database.require(ctx)) return;
    const { kernel, tenantId } = await isolatedKernel();
    await saveKeywords(kernel, ["针织面料", "越南采购商"]);
    const enqueue = await kernel.opportunities.startMining(OWNER);
    expect(enqueue.active).toBe(true);
    expect(enqueue.found).toBe(0);
    expect(enqueue.lastRunAt).not.toBeNull();

    await kernel.opportunities.executeMining({
      search: fakeSearch([PAGE("A纺织"), PAGE("B贸易")]),
      extract: fakeExtract([LEAD("A纺织有限公司"), LEAD("B贸易有限公司")]),
    });

    const row = await miningRow(requireDb(), tenantId);
    expect(row?.active).toBe(false);
    expect(row?.found).toBe(2);
    expect(row?.error).toBeNull();
    expect(row?.lastRunAt).not.toBeNull();
    const rows = await leadRows(requireDb(), tenantId);
    expect(rows.map((item) => item.companyName).sort()).toEqual(["A纺织有限公司", "B贸易有限公司"]);
    expect(rows.every((item) => item.status === "open")).toBe(true);
    expect(rows.every((item) => item.source === "公开搜索")).toBe(true);
    expect(rows.every((item) => item.reason.length > 0)).toBe(true);
  });

  it("去重：同租户已有 open/converted 同名商机跳过；ignored 与其他租户不算重复", async (ctx) => {
    if (!database.require(ctx)) return;
    const { kernel, tenantId } = await isolatedKernel();
    const other = await isolatedKernel();
    await saveKeywords(kernel, ["针织面料"]);
    const conn = requireDb();
    await kernel.opportunities.startMining(OWNER);
    await conn.insert(opportunities).values([
      { tenantId, companyName: "A纺织", source: "公开搜索", status: "open" },
      { tenantId, companyName: "B纺织", source: "公开搜索", status: "converted" },
      { tenantId, companyName: "C纺织", source: "公开搜索", status: "ignored" },
      { tenantId: other.tenantId, companyName: "D纺织", source: "公开搜索", status: "open" },
    ]);

    await kernel.opportunities.executeMining({
      search: fakeSearch([PAGE("x")]),
      extract: fakeExtract([
        LEAD("A纺织"),
        LEAD("B纺织"),
        LEAD("C纺织"),
        LEAD("D纺织"),
        LEAD("E纺织"),
      ]),
    });

    const rows = (await leadRows(conn, tenantId)).map((item) => item.companyName).sort();
    // A（open）/ B（converted）跳过；C（ignored）不算重复 → 新增一条 open；
    // D 只存在于别的租户，对本租户不算重复 → 也落一条新线索。
    expect(rows).toEqual(["A纺织", "B纺织", "C纺织", "C纺织", "D纺织", "E纺织"]);
    const state = await miningRow(conn, tenantId);
    expect(state?.found).toBe(3);
  });

  it("单轮上限 20 条：超出的候选被截断", async (ctx) => {
    if (!database.require(ctx)) return;
    const { kernel, tenantId } = await isolatedKernel();
    await saveKeywords(kernel, ["针织面料"]);
    const many = Array.from({ length: 25 }, (_, index) =>
      LEAD(`公司${String(index).padStart(2, "0")}`),
    );

    await kernel.opportunities.startMining(OWNER);
    await kernel.opportunities.executeMining({
      search: fakeSearch([PAGE("x")]),
      extract: fakeExtract(many),
    });

    const rows = await leadRows(requireDb(), tenantId);
    expect(rows).toHaveLength(20);
    const state = await miningRow(requireDb(), tenantId);
    expect(state?.found).toBe(20);
  });

  it("超时：强制结算为 error，已发现条目保留", async (ctx) => {
    if (!database.require(ctx)) return;
    const { kernel, tenantId } = await isolatedKernel();
    await saveKeywords(kernel, ["关键词一", "关键词二"]);
    const slowSearch = {
      name: "slow-search",
      search: async (input: { keyword: string }) => {
        if (input.keyword === "关键词二") {
          await new Promise((resolve) => setTimeout(resolve, 300));
        }
        return [PAGE("慢渠道")];
      },
    };

    await kernel.opportunities.startMining(OWNER);
    await kernel.opportunities.executeMining(
      {
        search: slowSearch,
        extract: fakeExtract([LEAD("快线索")]),
      },
      { timeoutMs: 50 },
    );

    const state = await miningRow(requireDb(), tenantId);
    expect(state?.active).toBe(false);
    expect(state?.error).toContain("超时");
    expect(state?.found).toBe(1);
    const rows = await leadRows(requireDb(), tenantId);
    expect(rows.map((item) => item.companyName)).toEqual(["快线索"]);
  });

  it("单个 provider 永不返回：到点强制结算 error，已发现条目保留", async (ctx) => {
    if (!database.require(ctx)) return;
    const { kernel, tenantId } = await isolatedKernel();
    await saveKeywords(kernel, ["关键词一", "关键词二"]);
    const hangingSearch = {
      name: "hanging-search",
      search: (input: { keyword: string }) =>
        input.keyword === "关键词二"
          ? new Promise<{ title: string; url: string; snippet: string }[]>(() => {})
          : Promise.resolve([PAGE("x")]),
    };

    await kernel.opportunities.startMining(OWNER);
    const started = Date.now();
    await kernel.opportunities.executeMining(
      {
        search: hangingSearch,
        extract: fakeExtract([LEAD("挂起前线索")]),
      },
      { timeoutMs: 120 },
    );
    // 必须被 Promise.race 打断，而不是等到 provider 自己返回。
    expect(Date.now() - started).toBeLessThan(1000);

    const state = await miningRow(requireDb(), tenantId);
    expect(state?.active).toBe(false);
    expect(state?.error).toContain("超时");
    expect(state?.found).toBe(1);
    expect((await leadRows(requireDb(), tenantId)).map((item) => item.companyName)).toEqual([
      "挂起前线索",
    ]);
  });

  it("超时后迟到的 provider 结果不得再写库", async (ctx) => {
    if (!database.require(ctx)) return;
    const { kernel, tenantId } = await isolatedKernel();
    await saveKeywords(kernel, ["关键词一", "关键词二"]);
    const lateSearch = {
      name: "late-search",
      search: (input: { keyword: string }) =>
        input.keyword === "关键词二"
          ? new Promise<{ title: string; url: string; snippet: string }[]>((resolve) => {
              setTimeout(() => resolve([PAGE("迟到的公司")]), 250);
            })
          : Promise.resolve([PAGE("x")]),
    };

    await kernel.opportunities.startMining(OWNER);
    await kernel.opportunities.executeMining(
      {
        search: lateSearch,
        extract: fakeExtract([LEAD("超时前线索")]),
      },
      { timeoutMs: 80 },
    );
    await new Promise((resolve) => setTimeout(resolve, 300));

    const state = await miningRow(requireDb(), tenantId);
    expect(state?.active).toBe(false);
    expect(state?.found).toBe(1);
    expect((await leadRows(requireDb(), tenantId)).map((item) => item.companyName)).toEqual([
      "超时前线索",
    ]);
  });

  it("并发闸：active 期间重复入队被拒；跑完后再入队成功", async (ctx) => {
    if (!database.require(ctx)) return;
    const { kernel, tenantId } = await isolatedKernel();
    await saveKeywords(kernel, ["针织面料"]);
    await kernel.opportunities.startMining(OWNER);
    await expect(kernel.opportunities.startMining(OWNER)).rejects.toMatchObject({
      code: "KERNEL_REJECTED",
      details: { reason: "MINING_ALREADY_ACTIVE" },
    });

    await kernel.opportunities.executeMining({
      search: fakeSearch([]),
      extract: fakeExtract([]),
    });
    const again = await kernel.opportunities.startMining(OWNER);
    expect(again.active).toBe(true);
    const state = await miningRow(requireDb(), tenantId);
    expect(state?.found).toBe(0);
    expect(state?.active).toBe(true);
  });

  it("无关键词配置：入队被拒且不落任务行", async (ctx) => {
    if (!database.require(ctx)) return;
    const { kernel, tenantId } = await isolatedKernel();
    await expect(kernel.opportunities.startMining(OWNER)).rejects.toMatchObject({
      code: "KERNEL_REJECTED",
      details: { reason: "MINING_NOT_CONFIGURED" },
    });
    expect(await miningRow(requireDb(), tenantId)).toBeUndefined();
  });

  it("渠道失败：置 error（业务语言）且已发现条目保留", async (ctx) => {
    if (!database.require(ctx)) return;
    const { kernel, tenantId } = await isolatedKernel();
    await saveKeywords(kernel, ["关键词一", "关键词二"]);
    const failingSearch = {
      name: "failing-search",
      search: (input: { keyword: string }) => {
        if (input.keyword === "关键词二") {
          return Promise.reject(new Error("渠道 HTTP 502"));
        }
        return Promise.resolve([PAGE("x")]);
      },
    };

    await kernel.opportunities.startMining(OWNER);
    await kernel.opportunities.executeMining({
      search: failingSearch,
      extract: fakeExtract([LEAD("失败前线索")]),
    });

    const state = await miningRow(requireDb(), tenantId);
    expect(state?.active).toBe(false);
    expect(state?.error).not.toBeNull();
    expect(state?.found).toBe(1);
    const rows = await leadRows(requireDb(), tenantId);
    expect(rows.map((item) => item.companyName)).toEqual(["失败前线索"]);
  });

  it("渠道未配置：默认 provider 显式报错并结算为 error", async (ctx) => {
    if (!database.require(ctx)) return;
    const { kernel, tenantId } = await isolatedKernel();
    await saveKeywords(kernel, ["针织面料"]);
    await kernel.opportunities.startMining(OWNER);

    await kernel.opportunities.executeMining({
      search: new UnconfiguredSearchProvider(),
      extract: fakeExtract([]),
    });

    const state = await miningRow(requireDb(), tenantId);
    expect(state?.active).toBe(false);
    expect(state?.error).toContain("挖掘渠道");
  });

  it("能力闸：无 opportunity.convert 不能启动挖掘", async (ctx) => {
    if (!database.require(ctx)) return;
    const { kernel } = await isolatedKernel();
    await saveKeywords(kernel, ["针织面料"]);
    await expect(kernel.opportunities.startMining(VIEWER)).rejects.toMatchObject({
      code: "PERMISSION_DENIED",
    });
  });

  it("配置 HTTP 搜索渠道后：网关响应经抽取去重落库（可配置路径集成）", async (ctx) => {
    if (!database.require(ctx)) return;
    const received: string[] = [];
    const server = createServer((req, res) => {
      const chunks: Buffer[] = [];
      req.on("data", (chunk) => chunks.push(chunk as Buffer));
      req.on("end", () => {
        received.push(Buffer.concat(chunks).toString("utf8"));
        res.writeHead(200, { "content-type": "application/json" });
        res.end(
          JSON.stringify({
            results: [PAGE("网关线索公司")],
          }),
        );
      });
    });
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    const port = (server.address() as AddressInfo).port;
    try {
      const { kernel, tenantId } = await isolatedKernel();
      await saveKeywords(kernel, ["越南针织采购商"]);
      await kernel.opportunities.startMining(OWNER);
      await kernel.opportunities.executeMining({
        search: new HttpOpportunitySearchProvider({
          url: `http://127.0.0.1:${port}/search`,
          timeoutMs: 1000,
        }),
        extract: fakeExtract([LEAD("网关线索公司")]),
      });

      expect(JSON.parse(received[0] ?? "{}")).toEqual({ query: "越南针织采购商" });
      const state = await miningRow(requireDb(), tenantId);
      expect(state?.active).toBe(false);
      expect(state?.found).toBe(1);
      expect((await leadRows(requireDb(), tenantId)).map((row) => row.companyName)).toEqual([
        "网关线索公司",
      ]);
    } finally {
      server.closeAllConnections();
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  });
});
