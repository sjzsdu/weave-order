---
id: UI-NAVIGATION
status: frozen
owner: 梓人
baseline: dd087ceae7fe1a06457c9fa8ab72cfe8286ec3b4
---

# 导航与返回

工作台待决定卡→同quoteId；事项→itemId→quoteId；资源带上下文不静默另建事项。新输入/补充当前明确切换，抽屉保留底层滚动/原稿，关闭回触发点。复用openInbound与单一提交管线。

Web≥1280可结果+依据双栏；1024~1279覆盖面板；<1024单栏。依据/输入覆盖面板互斥，Esc关闭顶层。布局为设计要求，不宣称源码已符合。

移动tab不带query，enterQuote edit参数经prefs一次消费，点Tab不重置原稿；H5 NavBar返回，Weapp原生导航，冷启动back回待办。订单/发货路由待注册，不编造当前URL。

历史缺itemId不模糊匹配完成事项；D9待裁决。租户切换提示未保存内容，服务端成功后清旧租户可见数据并重读；失败保留原租户，不先改标题。
