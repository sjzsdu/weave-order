> **架构 superseded（仅技术范围）**：见[现行架构](../../../.final-state/architecture/contracts/C-002.md)与[收编范围及原字节](../../../.final-state/architecture/sources.md)。下文保留历史、锚点与明确限定的操作/验收参考，不覆盖现行架构。

# WAN-237 · 订单分批发货契约

**状态：第 1 轮修订，待独立复核。** 按织序裁决 `01a232b2-cd7d-7740-9167-10d215c64396` 收口包公的四项返工。基线为远端 main `00ba18ef7367df2237192e7c2e68c4d78f2095cc`。WAN-228 附件全篇已复读，重点是 §6、§8 R3/R4、§9 S3、§10 P-04。S0/WAN-230 仍为 blocked，对真实事务实现与验收仍生效。

## 当前行为与证据

| 路径 | 固定基线上的事实 |
| --- | --- |
| 创建 | `apps/api/src/http/print.controllers.ts:543` → `kernel/order-shipments.service.ts:48`。数量按订单行聚合，检查所有非 CANCELLED 发货单，包含 DRAFT/PACKED。订单读取、行/单位校验、累计检查都在事务外（48–125），事务 127 起只插主表、明细和 SHIPMENT_CREATED。两个新建请求可同时读到零占用。R3 仍成立，属于源码路径推演。 |
| 确认 | `print.controllers.ts:581` 在事务外查箱明细差异，再调用 `markShipped`。服务 248–320 锁发货单并带状态条件更新；只有 DRAFT/PACKED 可发，SHIPPED 回放返回错误。291–294 无条件写订单 SHIPPED 与 100%。R4 仍成立，属于源码路径推演。 |
| 取消与签收 | `packages/db/src/schema/enums.ts:114` 与 `packages/schema/src/entities.ts:78` 有 PACKED、DELIVERED、CANCELLED。基线未找到订单发货单取消或签收写入口。箱复核写的是 orderBoxes.PACKED（`kernel/print/print-jobs.service.ts:1717`），打印取消写的是 print job。寄样另走 `kernel/shipments.service.ts`、`http/sample-shipments.controllers.ts`、T-005 及 `sample_shipments`。订单发货使用 `shipments` / `shipment_items`；样品 ID 表示规格资源。 |
| 订单状态和列表 | `kernel/orders.service.ts:27,253,301,333` 分别映射存储投影、确认订单、查详情/列表。HTTP `controllers.ts:731` 下订单列表/漏斗/详情/工作面分流到 WorkbenchService 或 OrderService。`kernel/workbench.service.ts:203,251–264,316–333,354,385`：列表的已发完行数也累加 DRAFT/PACKED，漏斗直接按存储状态分组。 |
| 打印与待发货 | `kernel/print/print-view.service.ts:56,107–145` 的 shipment view 把非取消累计显示为 shippedQuantity；`listPendingShipping:423–521` 只筛 CONFIRMED/IN_PRODUCTION，又把草稿算到已发，并直接加总异单位。它被 GET /api/shipping/pending 与打印中心主页共用，`apps/web/src/today-page.tsx:377` 显示“发 x / y”。`buildDocumentView:310,348–358` 用本批行数量出单；`print-jobs.service.ts:274–300,331` 建文档快照。 |
| 测试 | `apps/api/test/concurrency.integration.test.ts:286–312` 并发确认同一张单，断言一成一拒且一次审计，未覆盖并发新建。 `test/print.integration.test.ts:92,111` 覆盖发货打印、差异和补打；`test/workbench.integration.test.ts` 与 `test/print.e2e.test.ts` 是读模型和 HTTP 复用入口。以上集成用例本轮均未运行。 |

`README.md:189–198` 寄样跟进和 `docs/product-design.md` §4.4/§7.7 的订单分批、先建草稿再拣货/打印/发货是不同流程。`docs/development-guide.md` §0/§3 要求内核写入和审计。WAN-189 的人类决定（评论 `01a1f877-5c37-77b1-b6b7-ff1b9952efb7`）及 `docs/ai-native-workbench-{architecture,design-supplement}.md` 确认 D1 为取消**报价**审批、D3 默认模板优先；D7 的接受意向仅供人工后续处理。WAN-231/WAN-230 的确认权限和数据范围作为 S0 前置接入。旧 `docs/development-plan.md` Track A/G 用于理解历史排期；它没有确定新的发货状态、数量或权限规则。

## 数量与状态裁决

| 选项 | 用户行为与代价 |
| --- | --- |
| **草稿创建即占用（推荐）** | 保持现有先建单、拣货、装箱、打印的可用路径，提前拒绝数量冲突。长期未发草稿会占额度，必须能显式取消并看到占用；首版无自动过期。 |
| 确认时才占用 | 可以有多个竞争草稿，确认锁内同样能避免实发超量；已经拣货或打印的批次可能在发送前失败，100 米的两笔 60 米草稿都能创建。需要改变仓库工作流和 P-04 的可观察行为。 |

**每行账本**以订单行订购量 `ordered` 和同租户、同订单、同订单行的发货明细为权威。DRAFT/PACKED 计 `reserved`，SHIPPED/DELIVERED 计 `shipped`，CANCELLED 两者均为零。业务未发 `remaining = ordered − shipped`，可建新单 `available = remaining − reserved`。按稳定的 `orderItemId` 校验，不合并同样品的不同订单行。同行分录先汇总校验，保留明细行供装箱引用。

- 继续用 `quantityToMilli` 的每个输入四舍五入到千分之一，再以整数运算。复用 `Quantity` 的正数及上限 1e9，归一后为 0 或超安全范围整笔拒绝；单位须与订单行一致。对累计和比例乘法用 BigInt/数据库精确数值或显式安全整数守卫，读出后检查范围；不作米、码、公斤、件换算。
- 可创建和首次确认的订单状态为 CONFIRMED/IN_PRODUCTION。部分发货保留原状态；所有行实发等于订购量才写 SHIPPED。COMPLETED 保留给其自身业务流程；不从发货推导签收或结算。同单位进度是实发总量除订购总量后向下取整；异单位以每行比例等权（每行先向下取整至万分比，再对平均值向下取整至整数百分比）。逐行未满时最多 99%。数量展示按行/单位，混合单位百分比仅代表订单行完成比例。
- DRAFT/PACKED → CANCELLED 释放占用，保留单据、箱、快照和审计。已取消重复取消成功且无新写入；已取消不可确认，实发后不可用取消冲销。取消发货沿用已确认 S0 中与发货确认相同的受保护写映射和客户归属、身份校验。无新增角色，其他角色按 S0 保守拒绝。打印任务取消沿用既有打印权限，不由取消发货隐式代办。
- 同一张单重发确认请求，授权后对 SHIPPED/DELIVERED 返回同 ID、原 shippedAt 及当前状态；不重复更新订单、产出审计或打印。HTTP 的差异和箱数量校验只约束首次确认，保留基线允许无箱确认的行为。冲突回执携带可机器判断的 reason；精度或单位错误修输入，超量/取消冲突读回最新可建量再决定。

## 设备队列与取消

适用范围为订单发货关联任务（包含从箱解析到发货单的任务）。基线 `print-jobs.service.ts:1090–1126` 在锁前读状态，允许 SENT 取消，更新只按 ID；`:1194–1238` 领取用 SKIP LOCKED 改成 SENT，再另写事件并返回载荷；`:1253–1309` 的回报只短路 DONE/FAILED，CANCELLED 仍可能被改写。WSS `agent-hub.ts:226–238` 的推送只发 wake；桌面代理 `apps/print-agent/src-tauri/src/agent.rs:122–142,209–215,225–247` 领取后存入本地队列并回传结果。因此数据库状态改写无法收回已领取载荷。

| 动作 | 锁后前置条件 | 唯一允许的结果 |
| --- | --- | --- |
| claim（HTTP / WSS 共用） | 发货单未取消，任务仍为 QUEUED 且 claimedAt 为空，设备通过现有租户、代理及分配校验 | 条件改为 SENT，记录领取者、时间及事件，同事务提交后才返回载荷。其他状态不发载荷。预分配的 agentId 不等于实际领取，以状态和 claimedAt 为准。 |
| 人工取消打印任务 | 仍为 QUEUED，claimedAt 为空 | 条件改为 CANCELLED，与一次事件和审计同提交。CANCELLED 重放无写入；SENT/PRINTING 拒绝 `PRINT_JOB_NOT_CANCELLABLE`，状态保留。DONE/FAILED 保留原终态。 |
| report（已有设备 API） | 任务为已领取的 SENT/PRINTING，发货单未取消，回报来自已认证的同租户实际领取者 | SENT 可到 PRINTING/DONE/FAILED，PRINTING 可到 DONE/FAILED。同一 PRINTING 重传无新事件。状态、事件及结束审计同提交。仅绑定该次领取的可信 DONE/FAILED 证明代理已结束该任务；可以有出纸或设备错误，回报没有撤回或保证无出纸的含义。 |
| 迟到或乱序 report | QUEUED 未领取、终态 DONE/FAILED/CANCELLED、发货已取消，或来自其他设备 | 拒绝 `PRINT_REPORT_STALE` 或现有鉴权错误，零状态、事件和审计变更；终态不可复活。HTTP 返回明确拒绝。基线代理对非 2xx 会保留回报重试，需预期迟到终态回报可能重复被拒；不增加设备取消协议。 |
| 取消发货 | 单仍为 DRAFT/PACKED；无 QUEUED/SENT/PRINTING；曾领取的历史任务均已有可核验的代理结束证据 | 有活动或不明任务则返回 `PRINT_JOB_ACTIVE` 并保留全部占用。操作者可通过既有授权先取消未领取的 QUEUED，已领取的只能等可信结束，不按超时、掉线或人工改状态释放。全部条件满足时，发货取消与释放同提交。 |

发货相关的 enqueue、claim、report、任务取消和重试都先锁订单、再锁发货、再锁任务（多行按 ID 升序）。claim 可先无锁找候选，一个候选一笔短事务，锁后条件更新；用跳锁就按父→子顺序跳，禁止拿住任务再等待父锁。发货取消持父锁检查该单任务集合，阻止并发创建和领取跨越取消；先取消任务则领取为空，先领取则两个取消按钮都不能令设备活动消失。终态任务不可原地重置；允许的打印重试以既有授权和不可变载荷创建新任务 ID，按原任务 ID 在锁内去重为唯一后继。再次重试使用后继 ID；发货单已取消时拒绝。旧设备回报始终指向旧 ID。基线 `print-jobs.service.ts:1130–1164` 原地改回 QUEUED，客户端需接受同一响应形状里的新任务 ID，旧任务行保留。

历史 SENT→CANCELLED 或原地 retry 可能已掩盖未结束领取（旧 retry 清空 claimedAt）。切换前以领取/事件证据核对存量；一条无法证明未领取或已可信结束的旧任务即阻止释放，单列异常独立审查。该处理不假定仓库存在此类记录。

## 六个箱入口与确认快照

下表状态均指**订单发货单**，箱自身的 VOIDED 等限制继续适用。六个入口持订单 → 发货单锁后才读状态，由同一事务在写扫码、箱、标签、任务与审计前完成检查。所有入口对 CANCELLED 返回 `SHIPMENT_CANCELLED`，无写入、审计或打印副作用。

| 入口与基线（`kernel/print/print-jobs.service.ts`） | DRAFT/PACKED | SHIPPED/DELIVERED | 兼容代价 |
| --- | --- | --- | --- |
| createBoxes :1313 | 可按现有数量、箱规则建箱 | 拒绝 `SHIPMENT_EVIDENCE_FROZEN` | 已确认的无箱单无法事后补建箱。 |
| pickScan :1774 | 可拣货扫码 | 拒绝 `SHIPMENT_EVIDENCE_FROZEN` | 晚到拣货扫码不记入原发货单。 |
| verifyScan :1595、:1700–1728 | 可核验并写扫描、差异及箱状态 | 拒绝 `SHIPMENT_EVIDENCE_FROZEN` | 晚到复核不再标差异或把箱推进 PACKED。 |
| voidBox :1561 | 可按现有规则作废箱及标签 | 拒绝 `SHIPMENT_EVIDENCE_FROZEN` | 已确认后不能用作废重装改写箱。 |
| resolveDiscrepancy :1856 | 可解除差异并留痕 | 拒绝 `SHIPMENT_EVIDENCE_FROZEN` | 已确认后不能清除原差异或补记 OK。 |
| reprintBox :1490–1558 | 拒绝 `SNAPSHOT_NOT_CONFIRMED`；原有首次打印入口仍可用 | 仅基于该箱已确认的不可变快照创建独立补打任务，沿用 `print.execute`、既有范围与必填补打原因；缺快照拒绝 `CONFIRMED_SNAPSHOT_MISSING` | 现有实现作废标签、递增箱 seq 后才 enqueue。确认后补打改为原标签内容和原 QR，仅记录补打任务及其审计；没有确认快照的旧单不能从现态反造。 |

首次确认锁内核对最新箱、扫码和差异，并固定箱清单、明细、标签/QR、复核结果以及用于补打的不可变数据和版本引用；同事务提交。可在锁外用已固定的数据、模板版本及格式渲染，入队前锁内复核快照 ID；所有已确认箱唛再输出路径共用该门禁，普通 enqueue/retry 不得绕过。补打只改变打印账本，不修改箱、标签版本、差异、扫描或原快照。若箱变更先提交，确认使用新证据（出现未解差异或数量不符则拒绝）；若确认先提交，晚到箱写入拒绝。取消后 enqueue、retry、reprint 均拒绝。箱准备动作归 WAN-231/WAN-230 已确认的 S0 映射，缺相应映射不得开放；补打沿用已有授权。

现有 `print.integration.test.ts:246–272` 断言在发货草稿阶段补打会轮换标签、旧码随即失效。候选实现将这段替换为草稿补打拒绝、确认后用原快照补打、旧码保留且扫码写入被拒的明确断言。依赖“补打即换码”的流程需调整，草稿首次打印仍保留。

## 事务、隔离与重放

1. 创建、确认、取消复用 S0 的租户/凭据/capability/归属检查。确认/取消可预查发货单的 orderId 用于定位；事务内重查关系与授权，按 `(tenantId, orderId)` 锁订单主行，之后才锁该发货单。订单确认也在同一订单行锁下复核 DRAFT（或同事务原子条件更新），防止晚到的二次订单确认覆盖 SHIPPED。订单行在基线无编辑入口；未来改量或改占用状态同样先锁订单，再按 ID 顺序锁明细。不同订单独立。
2. 使用 READ COMMITTED，在获取订单锁之后以**后续语句**复读订单、行、发货单与明细，确保等待事务能看到前次提交；租户会话沿用现有 `withTenantSession`。锁前的校验只作提示。确认时在首次状态转移分支重查装箱差异、箱数量及本单归属、总占用和实发上限。箱操作及队列按上面两张状态矩阵串行化；确需同时锁箱和任务时先箱后任务，各自按 ID 升序。模板渲染、物理打印和外部调用留在锁外。
3. 创建写主表、各行和一次 SHIPMENT_CREATED；取消切状态并审计一次 SHIPMENT_CANCELLED；确认写 shipment 状态/时间、从同事务事实重算并更新订单投影、写一次 SHIPMENT_CONFIRMED。取消不改变实发进度；只有首次状态转移写业务审计。审计与状态/明细同一提交，任何一步失败全部回滚，随后可用原操作标识重放。既有超占用拒绝新增和首次确认，仍允许取消未发单解除占用；历史已经超发的事实保留，提示异常交织序处理，禁止通过自动取消或截断伪造账本。
4. 创建保留旧请求，新增可选 `idempotencyKey`（建议 UUID）。新客户端对一次用户意图生成并持有同一个键，遇超时、响应丢失或提交未知仍用原键。事务锁内在可发状态与量检查**之前**查已授权的键；以新建时归一化的明细（含顺序、单位、milli）和可空物流字段的规范化指纹对照。同键同载荷返回原 ID 的当前视图，取消也不回收键；异载荷返回 409/`IDEMPOTENCY_CONFLICT`。用 `(tenant_id,order_id,idempotency_key)` 唯一约束，旧行键为空；键与指纹随主表和审计一起提交。无键兼容调用发生提交未知时，先查订单发货列表、核对后再决定重发。数量/状态冲突沿用现有 400 + reason；500/连接中断优先由原键恢复，可查订单/发货 GET。无无限重试、重试抢额度或扩大超时。
5. 详情、待发货、工作面读模型和打印实时视图共用相同状态过滤和按行累计算法。一个响应里展示的订单投影与数量使用同一读取快照（查询可合并成单条，或由只读一致快照包住各读；跨请求各自按读取时点）。创建/确认控制器可能在提交后组装视图失败，重试规则仍生效；不要把 HTTP 500 推断为未提交。本批打印文档仍用本批行和单位；实时视图的累计量需要和读取时点的订单明细对齐，既有文档快照保留生成时事实。混合单位新增逐单位汇总，数值型合计只在同单位时有值；服务端、严格 Zod 消费端与显示同步切换。装箱总量校验逐行或逐单位，等数字跨单位不能互抵。

## 墨子实现清单

| 最小修改范围 | 工作 |
| --- | --- |
| `apps/api/src/kernel/{order-shipments,orders,workbench}.service.ts` | 同订单锁协议和写审计；复用一个本地履约归集实现供订单详情、工作面和打印读取。订单详情暴露逐行实发、未发和占用（联动 Orders/Workbench 严格 schema）。订单列表 shippedLineCount 只按实发。 |
| `apps/api/src/kernel/print/{print-view,print-jobs}.service.ts`、`apps/api/src/http/print.controllers.ts` | 共用发货锁和六入口门禁，冻结确认快照，发货打印的 claim/cancel/report 条件写及原 ID 终态保护。已有 HTTP/WSS 设备入口复用服务。新增 POST /api/shipments/:id/cancel；现有两个发货写路由保留响应形状；错误 reason 从内核转 HTTP。 |
| `packages/schema/src/{entities,print,kernel,labels}.ts`，必要时 `workspace.ts` | 键、逐行/逐单位数量投影、取消审计动作和标签。沿用 S0 权限映射处理取消，交织序确认；不可扩大角色。 |
| `packages/db/src/schema/{orders,print}.ts` 和一份新 Drizzle 迁移 | 追加创建键、指纹与唯一约束；复用现有不可变打印快照存储，必要时添加确认快照引用。既有行可空，历史迁移保留。先在一次性库用旧版数据形状升级。 |
| `packages/core/src/{api-client,hooks,mock-client}.ts`、`apps/web/src/today-page.tsx`、`apps/web/app/(desktop)/shipping/[orderId]/page.tsx`、`apps/web/app/(desktop)/panorama/orders/[orderId]/page.tsx` | 持有创建键，取消动作接入，确认及取消刷新相关订单详情、列表/漏斗、待发货和打印缓存。按单位显示“已发 / 未发 / 已占用”相应字段；同步严格解析与 mock。 |
| `apps/api/test/{concurrency,print,workbench}.integration.test.ts`、`test/print.e2e.test.ts` | 复用夹具，落实下列带 ID 的矩阵。确认并发用例从“一成一拒”改为“两次同 ID 成功、一业务审计”。验收模式下四文件缺库或缺业务表直接失败。 |

**存量与回退。** 一次性库先造旧投影假满和超占用，产出差异清单。历史投影更正独立提交审查，不随实现或迁移执行；任何生产数据操作须经真实人类对当次对象、范围和回退明确确认。独立方案可在订单锁下重读事实，确认过但部分实发的订单按证据恢复原可发阶段；缺生产阶段事实时建议 CONFIRMED，订单有效性无依据时交人工核对。保留 COMPLETED/CANCELLED、历史单据、实发事件和打印快照。基线没有实际历史数据分布。回退保留可空字段和事实，切回前先暂停受影响写入口并审查 R3/R4 与设备竞态复现风险。

## 包公验收矩阵（S0 后）

用例标题以 `[WAN-237:<ID>]` 开头，例如 `it("[WAN-237:CREATE_RACE] 100 米并发建单", ...)`。每个 ID 在指定文件中恰有一条顶层 Vitest 用例，需在该条内断言下列所有分支；可使用同一用例内的夹具/循环。

| 文件（`apps/api/test/`） | ID | 可观察的通过条件 |
| --- | --- | --- |
| concurrency.integration.test.ts | CREATE_RACE | 同订单 100 米，以两个独立连接/两个不同键在锁点设屏障；两个顺序都仅一笔成功，另一笔 `QUANTITY_EXCEEDED`。主表、明细、创建审计仅一套，占用 60、可建 40、实发 0。不同订单作独立对照。 |
| concurrency.integration.test.ts | CONFIRM_REPLAY | 双击同单返回同 ID/首次时间、一次审计；两张 60+40 并发确认后订单实发 100，累计与状态无丢更新。 |
| concurrency.integration.test.ts | CANCEL_REPLAY_RACE | 同键同载荷并发与丢响应后重放只一次创建审计；异载荷 409。取消/确认各抢先一次，后到一方拒绝；取消 60 后可建 100，旧键不复活旧单。 |
| concurrency.integration.test.ts | ROLLBACK | 测试失败点分别设在创建主表、确认投影后及成功审计提交前；失败后重读头、行、投影、审计都与失败前一致。去掉失败点，用原键或 shipmentId 重放仅成功一次；审计含租户、主体、发货单和 S0 来源。并发试验要证明锁等待及锁后复读。 |
| workbench.integration.test.ts | PARTIAL_PROGRESS | 确认 10 后订单仍可发，进度 10、实发 10、未发 90；建第二草稿后实发仍 10、可建 0；确认 90 才 SHIPPED/100，且退出待发货。 |
| workbench.integration.test.ts | MULTI_UNIT | 重复明细累计，异单位独立分组；数量/单位错误及舍入到零整笔拒绝；0.333+0.667 发完，任一行未满则最多 99%。 |
| workbench.integration.test.ts | LEGACY_PROJECTION | 旧 CANCELLED 不计、DELIVERED 计实发。假满和超占用/超发出现在差异清单；历史事实保留。 |
| print.integration.test.ts | DEVICE_RACE | 以两连接屏障验证取消先提交，claim 无载荷且迟到 PRINTING/DONE 零写入；claim 先提交，SENT 和 PRINTING 均拒绝两种取消并保持占用。错代理拒绝，原领取者可信 DONE/FAILED 提交后才可取消发货；结束之后迟到回报拒绝。测试历史已领取却标取消且缺可信结束时仍阻止释放，以及取消后拒绝新任务、重试。 |
| print.integration.test.ts | BOX_FREEZE | 箱变更先提交（至少包含产生差异/解除差异），确认按新事实拒绝/接受；确认先提交，五个变更入口均拒绝，箱、扫码、差异与审计不变。发货取消后六入口均拒绝；无箱确认兼容行为有正例。 |
| print.integration.test.ts | CONFIRMED_REPRINT | 草稿补打拒绝；SHIPPED/DELIVERED 只基于冻结快照入新任务；箱、扫码、差异、标签 seq 与快照哈希不变。缺快照的旧单及取消单拒绝且无任务。 |
| print.e2e.test.ts | API_PRINT_PARITY | 对照订单详情、工作面、订单列表/漏斗、待发货、发货详情和打印中心摘要；按行/单位与账本一致。预览和打印快照分别保留本批 10 和 90，旧快照可追溯。 |
| print.e2e.test.ts | S0_AUTH | 从 HTTP 与内核核对创建/确认/取消的角色、归属、租户和凭据来源；拒绝路径零业务写入和成功审计。 |

候选 SHA、Node 版本、运行命令、逐用例执行/失败/跳过及表/审计计数须绑定验收收据。以下从候选仓库根执行，前提是 S0 已验收、依赖已安装、已单独配置新建 pgvector/PG16 一次性库及其 RLS 应用账号，并给 Nest HTTP 用例配置隔离 Redis；人工核对两个 PG URL 指向同一专用实例及库。实现时在四文件的测试前置检查中接入 `WAN237_REQUIRE_DISPOSABLE_DB=1`：必须使用显式 URL；连接错误、缺表（至少 orders、order_items、shipments、shipment_items、order_boxes、scan_events、print_jobs、print_job_events、audit_log 及各文件夹具依赖）或服务启动失败直接抛错并保留原因。现有 concurrency/workbench 的 skip 分支在该验收模式下 fail-closed；打印显式跳过变量从命令环境移除。实库用完销毁测试实例，由执行者保留 JSON、计数与快照。

将附件 `WAN-237-check-receipt.mjs` 下载到本地，`WAN237_RECEIPT_CHECKER` 指向其绝对路径。命令每次生成新 JSON；Vitest 退出、缺 JSON、指定文件/用例缺失或重名、执行数为零、失败/跳过或汇总不一致任一项都会使验收命令非零退出。

```sh
(
  set -eu
  : "${WAN237_TEST_DB_URL:?请提供已核对的一次性测试库管理员 URL}"
  : "${WAN237_TEST_APP_DB_URL:?请提供同一库的 RLS 应用角色 URL}"
  : "${WAN237_TEST_REDIS_URL:?请提供一次性测试 Redis URL}"
  : "${WAN237_RECEIPT_CHECKER:?请提供收据校验附件的绝对路径}"
  test -f "$WAN237_RECEIPT_CHECKER"
  export DATABASE_URL="$WAN237_TEST_DB_URL" APP_DATABASE_URL="$WAN237_TEST_APP_DB_URL"
  export REDIS_URL="$WAN237_TEST_REDIS_URL"
  export NODE_ENV=test AUTH_MODE=dev WAN237_REQUIRE_DISPOSABLE_DB=1
  unset PRINT_TEST_SKIP_REASON
  pnpm --filter '@weave-order/api^...' build
  pnpm --filter @weave-order/db migrate
  pnpm --filter @weave-order/db migrate:check
  mkdir -p "$PWD/apps/api/test-results"
  receipt_dir=$(mktemp -d "$PWD/apps/api/test-results/wan-237.XXXXXX")
  receipt="$receipt_dir/vitest.json"
  vitest_status=0
  pnpm --filter @weave-order/api exec vitest run --reporter=default --reporter=json \
    --outputFile.json="$receipt" \
    test/concurrency.integration.test.ts test/workbench.integration.test.ts \
    test/print.integration.test.ts test/print.e2e.test.ts || vitest_status=$?
  printf 'Vitest JSON: %s\n' "$receipt"
  check_status=0
  node "$WAN237_RECEIPT_CHECKER" "$receipt" || check_status=$?
  test "$vitest_status" -eq 0 && test "$check_status" -eq 0
)
```

## 本轮实际执行与待验证项

- Node v22.23.5。检查根/API `package.json`、`apps/api/vitest.config.ts` 与已有打印守卫。仓库纯入口 `node --test scripts/dev.test.mjs` 实跑 **7 执行、7 通过、0 失败、0 跳过**。API Vitest 与生产内核未导入。
- 将 `WAN-237-probe.test.mjs` 和 `WAN-237-check-receipt.mjs` 放到同一目录，执行 `node --test --test-reporter=tap WAN-237-probe.test.mjs`。实际 **18 执行、18 通过、0 失败、0 跳过、0 取消**，其中 15 条内存状态模型、3 条合成收据用例。探针只依赖 Node 内建与本地收据纯函数。实际 Vitest 收据留待 S0 后生成。顺序模型模拟两种提交先后；数据库锁、持久化键、回滚、真实 HTTP 和设备执行仍待实测。
- 离线核对契约表和校验器的 12 个编号一致，命令通过 `bash -n`。收据 CLI 对四文件、12 用例的合成全通过报告退出 0，对缺 JSON 和含跳过的报告各退出 1；12 是合成断言数，未计作真实 Vitest 执行。
- 未连接数据库、启动 PG、执行 SQL/迁移/故障注入或复跑 WAN-235。没有验证生产数据、并发事务、权限/真实请求或物理打印；本工单交付 S3 的实现契约和探针，等待织序裁决并安排包公独立复核。
- 仓库初末 HEAD 与 origin/main 一致，工作树干净、`git diff --check` 与 `git diff --cached --check` 成功。产物在 checkout 外通过 Multica 附件交付；无版本控制文件改动，无 PR。
