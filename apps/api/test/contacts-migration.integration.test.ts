import { mkdtemp, mkdir, readFile, rm, writeFile, copyFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { Pool } from "pg";
import { describe, expect, it } from "vitest";
import { applyMigrations, createDb } from "@weave-order/db";

/**
 * 真正的升级测试（WAN-177）：在一个临时库里先跑到 0025，写入一条只有旧三列的客户，
 * 再用 PR 头的完整迁移集升级，断言 0026 的回填把老客户变成一条主联系人。
 *
 * 为什么不能只测迁移文件里的 SQL：读路径已经切到 `customer_contacts`，
 * 回填一旦从迁移里丢失，老客户就会在界面上「没有联系人」。
 * 这里验证的是迁移执行本身，而不是测试自己抄的一段 SQL。
 */
const BASE_URL = process.env.DATABASE_URL ?? "postgres://weave:weave@localhost:5433/weave_order";
const DRIZZLE_DIR = path.resolve(process.cwd(), "../../packages/db/drizzle");

function databaseUrlFor(name: string): string {
  const url = new URL(BASE_URL);
  url.pathname = `/${name}`;
  return url.toString();
}

/**
 * 等到服务端看不到该库的后端连接，再去 DROP。
 *
 * 为什么必须等：pg-pool 的 `end()` 不等 socket 真正关闭——它把客户端从池里摘掉
 * 之后就直接 resolve，Terminate 报文还在路上（实测空窗约 7ms，CI 机器上更宽）。
 * 紧接着的 `DROP DATABASE ... WITH (FORCE)` 会把仍在关闭的后端连接踢掉，服务端
 * 回 57P01，pg 把它抛成 Pool 的 'error' 事件。没有监听器时这就是进程级
 * unhandled error，会打断整条 verify 作业，让全绿的套件随机变红（WAN-308）。
 *
 * 这里用服务端视角确认「后端连接确实没了」，之后的 FORCE 就踢不到任何人。
 */
async function waitForNoBackends(admin: Pool, dbName: string, timeoutMs = 10_000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    try {
      const { rows } = await admin.query<{ n: number }>(
        "SELECT count(*)::int AS n FROM pg_stat_activity WHERE datname = $1",
        [dbName],
      );
      if ((rows[0]?.n ?? 0) === 0) return;
    } catch {
      // admin 连接本身有问题就交回 DROP ... WITH (FORCE) 兜底，不让收尾再抛。
      return;
    }
    if (Date.now() >= deadline) return;
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
}

describe("0026 迁移：存量联系人回填（升级）", () => {
  it("从 0025 升级到 PR 头后，老客户已有主联系人且手机号归一化保留前导 +", async (ctx) => {
    const admin = new Pool({ connectionString: BASE_URL, connectionTimeoutMillis: 1500, max: 1 });
    // admin 是裸 Pool（不走 createDb），自己兜住「服务端终止连接」：它同样可能
    // 在收尾期收到 57P01，没有监听器时就是进程级 unhandled error。
    admin.on("error", (error) => {
      const code = (error as { code?: string }).code ?? "-";
      console.warn(`[contacts-migration] admin 连接池错误（${code}）：${error.message}`);
    });
    try {
      await admin.query("SELECT 1");
    } catch {
      await admin.end();
      ctx.skip();
      return;
    }

    const dbName = `weave_upg_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 6)}`;
    const scratch = await mkdtemp(path.join(tmpdir(), "weave-mig-"));
    const baselineDir = path.join(scratch, "baseline");
    let tempPool: Pool | null = null;
    try {
      try {
        await admin.query(`CREATE DATABASE "${dbName}"`);
      } catch {
        // 没有建库权限的共享实例：跳过而不是把测试变成环境红灯。
        ctx.skip();
        return;
      }

      // 1) 基线与完整迁移目录：基线只保留 idx <= 25 的条目。
      const journalPath = path.join(DRIZZLE_DIR, "meta", "_journal.json");
      const journal = JSON.parse(await readFile(journalPath, "utf8")) as {
        entries: Array<{ idx: number; tag: string }>;
      };
      for (const dir of [baselineDir, path.join(scratch, "head")]) {
        await mkdir(path.join(dir, "meta"), { recursive: true });
      }
      const baselineEntries = journal.entries.filter((entry) => entry.idx <= 25);
      await writeFile(
        path.join(baselineDir, "meta", "_journal.json"),
        JSON.stringify({ ...journal, entries: baselineEntries }, null, 2),
      );
      for (const entry of baselineEntries) {
        await copyFile(
          path.join(DRIZZLE_DIR, `${entry.tag}.sql`),
          path.join(baselineDir, `${entry.tag}.sql`),
        );
      }
      for (const entry of journal.entries) {
        await copyFile(
          path.join(DRIZZLE_DIR, `${entry.tag}.sql`),
          path.join(scratch, "head", `${entry.tag}.sql`),
        );
      }
      await copyFile(journalPath, path.join(scratch, "head", "meta", "_journal.json"));

      // 2) 基线库：只到 0025。
      // createDb 已经给池注册了 'error' 监听器，所以这里即使服务端在收尾期
      // 终止了连接，也只会记录，不会变成进程级 unhandled error（WAN-308）。
      const baselineHandle = createDb(databaseUrlFor(dbName));
      tempPool = baselineHandle.pool;
      // 走仓库自己的迁移入口（applyMigrations）：它会先把标记了
      // `-- @separate-transaction` 的迁移单独提交，再跑 drizzle 的批次。
      // 直接调 drizzle 的 migrate() 会把「加枚举值」与「用新值建索引」
      // 塞进同一个事务，撞 PostgreSQL 的限制（unsafe use of new value）。
      await applyMigrations(baselineHandle.pool, baselineDir);

      const tenantId = "00000000-0000-4000-8000-00000000a177";
      const customerId = "00000000-0000-4000-8000-00000000c177";
      await tempPool.query(`INSERT INTO tenants (id, slug, name) VALUES ($1, $2, $3)`, [
        tenantId,
        "upgrade-legacy",
        "升级前的老公司",
      ]);
      await tempPool.query(
        `INSERT INTO customers (id, tenant_id, code, name, contact_name, contact_phone, contact_email)
           VALUES ($1, $2, $3, $4, $5, $6, $7)`,
        [
          customerId,
          tenantId,
          "CT-LEGACY",
          "老客户",
          "老周",
          "+86 138 0000 1111",
          "zhou@legacy.test",
        ],
      );
      // 第二条老数据：没有 name，只有手机号，验证名称兜底与前导 + 之外的归一化。
      const fallbackCustomerId = "00000000-0000-4000-8000-00000000c178";
      await tempPool.query(
        `INSERT INTO customers (id, tenant_id, code, name, contact_phone)
           VALUES ($1, $2, $3, $4, $5)`,
        [fallbackCustomerId, tenantId, "CT-EMPTY-NAME", "只有手机号的客户", "021-5555 6666"],
      );

      // 3) 升级到 PR 头：0026 回填 + 0027 分区。
      await applyMigrations(baselineHandle.pool, path.join(scratch, "head"));

      const contacts = await tempPool.query<{
        name: string;
        phone: string;
        phone_normalized: string;
        email: string;
        is_primary: boolean;
      }>(
        `SELECT name, phone, phone_normalized, email, is_primary
             FROM customer_contacts WHERE customer_id = $1`,
        [customerId],
      );
      expect(contacts.rows).toHaveLength(1);
      expect(contacts.rows[0]).toMatchObject({
        name: "老周",
        phone: "+86 138 0000 1111",
        phone_normalized: "+8613800001111",
        email: "zhou@legacy.test",
        is_primary: true,
      });

      // 名称缺失时兜底「主要联系人」，手机号归一化去掉分隔符。
      const fallback = await tempPool.query<{ name: string; phone_normalized: string }>(
        `SELECT name, phone_normalized FROM customer_contacts
            WHERE customer_id = $1`,
        [fallbackCustomerId],
      );
      expect(fallback.rows[0]).toEqual({ name: "主要联系人", phone_normalized: "02155556666" });
    } finally {
      // 收尾顺序：先把临时库的池关掉，并等后端连接真的消失，再 DROP。
      // 顺序反了就会让 DROP ... WITH (FORCE) 踢到仍在关闭的连接 → 57P01。
      await tempPool?.end().catch(() => undefined);
      await waitForNoBackends(admin, dbName);
      await admin.query(`DROP DATABASE IF EXISTS "${dbName}" WITH (FORCE)`).catch(() => undefined);
      await admin.end().catch(() => undefined);
      await rm(scratch, { recursive: true, force: true });
    }
  }, 120_000);
});
