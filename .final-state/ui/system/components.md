---
id: UI-COMPONENTS
owner: 梓人
---

# 组件组合

所有 key 见 [地图](component-map.md)；`propose-new` 不是可用组件。

| 元素 | Web | 移动 | 规则 |
| --- | --- | --- | --- |
| 理解/输入 | `W-input`、`W-base` | `M-base`、`M-native` | 原件、理解、补齐分区；上下文可移除 |
| 报价 | `W-quote`、`W-price`、`W-base` | `M-base` Card/Field/Amount | 数量、币种、单价、总额、版本可核对 |
| 依据/改价 | `W-source`、`W-diff` | Card/Sheet/Text | 只渲染真实返回的数据，不凭空组成来源 |
| 状态/行动 | `W-status`、`W-base` | Badge/Button/OfflineBanner | 一个主行动；处理中禁重复；完成须回执 |
| 数量/发货准备 | `N-summary`、`N-editor` | `N-mobile` + Input | `propose-new`；读内核快照，不在 UI 计算账本 |
| 空/加载 | EmptyState/Spinner | EmptyState/Loading | Web 用 `description/actions`，移动用 `desc/action`，props 不照搬 |

## 规则

1. 输入有 label、单位、错误提示。
2. 改价保留前值、新值与理由；总额由内核重算。
3. Card 的 `confirmed` 只是视觉态，不代表业务 `SENT`。
4. 报价确认成功后主行动“复制报价”，生成链接为次；复制失败给可选全文。
5. 移动 Button 是 View；Sheet 需要补焦点治理与可读名称，按 [无障碍](../accessibility/requirements.md) 实现。
