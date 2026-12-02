---
status: review-ready
owner: 鲁班
baseline: 911966dee34d49e36c346be08cce425db80f2a9d
---

# 架构最终态索引

本次仅收编 WAN-246 的 UI 前置，待织序验收后供梓人消费；并非完整架构最终态，尚未冻结或启用。`.gitkeep` 是骨架占位，不是规范。

| ID | 文件 | 状态 | 摘要 |
| --- | --- | --- | --- |
| — | [INDEX.md](INDEX.md) | review-ready | 架构层当前文件清单与收编边界。 |
| — | [ui-substrate.md](ui-substrate.md) | review-ready | 六端 UI 栈、现有样式绑定、允许复用及未验证兼容风险。 |

`system.md`、`contracts/`、`modules/`、`invariants/`、`decisions/` 及历史架构文档的完整归属在 WAN-248 收编；届时对照 UI 全量复核基底，并把 React/Tailwind 混版边界记入不变量。旧文档对六端技术栈的冲突仅按本前置裁决，不意味着其他段落已被替代。
