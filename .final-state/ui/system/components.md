---
id: UI-COMPONENTS
status: frozen
owner: 梓人
baseline: dd087ceae7fe1a06457c9fa8ab72cfe8286ec3b4
---

# 组件组合

所有key见 [地图](component-map.md)，不把propose-new写成可用组件。

| 元素 | Web | 移动 | 规则 |
| --- | --- | --- | --- |
| 理解/输入 | W-input、W-base | M-base、M-native | 原件/理解/补齐分区，上下文可移除 |
| 报价 | W-quote、W-price、W-base | M-base Card/Field/Amount | 数量/币种/单价/总额/版本可核对 |
| 依据/改价 | W-source、W-diff | Card/Sheet/Text | 按真实数据适配，不凭空组成ApprovalProvenance |
| 状态/行动 | W-status、W-base | Badge/Button/OfflineBanner | 一个主行动，处理中禁重复，完成须回执 |
| 数量/发货准备 | N-summary/N-editor | N-mobile + Input | propose-new，读取内核快照，不在UI计算账本 |
| 空/加载 | EmptyState/Spinner | EmptyState/Loading | Web description/actions，移动desc/action，props不可照搬 |

输入有label/单位/错误；改价保留前值→新值和理由，内核重算总额。Card confirmed是视觉态，不代表业务SENT。成功后主行动“复制报价”，链接次行动；复制失败提供可选全文。移动Button是View、Sheet暂无完整对话框焦点治理，须按 [无障碍](../accessibility/requirements.md)修复与实测，不能标已通过。
