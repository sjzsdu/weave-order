---
id: S-003-MOBILE
status: frozen
owner: 梓人
baseline: dd087ceae7fe1a06457c9fa8ab72cfe8286ec3b4
---

# S-003 Mobile 渲染

N-mobile OrderFulfillment propose-new；M-base Page/NavBar/Card/Badge/Field/Stat/Button/Loading/EmptyState，数量用Text明确单位。当前无order/shipment注册页，需G-04决定路由，以下不冒充可运行页面。

390单列：客户/订单编号/阶段→实发与未发→占用与可建→按订单行折叠卡→发货单列表；默认展开异常行。不同单位分卡，不做横向宽表或总量混加。长编号换行，数字/单位同组；下拉刷新若实施必须有显式“刷新”替代。

底部主行动“安排发货”，有权且可建量>0；无权留只读原因；多行选本次数量到S-004，而非手势立即发货。滑动/长按不是唯一入口，不采用SwipeCard隐藏不可逆确认。H5返回按钮/Weapp原生返回，深链冷启动需安全回待办，路由待注册。

Loading/EmptyState各自表达初载/无发货；错误保上次快照并标过时、禁写；无权隐藏数据；进行中展示每单状态；完成显示全部实发与历史。后台/断线只读，恢复重验租户/快照，敏感动作不离线排队。
