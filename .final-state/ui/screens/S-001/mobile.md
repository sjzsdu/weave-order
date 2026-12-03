---
id: S-001-MOBILE
owner: 梓人
---

# S-001 Mobile 渲染

组件：M-base 的 Page/Card/Field/Button/Sheet/Loading/EmptyState 与 M-native View/Text/Input，本地 SCSS，750 设计稿经转换。相机经 enterCamera 选择既有 bizcard/fabric/label 模式，不新增 RN 或未知相机能力。

390 单列：来源缩略与原文 → 理解字段 → 缺项 → 下一步，原件在 Sheet 查看后可回当前字段；底部提交区避开键盘与安全区。H5 用 Page/NavBar 返回，Weapp 用原生导航；拍照权限被拒允许粘贴文本或返回，不自动重复请求。每次只编辑一组字段，键盘下一项沿顺序，整卡点击不作唯一入口。

现有页面与最近 intents 是入口事实；完整事项接续在移动仍需接线，不假称已有统一事项路由。完成报价按现有客户/样品参数 enterQuote，有 quoteId 时 mode edit，tab 参数一次消费；不据客户或样品猜历史事项关联。

加载用 Loading；空给文本与拍照；错误留输入；无权禁保存并说明；进行中显示处理中；完成显示对象与下一步。切后台或离线显示未提交，恢复网络先重验上下文。Taro 本地持久恢复需实现后确认，不承诺重启必保留。
