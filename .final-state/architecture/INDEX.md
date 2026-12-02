---
status: review-ready
owner: 鲁班
baseline: 6c788fcc8573fc68d25c0b188f08833d88a36c34
---

# 架构最终态索引

WAN-248 候选，含 WAN-246 基底。`review-ready` 表示可审查，不代表接线完成或独立 PASS。未冻结、未启用；`.gitkeep` 是骨架占位，不是规范。编号以 `A-` 区分架构域，分配后不重用；废弃用 `superseded` 与替代 ID。

| ID | 文件 | 状态 | 摘要 |
| --- | --- | --- | --- |
| — | [INDEX.md](INDEX.md) | review-ready | 架构层当前文件清单与收编边界。 |
| A-SYS-001 | [system.md](system.md) | review-ready | 六端、后端、账本与控制面全景。 |
| — | [ui-substrate.md](ui-substrate.md) | review-ready | 六端 UI 栈、现有样式绑定、允许复用及未验证兼容风险。 |
| A-C-001 | [contracts/C-001.md](contracts/C-001.md) | review-ready | 报价可信确认与独立分享。 |
| A-C-002 | [contracts/C-002.md](contracts/C-002.md) | review-ready | 履约精确数量、写入和设备冻结。 |
| A-C-003 | [contracts/C-003.md](contracts/C-003.md) | review-ready | 财务事件、锁序和回执。 |
| A-MOD-001 | [modules/domain.md](modules/domain.md) | review-ready | 各模块、依赖与运行边界。 |
| A-INV-001 | [invariants/ledger.md](invariants/ledger.md) | review-ready | 内核权限、审计、幂等与接管。 |
| A-INV-002 | [invariants/ui-runtime.md](invariants/ui-runtime.md) | review-ready | 单运行时、Taro/DOM、样式和移动接线。 |
| A-ADR-001 | [decisions/ADR-001.md](decisions/ADR-001.md) | review-ready | 裁决、门禁与待决提案。 |
| A-SRC-001 | [sources.md](sources.md) | review-ready | 41 份文档处置、原文 blob 与 SHA256。 |
| A-VAL-001 | [validation.md](validation.md) | review-ready | 静态核对与后续独立验收范围。 |

阅读顺序：system → 不变量和契约 → 模块与技术基底 → 决策、归档和验证。旧路径按适用范围指向替代文档；运行手册、研究和历史收据不当作第二份有效架构规范。
