---
id: S-002-MOBILE
owner: 梓人
---

# S-002 Mobile 渲染

现有 `/pages/quote/index`，经 `enterQuote({mode:"edit",quoteId})` 与现有 prefs 入口一次消费。M-base 的 Page/Card/Field/Amount/Badge/Button/Sheet、M-native Input/Text，不导入 DOM 版 MobileActionBar 或 ApprovalSheet。

390 单列：状态与客户 → 样品数量 → 单价与总额 → 风险 → 依据折叠 → diff → 确认凭据。底部一个主行动，键盘出现时保持当前编辑字段与保存按钮可见，预留 tabbar 与安全区；Sheet 打开沿现有 sheetTabBar 隐藏 tabbar，关闭恢复。长数字不缩字遮单位，逐行展开改价，提供明确保存与取消。

有权草稿主行动“确认价格”，Button loading/disabled；无定稿权用文字原因与允许动作，不导航旧审批取消页。成功主按钮“复制报价”，生成链接为次；H5 剪贴板失败显示可选文本，Weapp 用真实适配能力，不声称已调用系统分享。

加载 Loading；空 EmptyState；失败保留草稿与 quoteId；无读权不露报价；进行中禁双击；完成读确认回执与当前对象，两版本分开。离线不排队自动确认，回前台先刷新权限与版本；未知结果保同一操作身份待核对。H5 用 NavBar/back，Weapp 原生返回；从 Tab 恢复不能重置成 paste。原事项入口在移动无统一映射时提示来源待关联，不猜历史 ID。
