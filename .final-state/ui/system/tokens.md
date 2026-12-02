---
id: UI-TOKENS
status: frozen
owner: 梓人
baseline: dd087ceae7fe1a06457c9fa8ab72cfe8286ec3b4
---

# 唯一语义 token

数值基准为 `packages/ui/src/tokens.ts`，公共入口 `@weave-order/ui/tokens`。这里只定义现有值的语义，不复制一套各端token。实际绑定见 [bindings](tokens.bindings.md)。

| 语义 | 唯一源路径 | 使用 |
| --- | --- | --- |
| page / surface / inset | color.paper / surface / paperDeep | 页面、单据、依据区 |
| text.primary / secondary / muted | color.ink900 / ink700 / ink500 | 正文、辅助说明；ink400不默认承载小号关键正文 |
| action.primary / hover / subtle | color.indigo600 / indigo700 / indigo100 | 唯一主行动、悬停、选中 |
| border / strong | color.line / lineStrong | 虚线草稿与实线确认，同时带文字 |
| feedback.error / background | color.vermilion600 / vermilion100 | 错误和拒绝 |
| feedback.warning / background | color.amber600 / amber100 | 风险和待核对 |
| feedback.success / background | color.moss600 / moss100 | 有可信回执的成功 |
| radius.control / card / panel / pill | radius.sm / md / lg / pill | 6/10/14/999基准 |
| gap.tight / small / normal / section / page | space.xs / sm / md / lg / xl | 4/8/12/20/32基准 |
| type.body / heading / amount | font.sans / serif / mono | 正文、标题、等宽金额 |
| type.caption / compact / body / title / large / hero | fontSize.xs / sm / md / lg / xl / xxl | 12/13/14/20/24/32，按值映射而非同名类 |
| elevation.card | shadow.card | 单据层级，不能代替状态文字 |

草稿=浅底+虚线+草稿vN；确认=实底/实线+确认凭据。failed/rejected保留原内容与原因。draftVisual/draftClassName是Web实现资产，“批准后”旧注释不恢复报价审批。StatusRail的步骤用“待补充/草稿/已确认价格”，不照旧示例写审批。

设计要求：正文行高至少1.5；触控目标至少44×44 CSS px；固定底栏预留安全区；减少动效模式关闭非必要过渡。均待逐端验收，不能从品牌色推断对比度已达标。
