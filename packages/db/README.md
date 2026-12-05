# @weave-order/db · 数据库迁移与修复手册

租户库的唯一入口：Drizzle schema、SQL 迁移、RLS 策略。本文是迁移纪律与存量库修复（WAN-98）的操作手册。

## 命令一览

| 命令                                                        | 作用                                                               |
| ----------------------------------------------------------- | ------------------------------------------------------------------ |
| `pnpm db:generate`                                          | 改完 Drizzle Schema 后生成新迁移（**唯一**合法的迁移变更方式）     |
| `pnpm db:migrate`                                           | 应用迁移 + 幂等套用 `sql/rls.sql`                                  |
| `pnpm db:repair`                                            | 存量库体检：只读打印对齐计划与回滚语句，**不写库**                 |
| `pnpm db:repair -- --apply`                                 | 单事务执行对齐计划（补记录 / 改时间戳 / 直接执行被水位挡住的迁移） |
| `pnpm db:check`                                             | 验收：库必须已迁移到 HEAD，且记录与 journal 完全一致（CI 用）      |
| `pnpm --filter @weave-order/db migrate:guard -- <base-ref>` | 迁移纪律守卫：已合并迁移/journal 被改写则红（`skip` 跳过）         |

## 迁移纪律（append-only，CI 强制）

**机制事实**（drizzle-orm 0.45.4 `pg-core/dialect.cjs` 的 `migrate()`）：
是否重放某条迁移，只看 `drizzle.__drizzle_migrations.created_at` 的最大值与 journal 条目
`when` 的大小——`when > max(created_at)` 就按 journal 顺序重放该条及之后的迁移；
`hash` 只写入、**不参与判定**。

因此：

1. **已合并的 `drizzle/*.sql` 文件不可改写、不可删除**；需要变更就 `pnpm db:generate` 新增迁移。
2. **`meta/_journal.json` 中既有条目的 `tag` / `when` / `idx` 不可变**——`when` 一变，
   drizzle 就会重放它之后的所有迁移，存量库撞上 `type/table already exists` 卡死（WAN-98 的根因）。
3. 迁移文件与 journal 条目必须同一 PR 原子提交（`drizzle-kit generate` 自动成对生成）。
4. 新增迁移优先 `IF NOT EXISTS` 幂等写法；不依赖隐式执行顺序。

强制手段：

- **本地/CI 守卫**：`pnpm --filter @weave-order/db migrate:guard -- origin/main`，
  改写或删除已合并迁移立即非 0 退出。
- **CI 升级演练**（`.github/workflows/ci.yml` 的 `migrate-upgrade` job，每次 PR 运行）：
  守卫通过后，先按基线（PR 的 base）的 `drizzle/` + `sql/` 迁移出「上一个已发布修订」的库，
  再恢复 PR 头执行一次增量迁移，最后 `migrate:check` 验收——新增迁移必须能从旧库升级上来。

## 枚举扩展与「必须单独成事务」的迁移

**机制事实**（PostgreSQL）：同一个事务里刚 `ALTER TYPE ... ADD VALUE` 加进去的枚举值
**不能被使用**（报 `unsafe use of new value "X" of enum type Y`）。顶层使用没问题
（`INSERT ... VALUES ('X')`、`WHERE event = 'X'`），但**需要存下来、以后再求值**的表达式——
索引谓词、CHECK 约束——属于「非顶层」上下文，会当场被拒。

drizzle 的 `migrate()` 把**所有**待应用迁移放进同一个事务，所以「加枚举值」与
「用新值建索引」放进同一批迁移必然撞墙。本仓库的做法：

1. 把「加枚举值」放进**单独一个迁移文件**，并在文件头打上标记：

   ```sql
   -- @separate-transaction
   ALTER TYPE "public"."quote_share_event" ADD VALUE 'GENERATED' BEFORE 'VIEWED';
   ```

2. `pnpm db:migrate` 按 journal 顺序推进：标记迁移**之前**的迁移整批跑在一个事务里，
   标记迁移自己单独一个事务，之后的迁移再整批一个事务。记录写法与 drizzle 完全一致
   （同样的 `hash`、同样的 `when`），迁移水位与 `db:check` 的验收口径不受影响。

3. 用到新枚举值的 DDL（如部分唯一索引）放在**后一条**迁移里，此时新值已经提交，可以正常使用。

4. 没打标记的迁移仍然整批一个事务，原子性与从前一致——这个机制只切开标记的那一条。

判据：只要一条迁移需要「先提交、后被别的迁移引用」，就用这个标记。

## 存量库修复手册（`pnpm db:repair`）

### 症状与根因

`pnpm db:migrate` 在**已迁移过**的库上报：

```text
✖ 迁移失败： CREATE TYPE "public"."pricing_scope_type" ... ← type "pricing_scope_type" already exists
```

典型成因（历史遗留，WAN-98 之前没有守卫）：迁移文件或 journal 的 `when` 在应用之后被改写 /
漏记记录，导致 drizzle 认为该迁移「还没应用过」而重放它。记录与库的真实状态从此漂移，
后续所有迁移都被卡死。

### 三步走

```bash
# 1. 只读体检：打印每个迁移的状态、将执行的动作、回滚语句。不写库。
pnpm db:repair

# 2. 审阅计划（见下表）。有「阻断问题」时退出码为 1，不会做任何修改——按提示人工处理。

# 3. 确认后执行（单事务：任何一步失败全部回滚），随后验收：
pnpm db:repair -- --apply
pnpm db:migrate     # 应为无操作（记录已对齐，没有待应用迁移）
pnpm db:check       # 应通过：8/8 与 journal 一致
```

### 状态含义

| 状态                              | 含义                                                 | 工具动作                                                                     |
| --------------------------------- | ---------------------------------------------------- | ---------------------------------------------------------------------------- |
| ✔ 已对齐                          | 记录、对象、时间戳三者一致                           | 无                                                                           |
| ⚠ 无记录                          | 对象状态与迁移断言逐条一致，但缺记录（文件被改写过） | `INSERT` 补记录                                                              |
| ⚠ 时间戳漂移                      | 记录存在但 `created_at` ≠ journal `when`             | `UPDATE` 改时间戳                                                            |
| · 未应用                          | 对象完全缺失                                         | `when` 在水位之后 → 留给正常迁移；**在水位之前（水位空洞）→ 单事务直接执行** |
| ✖ 只应用了一半 / 记录在但对象缺失 | 库的状态无法与任何迁移历史对上                       | **阻断**，人工决定                                                           |
| ? 无法核验                        | 迁移里只有 INSERT/DO 等无法逐条核验的语句            | 有记录则只提示；挡在水位空洞里则**阻断**                                     |

### 安全门（什么时候它会拒绝干活）

- 「只应用了一半」「记录在但对象缺失」「孤立记录的时间戳会吞掉待应用迁移」——一律非 0 退出、拒绝写入，报告里写明人工处理路径；
- 水位空洞迁移若含无法核验的语句（`INSERT` / `DO` 块等），不代执行——报错交给人；
- `--apply` 是**单事务**，失败自动整体回滚；报告同时打印每一步的回滚 SQL
  （含为直接执行的迁移生成的 `DROP ...` 语句），可原样执行恢复。

### 它不做什么

- 不改写任何迁移文件、不删库重建、不动业务数据——只改 `drizzle.__drizzle_migrations` 的记录，
  外加执行「从未执行过、且永远轮不到 drizzle 执行」的纯 DDL 迁移；
- 不替你掩盖漂移：对象被人删过的情况一律报错，补对象还是新增补丁迁移由人决定。

## 生产发布：迁移是部署的一部分，不是可选项

**镜像和数据是两条独立轨道。** 只换镜像不跑迁移，进程会照常启动、健康检查照常 200，
只有碰到新表的那条查询 500。2026-11-17 生产就是这样：`0019_true_old_lace.sql` 没执行，
`intents` 表不存在，「说点什么」整条意图闭环（GET/POST `/api/intents`）连续返回 500，
而 `/api/health` 一直显示正常，从发布到发现隔了几个小时。

发布顺序（每一步都不跳）：

```bash
# 1. 迁移（compose 里的 migrate 服务，或直接跑）
 docker compose run --rm migrate
#   等价：pnpm --filter @weave-order/db migrate

# 2. 验收：库结构必须与 journal 完全一致，否则不要切流量
 docker compose run --rm migrate pnpm db:check
#   等价：pnpm db:check（= pnpm --filter @weave-order/db migrate:check）

# 3. 起 api/web，然后看健康检查的 schema 字段
 curl -s https://app.wnbgj.com/api/health
# 期望：{"ok":true,"database":"up","schema":{"state":"ok","missing":[],"denied":[]}}
```

判读：

| 现象                                  | 含义                                      | 处理                                              |
| ------------------------------------- | ----------------------------------------- | ------------------------------------------------- |
| `schema.state = "behind"`             | 有表没建，或建了但业务角色没权限          | 回到第 1 步，不要继续发布                         |
| `schema.missing` 非空                 | 缺的具体表名                              | 同上；表名直接对应漏掉的迁移                      |
| `schema.denied` 非空                  | 表在、`weave_app` 没有权限（漏 GRANT）    | 重跑第 1 步即可（`migrate` 每次都会重套 rls.sql） |
| 启动日志 `数据库结构落后：缺少 …`     | 同上（启动时会主动打）                    | 同上                                              |
| 启动日志 `数据库权限缺失：…`          | 同上（漏授权版本）                        | 同上                                              |
| 接口返回 503 `DB_SCHEMA_NOT_MIGRATED` | 请求撞上了不存在的表                      | 同上；前端会显示人话原因而不是 500                |
| 接口返回 503 `DB_PRIVILEGE_MISSING`   | 表在、当前角色无权（`permission denied`） | 同上                                              |

### 「表建好了，接口还是 500」

2026-11-17 的 WAN-147 就是这种形态：迁移跑过了，`intents` 表也在，但 `sql/rls.sql`
的 `GRANT ... TO weave_app` 名单漏了这张新表，于是**只有意图相关的接口** 500
（`permission denied for table intents`），而同批的 `onboarding_state` 一切正常，
看起来像「迁移没跑」。用 owner 连接本地测永远测不出来。

修法：把表补进 `sql/rls.sql` 的 GRANT 名单，然后重跑 `pnpm --filter @weave-order/db migrate`
（迁移后会幂等重套 `rls.sql`）。防回归：`apps/api/test/rls-grants.test.ts` 断言
「GRANT 名单 ⊇ RLS 业务表名单」，且「没有授权的表必须正是控制面表」。

更彻底的做法：部署机的 compose 给 api 加上 `WEAVE_REQUIRE_SCHEMA_AT_BOOT=1`，
且 `depends_on: migrate: condition: service_completed_successfully`。缺表时 api 直接拒绝启动，
一次发布失败而不是一个悄悄坏掉的功能。**注意**：若 compose 没有把 migrate 排在 api 前面，
这个开关会把「一个功能坏」变成「整站起不来」，启用前先确认启动顺序。

## 验收标准

- 存量库：`pnpm db:repair -- --apply` 后 `pnpm db:migrate` 成功、`pnpm db:check` 通过、新迁移对象（如 `print_jobs`）齐备；
- 全新库：`pnpm db:migrate` 一次到位（38 张迁移表）、`pnpm db:check` 通过；
- PR：`migrate-upgrade` job 绿；改写已合并迁移或写坏新迁移时必须红。

## 审计日志分区与 24 个月保留（WAN-179）

`audit_log` 按月 RANGE 分区（`created_at`），迁移会建好历史分区 + 未来 3 个月 + 一个
`audit_log_default` 兜底分区。部署环境每天或每周跑一次维护：

```bash
pnpm --filter @weave-order/api maintain:audit
```

它调用 SQL 函数 `weave_audit_log_maintain(24, 3)`：

- 建本月与未来 3 个月的分区；漏跑期间写入的行先落在 default 分区，补建时自动搬回正确分区；
- drop 整月都早于「今天 − 24 个月」的分区。**分区一旦 drop，数据不可恢复**，这是保留策略的既定后果。

手工核对：

```sql
SELECT inhrelid::regclass, pg_get_expr(c.relpartbound, c.oid)
FROM pg_inherits JOIN pg_class c ON c.oid = inhrelid
WHERE inhparent = 'audit_log'::regclass ORDER BY 1;
```

回滚（人工执行，不参与 drizzle 自动迁移）：`packages/db/sql/rollback/0027_audit_partition_export.sql`。
