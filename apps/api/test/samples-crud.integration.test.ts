import { randomUUID } from "node:crypto";
import { Pool } from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createDb, openTenantSession } from "@weave-order/db";
import type { Db } from "@weave-order/db";
import { createKernel } from "../src/kernel";
import type { KernelContext } from "../src/kernel";
import { isKernelError } from "../src/kernel";
import type { ObjectBytes, ObjectHead, ObjectStorage } from "../src/platform/storage";

/**
 * 样品 CRUD / 图墙分页 / 图片排序的真实 PG 契约。
 *
 * 对象存储用假实现：只验证「key 归属 + HEAD 元信息」这一段逻辑，
 * 不依赖本地 MinIO 是否在跑（上传链路由 media-upload.test 覆盖）。
 */
const OWNER_URL = process.env.DATABASE_URL ?? "postgres://weave:weave@localhost:5433/weave_order";
const APP_URL =
  process.env.APP_DATABASE_URL ?? "postgres://weave_app:weave_app@localhost:5433/weave_order";

const SYSTEM: KernelContext = { actor: { type: "SYSTEM", id: "samples-it-bootstrap" } };
const OWNER: KernelContext = { actor: { type: "HUMAN", id: "samples-it-owner", role: "OWNER" } };
const MANAGER: KernelContext = {
  actor: { type: "HUMAN", id: "samples-it-manager", role: "MANAGER" },
};
const SAMPLE_ADMIN: KernelContext = {
  actor: { type: "HUMAN", id: "samples-it-sample-admin", role: "SAMPLE_ADMIN" },
};
const SALES: KernelContext = { actor: { type: "HUMAN", id: "samples-it-sales", role: "SALES" } };
const VIEWER: KernelContext = {
  actor: { type: "HUMAN", id: "samples-it-viewer", role: "VIEWER" },
};

class FakeStorage implements ObjectStorage {
  readonly heads = new Map<string, ObjectHead>();

  seed(objectKey: string, byteSize = 2048, contentType = "image/jpeg"): void {
    this.heads.set(objectKey, { contentType, contentLength: byteSize });
  }

  put(objectKey: string, bytes: Buffer, contentType: string): Promise<void> {
    this.seed(objectKey, bytes.length, contentType);
    return Promise.resolve();
  }

  presignPut(): Promise<string> {
    return Promise.resolve("https://s3.test/upload");
  }

  signGet(objectKey: string): Promise<string> {
    return Promise.resolve(`https://signed.test/${objectKey}`);
  }

  head(objectKey: string): Promise<ObjectHead | null> {
    return Promise.resolve(this.heads.get(objectKey) ?? null);
  }

  get(objectKey: string): Promise<ObjectBytes | null> {
    const head = this.heads.get(objectKey);
    if (!head) return Promise.resolve(null);
    return Promise.resolve({
      contentType: head.contentType ?? "image/jpeg",
      bytes: Buffer.from([0xff, 0xd8, 0xff]),
    });
  }

  delete(): Promise<void> {
    return Promise.resolve();
  }
}

const storage = new FakeStorage();
const appPool = new Pool({ connectionString: APP_URL, connectionTimeoutMillis: 1500, max: 3 });
let ownerPool: Pool | null = null;
let ownerDb: Db | null = null;
let available = false;
const createdTenants: string[] = [];
const suffix = () => `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`;

beforeAll(async () => {
  ownerPool = new Pool({ connectionString: OWNER_URL, connectionTimeoutMillis: 1500, max: 3 });
  try {
    const probe = await ownerPool.query<{ exists: boolean }>(
      "SELECT to_regclass('public.sample_images') IS NOT NULL AND EXISTS (SELECT 1 FROM pg_roles WHERE rolname='weave_app') AS exists",
    );
    available = probe.rows[0]?.exists === true;
    if (available) ownerDb = createDb(OWNER_URL).db;
  } catch {
    available = false;
  }
});

afterAll(async () => {
  if (ownerPool && available && createdTenants.length > 0) {
    await ownerPool.query("DELETE FROM sample_images WHERE tenant_id = ANY($1::uuid[])", [
      createdTenants,
    ]);
    await ownerPool.query("DELETE FROM sample_embeddings WHERE tenant_id = ANY($1::uuid[])", [
      createdTenants,
    ]);
    await ownerPool.query("DELETE FROM samples WHERE tenant_id = ANY($1::uuid[])", [
      createdTenants,
    ]);
    await ownerPool.query("DELETE FROM memberships WHERE tenant_id = ANY($1::uuid[])", [
      createdTenants,
    ]);
    await ownerPool.query("DELETE FROM tenants WHERE id = ANY($1::uuid[])", [createdTenants]);
  }
  await ownerPool?.end();
  await appPool.end();
});

async function bootstrapTenant(label: string): Promise<string> {
  if (!ownerDb) throw new Error("数据库不可用");
  const kernel = createKernel(ownerDb);
  const tenant = await kernel.tenancy.createTenant(
    {
      slug: `samples-${label}-${suffix()}`,
      name: `Samples IT ${label}`,
      casdoorOrg: `org-${label}`,
    },
    SYSTEM,
  );
  createdTenants.push(tenant.id);
  return tenant.id;
}

async function tenantKernel(tenantId: string) {
  const session = await openTenantSession(appPool, tenantId);
  return {
    session,
    kernel: createKernel(session.db, undefined, { tenantId, storage }),
  };
}

function imageKey(tenantId: string, scope: "uploads" | "samples", sampleId?: string): string {
  const folder = scope === "samples" && sampleId ? `samples/${sampleId}` : "uploads";
  return `tenant/${tenantId}/${folder}/${randomUUID()}.jpg`;
}

describe("样品 CRUD 与图墙", () => {
  it("创建返回完整读模型，写审计在账本里", async (ctx) => {
    if (!available) ctx.skip();
    const tenantId = await bootstrapTenant("create");
    const { session, kernel } = await tenantKernel(tenantId);
    try {
      const sample = await kernel.samples.create(
        {
          code: `IT-${suffix()}`,
          name: "32S 精梳棉汗布",
          composition: "100% 棉",
          category: "针织",
          weight: { value: 220, unit: "gsm" },
          unit: "meter",
          costFloor: { amount: 1420, currency: "CNY" },
        },
        OWNER,
      );
      expect(sample.code).toContain("IT-");
      expect(sample.costFloor).toEqual({ amount: 1420, currency: "CNY" });

      const audit = await kernel.audit.list(5, sample.id);
      expect(audit[0]?.action).toBe("SAMPLE_CREATED");
    } finally {
      await session.release();
    }
  });

  it("分档价：创建可读，更新整组替换 / 清空", async (ctx) => {
    if (!available) ctx.skip();
    const tenantId = await bootstrapTenant("tiers");
    const { session, kernel } = await tenantKernel(tenantId);
    try {
      const sample = await kernel.samples.create(
        {
          code: `PT-${suffix()}`,
          name: "分档价面料",
          unit: "meter",
          priceTiers: [
            { minQuantity: 100, unitPrice: { amount: 2500, currency: "CNY" } },
            { minQuantity: 500, unitPrice: { amount: 2200, currency: "CNY" } },
          ],
        },
        OWNER,
      );
      expect(sample.priceTiers).toHaveLength(2);
      expect(sample.priceTiers?.[1]?.unitPrice.amount).toBe(2200);

      const updated = await kernel.samples.update(
        sample.id,
        { priceTiers: [{ minQuantity: 300, unitPrice: { amount: 2000, currency: "CNY" } }] },
        OWNER,
      );
      expect(updated.priceTiers).toHaveLength(1);

      const cleared = await kernel.samples.update(sample.id, { priceTiers: [] }, OWNER);
      expect(cleared.priceTiers ?? []).toEqual([]);
    } finally {
      await session.release();
    }
  });

  it("重复编码拒绝，错误原因是 SAMPLE_CODE_EXISTS", async (ctx) => {
    if (!available) ctx.skip();
    const tenantId = await bootstrapTenant("dup");
    const { session, kernel } = await tenantKernel(tenantId);
    try {
      const code = `DUP-${suffix()}`;
      await kernel.samples.create({ code, name: "重复编码样品", unit: "meter" }, OWNER);
      await expect(
        kernel.samples.create({ code, name: "另一个同名编码", unit: "meter" }, OWNER),
      ).rejects.toMatchObject({
        code: "KERNEL_REJECTED",
        details: { reason: "SAMPLE_CODE_EXISTS" },
      });
    } finally {
      await session.release();
    }
  });

  it("sales / viewer 无写权限，sales 读到的成本底线被裁剪", async (ctx) => {
    if (!available) ctx.skip();
    const tenantId = await bootstrapTenant("roles");
    const { session, kernel } = await tenantKernel(tenantId);
    try {
      await expect(
        kernel.samples.create({ code: `R-${suffix()}`, name: "销售不能建", unit: "meter" }, SALES),
      ).rejects.toSatisfy(
        (error: unknown) => isKernelError(error) && error.code === "PERMISSION_DENIED",
      );
      await expect(
        kernel.samples.create({ code: `V-${suffix()}`, name: "访客不能建", unit: "meter" }, VIEWER),
      ).rejects.toMatchObject({ code: "PERMISSION_DENIED" });

      const sample = await kernel.samples.create(
        {
          code: `C-${suffix()}`,
          name: "成本可见性",
          unit: "meter",
          costFloor: { amount: 999, currency: "CNY" },
        },
        OWNER,
      );
      await expect(kernel.samples.archive(sample.id, SALES)).rejects.toMatchObject({
        code: "PERMISSION_DENIED",
      });
      const page = await kernel.samples.listPage({}, SALES);
      expect(page.samples[0]?.costFloor).toBeNull();
      // SAMPLE_ADMIN 同时是写角色：必须能看到成本底线，否则编辑器会把 null 回写。
      const adminPage = await kernel.samples.listPage({}, SAMPLE_ADMIN);
      expect(adminPage.samples[0]?.costFloor).toEqual({ amount: 999, currency: "CNY" });
      const ownerPage = await kernel.samples.listPage({}, OWNER);
      expect(ownerPage.samples[0]?.costFloor).toEqual({ amount: 999, currency: "CNY" });
    } finally {
      await session.release();
    }
  });

  it("每个可写角色编辑样品后成本底线都保持不变（权限矩阵交叉项）", async (ctx) => {
    if (!available) ctx.skip();
    const tenantId = await bootstrapTenant("cost-matrix");
    const { session, kernel } = await tenantKernel(tenantId);
    try {
      for (const [label, ctxRole] of [
        ["OWNER", OWNER],
        ["MANAGER", MANAGER],
        ["SAMPLE_ADMIN", SAMPLE_ADMIN],
      ] as const) {
        const sample = await kernel.samples.create(
          {
            code: `COST-${label}-${suffix()}`,
            name: "成本矩阵",
            unit: "meter",
            costFloor: { amount: 1420, currency: "CNY" },
          },
          OWNER,
        );
        await kernel.samples.update(sample.id, { name: `成本矩阵 ${label} 改名` }, ctxRole);
        const after = await kernel.samples.getById(sample.id, ctxRole.actor.role);
        expect(after.costFloor, `${label} 编辑后成本底线不能丢`).toEqual({
          amount: 1420,
          currency: "CNY",
        });
      }
    } finally {
      await session.release();
    }
  });

  it("120 个样品时游标分页能取到第 101~120 个（不再被 limit 100 截断）", async (ctx) => {
    if (!available) ctx.skip();
    const tenantId = await bootstrapTenant("page");
    const { session, kernel } = await tenantKernel(tenantId);
    try {
      const prefix = `PG-${suffix()}`;
      for (let index = 0; index < 120; index += 1) {
        await kernel.samples.create(
          {
            code: `${prefix}-${String(index + 1).padStart(3, "0")}`,
            name: `分页样品 ${index + 1}`,
            unit: "meter",
          },
          OWNER,
        );
      }
      const seen = new Set<string>();
      let cursor: string | null = null;
      let pages = 0;
      let total = 0;
      do {
        const page = await kernel.samples.listPage({ cursor, limit: 50 }, OWNER);
        total = page.total;
        for (const sample of page.samples) {
          expect(seen.has(sample.id)).toBe(false);
          seen.add(sample.id);
        }
        pages += 1;
        cursor = page.nextCursor;
      } while (cursor && pages < 10);
      expect(total).toBe(120);
      expect(seen.size).toBe(120);
      expect(pages).toBe(3);
    } finally {
      await session.release();
    }
  }, 60_000);

  it("图片按 sortOrder 排序，有且仅有一张主图；主图切换不撞唯一索引", async (ctx) => {
    if (!available) ctx.skip();
    const tenantId = await bootstrapTenant("images");
    const { session, kernel } = await tenantKernel(tenantId);
    try {
      const sample = await kernel.samples.create(
        { code: `IMG-${suffix()}`, name: "图片排序", unit: "meter" },
        OWNER,
      );
      const keys = [
        imageKey(tenantId, "samples", sample.id),
        imageKey(tenantId, "samples", sample.id),
        imageKey(tenantId, "samples", sample.id),
      ];
      for (const key of keys) storage.seed(key);

      await kernel.samples.update(sample.id, { imageKeys: keys, primaryImageKey: keys[0] }, OWNER);
      let rows = await kernel.sampleImages.listForSample(sample.id);
      expect(rows.map((row) => row.objectKey)).toEqual(keys);
      expect(rows.filter((row) => row.isPrimary)).toHaveLength(1);
      expect(rows.find((row) => row.isPrimary)?.objectKey).toBe(keys[0]);

      // 整组倒序 + 换主图：先清后设，不能触发 sample_images_primary_per_sample_idx。
      const reversed = [rows[2]!, rows[1]!, rows[0]!];
      await kernel.samples.update(
        sample.id,
        {
          imageIds: reversed.map((row) => row.id),
          primaryImageId: reversed[0]!.id,
        },
        OWNER,
      );
      rows = await kernel.sampleImages.listForSample(sample.id);
      expect(rows.map((row) => row.objectKey)).toEqual([keys[2], keys[1], keys[0]]);
      expect(rows.filter((row) => row.isPrimary)).toHaveLength(1);
      expect(rows[0]?.isPrimary).toBe(true);

      // 只设主图，不动顺序。
      await kernel.samples.update(sample.id, { primaryImageId: rows[2]!.id }, OWNER);
      rows = await kernel.sampleImages.listForSample(sample.id);
      expect(rows.find((row) => row.isPrimary)?.id).toBe(rows[2]!.id);

      // confirm 直接挂第一张图时必须自动成为主图，移动端「拍照建样」不走 PATCH。
      const fresh = await kernel.samples.create(
        { code: `IMG-FIRST-${suffix()}`, name: "首图即主图", unit: "meter" },
        OWNER,
      );
      const firstKey = imageKey(tenantId, "samples", fresh.id);
      storage.seed(firstKey);
      const attached = await kernel.sampleImages.attach(
        {
          sampleId: fresh.id,
          objectKey: firstKey,
          variant: "primary",
          isPrimary: false,
          mimeType: "image/jpeg",
          byteSize: 2048,
        },
        OWNER,
      );
      expect(attached.isPrimary).toBe(true);
    } finally {
      await session.release();
    }
  });

  it("key 不属于本租户时拒绝挂载", async (ctx) => {
    if (!available) ctx.skip();
    const tenantId = await bootstrapTenant("keyguard");
    const { session, kernel } = await tenantKernel(tenantId);
    try {
      const foreign = `tenant/${randomUUID()}/uploads/${randomUUID()}.jpg`;
      storage.seed(foreign);
      await expect(
        kernel.samples.create(
          { code: `KEY-${suffix()}`, name: "跨租户 key", unit: "meter", imageKeys: [foreign] },
          OWNER,
        ),
      ).rejects.toMatchObject({ code: "KERNEL_REJECTED" });
      const page = await kernel.samples.listPage({ query: `KEY-${suffix()}` }, OWNER);
      expect(page.samples).toHaveLength(0);
    } finally {
      await session.release();
    }
  });

  it("归档是软删：状态变 ARCHIVED，默认列表不再返回", async (ctx) => {
    if (!available) ctx.skip();
    const tenantId = await bootstrapTenant("archive");
    const { session, kernel } = await tenantKernel(tenantId);
    try {
      const sample = await kernel.samples.create(
        { code: `ARC-${suffix()}`, name: "归档样品", unit: "meter" },
        OWNER,
      );
      await kernel.samples.archive(sample.id, OWNER);
      const active = await kernel.samples.listPage({}, OWNER);
      expect(active.samples.find((entry) => entry.id === sample.id)).toBeUndefined();
      const archived = await kernel.samples.listPage({ status: "ARCHIVED" }, OWNER);
      expect(archived.samples.some((entry) => entry.id === sample.id)).toBe(true);
      const audit = await kernel.audit.list(5, sample.id);
      expect(audit[0]?.action).toBe("SAMPLE_ARCHIVED");

      // 重复归档是幂等的：不重复写审计。
      const again = await kernel.samples.archive(sample.id, OWNER);
      expect(again.status).toBe("ARCHIVED");
      const audits = await kernel.audit.list(20, sample.id);
      expect(audits.filter((entry) => entry.action === "SAMPLE_ARCHIVED")).toHaveLength(1);
    } finally {
      await session.release();
    }
  });

  it("品类筛选选项跟随状态：归档专属品类不出现在在售筛选器", async (ctx) => {
    if (!available) ctx.skip();
    const tenantId = await bootstrapTenant("categories");
    const { session, kernel } = await tenantKernel(tenantId);
    try {
      await kernel.samples.create(
        { code: `CAT-A-${suffix()}`, name: "在售品类", unit: "meter", category: "针织" },
        OWNER,
      );
      const archived = await kernel.samples.create(
        { code: `CAT-B-${suffix()}`, name: "归档品类", unit: "meter", category: "归档专属" },
        OWNER,
      );
      await kernel.samples.archive(archived.id, OWNER);

      const active = await kernel.samples.listPage({ status: "ACTIVE" }, OWNER);
      expect(active.categories).toContain("针织");
      expect(active.categories).not.toContain("归档专属");

      const archivedPage = await kernel.samples.listPage({ status: "ARCHIVED" }, OWNER);
      expect(archivedPage.categories).toContain("归档专属");
    } finally {
      await session.release();
    }
  }, 30_000);
});
