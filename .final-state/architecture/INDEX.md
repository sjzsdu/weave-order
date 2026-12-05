---
id: A-INDEX
owner: 鲁班
---

# 架构最终态索引

本层定义实现约束：端、包、依赖方向、契约、领域所有权、不变量与决策。产品规则见 [产品索引](../product/INDEX.md)，界面效果图见 [UI 效果图](../ui/index.html)。

| 主题 | 文档 | 内容 |
| --- | --- | --- |
| 系统总览 | [system](system.md) | 端、共享包、数据面、控制面、主流程 |
| UI 基底 | [ui-substrate](ui-substrate.md) | 六端栈、包边界、版本与共享规则 |
| ER 图 | [diagrams/er](diagrams/er.md) | 交易主链、资源意图与会话、打印与平台三组实体关系 |
| 时序图 | [diagrams/sequence](diagrams/sequence.md) | 输入起稿、报价确认、分享、发货、回款五个主流程 |
| 泳道图 | [diagrams/swimlane](diagrams/swimlane.md) | 人/智能体/内核/代理/平台拍板边界、离线同步 |
| 状态机 | [diagrams/state-machines](diagrams/state-machines.md) | 报价、订单发货、应收、打印、意图、事项、客户样品 |
| 报价确认 | [C-001](contracts/C-001.md) | 确认幂等、回执、分享、失败与回滚 |
| 订单发货 | [C-002](contracts/C-002.md) | 一致快照、写锁、占用/实发、箱、扫码、打印 |
| 应收事件 | [C-003](contracts/C-003.md) | 字节协议、落库幂等（计划态）、锁序、限额 |
| 智能体会话 | [C-004](contracts/C-004.md) | 工具注册、权限裁剪、会话、确认卡、幂等与审计 |
| 领域模块 | [domain](modules/domain.md) | 12 模块职责、依赖、数据所有权 |
| 账本不变量 | [ledger](invariants/ledger.md) | 金额、数量、单据、审计、RLS 隔离 |
| UI 运行时 | [ui-runtime](invariants/ui-runtime.md) | 宽屏、路由、共享 UI、无障碍 |
| 决策 | [ADR-001](decisions/ADR-001.md) | 生效决策与未决项 |

## 规则

1. 本层只写当前有效架构；未落地内容标“计划/未实现”。
2. 契约写输入/输出、错误语义、幂等、事务边界、兼容与回滚。
3. 模块写职责、依赖方向、数据所有权、关键不变量、失败模式。
4. 一句话一个事实；能用表格不用长段落；不写过程、证据、日期与编号叙事。
