---
id: S-001-WEB
status: frozen
owner: 梓人
baseline: dd087ceae7fe1a06457c9fa8ab72cfe8286ec3b4
---

# S-001 Web 渲染

组件：W-input复用InboundDrawer/openInbound、W-base的Card/Spinner/EmptyState/Button；原生label/input/details。导入映射见 [地图](../../system/component-map.md)，沿真实options，不添加未经定义参数。

现有小织独立面板/全局抽屉/inbound兜底保留；左原件右理解，≥1280原件约40%与字段区60%；1024~1279单字段列+覆盖原件；<1024/390单列，原件可折叠，先状态/缺项再提交。44px目标，内容换行，不靠横向缩放读字段。

抽屉标题“新输入”或“补充当前事项”，上下文以可移除标签列出；原件与人工修改字段分区，风险保留文字；底部只有“继续”主按钮。Esc关闭顶层并回触发焦点，未提交内容保留/离开提示。补齐错误焦点到首个字段，处理中置busy，完成给对象链接而非只toast。

语义状态逐项实现：加载用Spinner；空用EmptyState；错误在字段/面板内保原稿；无权替换数据区；进行中展示任务状态；完成展示资源和事项引用。不把识别失败清成空页，详情恢复按原ID重读。
