---
id: A-MOD-DOMAIN
owner: 鲁班
---

# 领域模块

| 模块 | 主要位置 | 职责 | 不负责 | 产品依据 |
| --- | --- | --- | --- | --- |
| 输入与智能体 | `apps/api/src/kernel`、`apps/ai` | 解析、匹配、理解卡、任务 | 自动定稿 | [资源与输入](../../product/modules/07-resources-inbound.md)、[智能体](../../product/modules/09-agents.md) |
| 报价 | `apps/api/src/kernel/quotes*`、`packages/quote-kernel` | 计算、版本、确认 | 客户接受、订单 | [报价](../../product/modules/03-quotes.md) |
| 订单发货 | `apps/api/src/kernel/order-shipments.service.ts` | 订单投影、发货、箱、打印任务、写锁 | 订单来源系统 | [订单与发货](../../product/modules/04-orders-shipping.md) |
| 应收 | `apps/api/src/kernel/receivables.service.ts` | 事件、余额投影、回款 | 支付渠道 | [应收](../../product/modules/05-receivables.md) |
| 打印 | `packages/schema/src/print.ts`、`apps/api` 打印控制器、`apps/print-agent` | 模板、设备、任务、回执 | 模板编辑 UI | [打印](../../product/modules/06-print.md) |
| 设置与权限 | `packages/schema/src/capabilities.ts`、`apps/api` 设置控制器 | 能力、成员、字段选项、编号、单位 | 平台订阅 | [设置与权限](../../product/modules/10-settings-permissions.md) |
| 平台控制面 | `apps/admin`、`apps/platform-api` | 租户、订阅、账单、平台配置 | 租户业务数据 | [平台管理端](../../product/modules/11-platform-admin.md) |

## 依赖

`web/mobile/quote -> schema + kernel`；`api -> schema + kernel`；`admin -> platform-api`。领域模块之间通过服务接口或事件通信，不共享可写表。

## 数据所有权

| 数据 | 所有者 |
| --- | --- |
| 客户、联系人、样品 | 租户业务库 |
| 报价、订单、发货、应收 | 租户业务库 |
| 打印模板、设备、任务 | 租户业务库 |
| 租户、订阅、账单、平台审计 | 平台库 |
| 用量聚合 | 平台库，只保留日聚合 |

## 规则

1. 订单只读；发货与箱是独立子账本。
2. 报价确认与分享独立；分享不建订单。
3. 应收只由已确认事实生成。
4. 打印任务不改业务状态。
5. 平台库不存租户业务明细。
