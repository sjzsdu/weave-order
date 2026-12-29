# 智能体

产品里的智能体叫“小织”。每个成员有一个专属的会话式智能体：会话按人隔离，工具范围等于该成员权限内的能力全集，读写共用同一条工具通道。所有会改变业务终态的动作必须由人确认后执行。

## 1. 形态与入口

| 能力 | 支持 | 说明 |
| --- | --- | --- |
| 专属会话 | 是 | 每个成员可建多个会话，按最近活动排序；仅创建人可见 |
| 会话列表 | 是 | 新建、重命名、归档、恢复；显示上下文与最近状态 |
| 会话上下文 | 是 | 可绑定客户、样品、报价、订单、事项；绑定只提供默认参数，不放大数据范围 |
| 消息流 | 是 | 文本 + 附件（≤20 个图片/PDF，单条文本 ≤4000 字）；移动端支持语音转写 |
| 工具轨迹 | 是 | 每次工具调用可展开入参摘要、结果、耗时、错误码 |
| 产物卡 | 是 | 草稿、候选样品、价格建议、对账单预览等结构化结果 |
| 确认卡 | 是 | 执行类与终态类动作先生成卡片，人确认后由内核执行 |
| 理解卡 | 是 | 一次输入含多字段或多任务时，先确认理解再执行 |
| 撤销/重试 | 是 | 终态执行前 10 分钟内可撤销；失败/超时可重试，已出卡动作沿用原卡 |
| 跨设备 | 是 | 会话在服务端，桌面与移动共享同一会话 |
| 执行器未接入 | 是 | 显示“尚未接入”，不伪造结果 |
| 删除会话 | 否 | 只归档，不物理删除 |
| 跨人会话 | 否 | 不提供读取他人会话；协作通过事项与单据 |
| 自动确认 | 否 | 见 §5 |

入口：

| 入口 | 行为 |
| --- | --- |
| `/xiaozhi` | 会话列表 + 当前会话；一级导航 |
| 工作台统一输入 | 在当前会话继续，或新建会话并带入工作台上下文 |
| 客户 360 | 新建会话并绑定客户 |
| 报价工作台 / 订单 / 应收 / 样品抽屉 | “问小织”新建或切换会话，并绑定当前单据 |
| 移动端相机 / 开报价 | 新建或继续最近会话；图片进入统一输入 |
| 客户回复 | 新建或继续该客户的会话，带入回复上下文 |

## 2. 工具目录

工具不是手写清单，而是能力目录的投影：

1. 每个业务动作（各模块功能清单中的可执行项）对应一个工具；工具声明 `toolKey`、写级别、所需能力、审计动作。未登记的动作不允许在会话中执行。
2. 写工具 = 发起人能力 ∩ 数据范围；读工具 = 登录 ∩ 数据范围。会话只展示可用工具，调用时服务端再校验一次；角色或范围变更后立即生效。
3. 写工具分三级：`DRAFT` 只落草稿并直接执行；`ACTION` 有外部副作用但不改业务终态；`TERMINAL` 改业务终态。`ACTION` 与 `TERMINAL` 都生成确认卡。
4. 工具不能直接写权威金额与状态；金额由内核计算，终态由内核在确认后推进。
5. 读工具单次返回 ≤50 条，超出时要求收窄条件；成本、跨业务员价格、手机号/邮箱按各自能力裁剪或脱敏。
6. 平台管理端（租户、订阅、账单、平台审计）不进入工具目录；租户内智能体不可跨租户调用。
7. 模型每轮只挂载当前上下文相关的工具组（10–20 个）与元工具；跨组动作先经 `agent.searchTools` / `agent.describeTool` 检索后临时挂载。可触达范围仍是权限全集，上下文只影响挂载，不影响授权。

### 2.1 元工具

| 工具 | 作用 |
| --- | --- |
| `agent.searchTools` | 按自然语言检索当前成员可用工具 |
| `agent.describeTool` | 返回入参、出参、写级别、所需能力 |
| `agent.explainError` | 把错误码翻译为原因与下一步 |

### 2.2 领域工具组

| 领域 | 读（登录 + 数据范围） | 草稿（直接执行） | 执行/终态（确认卡） |
| --- | --- | --- | --- |
| 客户与联系人 | `customer.search`、`customer.get360`、`customer.timeline`、`contact.list`、`customer.mergePreview` | `customer.createDraft`、`customer.updateDraft`、`contact.add`、`contact.update` | `customer.merge`（TERMINAL，`resource.merge`） |
| 样品 | `sample.search`、`sample.get`、`sample.findByImage`、`sample.findBySpec`、`sample.priceTiers`、`sample.shipmentHistory` | `sample.createDraft`、`sample.updateDraft`、`sample.addImage`、`sample.setPrimaryImage` | `sample.archive`（ACTION，`sample.write`） |
| 报价与寄样 | `quote.list`、`quote.get`、`quote.history`、`quote.shareStats`、`pricing.history`、`pricing.crossPerson`（需 `pricing.cross_person.read`） | `quote.createDraft`、`quote.updateDraft`、`quote.addLines`、`quote.setExpiry`、`quote.setRemarks`、`quote.suggestPrice`、`sampleShipment.createDraft`、`sampleShipment.updateDraft` | `quote.confirm`（TERMINAL，`quote.confirm`）、`sampleShipment.confirm`（TERMINAL，`sampleShipment.confirm`）、`quote.share.create` / `quote.share.revoke`（ACTION，`quote.write`） |
| 事项与工作台 | `item.list`、`item.get`、`item.timeline`、`workbench.summary` | `item.create`、`item.transition` | `item.close`（TERMINAL，`item.write`） |
| 订单与发货 | `order.list`、`order.get`、`shipment.list`、`shipment.get`、`box.list`、`scan.list` | `shipment.createDraft`、`shipment.addBox`、`shipment.setAddress` | `shipment.confirm`（TERMINAL，`shipment.confirm`） |
| 应收与回款 | `receivable.list`、`receivable.get`、`payment.list`、`statement.preview`、`customer.receivableBalance` | `statement.buildPreview` | `payment.record`（TERMINAL，`payment.record`） |
| 打印 | `print.template.list`、`print.job.list`、`print.device.status` | `print.job.preview` | `print.job.create`（ACTION，`print.execute`）、`print.template.publish`（TERMINAL，`print.template.publish.html`） |
| 资源与识别 | `resource.listDrafts`、`resource.fieldSources`、`reply.list`、`import.preview` | `resource.proposeField`、`reply.ingest` | `resource.confirmAvailable`（TERMINAL，`data.import`）、`import.commit`（ACTION，`data.import`） |
| 设置与成员 | `fieldOption.list`、`member.list`、`audit.search`、`settings.get`、`usage.credits` | — | `fieldOption.create` / `rename` / `disable` / `restore` / `reorder` / `merge`（ACTION，`field_options.manage`）、`codeRule.update`（ACTION，`settings.edit`）、`measureUnit.setDefault`（ACTION，`settings.edit`）、`settings.updateSalesContact`（ACTION，`settings.edit`）、`member.invite` / `member.updateRole` / `member.updateDataScope` / `member.disable`（TERMINAL，`member.invite`；授予 OWNER 还需 `member.owner.grant`） |

导出类工具统一为 `ACTION`，需确认并写审计；导出内容仍按数据范围裁剪。`audit.search` 与 `usage.credits` 另按 `audit.read.*` / `billing.view` 裁剪。

### 2.3 工具调用规则

1. 入参携带会话、上下文、幂等键；租户与操作人由服务端注入，客户端不能自报。
2. 修改类写工具携带期望版本；版本冲突返回 `VERSION_CONFLICT`，不覆盖他人改动。
3. 工具返回机器可读错误码：`FORBIDDEN`、`NOT_FOUND`、`VERSION_CONFLICT`、`INVALID_INPUT`、`NEEDS_CONFIRMATION`、`CONFIRM_EXPIRED`、`CONFIRM_REJECTED`、`TIMEOUT`、`EXECUTOR_NOT_CONNECTED`、`QUOTA_EXCEEDED`、`RATE_LIMITED`、`INTERNAL`。
4. 建议类结果必须带依据与出处；相似度、命中原因、定价依据不能由模型自述一个分数。
5. 执行器未接入或模型不可用时显式失败，不返回空成功。

## 3. 会话、消息与确认卡

### 3.1 会话 `agent_sessions`

| 字段 | 类型 | 说明 |
| --- | --- | --- |
| `id` | UUID | 会话 ID |
| `title` | 文本(80) | 自动取首条消息摘要，可改名 |
| `status` | 枚举 | `ACTIVE`、`ARCHIVED` |
| `context` | 结构 | 可空；`customerId`、`sampleId`、`quoteId`、`orderId`、`itemId` 任意组合 |
| `createdBy` | 成员 | 会话所有者，不可转移 |
| `lastActivityAt` | 时间 | 列表排序依据 |
| `messageCount` | 整数 | 消息数 |
| `creditsUsed` | 整数 | 本会话消耗的 AI credits |
| `retentionUntil` | 时间 | 到期清空正文与附件 |
| `archivedAt` | 时间 | 非空即归档 |

### 3.2 消息 `agent_messages`

| 字段 | 类型 | 说明 |
| --- | --- | --- |
| `id` | UUID | 消息 ID |
| `sessionId` | 会话 | 引用会话 |
| `role` | 枚举 | `user`、`assistant`、`tool`、`system` |
| `content` | 文本(4000) | 文本内容 |
| `attachmentIds` | 引用数组 | 最多 20 个原件 |
| `intentId` | 意图 | 可空；需要走统一输入时关联 |
| `status` | 枚举 | `SENDING`、`SENT`、`FAILED` |
| `createdAt` | 时间 | 发送时间 |

### 3.3 工具调用 `agent_tool_calls`

| 字段 | 类型 | 说明 |
| --- | --- | --- |
| `id` | UUID | 调用 ID |
| `sessionId` / `messageId` | 引用 | 所属会话与消息 |
| `toolKey` | 文本 | 工具键 |
| `writeLevel` | 枚举 | `READ`、`DRAFT`、`ACTION`、`TERMINAL` |
| `input` | JSON | 入参摘要 |
| `outputSummary` | JSON | 结果摘要，不存大对象 |
| `status` | 枚举 | `RUNNING`、`SUCCEEDED`、`FAILED`、`NEEDS_CONFIRMATION`、`REJECTED` |
| `errorCode` | 文本 | 机器可读错误码 |
| `durationMs` | 整数 | 耗时 |
| `draftRef` | 结构 | 产出的草稿类型与 ID |
| `confirmationId` | 引用 | 对应的确认卡 |
| `idempotencyKey` | 文本 | 请求幂等键 |

### 3.4 确认卡 `agent_confirmations`

| 字段 | 类型 | 说明 |
| --- | --- | --- |
| `id` | UUID | 确认卡 ID |
| `sessionId` / `toolCallId` | 引用 | 来源会话与工具调用 |
| `action` | 文本 | 动作键，如 `quote.confirm` |
| `targetType` / `targetId` | 枚举 / 引用 | 作用对象 |
| `payload` | JSON | 关键变更前后、金额影响、影响条数 |
| `requiredCapability` | 文本 | 批准所需能力 |
| `requestedBy` | 成员 | 发起人 |
| `assigneeId` | 成员 | 当前待办人，默认发起人，可转交 |
| `status` | 枚举 | `PENDING`、`APPROVED`、`REJECTED`、`EXPIRED`、`CANCELLED` |
| `decidedBy` / `decidedAt` | 成员 / 时间 | 处理人与时间 |
| `expiresAt` | 时间 | 默认 24 小时 |
| `idempotencyKey` | 文本 | 同一动作只执行一次 |

确认卡规则：

1. 卡面必须显示动作、对象、关键变更前后、金额影响、所需能力与有效期。
2. 同一工具调用只生成一张有效卡；重复请求返回同一张，不重复出卡。
3. 批准人必须是当前待办人，并实时具备卡片声明的能力与数据范围；不满足时只能转交，不能批准。
4. 转交后卡片进入对方会话与工作台“等你决定”，原会话收到状态消息；同一卡片不复制。
5. 批准执行走原内核服务，复用原幂等键与审计；智能体不重写业务逻辑。
6. 拒绝后参数可改再发起；终态动作不自动重试。
7. 24 小时未处理置 `EXPIRED`；过期需重新发起。
8. 执行结果以系统消息写回原会话，并保留工具调用与确认链路。

## 4. 理解卡

一次输入涉及多字段或多任务时，小织先给理解卡；单轮查询不强制。

| 字段 | 说明 |
| --- | --- |
| `kind` | 意图类型：报价、建样、建档、查询、其他 |
| `summary` | 一句话解读 |
| `slots` | 抽取到的槽位（客户名、样品名、数量等） |
| `pendingQuestions` | 必须由人补齐的问题，最多 20 个 |
| `fields` | 逐字段的值、出处、状态、是否必填、是否待补、提示 |
| `tasks` | 一次输入可派生的任务，最多 10 个 |

1. 必须区分“必填阻断项”和“建议补充项”。
2. 克重、门幅等不得猜测；缺单位视为未填。
3. 用户确认或纠正后才执行；纠正后重新计算槽位与任务。
4. 一次输入可派生多个任务，每个任务独立产生工具调用与确认卡。

## 5. 边界（明确不做）

| 能力 | 支持 | 说明 |
| --- | --- | --- |
| 自动确认报价 | 否 | 必须由具备 `quote.confirm` 的人确认 |
| 自动确认寄样 | 否 | 只能产草稿并生成确认卡 |
| 自动确认发货 | 否 | 必须由人确认 |
| 自动记回款 | 否 | 只能生成回款确认卡，由人确认后入账 |
| 自动合并客户 | 否 | 必须由具备 `resource.merge` 的人确认 |
| 自动改价/改金额 | 否 | 金额由确定性内核计算 |
| 自主创建新字典项 | 否 | 未命中时标记待确认，由人落成选项 |
| 自动改成员权限 | 否 | 必须由人确认 |
| 越过数据范围 | 否 | 工具按发起人范围裁剪 |
| 平台管理操作 | 否 | 平台控制面不在工具目录 |
| 删除或改写审计 | 否 | 审计只追加 |

## 6. 状态与规则

### 6.1 会话

| 当前状态 | 可流转到 | 触发方式 |
| --- | --- | --- |
| `ACTIVE` | `ARCHIVED` | 用户归档 |
| `ARCHIVED` | `ACTIVE` | 用户恢复 |

### 6.2 工具调用

| 当前状态 | 可流转到 | 触发方式 |
| --- | --- | --- |
| `RUNNING` | `SUCCEEDED` | 执行成功 |
| `RUNNING` | `FAILED` | 执行失败或超时 |
| `RUNNING` | `NEEDS_CONFIRMATION` | 生成确认卡 |
| `NEEDS_CONFIRMATION` | `SUCCEEDED` | 人批准且内核执行成功 |
| `NEEDS_CONFIRMATION` | `FAILED` | 人批准但执行失败，或卡片过期 |
| `NEEDS_CONFIRMATION` | `REJECTED` | 人拒绝 |

### 6.3 确认卡

| 当前状态 | 可流转到 | 触发方式 |
| --- | --- | --- |
| `PENDING` | `APPROVED` | 当前待办人且具备卡片能力 |
| `PENDING` | `REJECTED` | 当前待办人且具备卡片能力 |
| `PENDING` | `EXPIRED` | 超过 24 小时 |
| `PENDING` | `CANCELLED` | 发起人或会话所有者撤回 |

意图状态与流转见 [07-resources-inbound.md](07-resources-inbound.md) §3；会话中的统一输入仍走同一意图状态机。

规则：

1. 所有意图共用一套通道与状态机，不为每个入口单独实现。
2. 智能体继承发起人的数据范围与能力，不能越权读取或写入。
3. 产出的客户、样品、报价都进入草稿，不直接成为可用数据。
4. 不能修改已确认报价、已发货订单、已记账回款。
5. 会话只属于创建人；归档保留历史，不提供物理删除。
6. 保留期默认 180 天；到期清空消息正文与附件，保留工具调用与确认的审计摘要。
7. 执行器未接入或模型不可用时显式失败，不能返回空成功。
8. 客户回复识别为询价时，只有同时具备样品与数量才自动生成报价草稿；否则只入库并提示补样品。
9. 每次模型调用与工具调用计入 AI credits；额度耗尽时新请求返回 `QUOTA_EXCEEDED`，已生成草稿与待确认卡不受影响。

## 7. 权限

| 操作 | 所需能力 | 说明 |
| --- | --- | --- |
| 打开小织、创建会话 | 登录 | 全部角色 |
| 使用读工具 | 登录 + 数据范围 | 只返回范围内数据 |
| 使用草稿工具 | 对应写能力 | 只落草稿 |
| 使用执行/终态工具 | 对应能力 | 只生成确认卡 |
| 批准确认卡 | 卡片声明的能力 | 仅当前待办人；实时校验，不满足只能转交 |
| 转交确认卡 | 登录 | 仅当前待办人或会话所有者；只能转交给在职成员 |
| 查看会话 | 会话所有者 | 不提供跨人会话读取 |
| 查看工具调用审计 | `audit.read.own` / `audit.read.all` | 按审计范围 |

## 8. 租户可配置

| 配置项 | 位置 | 影响 |
| --- | --- | --- |
| 会话保留天数 | 设置 > 小织会话（`agentSessionRetentionDays`） | 默认 180 天，范围 30–365；只影响之后新建的会话 |
| 模型覆盖 | 设置 > 小织模型 | 网关地址、日常模型、复杂任务模型、模型白名单、自带 Key；生效优先级为租户 > 平台全局 > 环境变量；影响会话及全部模型任务 |
| AI credits 额度 | 平台配置 | 租户只读；耗尽后拒绝新请求 |
| 字段选项 | 设置 > 字段选项 | 工具解析字典的唯一来源 |
| 业务员联系方式 | 设置 > 打印与外设 | 报价分享页名片 |
| 会话内终态确认开关 | 未实现/待确认 | 当前代码未查到该租户开关，终态动作一律走确认卡 |

不提供租户级提示词、逐工具开关、自定义工具或模型自主确认。

## 9. 审计

1. 会话创建、归档、恢复写审计。
2. 每次工具调用记录工具键、入参摘要、结果摘要、错误码、耗时。
3. 确认卡生成、转交、批准、拒绝、过期写审计；批准记录确认人、能力与目标版本。
4. 终态执行与撤销写审计，并关联原业务动作的审计记录。
5. 额度拒绝与越权尝试写审计。
6. 审计不存消息全文与附件内容，只存会话 ID、工具调用 ID 与摘要。
