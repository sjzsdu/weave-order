---
id: S-003-MOBILE
owner: 梓人
---

# S-003 Mobile 渲染

N-mobile 的 OrderFulfillment 为 propose-new；M-base 的 Page/NavBar/Card/Badge/Field/Stat/Button/Loading/EmptyState，数量用 Text 明确单位。当前无 order/shipment 注册页，目标路由见 [A-INV-002](../../../architecture/invariants/ui-runtime.md)，以下不冒充可运行页面。

390 单列：客户与订单编号、阶段 → 实发与未发 → 占用与可建 → 按订单行折叠卡 → 发货单列表；默认展开异常行。不同单位分卡，不做横向宽表或总量混加。长编号换行，数字与单位同组；下拉刷新若实现必须有显式“刷新”替代。

底部主行动“安排发货”，有权且可建量大于 0；无权留只读原因；多行选本次数量到 S-004，不以手势立即发货。滑动与长按不是唯一入口，不用 SwipeCard 隐藏不可逆确认。H5 返回按钮与 Weapp 原生返回，深链冷启动安全回待办列表。

Loading 与 EmptyState 分别表达初载与无发货；错误保留上次快照并标过时、禁写；无权隐藏数据；进行中展示每单状态；完成显示全部实发与历史。后台或断线只读，恢复重验租户与快照，敏感动作不离线排队。
