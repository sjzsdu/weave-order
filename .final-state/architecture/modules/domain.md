---
id: A-MOD-DOMAIN
owner: 鲁班
---

# 领域模块

| 模块 | 主要位置 | 职责 | 不负责 | 产品依据 |
| --- | --- | --- | --- | --- |
| 客户与联系人 | `apps/api/src/kernel/customers.service.ts`、`contacts.service.ts`、`customer-aggregates.ts` | 客户、联系人、合并、全景动态 | 报价计算、订单来源 | [01](../../product/modules/01-customers.md) |
| 样品 | `apps/api/src/kernel/samples.service.ts`、`sample-images.service.ts`、`sample-index.service.ts` | 样品、图片、价格阶梯、以图找样 | 报价、订单 | [02](../../product/modules/02-samples.md) |
| 报价 | `apps/api/src/kernel/quotes.service.ts`、`quote-pricing.service.ts`、`pricing.service.ts`、`price-rules.ts` | 计算、版本、确认、分享 | 客户接受、订单创建 | [03](../../product/modules/03-quotes.md) |
| 订单发货 | `apps/api/src/kernel/orders.service.ts`、`order-shipments.service.ts`、`fulfillment-quantities.ts`、`print/print-jobs.service.ts` | 订单投影、发货单、箱、扫码、打印队列、写锁 | 订单来源系统、模板编辑 UI | [04](../../product/modules/04-orders-shipping.md) |
| 应收与回款 | `apps/api/src/kernel/receivables.service.ts`、`receivable-event-fingerprint.ts`（计划态） | 应收、回款流水、对账单、事件指纹（未接线） | 支付渠道、事件表落库 | [05](../../product/modules/05-receivables.md) |
| 打印 | `apps/api/src/kernel/print/`、`apps/api/src/http/print.controllers.ts`、`apps/print-agent` | 模板、设备、任务、回执、代理领取 | 模板可视化编辑 UI | [06](../../product/modules/06-print.md) |
| 资源录入与统一输入 | `apps/api/src/kernel/inbound.service.ts`、`inbound-replies.service.ts`、`inbound-understanding.ts`、`resource-fields.service.ts` | 原件、草稿、字段出处、理解卡、客户回复 | 自动定稿 | [07](../../product/modules/07-resources-inbound.md) |
| 事项与工作台 | `apps/api/src/kernel/items.service.ts`、`workbench.service.ts` | 事项、状态流转、工作台聚合 | 业务单据创建 | [08](../../product/modules/08-items-workbench.md) |
| 智能体 | `apps/api/src/agent/`、`apps/api/src/tools/`、`apps/api/src/kernel/intents.service.ts`、`sessions.service.ts`、`confirmations.service.ts` | 工具注册、会话、工具调用、确认卡、理解卡、撤销 | 自动确认、自主改价、跨人会话 | [09](../../product/modules/09-agents.md) |
| 设置与权限 | `packages/schema/src/capabilities.ts`、`apps/api/src/kernel/`（members、field-options、code-number、measure-units） | 能力、成员、字段选项、编号、单位、用量 | 平台订阅 | [10](../../product/modules/10-settings-permissions.md) |
| 平台管理端 | `apps/admin`、`apps/platform-api`、`packages/control-db` | 租户、订阅、账单、用量、平台配置、Break-glass | 租户业务数据 | [11](../../product/modules/11-platform-admin.md) |
| 移动端 | `apps/mobile`、`packages/core` | 现场待办、客户、报价、样品、相机 | 批量导入、成员权限、模板编辑 | [12](../../product/modules/12-mobile.md) |

## 依赖

`web/mobile/quote/admin -> schema`；`web -> core + ui`；`mobile -> core`；`api -> schema + db`；`platform-api -> control-db`。领域模块之间通过服务接口或事件通信，不共享可写表。

## 数据所有权

| 数据 | 所有者 |
| --- | --- |
| 客户、联系人、样品、样品图片 | 租户业务库 |
| 报价、报价版本、分享链接、分享事件 | 租户业务库（分享服务写事实，客户页经 API 写客户事件） |
| 客户留言投递队列 | 租户业务库（分享服务与 `QUESTION_ASKED` 同事务写入，delivery worker 改状态与重试） |
| 事项时间线投影（业务员收件箱读模型） | 租户业务库（仅 delivery worker 按 `event_id` 追加事实；`item_id` 可空；收件箱为按 `assignee_id` 的读模型，无独立表、无独立屏幕；`handled_at`/`handled_by` 由人动作更新；不改 `items.status`/`nextAction`、不替代 `audit_log`） |
| 订单、订单行、发货单、箱、扫码事件 | 租户业务库 |
| 应收、回款流水 | 租户业务库 |
| 打印模板、设备、任务、日志 | 租户业务库 |
| 事项、意图、原件、客户回复、智能体会话、消息、工具调用、确认卡 | 租户业务库 |
| 审计日志 | 租户业务库（按月 RANGE 分区） |
| 租户、订阅、账单、发票、平台审计、Break-glass | 平台库 `control` schema |
| 用量聚合 | 平台库 `usage_daily` / `usage_events`，只保留日聚合 |
| 控制面登记 outbox | 租户业务库 `control_sync_outbox`，worker 投递到平台库 |

## 规则

1. 订单只读；发货与箱是独立子账本。
2. 报价确认与分享独立；分享不建订单。
3. 应收只由已确认事实生成；事件表与幂等回执为计划态（WIP）。
4. 打印任务不改业务状态。
5. 平台库不存租户业务明细；Break-glass 只读授权经租户侧执行。
6. 分享留言事实以 `QUESTION_ASKED` 事件为准，投递状态在 `quote_share_message_outbox`，二者同事务写入；投递失败不回滚事实、不删队列行，消费者以 `event_id` 幂等，见 [C-001](../contracts/C-001.md)。
7. 事项时间线与业务员收件箱是 `item_timeline_events` 的两种查询口径（`item_id` / `assignee_id`），不新建表或屏幕；投影不改事项状态机，事项状态变更仍写 `audit_log`，见 [C-001](../contracts/C-001.md)。
8. 智能体会话按创建人隔离；工具按能力与数据范围裁剪；执行/终态经确认卡复用原内核幂等键，见 [C-004](../contracts/C-004.md)。
