---
id: S-001-MOBILE
status: frozen
owner: 梓人
baseline: dd087ceae7fe1a06457c9fa8ab72cfe8286ec3b4
---

# S-001 Mobile 渲染

M-base Page/Card/Field/Button/Sheet/Loading/EmptyState、M-native View/Text/Input；本地SCSS，750设计稿经转换。当前相机经enterCamera选择既有bizcard/fabric/label模式，不增加RN或未知相机能力。

390可见宽单列：来源缩略/原文→理解字段→缺项→下一步，原件Sheet查看可回当前字段；底部提交区避开键盘/安全区。H5 Page/NavBar提供返回，Weapp原生导航；拍照权限拒绝允许粘贴文本/返回，不自动重复请求。每次只编辑一组字段，键盘下一项沿顺序，不能把整卡点击作为唯一入口。

现有页面/最近intents为入口事实；完整事项接续在移动仍需契约接线，不假称已有统一事项路由。完成报价可按现有客户/样品参数enterQuote，若已有quoteId则mode edit，tab参数一次消费；不据客户/样品猜历史事项关联。

加载Loading；空给文本/拍照；错误留输入；无权禁保存且说明；进行中显示处理中；完成显示对象和下一步。切后台/离线显示未提交，恢复网络先重验上下文；Taro本地持久恢复需要后续验证，不能承诺重启必保留。
