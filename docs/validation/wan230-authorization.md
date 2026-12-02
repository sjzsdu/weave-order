# WAN-230 验证收据

实现提交：`d7ac556`；比较基线：`00ba18ef7367df2237192e7c2e68c4d78f2095cc`。
业务权限实现未变；下列初轮收据为历史。最新测试隔离修复及其失败项见文末，不能把旧绿灯视为新 head 结论。

## 一次性数据库与执行结果

本轮新建本机独立 PostgreSQL 18 cluster，地址 127.0.0.1:55431，数据库
`wan230_authz_test`。owner 为 weave，应用角色为迁移创建的 weave_app
（NOSUPERUSER / NOBYPASSRLS）。迁移只应用于该新库。最终验证显式覆盖
DATABASE_URL 与 APP_DATABASE_URL，二者指向同一库。

- 基线复现子集：48 条，执行 48，通过 7，失败 41，跳过 0。
  其中纯内核 24 条失败 19；真实 HTTP/数据库 24 条失败 22。
  示例：基线 VIEWER 和普通 PAT 的应收创建、回款与发货路径返回成功，未在写前拒绝。
  此子集是本轮新增测试在隔离基线 worktree 的实际执行，不是历史绿灯。
- 最终 API 全量：选中 1208，执行 1207，通过 1207，失败 0，跳过 1。
  唯一跳过为既有 `s3-semantic.integration.test.ts` 的外部 DashScope 真实语义检索。
  新增权限测试 245 条全部执行通过，无跳过。
- schema 全量：479 / 479 通过，失败 0，跳过 0。
- 根脚本：26 / 26 通过，失败 0，跳过 0。
- 全仓 `pnpm typecheck`：22 个任务通过，并完成根 e2e TypeScript 检查。
- 全仓 lint：8 个分片通过；最后内核改动后 API 类型检查和 lint 再次通过。
- `git diff --check` 通过。依赖包 build 成功。未在本机执行全站生产构建或真实 OIDC 服务联调。

| 套件                                     | 选中 | 通过 | 失败 | 跳过 |
| ---------------------------------------- | ---: | ---: | ---: | ---: |
| auth.e2e.test.ts                         |    7 |    7 |    0 |    0 |
| authz-matrix.integration.test.ts         |   46 |   46 |    0 |    0 |
| data-scope.integration.test.ts           |    2 |    2 |    0 |    0 |
| item-quotes.integration.test.ts          |    6 |    6 |    0 |    0 |
| ledger-authorization.integration.test.ts |  146 |  146 |    0 |    0 |
| ledger-authorization.unit.test.ts        |   99 |   99 |    0 |    0 |
| tenancy.integration.test.ts              |    5 |    5 |    0 |    0 |

API 命令（连接串见测试 env 模板；必须同时覆盖两条）：

```sh
pnpm --filter @weave-order/api exec vitest run --reporter=json --outputFile=../../wan230-api-release.json --maxWorkers=2
```

最终测试租户的实际计数（含测试夹具，不能当生产指标）：

- 应收 182，回款流水 12，累计回款 1200 分。
- 发货头 182，发货行 9，审计 253。

所有拒绝用例对比完整业务状态、累计金额、流水、发货头行和成功审计快照；
回款及建发货注入审计 INSERT 错误后事务回滚。实际审计分动作计数随 issue 附件
summary.json 提供。允许项包含 FINANCE 回款、OWNER/MANAGER 确认、SESSION、
旧 approve PAT 委托；来源、角色、负责成员和租户均有断言。

## 六状态与视觉检查

本地真实 Next 页面，测试专用 API 响应夹具，无业务数据库。
截图随 issue 附件提供：default、empty、loading、error、permission、narrow。
默认态核对五个新 capability 中文名称与授权勾选；无权限态 VIEWER 不进入成员管理，
按现有导航退到允许的设置分栏。窄屏为 390px，并注入超长成员名称。

没有已建立且 OS/浏览器版本一致的截图基线，视觉 diff 为 N/A；没有自动更新基线。
检查发现成员设置窄屏文档宽 822px，存在横向溢出。原表格/容器布局未在本次标签
补齐中修改，此现象按非目标记录，未宣称全站移动体验通过。
截图工具提示 Ego Lite 有可选更新，本轮未升级环境。

## 验证偏差与未测项

第一次定向回归只覆盖了 DATABASE_URL，旧 tenancy 测试的 APP_DATABASE_URL
自行回退到仓库默认 `localhost:5433/weave_order`，该组结果已排除。
它可能在默认应用连接的实例中留下随机测试租户标识下的临时客户/样品/报价和审计。
没有确认该默认实例用途，不声称其零写入；后续未进一步访问或尝试清理默认库。
从本轮一次性 owner 库的不可变审计取出的 7 个临时租户标识随附件提供，便于
环境所有者确认实例后核对。后续所有验收均显式覆盖双连接，新套件也检查双连接
必须指向同一显式一次性库，防止复现这一偏差。

未测真实 Casdoor/OIDC 供应方、生产数据、发布、外部收费服务；认证矩阵用现有
开发验签器覆盖 OIDC 认证分支与真实租户作用域。未恢复金额审批、未新增角色写权。
PR CI 和 WAN-232 独立复核不能由本地结果替代，均是合并门禁。
生产发布仍需当次真人确认；本轮不合并、不部署。

## WAN-232 CI 覆盖返工（2026-12-01）

接受 `356a92536a8d3a80290aa1a4b074ce82384c54c8` 的独立 FAIL：
当时只有 authorization/authz，不能替代原仓库常驻与消费方门禁。
本轮恢复 `ci.yml` 对 main 目标 PR 的 opened / synchronize / reopened /
ready_for_review 事件，保留 main push 与草稿跳过策略。

| 缺失门禁                         | 恢复的原作业 / 步骤                                                          |
| -------------------------------- | ---------------------------------------------------------------------------- |
| 根脚本                           | verify / pnpm test:scripts                                                   |
| 全仓构建与消费方类型             | verify / pnpm build、pnpm typecheck                                          |
| 隔离数据库与全部包测试           | verify / 原 PostgreSQL、Redis 服务，双业务连接与独立控制库，迁移及 pnpm test |
| API 真实进程启动                 | verify / node apps/api/dist/main.js，原 3000 端口 health 冒烟                |
| 打印执行数及全仓 lint            | verify / test:print:guard、pnpm lint                                         |
| 移动端生产无 mock 与门禁反向自检 | changes.mobile → mobile-mock-gate / mobile build、verify:mock-gate           |

本轮逐字比较确认所有 jobs、步骤、数据库配置和 concurrency 均未改写；
当前 PR 的 schema 文件变更命中原 mobile 范围规则。authorization/authz 继续保留。
本地重新执行根脚本：26 选中、26 执行/通过、0 失败、0 跳过；YAML 解析/格式检查及
diff 检查通过。没有重新运行业务库测试，也没有连接任何数据库。
上文 API/schema 等计数仍为初轮实现收据，不冒充新 SHA 的 CI 结果。
新提交的检查链接和完整 SHA 在 PR 与本轮 issue 回复中交接；仍需全部必需检查成功
及 WAN-232 对新 head 的独立结论，旧 FAIL 不作为新 head 判定。

## verify 实际测试失败返工（2026-12-01，第 2 次）

`faa830d2e328726213a8a68c8814afae42d48813` 的 verify 在根 `pnpm test`
收集阶段拒绝新增集成矩阵，而直接运行 API 测试的 authz 成功。
根因是 Turbo 严格环境模式：CI job 已显式设置 `AUTHZ_TEST_DISPOSABLE=1`，
但它不在 Turbo 白名单，进入 `@weave-order/api#test` 时被过滤。
修复在 `turbo.json` 的 `test.env` 声明该变量，不设默认值、不改测试守卫、
不放宽双连接匹配检查，也不跳过或排除矩阵。

新增两个根脚本回归测试，使用真实 Turbo 严格模式在临时 workspace 中启动
Node 子任务：显式 opt-in 必须保留，未提供时必须仍为 undefined。
探针只解析假 URL，不连接数据库。修复前 1 通过 / 1 失败，收到的 opt-in 为 undefined；
修复后 2/2 通过。它们已进入既有 `pnpm test:scripts` 门禁，本轮根脚本 28/28 通过，
失败 0、跳过 0。

复现与修复验证都使用本轮新建 Docker `pgvector/pgvector:pg16` 和 Redis 容器，
未重用默认实例。修复验证容器 ID 为
`58832ef6d4c61f05fe02fa29c2e6ba61b2665594273f83065840c6a970b1b9bd`，
创建时间 `2026-12-01T15:27:10.978176848Z`，本机映射 127.0.0.1:55437，
库名刻意使用通用 `weave_order`，验证依赖显式 opt-in 而非特殊库名旁路；
控制库为同容器中新建 `weave_platform`，Redis 为独立 127.0.0.1:56437。
迁移前即显式配置 DATABASE_URL、APP_DATABASE_URL、PLATFORM_DATABASE_URL 和 REDIS_URL。
owner 与 app 实际连接得到相同 db、server host、port，app 为 weave_app，
rolsuper=false、rolbypassrls=false。原 CI 所有步骤保留，并新增同样的只读身份核验：
从 job.services 取得容器 ID 和映射端口，验证 loopback/端口与双连接目标、角色。

本轮实际结果：

- 修复前完整根 `pnpm test`：API 1 个 suite 收集失败，其余 1061 通过、1 跳过；
  新增集成矩阵未执行，与失败 CI 一致。
- 修复后完整根入口 `pnpm test --concurrency=1`：19/19 Turbo 任务成功（6 个依赖构建缓存），
  测试任务均实际执行；总计 2353 通过、0 失败、1 跳过。
- API 1208 选中、1207 执行/通过、0 失败、1 跳过；其中新增集成 146/146、
  直接内核 99/99，均 0 跳过。唯一跳过仍为既有外部 DashScope 实测。
- 本轮 schema 479、mobile 125、platform-api 114、web 186、admin 138、core 30、
  quote 15、cli 11、site 33、ui 10、notify 5 均通过；打印守卫通过。
- YAML/JSON/新脚本格式、Node 语法和 diff 检查通过；守卫源文件与返工前逐字相同。

第一次修复后以默认包并发运行，矩阵 146+99 已全通过，但既有 demo-scenes 动态导入
用例超时 5000ms，全量不能算通过。该用例单独运行 9/9 通过，首个导入耗时 1578ms；
随后限制包并发的完整入口通过。未改该用例、未增加超时、未过滤任何测试；
CI 仍保留原始 `pnpm test` 命令。首次超时收据与最终全量收据一并交付。
本轮本机 Node 25.8.0，GitHub 使用 Node 22；本地收据不替代新 SHA 的 CI 结果。
未重新运行本地全站生产构建，CI 的全仓构建、类型、API 进程 health、lint 与移动端
门禁均保留。未知默认库没有被连接、清理或重置。

## 普通测试资源隔离恢复（2026-12-01）

保留 WAN-232 对旧 head `48606db8b882091778b4bf7e2cbc961e37793d24` 的 FAIL。
本轮将整个 ledger suite 路由到监督器新建并迁移的独占数据库/进程；普通文件仍并发，
根命令保持 `pnpm test`。未改变权限矩阵、原回滚断言、测试超时或共享审计表结构。
使用新建 Homebrew PG 18.6 cluster，127.0.0.1:55618；显式共享 owner/app 指向
`wan230_authz_test`，独立控制库 `wan230_isolation_platform`，新 Redis 容器
`wan230-isolation-redis` 只映射 127.0.0.1:56618。应用角色 weave_app 的
SUPERUSER/BYPASSRLS 均 false。没有访问默认/旧/生产实例，没有重发 WAN-235 实验。

| 实际入口                                       | 通过 | 失败 | 跳过 | 结果                                              |
| ---------------------------------------------- | ---: | ---: | ---: | ------------------------------------------------- |
| 首次根 `pnpm test`，默认 Turbo/文件并发        | 2360 |    0 |    1 | exit 0，19/19 任务成功（6 个缓存为构建依赖）      |
| 上述根入口内 API 合计                          | 1214 |    0 |    1 | 普通 1068 + 独占 ledger 146                       |
| 最终 API `pnpm --filter @weave-order/api test` | 1213 |    1 |    1 | exit 1；ledger 146 全通过                         |
| 最终资源单元/实库生命周期                      |    7 |    0 |    0 | 正常、真实子进程 exit 7、资源期限到期均删除自有库 |
| 根 `pnpm test:scripts`                         |   28 |    0 |    0 | 真实 Turbo 透传与缺省不补配置测试通过             |

唯一跳过仍为既有外部 DashScope 实测。最终 API 失败为
`demo-scenes.test.ts:174` 的“本地 dev 装配”动态导入超时 5000ms，发生时本机也在执行
移动端 mock 构建和类型检查；未证明并发负载是唯一原因，未为其扩时、过滤或循环重试。
监督器把实际非零退出传至 pnpm，并将合并报告 success 设为 false；清理收据仍为
`dropped: true`。首次根报告与该失败报告一并保存，不宣称最终 API 全量通过。

两轮 ledger 都执行 146 个断言、零跳过，包括故障期间共享 weave_app 写及审计成功、
独占库原零半写快照、触发器/函数零残留和相同业务动作恢复成功。最终新集群目录查询：
自有 `wan230_ledger_%` 数据库 0 个，共享故障触发器 0、函数 0。独占库句柄为
`wan230_ledger_aeb96e45f99c4cfabbc7d49ca836b7d2`（首次根）和
`wan230_ledger_11fb4e48848a4d28892da32ced07e9cb`（最终 API），均已删除。

全仓 `pnpm build` 15/15、`pnpm typecheck` 22/22 加根 e2e 类型检查通过；最终 API
类型与 API/packages lint 通过。真实 `node apps/api/dist/main.js` 在专用 55619
端口 health 200、database up/schema ok，随后停止。移动端生产构建包含在全仓 build，
`verify:mock-gate` 按预期拒绝带 mock 的产物并 exit 0。打印报告守卫在报告完成后通过；
曾在另一 API 运行删旧报告时提前调用，报 ENOENT，该无效时序原日志仍保留。
开发中 lint 的失败及修正日志也保留，未作为最终通过项。

监督器退出/取消/期限处理的单元及普通实库生命周期通过；未实测整套 ledger 被强制中断、
操作系统 SIGKILL/断电、Windows、真实 OIDC 或发布。POSIX 进程组与 CI 临时服务为适用范围。
最终进程组清理与错误汇总的小改动后重跑生命周期和类型/lint，不重跑根入口刷绿。
新 SHA 的 CI 结果和 WAN-232 独立判定仍待取得，不自审、不合并、不发布。

## 有界稳定性返工：冷导入与 CI 表达式（2026-12-01）

本轮起点 `82601332d4e47df0020a9bd8d1d9d190d0a05fe5`，接受 WAN-232 评论
`01a23463-bce2-726f-b217-f5621a7ccab3` 的 FAIL，已阅读 WAN-243 发布准备报告。
历史最终 API 1213/1/1 与独立根 2360/0/1 均保留，不互相覆盖。

### 动态导入的原因证据及修复边界

`demo-scenes.test.ts` 的首个装配断言在 5000ms 用例预算内首次动态加载真实
HttpModule 组合根，触发内核服务、QuoteAgentService → agent 图以及 Postgres
checkpoint 等依赖的冷转换/求值；后两个环境只承担热重载。此前成功根入口中该首例
2158ms，失败 API 中为 5043ms；后两个环境分别为 867/315ms。失败 API 同时有
移动端构建和类型检查，包公独立根未同时运行这些进程；负载是已知差异，不能证明是
唯一原因。本轮单次未修定向计时为 HttpModule 2796/63/61ms，控制器二次导入均
小于 0.03ms；九条断言通过，未声称本轮定向复现了历史超时。

最小改动是在测试收集阶段静态加载真实 HttpModule 依赖图，与现有 HTTP 集成测试的
模块夹具生命周期一致。每个环境仍执行原 resetModules、设置环境、重新动态导入、
读取真实 Nest 控制器元数据及环境恢复。没有 mock、复制注册谓词或减少装配覆盖。
逐字比较确认去掉新增注释/静态 import 后即是原测试文件。生产代码不变。

保留计时的修复定向中，三次 HttpModule 重载为 66/45/45ms，九条通过；收集耗时
1.86s，断言阶段164ms。移除临时日志后最终定向仍九条通过，收集2.74s、断言198ms。
依赖加载工作没有被删除，总执行时间仍记录在收集时间内；这不是生产导入性能优化，
也不声称任意系统负载下有概率稳定性保证。未增加任何用例/hook/process timeout、
retry、skip 或修改全仓并发。

### 有界 CI 只读诊断

本轮读取 ci 历史运行，并比较候选与历史成功 main 的 workflow 及旧 head 的差异。
原 PR 事件和门禁内容均保留。新增本地 actionlint v1.7.7 校验，在
`ci.yml:149` 确认 `job.services.postgres.ports[5432]` 的对象键类型错误：
`property access of object must be type of string but got "number"`。
将键改为 `['5432']` 后，两份 workflow 校验 exit 0；没有删除数据库身份核验。
这是一处可复现的普通配置缺陷，不等于已经取得 GitHub 事件/校验拒绝原始记录，
不据此声称已唯一解释此前无 ci run。旧 head 亦含数字键，先前有 CI 成功的历史描述
仍保留，不能用本地诊断改写历史或倒推出平台行为。

未 dispatch/rerun、改事件、空提交、改凭据/权限或修改其他 PR。新 SHA 的实际 CI
仍须由其运行收据与独立复核证明；若未启动或未完成，继续作为合并阻塞。

### 本轮实际验证与资源收据

在全新 PG18.6 127.0.0.1:55628、Redis 56628、独立控制库执行迁移后，仅运行一次
原始 `pnpm test`。没有同时执行其他本 run 的构建/类型/lint 作业，没有改包/文件并发。
结果为全仓2360通过/0失败/1跳过，19/19任务成功（6个依赖构建缓存，测试不缓存）；
API1214/0/1、ledger146/0/0、资源单元及生命周期7/0/0。三种环境的装配断言耗时
501/419/507ms，九条均通过。跳过仍为既有外部 DashScope 实测。

独占库 `wan230_ledger_0658b2fc29334a56ae5a312bc387c8a9` 已删除，迁移/普通/ledger
进程退出码均0；最终自有库、共享故障触发器与函数均0。owner/app 同库同端口，
weave_app 的 SUPERUSER/BYPASSRLS 均false。自有 PG 集群已停止，Redis 容器
`wan230-r4-redis` 已移除；停止的数据目录 `wan230-r4-pg18` 保留，不是运行服务。
原始日志、计时、合并与分进程JSON、资源和目录收据随本轮附件交付。

根测试结束后，API typecheck、API lint、根脚本28/28、打印守卫72执行/0跳过、
两份workflow的actionlint及格式/diff检查通过。

本轮未再次执行全站生产构建、移动端构建、真实OIDC、Windows、极端CPU负载/概率
稳定性基准或生产操作。保留旧head最终失败与独立复核FAIL。新head仍需完整CI与包公
独立复核，单次本地通过不作为最终交付PASS。

## 合并候选与分享隔离有界返工（2026-12-01）

起点 `5dda6be05d16323951d92ce7c3d24b3181fea92c`；开始核验远端一致，active列表
只有本次run `01a2348b-3377-771d-9f45-5bb88be1afde`，无重复实现。
合并基线为最新origin/main `bce42f576aaf53a5360a9556bb8b6a406710c398`，
原分支合并提交 `ce91ac6ad38a0840182ee1c7341628d6ab912d75`；未force或直接push main。
main上的纯合同/计算器代码随合并保留，不在本轮新增S1/S2/S3事务接线。

### 候选配置的可复现证据

织序提供的实际GitHub合并候选 `726ab2766206883a900f1b03c010b18cc225c4d1`
文件及本地自动合并结果均被严格YAML loader拒绝：第12行重复键pull_request。
这解释了为什么只lint旧head不足以证明合并候选有效；仍未取得GitHub原始解析诊断，
不声称它是此前无CI run的唯一原因。

保留main和PR全部内容后仅收口on.pull_request为单定义。严格BaseLoader在每层mapping
拒绝重复键，并核验on仅main push和main PR四种原事件；head与本地merge-tree候选
均通过，actionlint v1.7.7亦通过。机器比较main及旧head的全部job配置、环境、service
和原步骤均被保留，包括身份/RLS、私有测试库/报告、verify与mobile范围门禁。
验证脚本及原失败文件随收据交付。推送后的真实GitHubmergeSHA及其文件校验以本轮
issue收据为准；不能把本地merge-tree替代平台候选。

### 分享夹具、FK与RLS

失败用例此前在DEFAULT_TENANT_ID上修改settings并比较该租户所有订单，范围会覆盖
其他并行套件。现仅该用例新建UUID租户，绑定内核创建客户/样品/报价/分享；settings、
订单、接受事件和报价状态均按自有租户过滤。保留一条ACCEPTED、重复接受时间一致、
报价SENT、前后订单数量一致，并额外断言新租户初始订单为空。没有把旧16→17归因于
share.accept创建订单，也没有放宽断言。

分享suite复用显式一次性双连接守卫，无默认库回退；PublicShareService使用weave_app，
经token租户打开RLS会话。owner仅用于夹具/断言。owner/app池均独立尝试关闭，不删除
共享表或其他租户；有不可变审计及FK的夹具保留在本次独有临时集群内，不批量删行。
最终只读采样自有租户订单0、ACCEPTED事件1，分享/报价/客户父对象租户不匹配0；
app同目标且SUPERUSER/BYPASSRLS均false。

### 本轮首次结果：存在新失败，停止自动返工

新建PG18.6 127.0.0.1:55638、Redis56638及独立控制库。定向命令执行share5、demo9、
ledger unit99、资源单元/生命周期7：120通过/0失败/0跳过。随后只运行一次原始
`pnpm test`，未同时执行本run其他build/type/lint，未限制全仓或文件并发。

根入口exit1，失败点为 `apps/platform-api/test/pricing-bootstrap.integration.test.ts:112`：
默认SQL幂等测试比较control.plans全表数，期望4、实际5；price_books/plan_prices未变。
platform-api 113通过/1失败/0跳过。已输出完整汇总的九个包合计926通过/1失败/0跳过；
Turbo15/19任务成功（6个构建缓存），API/web/site被中断，没有完整计数。API出现
Worker exited unexpectedly，没有本轮完整合并JSON，不能写成API或ledger全量通过。
旧head ledger146通过仅为历史证据；本轮定向内核99、demo9、资源7确已通过。

按有界约束未修改此新失败、未补跑任何全量。最小建议：核对control-plane集成夹具
同时写control.plans的时序，隔离控制面库/自有计数范围并保留SQL幂等断言；源码并发
写入口可见，但没有将其当作唯一实证根因。根结束后API typecheck/lint通过。

Turbo中断也终止API监督器，原始资源收据dropped=false。现场未发现对应run输出路径
的存活worker，确认其独占库随机名、owner、租约comment完全匹配且连接数0后，手动
删除本run唯一库 `wan230_ledger_de7fd3ba01a542d59b4f60426a1e5a69`；不冒称监督器
自动清理通过。中断前原始收据与人工恢复收据分别保留。这暴露强制中断清理边界，
后续需独立处理，不能用普通期限生命周期通过覆盖。

最终自有库、共享故障触发器/函数均0；PG已停止，Redis容器wan230-r5-redis已移除，
停止数据目录wan230-r5-pg18保留。未访问默认/旧/生产实例，未重发WAN-235实验。
未重跑全仓构建/类型/lint、根脚本或打印守卫，未测真实OIDC、Windows、部署或压力稳定性。
所有历史FAIL保留，新head仍需完整CI及包公独立复核，不自审、合并或发布。
