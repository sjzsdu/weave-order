import { randomUUID } from "node:crypto";
import { inArray, sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createDb, sampleEmbeddings, samples, tenants } from "@weave-order/db";
import type { Db } from "@weave-order/db";
import { createKernel, errorChainMessage } from "../src/kernel";
import type { Kernel, KernelContext } from "../src/kernel";
import { weightSearchText } from "@weave-order/schema";
import type { WeightMeasurement } from "@weave-order/schema";
import type { ObjectBytes, ObjectHead, ObjectStorage } from "../src/platform/storage";
import { LocalStubEmbeddingProvider } from "../src/platform/embedding";
import type { DatabaseProbe } from "@weave-order/test-support";
import { probeDatabase } from "@weave-order/test-support";

/**
 * 内核集成测试：需要本地 PostgreSQL（docker compose up -d && pnpm db:migrate）。
 * 本地离线可跳过；CI 下库不可用直接失败（WAN-320）。
 */
const DATABASE_URL =
  process.env.DATABASE_URL ?? "postgres://weave:weave@localhost:5433/weave_order";

const HUMAN: KernelContext = { actor: { type: "HUMAN", id: "integration-human", role: "OWNER" } };
const AGENT: KernelContext = { actor: { type: "AGENT", id: "integration-agent" } };
const SYSTEM: KernelContext = { actor: { type: "SYSTEM", id: "kernel-it-bootstrap" } };

let database!: DatabaseProbe;
let db: Db | null = null;
const createdTenantIds: string[] = [];

beforeAll(async () => {
  database = await probeDatabase({
    envVar: "DATABASE_URL",
    label: "业务库 weave_order",
    url: DATABASE_URL,
    checkSql: "SELECT to_regclass('public.customer_contexts') IS NOT NULL AS exists",
    hint: "先 `docker compose up -d`，再跑 `pnpm db:migrate`",
  });
  if (database.available) db = createDb(DATABASE_URL).db;
});

afterAll(async () => {
  if (db && createdTenantIds.length > 0) {
    // 只清理本文件自建的租户数据，避免给共享库留垃圾
    await db.delete(sampleEmbeddings).where(inArray(sampleEmbeddings.tenantId, createdTenantIds));
    await db.delete(samples).where(inArray(samples.tenantId, createdTenantIds));
    // audit_log 是 append-only（DELETE 被触发器拒绝），不清理；行数随测试增长是预期行为。
    await db.delete(tenants).where(inArray(tenants.id, createdTenantIds));
  }
});

function kernelOf(): Kernel {
  if (!db) throw new Error("数据库不可用");
  return createKernel(db);
}

/**
 * 每个用例独立租户：以图搜图 / 参数找样的结果集只由本用例自己决定，
 * 不受并行测试文件往默认租户里写样品的影响（WAN-107）。
 */
async function isolatedTenant(id: string) {
  if (!db) throw new Error("数据库不可用");
  const owner = createKernel(db);
  const tenant = await owner.tenancy.createTenant(
    { slug: `it-search-${id}`, name: `Kernel IT ${id}`, casdoorOrg: `it-search-${id}` },
    SYSTEM,
  );
  createdTenantIds.push(tenant.id);
  return tenant;
}

/** 内存对象存储：图像向量索引要读原图字节，测试不能打真实网络。 */
class FakeStorage implements ObjectStorage {
  private readonly objects = new Map<string, { contentType: string; bytes: Buffer }>();

  seed(objectKey: string, bytes: Buffer, contentType = "image/jpeg"): void {
    this.objects.set(objectKey, { contentType, bytes });
  }

  put(objectKey: string, bytes: Buffer, contentType: string): Promise<void> {
    this.seed(objectKey, bytes, contentType);
    return Promise.resolve();
  }

  presignPut(): Promise<string> {
    return Promise.resolve("https://s3.test/upload");
  }

  signGet(objectKey: string): Promise<string> {
    return Promise.resolve(`https://signed.test/${objectKey}`);
  }

  head(objectKey: string): Promise<ObjectHead | null> {
    const object = this.objects.get(objectKey);
    return Promise.resolve(
      object ? { contentType: object.contentType, contentLength: object.bytes.length } : null,
    );
  }

  get(objectKey: string): Promise<ObjectBytes | null> {
    return Promise.resolve(this.objects.get(objectKey) ?? null);
  }

  delete(objectKey: string): Promise<void> {
    this.objects.delete(objectKey);
    return Promise.resolve();
  }
}

const suffix = () => `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`;

describe("确定性内核（集成）", () => {
  it("建客户：业务表与审计日志在同一事务写入", async (ctx) => {
    if (!database.require(ctx)) return;
    const kernel = kernelOf();
    const code = `IT-CUST-${suffix()}`;
    const customer = await kernel.customers.create({ code, name: "集成测试客户" }, HUMAN);

    const context = await kernel.customers.getContext(customer.id);
    expect(context.customerId).toBe(customer.id);
    expect(context.decisionDeltas).toEqual([]);

    const audit = await kernel.audit.list(5, customer.id);
    const record = audit.find(
      (row) => row.action === "CUSTOMER_CREATED" && row.entityId === customer.id,
    );
    expect(record).toBeDefined();
    expect(record?.actorType).toBe("HUMAN");
    expect(record?.after).toMatchObject({ code, name: "集成测试客户" });
  }, 20_000);

  it("客户编号重复：内核返回 KERNEL_REJECTED / CUSTOMER_CODE_EXISTS", async (ctx) => {
    if (!database.require(ctx)) return;
    const kernel = kernelOf();
    const code = `IT-DUP-${suffix()}`;
    await kernel.customers.create({ code, name: "第一次" }, HUMAN);
    await expect(kernel.customers.create({ code, name: "第二次" }, HUMAN)).rejects.toMatchObject({
      code: "KERNEL_REJECTED",
      details: { reason: "CUSTOMER_CODE_EXISTS" },
    });
  }, 20_000);

  it("建客户不填编号：服务端生成 CYYMMDD-NNNN，连续创建序号递增", async (ctx) => {
    if (!database.require(ctx)) return;
    const kernel = kernelOf();
    const first = await kernel.customers.createForHuman(
      { name: `自动编号-${suffix()}`, contactName: "联系人" },
      HUMAN,
    );
    const second = await kernel.customers.createForHuman(
      { name: `自动编号-${suffix()}`, contactName: "联系人" },
      HUMAN,
    );

    expect(first.code).toMatch(/^C\d{6}-\d{4,}$/);
    expect(second.code).not.toBe(first.code);
    const sequenceOf = (code: string) => Number(code.slice(code.indexOf("-") + 1));
    expect(sequenceOf(second.code)).toBeGreaterThan(sequenceOf(first.code));
  }, 20_000);

  it("建客户：显式编号重复返回 CUSTOMER_CODE_EXISTS（HTTP 映射 409）", async (ctx) => {
    if (!database.require(ctx)) return;
    const kernel = kernelOf();
    const code = `IT-HUMAN-DUP-${suffix()}`;
    await kernel.customers.createForHuman({ code, name: "第一次", contactName: "联系人" }, HUMAN);
    await expect(
      kernel.customers.createForHuman({ code, name: "第二次", contactName: "联系人" }, HUMAN),
    ).rejects.toMatchObject({
      code: "KERNEL_REJECTED",
      details: { reason: "CUSTOMER_CODE_EXISTS" },
    });
  }, 20_000);

  it("寄样单：智能体只能建 DRAFT，确认必须人类（铁律 #2）", async (ctx) => {
    if (!database.require(ctx)) return;
    const kernel = kernelOf();
    const id = suffix();
    const customer = await kernel.customers.create(
      { code: `IT-SHIP-C-${id}`, name: "寄样测试客户" },
      HUMAN,
    );
    const sample = await kernel.samples.create(
      { code: `IT-SHIP-S-${id}`, name: "测试面料", unit: "meter" },
      HUMAN,
    );

    const draft = await kernel.shipments.createDraft(
      {
        customerId: customer.id,
        items: [{ sampleId: sample.id, quantity: { value: 2.5, unit: "meter" } }],
      },
      AGENT,
    );
    expect(draft.status).toBe("DRAFT");
    expect(draft.items[0]?.quantity.value).toBe(2.5);

    await expect(kernel.shipments.confirm(draft.id, AGENT)).rejects.toMatchObject({
      code: "PERMISSION_DENIED",
    });

    const confirmed = await kernel.shipments.confirm(draft.id, HUMAN);
    expect(confirmed.status).toBe("CONFIRMED");
    expect(confirmed.confirmedBy).toBe(HUMAN.actor.id);

    await expect(kernel.shipments.confirm(draft.id, HUMAN)).rejects.toMatchObject({
      code: "KERNEL_REJECTED",
      details: { reason: "INVALID_STATE_TRANSITION" },
    });
  }, 20_000);

  it("报价：金额由内核整数计算，低于成本底线被拒", async (ctx) => {
    if (!database.require(ctx)) return;
    const kernel = kernelOf();
    const id = suffix();
    const customer = await kernel.customers.create(
      { code: `IT-Q-C-${id}`, name: "报价测试客户" },
      HUMAN,
    );
    const sample = await kernel.samples.create(
      {
        code: `IT-Q-S-${id}`,
        name: "报价面料",
        unit: "meter",
        costFloor: { amount: 1200, currency: "CNY" },
      },
      HUMAN,
    );

    const draft = await kernel.quotes.generateDraft(
      {
        customerId: customer.id,
        currency: "CNY",
        items: [
          {
            fabricSampleId: sample.id,
            quantity: { value: 120.5, unit: "meter" },
            unitPrice: { amount: 1500, currency: "CNY" },
          },
        ],
      },
      AGENT,
    );
    expect(draft.status).toBe("DRAFT");
    expect(draft.amountsComputedByKernel).toBe(true);
    expect(draft.items[0]?.lineTotal.amount).toBe(180750);
    expect(draft.total.amount).toBe(180750);

    await expect(
      kernel.quotes.generateDraft(
        {
          customerId: customer.id,
          currency: "CNY",
          items: [
            {
              fabricSampleId: sample.id,
              quantity: { value: 10, unit: "meter" },
              unitPrice: { amount: 800, currency: "CNY" },
            },
          ],
        },
        AGENT,
      ),
    ).rejects.toMatchObject({
      code: "KERNEL_REJECTED",
      details: { reason: "PRICE_BELOW_COST_FLOOR" },
    });

    await expect(kernel.quotes.confirmDraft(draft.id, AGENT)).rejects.toMatchObject({
      code: "PERMISSION_DENIED",
    });
  }, 20_000);

  it("找样 T-002：样品创建即建索引，参数匹配说明命中字段", async (ctx) => {
    if (!database.require(ctx)) return;
    const kernel = kernelOf();
    const id = suffix();
    const cotton = await kernel.samples.create(
      {
        code: `IT-SEARCH-C-${id}`,
        name: "高支棉测试面料",
        composition: "100% 棉",
        weight: { value: 220, unit: "gsm" },
        unit: "meter",
      },
      HUMAN,
    );
    await kernel.samples.create(
      {
        code: `IT-SEARCH-P-${id}`,
        name: "涤纶测试面料",
        composition: "100% polyester",
        unit: "meter",
      },
      HUMAN,
    );

    const bySpec = await kernel.search.searchBySpec({
      query: "高支棉测试面料",
      composition: "棉",
      limit: 10,
    });
    const hit = bySpec.matches.find((match) => match.sample.id === cotton.id);
    expect(hit).toBeDefined();
    expect(hit?.matchedOn).toContain("name");
    expect(hit?.score).toBeGreaterThan(0);
    expect(bySpec.matches.every((match) => match.sample.composition?.includes("棉"))).toBe(true);
  }, 20_000);

  it("找样 T-001：以图搜图在隔离数据集内返回确定性、降序且契约内的相似度", async (ctx) => {
    if (!database.require(ctx)) return;
    const tenant = await isolatedTenant(suffix());
    const storage = new FakeStorage();
    // 图片是标签字节而非真 JPEG：关掉服务端缩图，断言才稳定。
    const kernel = createKernel(db!, undefined, {
      tenantId: tenant.id,
      storage,
      imageEmbeddingMaxEdge: 0,
    });

    // 自建样品：结果集完全由本用例决定，不再与并行测试共享默认租户（WAN-107）。
    // S4 起以图找样比的是**图像**向量，因此每个样品必须真的挂一张图。
    const ownSampleIds = new Set<string>();
    const imageBytes = new Map<string, Buffer>();
    const createBatch = async (batch: string, count: number) => {
      for (let index = 0; index < count; index += 1) {
        const key = `tenant/${tenant.id}/samples/${randomUUID()}/${randomUUID()}.jpg`;
        const bytes = Buffer.from(`image-${batch}-${index}-${"x".repeat(64)}`);
        storage.seed(key, bytes);
        imageBytes.set(key, bytes);
        const sample = await kernel.samples.create(
          {
            code: `IT-IMG-${batch}-${index}`,
            name: `以图搜图样品 ${batch}-${index}`,
            composition: index % 2 === 0 ? "100% 棉" : "100% polyester",
            weight: { value: 200 + index, unit: "gsm" },
            unit: "meter",
            imageKeys: [key],
          },
          HUMAN,
        );
        ownSampleIds.add(sample.id);
      }
    };

    // 断言只看契约不变量：不锁浮点精确值、不锁具体排名。
    const assertContract = (result: Awaited<ReturnType<typeof kernel.search.searchByImage>>) => {
      expect(result.embeddingModel).toBe("local-stub-image-v1");
      expect(result.dimension).toBe(16);
      // stub 向量不携带视觉语义，必须如实标注（不允许冒充真实图搜图）。
      expect(result.semantic).toBe(false);
      expect(result.mode).toBe("image");
      expect(result.matches.length).toBeGreaterThan(0);
      expect(result.matches.length).toBeLessThanOrEqual(5);
      for (const match of result.matches) {
        expect(ownSampleIds.has(match.sample.id)).toBe(true);
        expect(match.score).toBeGreaterThanOrEqual(0);
        expect(match.score).toBeLessThanOrEqual(1);
        // 每条结果都要指出命中的是哪张图，且理由可核对。
        expect(match.matchedImageId).toBeTruthy();
        expect(match.reasons?.length ?? 0).toBeGreaterThan(0);
      }
      const scores = result.matches.map((match) => match.score);
      expect(scores).toEqual([...scores].sort((left, right) => right - left));
      return result.matches.map((match) => `${match.sample.id}:${match.score}`);
    };

    await createBatch("a", 8);
    const firstBytes = [...imageBytes.values()][0]!;
    const image = { mimeType: "image/jpeg", base64: firstBytes.toString("base64") };

    // 自召回：拿库里已有的某张图做查询，top-1 必须是它自己（同图同角度）。
    const first = await kernel.search.searchByImage(image, 5, 0);
    const firstSignature = assertContract(first);
    expect(firstSignature[0]?.startsWith([...ownSampleIds][0]!)).toBe(true);
    expect(first.matches[0]?.score).toBeCloseTo(1, 5);

    // 同租户、同一张图：两次调用必须完全一致（确定性）。
    const second = await kernel.search.searchByImage(image, 5, 0);
    expect(second.matches.map((match) => `${match.sample.id}:${match.score}`)).toEqual(
      firstSignature,
    );

    // 样品数量翻倍后，同一组断言仍然成立。
    await createBatch("b", 8);
    const doubledFirst = await kernel.search.searchByImage(image, 5, 0);
    assertContract(doubledFirst);
    const doubledSecond = await kernel.search.searchByImage(image, 5, 0);
    expect(doubledSecond.matches.map((match) => `${match.sample.id}:${match.score}`)).toEqual(
      doubledFirst.matches.map((match) => `${match.sample.id}:${match.score}`),
    );
  }, 60_000);

  it("报价：bigint 金额可以承载超过 int4 的单笔大单", async (ctx) => {
    if (!database.require(ctx)) return;
    const kernel = kernelOf();
    const id = suffix();
    const customer = await kernel.customers.create(
      { code: `IT-BIG-C-${id}`, name: "大单客户" },
      HUMAN,
    );
    const sample = await kernel.samples.create(
      {
        code: `IT-BIG-S-${id}`,
        name: "大单面料",
        unit: "meter",
        costFloor: { amount: 1200, currency: "CNY" },
      },
      HUMAN,
    );

    const draft = await kernel.quotes.generateDraft(
      {
        customerId: customer.id,
        currency: "CNY",
        items: [
          {
            fabricSampleId: sample.id,
            quantity: { value: 10, unit: "meter" },
            // 3000 万/米 × 10 米 = 3 亿分（300 万元），旧 int4 列会溢出
            unitPrice: { amount: 3_000_000_000, currency: "CNY" },
          },
        ],
      },
      AGENT,
    );
    expect(draft.total.amount).toBe(30_000_000_000);
    const reloaded = await kernel.quotes.get(draft.id);
    expect(reloaded.draft.total.amount).toBe(30_000_000_000);
  }, 20_000);

  it("找样 T-002 回归：LIKE 元字符按字面量匹配，matchedOn 与 SQL 语义一致", async (ctx) => {
    if (!database.require(ctx)) return;
    const kernel = kernelOf();
    const id = suffix();
    const percent = await kernel.samples.create(
      { code: `IT-LIKE-P-${id}`, name: "100%棉找样回归布", unit: "meter" },
      HUMAN,
    );
    const decoy = await kernel.samples.create(
      { code: `IT-LIKE-D-${id}`, name: "100 棉找样回归布", unit: "meter" },
      HUMAN,
    );
    const underscore = await kernel.samples.create(
      { code: `IT-LIKE-U-${id}`, name: "underscore_找样回归布", unit: "meter" },
      HUMAN,
    );
    const percentCode = await kernel.samples.create(
      { code: `SMP%REG-${id}`, name: "百分号编号回归布", unit: "meter" },
      HUMAN,
    );
    const plainCode = await kernel.samples.create(
      { code: `SMP-REG-${id}`, name: "普通编号回归布", unit: "meter" },
      HUMAN,
    );

    const fieldValue = (
      match: {
        sample: {
          code: string;
          name: string;
          composition: string | null;
          weight: WeightMeasurement | null;
        };
      },
      field: "code" | "name" | "composition" | "weight" | "semantic",
    ): string => {
      if (field === "semantic") return "";
      if (field === "code") return match.sample.code;
      if (field === "name") return match.sample.name;
      if (field === "composition") return match.sample.composition ?? "";
      return match.sample.weight ? weightSearchText(match.sample.weight) : "";
    };

    const queries = ["100%棉", "_", "SMP%"];
    for (const query of queries) {
      const result = await kernel.search.searchBySpec({ query, limit: 100 });
      for (const match of result.matches) {
        // 任何返回行都必须有非空 matchedOn，且每个命中字段确实字面包含关键词。
        expect(match.matchedOn.length).toBeGreaterThan(0);
        for (const field of match.matchedOn) {
          // 语义命中没有「字面包含」的复核语义（local-stub 下也不会产生）。
          if (field === "semantic") continue;
          expect(fieldValue(match, field).toLowerCase()).toContain(query.toLowerCase());
        }
      }
    }

    const byPercent = await kernel.search.searchBySpec({ query: "100%棉", limit: 100 });
    const percentIds = byPercent.matches.map((match) => match.sample.id);
    expect(percentIds).toContain(percent.id);
    expect(percentIds).not.toContain(decoy.id);
    expect(byPercent.matches.length).toBeGreaterThan(0);

    const byUnderscore = await kernel.search.searchBySpec({ query: "_", limit: 100 });
    expect(byUnderscore.matches.map((match) => match.sample.id)).toContain(underscore.id);

    const byCode = await kernel.search.searchBySpec({ query: "SMP%", limit: 100 });
    const codeIds = byCode.matches.map((match) => match.sample.id);
    expect(codeIds).toContain(percentCode.id);
    expect(codeIds).not.toContain(plainCode.id);
  }, 20_000);

  it("找样 T-002 回归：成分 + 克重组合按词元匹配，不再整串 0 结果（WAN-160 C）", async (ctx) => {
    if (!database.require(ctx)) return;
    // 隔离租户 + local-stub：结果集只由本用例决定，语义分支不参与（哈希分数无意义）。
    const tenant = await isolatedTenant(suffix());
    const kernel = createKernel(db!, new LocalStubEmbeddingProvider(), { tenantId: tenant.id });
    const id = suffix();
    const target = await kernel.samples.create(
      {
        code: `IT-COMBO-${id}`,
        name: "组合检索回归布",
        composition: "100%聚酯纤维",
        weight: { value: 150, unit: "gsm" },
        unit: "meter",
      },
      HUMAN,
    );
    const decoy = await kernel.samples.create(
      {
        code: `IT-COMBO-D-${id}`,
        name: "同克重异成分回归布",
        composition: "100%棉",
        weight: { value: 150, unit: "gsm" },
        unit: "meter",
      },
      HUMAN,
    );

    for (const query of ["聚酯纤维 150g", "聚酯纤维150g"]) {
      const result = await kernel.search.searchBySpec({ query, limit: 20 });
      const ids = result.matches.map((match) => match.sample.id);
      expect(ids).toContain(target.id);
      expect(ids).not.toContain(decoy.id);
      const hit = result.matches.find((match) => match.sample.id === target.id);
      expect(hit?.matchedOn).toEqual(expect.arrayContaining(["composition", "weight"]));
    }
  }, 20_000);

  it("审计日志：数据库层面禁止 UPDATE / DELETE", async (ctx) => {
    if (!database.require(ctx)) return;
    const kernel = kernelOf();
    const latest = await kernel.audit.list(1);
    const target = latest[0];
    expect(target).toBeDefined();
    const failure = await db!
      .execute(sql`UPDATE audit_log SET actor_id = 'tampered' WHERE seq = ${target!.seq}`)
      .then(
        () => null,
        (error: unknown) => error,
      );
    expect(failure).not.toBeNull();
    expect(errorChainMessage(failure)).toContain("append-only");
  }, 20_000);
});
