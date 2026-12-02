# WAN-230 写账与定稿权限边界

2026-12-01，按 WAN-231 安全契约及织序产品裁决实施；基线 main 为
`00ba18ef7367df2237192e7c2e68c4d78f2095cc`。本决策只收口保护写路径。

| 动作                                       | 唯一 capability           | 允许角色                  | 关联归属                             |
| ------------------------------------------ | ------------------------- | ------------------------- | ------------------------------------ |
| 创建应收                                   | receivable.create         | OWNER / MANAGER           | 订单 → 客户                          |
| 登记回款                                   | receivable.payment.record | OWNER / MANAGER / FINANCE | 应收 → 订单 → 客户；应收客户必须一致 |
| 确认订单                                   | order.confirm             | OWNER / MANAGER           | 订单 → 客户                          |
| 创建发货、装箱、拣货、复核、作废箱、清差异 | order_shipment.create     | OWNER / MANAGER           | 发货 → 订单 → 客户                   |
| 确认发货                                   | order_shipment.confirm    | OWNER / MANAGER           | 发货 → 订单 → 客户                   |
| 确认报价                                   | quote.confirm             | OWNER / MANAGER           | 报价 → 客户                          |

所有普通保护写都要求 OIDC 或浏览器会话。VIEWER 即便 ALL 也无写权；
FINANCE 创建应收、执行岗发货、SALES 确认订单本轮默认拒绝，后续扩权另评审。
能力角色集合只定义于 `packages/schema/src/capabilities.ts`，UI 仅补中文标签。

认证服务显式产出 OIDC / SESSION / PAT；HTTP 将真实角色、ACTIVE 状态、租户、
membership ID、OWN/TEAM/ALL、team ID 和来源传到 KernelContext。
保护内核在查询、幂等重放或写入前检查完整上下文。只有 HUMAN 枚举或角色不构成授权。
缺角色、凭据来源、范围、成员身份或租户不匹配均拒绝。DEV 必须显式声明，
只在非生产环境可用；其作用域限调用的已绑定内核，用于现有本地测试和演示夹具。

普通 read/write PAT 保留读取、起草、修改等原有权限，不再能写账或定稿。
旧 `quote + APPROVE` 路由仅为经过认证的 approve PAT 构造进程内、绑定单据的委托，
不可由请求 JSON 或其他工具携带。仍核对 quote.confirm、租户和客户范围。
委托成功的回执与审计 actorType 为 AGENT，actorId 保留负责成员主体。
直接确认路由、普通 PAT、工具 AGENT、其他动作不获得该例外。
D1 维持 DRAFT → SENT，无金额升级等待。

数据范围以客户负责人为准：OWN 为本人 membership；TEAM 为同租户同团队，
无团队退回本人；NULL 归属只对 ALL 可见。越界对象同不存在返回 404；
角色或来源不足返回 403。发货列表、详情和待发货在 LIMIT 前过滤归属。

保护写事务锁住单据及关联客户归属行。回款累计、流水和审计同提交，
发货头行同提交；确认发货的差异/数量校验移入内核事务。
能修改确认条件的装箱写入与确认持有相同发货行锁；确认订单带 DRAFT 条件。
本轮保持既有 NO_BOXES 确认语义，不改发货数量/进度算法。

成功审计在现有 JSONB after.authorization 内保存 credential（PAT 仅 token ID、
scopes）、membershipId、dataScope 和 delegated；无需修改数据库迁移。
历史记录没有该字段即来源未知，不回填。绝不存 token 原文、SID、Authorization。
拒绝不写成功审计；本轮未新增独立安全事件日志策略。
报价展示名或发货投影失败可降级为空，避免已提交业务被回报为写入失败。
普通打印保持 print.execute 的现有角色集合，并按发货来源范围读取。

## 验证与本地运行

新矩阵测试要求显式 DATABASE_URL 和 APP_DATABASE_URL 指向同一个新建的一次性库，
显式设置 `AUTHZ_TEST_DISPOSABLE=1`，并提供同一新集群的 `LEDGER_TEST_ADMIN_URL`
（维护库 postgres、与 owner 相同账号；需要 CREATE DATABASE 权限）。应用角色
必须是 NOSUPERUSER / NOBYPASSRLS 的 weave_app，缺配置或目标不一致即硬失败。
变量只用于测试，不写入应用运行配置。模板为 `apps/api/test/authz.env.example`。
创建库和迁移仍沿用 README 与 packages/db/README；禁止复用默认或未知实例。

```sh
DATABASE_URL=postgres://weave@127.0.0.1:55431/wan230_authz_test \
APP_DATABASE_URL=postgres://weave_app:weave_app@127.0.0.1:55431/wan230_authz_test \
LEDGER_TEST_ADMIN_URL=postgres://weave@127.0.0.1:55431/postgres \
AUTHZ_TEST_DISPOSABLE=1 AUTH_MODE=dev SESSION_STORE=memory \
pnpm --filter @weave-order/api test
```

### ledger 故障测试的资源隔离（恢复裁决）

独立复核发现分区 audit_log 上的故障触发器 DDL 与普通套件并行写存在父表/分区
锁循环。租户条件不能隔离表级锁，不能用全仓串行、重试或放宽超时消除失败。
API 的正式 test 入口现由监督器执行，根 `pnpm test` 保持原 Turbo 并发：

- 先校验显式 owner/app 同目标及应用角色不绕过 RLS，再创建随机命名的
  `wan230_ledger_<uuid>` 数据库，写入当前租约 UUID 的所有权注释并迁移。
- 普通 Vitest 文件保持并发，ledger 全套在另一个进程和独占库中执行；只有监督器
  生成的连接和租约可通过 ledger 守卫。普通进程只排除该文件，私有进程必须执行
  原有全部 146 个断言，报告缺失、过滤、跳过或任一进程失败都会使入口失败。
- 故障期间用共享库的 weave_app 完成真实业务写与成功审计，校验共享库无故障
  触发器/函数。独占库保留原零半写断言，清理后校验零残留并恢复同一动作成功。
- DROP TRIGGER 失败仍尝试 DROP FUNCTION，清理错误继续失败。子进程退出、
  应用和池关闭后，只删除当前进程创建且名称、owner、租约注释都匹配的数据库。
  故障或资源期限到期也走清理；进程组仅属于本次调用，不触及工作区守护进程。
- 合并报告仍写入 `apps/api/test-results/vitest.json`，另保存私有/普通报告与
  `ledger-resource.json`（数据库句柄、创建时间、进程 PID、删除结果）。两条 CI
  测试路径都使用该入口；全仓构建、消费方类型、脚本、health 与移动端门禁保留。

正常、子进程非零退出和期限到期的普通资源生命周期都有实库测试。操作系统直接
SIGKILL 监督器或机器断电无法执行 finally；这不是已验证的清理保证，若发生必须由
资源所有者按收据确认目标后处理，不能自动扫描清理其他实例。此修复不重跑 WAN-235
受阻实验，不改变业务授权，也不替代 WAN-232 对新 SHA 的独立复核。

API 全量包含要求的 authz-matrix、data-scope、auth.e2e、item-quotes、tenancy、
发货、分享、打印和新增 ledger-authorization 用例。新增套件无静默跳过。
新 PR workflow authorization/authz 使用独立 PG 服务运行 API/契约测试、类型检查、lint
及打印执行数门禁；原 main CI 仍保留。没有 PR checks 绝不视为成功。

## 交付与回退

本 PR 不发布、不改生产配置、不轮换凭据、不修改已合并迁移。
合并前需当前 head 的测试/CI、WAN-232 独立 PASS 和 GitHub 可合并。
没有 Actions 额度或独立结论时保留合并阻塞，不能用本地测试代替。
回退通过 revert 本 PR 的提交；无迁移回滚，已写的审计来源 JSON 可被旧读模型保留。
回退会重新打开原权限缺口，应先停用受影响业务写入口，避免无保护运行。
生产发布仍需当次真人确认。
