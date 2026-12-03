---
id: UI-NAVIGATION
owner: 梓人
---

# 导航与返回

工作台待决定卡 → 同 quoteId；事项 → itemId → quoteId；资源带上下文，不静默另建事项。新输入与补充当前明确切换，抽屉保留底层滚动与原稿，关闭回触发点。复用 openInbound 与单一提交管线。

Web ≥1280 结果与依据双栏；1024~1279 覆盖面板；<1024 单栏。依据与输入覆盖面板互斥，Esc 关闭顶层。

移动 tab 不带 query，enterQuote edit 参数经 prefs 一次消费，点 Tab 不重置原稿；H5 NavBar 返回，Weapp 原生导航，冷启动 back 回待办列表。订单与发货路由见 [A-INV-002](../../../architecture/invariants/ui-runtime.md)，不编造当前 URL。

缺 itemId 不模糊匹配完成事项。租户切换提示未保存内容，服务端成功后清旧租户可见数据并重读；失败保留原租户，不先改标题。
