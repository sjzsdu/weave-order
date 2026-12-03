---
id: UI-TOKENS
owner: 梓人
---

# 唯一语义 token

数值源为 `packages/ui/src/tokens.ts`，公共入口 `@weave-order/ui/tokens`。这里只定义现有值的语义，不复制各端 token；实际绑定见 [bindings](tokens.bindings.md)。

| 语义 | 唯一源路径 | 使用 |
| --- | --- | --- |
| page / surface / inset | color.paper / surface / paperDeep | 页面、单据、依据区 |
| text.primary / secondary / muted | color.ink900 / ink700 / ink500 | 正文、辅助；ink400 不承载小号关键正文 |
| action.primary / hover / subtle | color.indigo600 / indigo700 / indigo100 | 唯一主行动、悬停、选中 |
| border / strong | color.line / lineStrong | 虚线草稿与实线确认，同时带文字 |
| feedback.error / background | color.vermilion600 / vermilion100 | 错误与拒绝 |
| feedback.warning / background | color.amber600 / amber100 | 风险与待核对 |
| feedback.success / background | color.moss600 / moss100 | 有可信回执的成功 |
| radius.control / card / panel / pill | radius.sm / md / lg / pill | 6 / 10 / 14 / 999 |
| gap.tight / small / normal / section / page | space.xs / sm / md / lg / xl | 4 / 8 / 12 / 20 / 32 |
| type.body / heading / amount | font.sans / serif / mono | 正文、标题、等宽金额 |
| type caption / compact / body / title / large / hero | fontSize.xs / sm / md / lg / xl / xxl | 12 / 13 / 14 / 20 / 24 / 32 |
| elevation.card | shadow.card | 单据层级，不替代状态文字 |

草稿为浅底加虚线加草稿 vN；确认为实底或实线加确认凭据。failed/rejected 保留原内容与原因。draftVisual/draftClassName 是 Web 实现资产，不恢复报价审批。StatusRail 步骤用“待补充/草稿/已确认价格”。

正文行高至少 1.5；触控目标至少 44×44 CSS px；固定底栏预留安全区；减少动效模式关闭非必要过渡。品牌色不证明对比度达标。
