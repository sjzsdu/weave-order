---
id: UI-TOKENS
owner: 梓人
---

# 唯一语义 token

数值源为 `packages/ui/src/tokens.ts`，公共入口 `@weave-order/ui/tokens`。这里只定义语义，不复制各端 token；实际绑定见 [bindings](tokens.bindings.md)。

| 语义 | 源 | 用途 |
| --- | --- | --- |
| page / surface / inset | `color.paper` / `surface` / `paperDeep` | 页面、单据、依据区 |
| text.primary / secondary / muted | `color.ink900` / `ink700` / `ink500` | 正文、辅助；`ink400` 不承载小号关键正文 |
| action.primary / hover / subtle | `color.indigo600` / `indigo700` / `indigo100` | 唯一主行动、悬停、选中 |
| border / strong | `color.line` / `lineStrong` | 虚线草稿与实线确认，同时带文字 |
| feedback.error / background | `color.vermilion600` / `vermilion100` | 错误与拒绝 |
| feedback.warning / background | `color.amber600` / `amber100` | 风险与待核对 |
| feedback.success / background | `color.moss600` / `moss100` | 有可信回执的成功 |
| radius.control / card / panel / pill | `radius.sm` / `md` / `lg` / `pill` | 6 / 10 / 14 / 999 |
| gap.tight / small / normal / section / page | `space.xs` / `sm` / `md` / `lg` / `xl` | 4 / 8 / 12 / 20 / 32 |
| type.body / heading / amount | `font.sans` / `serif` / `mono` | 正文、标题、等宽金额 |
| type.caption / compact / body / title / large / hero | `fontSize.xs` / `sm` / `md` / `lg` / `xl` / `xxl` | 12 / 13 / 14 / 20 / 24 / 32 |
| elevation.card | `shadow.card` | 单据层级，不替代状态文字 |

## 状态视觉

| 状态 | 视觉 | 必须同时具备 |
| --- | --- | --- |
| 草稿 | 浅底 + 虚线 + “草稿 vN” | 文字与版本号 |
| 已确认 | 实底或实线 | 确认凭据 |
| 失败/驳回 | 保留原内容 | 原因文字 |

## 基础约束

1. 正文行高至少 1.5。
2. 触控目标至少 44×44 CSS px。
3. 固定底栏预留安全区。
4. 减少动效模式关闭非必要过渡。
5. 品牌色不证明对比度达标；按 [无障碍](../accessibility/requirements.md) 实测。
