---
id: A-MOD-001
owner: 鲁班
---

# 模块、依赖与运行边界

| 模块 / 真实入口 | 职责和约束 |
| --- | --- |
| [租户网关](../../../apps/api/src/gateway)、[HTTP](../../../apps/api/src/http)、[CLI](../../../apps/cli) | Casdoor 认证后绑定本地租户成员；只返回有权租户及原因。PAT 仅按服务端 scope，敏感例外以不变量为准。 |
| [内核](../../../apps/api/src/kernel)、[Schema](../../../packages/schema/src)、[DB](../../../packages/db/src/schema) | 客户及联系人同客户归属；样品是规格资源而非库存。API/tool 以相同 Zod 约束并在服务端核对上下文。数据库变更追加 Drizzle 迁移与 RLS/GRANT，不得覆盖已合并迁移。 |
| [输入管线](../../../apps/web/src/use-inbound-submit.ts)、[事项](../../../apps/api/src/kernel/items.service.ts)、[编排](../../../apps/api/src/agent)、[工具](../../../apps/api/src/tools) | 工作台与小织是聚合/输入，不是事项账本。带来源，缺项 WAITING_INPUT、需选择 WAITING_DECISION。模型仅建议，不猜成本或自动联系客户。 |
| [编号](../../../apps/api/src/kernel/code-number.service.ts)、[规则](../../../packages/db/src/schema/code-rules.ts) | 内核在写业务的事务内取号并处理唯一冲突。手工料号与自动草稿分开，显式改码需影响预览。 |
| [检索](../../../apps/api/src/kernel/search.service.ts)、[图片索引](../../../apps/api/src/kernel/image-index.service.ts)、[OCR](../../../apps/api/src/platform/ocr.ts)、[媒体](../../../apps/api/src/media/media.service.ts) | 原件、索引和派生缩略图分开。真实 provider 失败显式报错，不能伪成功降级哈希。OCR 低置信逐字段人工复核。 |
| [打印内核](../../../apps/api/src/kernel/print)、[代理](../../../apps/print-agent)、[产品 C-005](../../product/contracts/C-005.md) | 模板用不可变版本、变量白名单和安全渲染。预览/PDF 是兜底非出纸证明。订单发货关联任务遵守 A-C-002。 |
| [平台 API](../../../apps/platform-api)、[平台 DB](../../../packages/control-db) | 租户业务不可由控制面直接读写。管理配置版本、试算/合同锁价、双人复核和计量。 |
| [环境](../../product/contracts/C-007.md) | 本地 persona 仅 dev；测试与生产独立。仅在授权的一次性环境核对，无当次授权不跑生产 SQL。 |

各端组件和样式只按 [ui-substrate](../ui-substrate.md)；领域 API、包或路由不存在时不写成已存在。更换 provider、增加生产表或扩权不属于本次范围。
