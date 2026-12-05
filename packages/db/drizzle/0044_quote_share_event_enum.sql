-- 分享事实枚举扩展（C-001 v5）：追加 GENERATED / COPIED / SENT。
--
-- 只追加：既有 5 类事件不改名、不删除，历史行不回填——事实缺失即不计。
-- COPIED / SENT 目前仍是计划态（接口待 ui 增量后启用），先占枚举位。
--
-- 为什么单独一个迁移：PostgreSQL 规定「同一个事务里刚 ADD 的枚举值不能被使用」。
-- 0045 要建的部分唯一索引 WHERE event IN ('GENERATED','SENT','REVOKED')
-- 正好引用了新值，所以枚举必须先在一个事务里落库，索引只能另起一个迁移。
--
-- drizzle 把所有待应用迁移塞进同一个事务，所以这条迁移必须**单独提交**：
-- 下面的标记让 migrate 先把它自己提交掉，之后的迁移再另起一个事务
-- （机制见 packages/db/src/migration-runner.ts 与 packages/db/README.md）。
-- @separate-transaction
ALTER TYPE "public"."quote_share_event" ADD VALUE 'GENERATED' BEFORE 'VIEWED';--> statement-breakpoint
ALTER TYPE "public"."quote_share_event" ADD VALUE 'COPIED' BEFORE 'VIEWED';--> statement-breakpoint
ALTER TYPE "public"."quote_share_event" ADD VALUE 'SENT' BEFORE 'VIEWED';