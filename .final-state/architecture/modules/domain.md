---
id: A-MOD-001
status: frozen
owner: 鲁班
---

# 模块、依赖与运行边界

| 模块 / 基线入口 | 权威和约束 |
| --- | --- |
| [租户网关](../../../apps/api/src/gateway)、[HTTP](../../../apps/api/src/http)、[CLI](../../../apps/cli) | Casdoor 认证后绑定本地租户成员；只返回有权租户及原因。切换更新服务端会话、重读上下文并隔离旧查询缓存；失败留原上下文，未知查当前租户；不新增密码系统或信任客户端自报角色。PAT 仅按服务端 scope，敏感例外以不变量为准。 |
| [内核](../../../apps/api/src/kernel)、[Schema](../../../packages/schema/src)、[DB](../../../packages/db/src/schema) | 客户及联系人同客户归属；样品是规格资源而非库存。订单、订单发货、寄样、报价、应收分别建模。API/tool 以相同 Zod 约束并在服务端核对上下文；最终数据转换留内核。数据库变更追加 Drizzle 迁移与 RLS/GRANT，先兼容读取、再切写；不得覆盖已合并迁移。 |
| [输入管线](../../../apps/web/src/use-inbound-submit.ts)、[事项](../../../apps/api/src/kernel/items.service.ts)、[编排](../../../apps/api/src/agent)、[工具](../../../apps/api/src/tools) | 工作台与小织是聚合/输入，不是事项账本。共享原件→可编辑理解→先查再建；带来源，缺项 WAITING_INPUT、需选择 WAITING_DECISION。任务可重试并保留失败步骤，已成功步骤以对象与回执恢复；模型仅建议，不猜成本/成分或自动联系客户。D9 见决策。 |
| [编号](../../../apps/api/src/kernel/code-number.service.ts)、[规则](../../../packages/db/src/schema/code-rules.ts) | 租户 Web 设置授权与预览，内核在写业务的事务内取号并处理数据库唯一冲突；老租户保留兼容规则。手工料号与自动草稿分开，显式改码需影响预览，旧码/二维码与重打留证；不默认回填或改历史号码。 |
| [检索](../../../apps/api/src/kernel/search.service.ts)、[图片索引](../../../apps/api/src/kernel/image-index.service.ts)、[OCR](../../../apps/api/src/platform/ocr.ts)、[媒体](../../../apps/api/src/media/media.service.ts) | 原件、索引和派生缩略图分开。local-stub 不是语义检索，文本可走原文字段检索；真实 provider 失败显式报错，不能伪成功降级哈希。模型切换按模型/内容版本重建独立索引，保留旧索引直到验收，不能翻转流量后清历史。缩略图失败允许原图但须标失败；租户前缀、引用与保留期清理仅预检，生产维护另授权。OCR 低置信逐字段人工复核，洗水标样本不证明真实面料准确率。 |
| [打印内核](../../../apps/api/src/kernel/print)、[代理](../../../apps/print-agent)、[打印产品契约](../../product/contracts/C-005.md) | 默认 A4/80×50 优先，P0a 不强依赖设备；已确认报价标签与独立样品标签分别授权。模板用不可变版本、变量白名单和安全渲染，缺电话/溢出明确反馈。预览/PDF 是兜底而非出纸证明；设备事件追加，补打按原快照与原因；订单发货关联任务另遵守 A-C-002。 |
| [平台 API](../../../apps/platform-api)、[平台 DB](../../../packages/control-db) | 租户业务不可由控制面直接读写。管理配置版本、试算/合同锁价、双人复核和计量；租户成本按用途记录，token 不是销售计费单位。预算及模型白名单失败明确拒绝，审计与回退不撤销历史。 |
| [环境](../../archive/docs/environments.md)、[开发存储](../../archive/docs/local-dev-storage.md)、[生产维护](../../archive/docs/media-production-checklist.md) | 本地 persona 仅 dev；测试与生产形态相近但凭据、库、域独立，不新增 demo AuthMode、生产快照或带真实数据的试验。仅在授权的一次性环境验收，缺库/Redis/表应 fail-closed；无当次授权不跑生产 SQL/迁移/清理。历史分片纪律保留，CI 与独立真实链路结果分别记录。 |

各端组件和样式只按 [ui-substrate](../ui-substrate.md)；领域 API、包或路由不存在时标为待建设。更换 provider、增加生产表或扩权不属于本轮收编；保留最后兼容配置；不可安全回退的写入口暂停、转人工核对，不通过删除记录恢复运行。
