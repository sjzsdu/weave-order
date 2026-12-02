---
id: A-INDEX
status: frozen
owner: 鲁班
baseline: 6c788fcc8573fc68d25c0b188f08833d88a36c34
freeze_version: 2
---

# 架构最终态索引

本层是 Freeze v2 架构候选，等待织序集成与验收，尚未启用。`frozen` 仅表示文档版本固定，不代表事务接线、设备验证或跨版本兼容性已验收。`.gitkeep` 是骨架占位，不是规范。编号以 `A-` 区分架构域，分配后不重用；废弃用 `superseded` 与替代 ID。

| ID | 文件 | 状态 | 摘要 |
| --- | --- | --- | --- |
| A-INDEX | [INDEX.md](INDEX.md) | frozen | 架构层当前文件清单。 |
| A-SYS-001 | [system.md](system.md) | frozen | 六端、后端、账本与控制面全景。 |
| A-UI-SUBSTRATE | [ui-substrate.md](ui-substrate.md) | frozen | 六端 UI 栈、现有样式绑定、允许复用及未验证兼容风险。 |
| A-C-001 | [contracts/C-001.md](contracts/C-001.md) | frozen | 报价可信确认与独立分享。 |
| A-C-002 | [contracts/C-002.md](contracts/C-002.md) | frozen | 履约精确数量、写入和设备冻结。 |
| A-C-003 | [contracts/C-003.md](contracts/C-003.md) | frozen | 财务事件、锁序和回执。 |
| A-MOD-001 | [modules/domain.md](modules/domain.md) | frozen | 各模块、依赖与运行边界。 |
| A-INV-001 | [invariants/ledger.md](invariants/ledger.md) | frozen | 内核权限、审计、幂等与接管。 |
| A-INV-002 | [invariants/ui-runtime.md](invariants/ui-runtime.md) | frozen | 单运行时、Taro/DOM、样式和移动接线。 |
| A-ADR-001 | [decisions/ADR-001.md](decisions/ADR-001.md) | frozen | 裁决、门禁与待决提案。 |

阅读顺序：system → 不变量和契约 → 模块与技术基底 → 决策。运行手册、研究和历史收据不当作第二份有效架构规范。
