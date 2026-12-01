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

新矩阵测试要求显式 DATABASE_URL 和 APP_DATABASE_URL 指向同一个一次性库。
默认接受库名 `wan230_authz_test`；CI 服务库可显式设置 `AUTHZ_TEST_DISPOSABLE=1`。
这个变量仅是测试执行确认，不能用于生产权限豁免，不写入应用运行配置。
环境模板为 `apps/api/test/authz.env.example`。创建库、迁移和启动命令沿用 README 与 packages/db/README；两条连接必须同时覆盖。

```sh
DATABASE_URL=postgres://weave@127.0.0.1:55431/wan230_authz_test \
APP_DATABASE_URL=postgres://weave_app:weave_app@127.0.0.1:55431/wan230_authz_test \
AUTH_MODE=dev SESSION_STORE=memory \
pnpm --filter @weave-order/api exec vitest run --maxWorkers=2
```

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
