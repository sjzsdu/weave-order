import { readMigrationFiles } from "drizzle-orm/migrator";
import type { MigrationMeta } from "drizzle-orm/migrator";
import type { Pool, PoolClient } from "pg";

/**
 * 必须「单独成事务」的迁移标记。
 *
 * PostgreSQL 规定：同一个事务里刚 `ALTER TYPE ... ADD VALUE` 加进去的枚举值不能被使用
 * （报 `unsafe use of new value "X" of enum type Y`）。顶层使用（`INSERT ... VALUES ('X')`、
 * `WHERE event = 'X'`）没问题，但**需要存下来、以后再求值**的表达式——索引谓词、CHECK 约束——
 * 属于「非顶层」上下文，会当场被拒。
 *
 * drizzle-orm 0.45.4 的 `migrate()` 把**所有**待应用迁移放进同一个事务（见 packages/db/README.md
 * 的「机制事实」），所以「加枚举值」与「用新值建索引」放进同一批迁移必然撞墙。
 *
 * 本仓库的做法：给需要先落地的那个迁移文件打上这个标记，先把它**单独提交**，
 * 再继续跑其余迁移。记录的 hash 与 `when` 与 drizzle 自己算的完全一致，
 * 因此迁移水位与 `pnpm db:check` 的验收口径不受影响。
 */
export const SEPARATE_TRANSACTION_MARKER = "-- @separate-transaction";

const MIGRATIONS_SCHEMA = "drizzle";
const MIGRATIONS_TABLE = "__drizzle_migrations";

/** 这条迁移是否要求自己单独成一个事务。 */
function isSeparateTransaction(meta: MigrationMeta): boolean {
  return meta.sql.some((statement) => statement.includes(SEPARATE_TRANSACTION_MARKER));
}

/** 迁移记录表：与 drizzle 自己的建表语句一致（drizzle 侧用的是 CREATE TABLE IF NOT EXISTS）。 */
async function ensureMigrationsTable(client: PoolClient): Promise<void> {
  await client.query(`CREATE SCHEMA IF NOT EXISTS ${MIGRATIONS_SCHEMA}`);
  await client.query(
    `CREATE TABLE IF NOT EXISTS ${MIGRATIONS_SCHEMA}."${MIGRATIONS_TABLE}" (` +
      "id SERIAL PRIMARY KEY, hash text NOT NULL, created_at bigint)",
  );
}

/**
 * 已应用水位：`drizzle.__drizzle_migrations` 里 created_at 的最大值。
 *
 * 与 drizzle 的重放判定同口径（journal 条目 `when > max(created_at)` 才重放），
 * `hash` 只写入、不参与判定。
 */
async function readWatermark(client: PoolClient): Promise<number> {
  const applied = await client.query<{ created_at: string }>(
    `SELECT created_at FROM ${MIGRATIONS_SCHEMA}."${MIGRATIONS_TABLE}" ` +
      "ORDER BY created_at DESC LIMIT 1",
  );
  return applied.rows[0] ? Number(applied.rows[0].created_at) : Number.NEGATIVE_INFINITY;
}

/** 一个事务里跑完一批迁移，并写入它们的记录。 */
async function applyBatch(client: PoolClient, batch: MigrationMeta[]): Promise<void> {
  if (batch.length === 0) return;
  await client.query("BEGIN");
  try {
    for (const meta of batch) {
      for (const statement of meta.sql) {
        if (statement.trim().length === 0) continue;
        await client.query(statement);
      }
      await client.query(
        `INSERT INTO ${MIGRATIONS_SCHEMA}."${MIGRATIONS_TABLE}" (hash, created_at) VALUES ($1, $2)`,
        [meta.hash, meta.folderMillis],
      );
    }
    await client.query("COMMIT");
  } catch (error) {
    await client.query("ROLLBACK");
    throw error;
  }
}

/**
 * 应用整个迁移集。
 *
 * 事务边界与 drizzle 一致：**没有标记的迁移仍然整批跑在一个事务里**（要么全成、要么全回滚，
 * 存量迁移的原子性不变）；只有打了 `-- @separate-transaction` 标记的那一条被单独提交，
 * 它后面的迁移另起一个事务——这正是 PostgreSQL 要求「新枚举值先提交、后使用」的地方。
 *
 * 顺序严格按 journal：标记迁移的前序迁移先整批落地，标记迁移再单独提交，
 * 其后的迁移再整批落地。因此在**空库**上跑也是对的（不会出现「先跳到后面的迁移、
 * 把前面的跳过去」）。
 */
export async function applyMigrations(
  pool: Pool,
  migrationsFolder: string,
): Promise<{ separateTransactionMigrations: number }> {
  const metas = readMigrationFiles({ migrationsFolder });
  const client = await pool.connect();
  try {
    await ensureMigrationsTable(client);
    const watermark = await readWatermark(client);

    let separateTransactionMigrations = 0;
    let batch: MigrationMeta[] = [];
    const flush = async (): Promise<void> => {
      if (batch.length === 0) return;
      await applyBatch(client, batch);
      batch = [];
    };

    for (const meta of metas) {
      if (meta.folderMillis <= watermark) continue; // 已应用过
      if (isSeparateTransaction(meta)) {
        await flush();
        await applyBatch(client, [meta]);
        separateTransactionMigrations += 1;
        continue;
      }
      batch.push(meta);
    }
    await flush();

    return { separateTransactionMigrations };
  } finally {
    client.release();
  }
}
