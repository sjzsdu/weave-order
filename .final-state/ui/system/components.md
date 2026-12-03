---
id: UI-COMPONENTS
owner: 梓人
---

# 组件组合

所有 key 见 [地图](component-map.md)，propose-new 不写成可用组件。

| 元素 | Web | 移动 | 规则 |
| --- | --- | --- | --- |
| 理解/输入 | W-input、W-base | M-base、M-native | 原件、理解、补齐分区，上下文可移除 |
| 报价 | W-quote、W-price、W-base | M-base Card/Field/Amount | 数量、币种、单价、总额、版本可核对 |
| 依据/改价 | W-source、W-diff | Card/Sheet/Text | 适配真实数据，不凭空组成 ApprovalProvenance |
| 状态/行动 | W-status、W-base | Badge/Button/OfflineBanner | 一个主行动，处理中禁重复，完成须回执 |
| 数量/发货准备 | N-summary、N-editor | N-mobile 加 Input | propose-new，读内核快照，不在 UI 计算账本 |
| 空/加载 | EmptyState/Spinner | EmptyState/Loading | Web 用 description/actions，移动用 desc/action，props 不照搬 |

输入有 label、单位、错误。改价保留前值到新值与理由，内核重算总额。Card confirmed 是视觉态，不代表业务 SENT。成功后主行动“复制报价”，链接为次；复制失败给可选全文。

移动 Button 是 View，Sheet 暂无完整对话框焦点治理，按 [无障碍](../accessibility/requirements.md) 实现并确认，不标为已达标。
