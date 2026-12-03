---
id: A-INDEX
owner: 鲁班
---

# 架构最终态索引

本层是架构当前真相，逐端与后端边界、技术栈、模块职责、不变量与契约协议。引用源码路径以内联代码呈现；引用其他层仅保留必要 ID。

| ID | 文件 | 摘要 |
| --- | --- | --- |
| A-SYS-001 | [system.md](system.md) | 六端到后端全景与技术栈约束。 |
| A-UI-SUBSTRATE | [ui-substrate.md](ui-substrate.md) | 六端 UI 框架、组件库、样式与 token 归属。 |
| A-C-001 | [contracts/C-001.md](contracts/C-001.md) | 报价确认与分享协议。 |
| A-C-002 | [contracts/C-002.md](contracts/C-002.md) | 订单分批发货数量与设备冻结。 |
| A-C-003 | [contracts/C-003.md](contracts/C-003.md) | 应收回款事件与防重。 |
| A-MOD-001 | [modules/domain.md](modules/domain.md) | 模块职责与运行边界。 |
| A-INV-001 | [invariants/ledger.md](invariants/ledger.md) | 内核权限、审计、幂等与接管。 |
| A-INV-002 | [invariants/ui-runtime.md](invariants/ui-runtime.md) | 单运行时、Taro/DOM、样式约束。 |
| A-ADR-001 | [decisions/ADR-001.md](decisions/ADR-001.md) | 已生效决策与未决项。 |

阅读顺序：system → 不变量和契约 → 模块与技术基底 → 决策。
