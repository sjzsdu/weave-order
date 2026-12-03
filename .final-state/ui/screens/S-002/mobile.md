---
id: S-002-MOBILE
owner: 梓人
---

# S-002 Mobile 渲染

## 组件

| 用途 | 组件 |
| --- | --- |
| 页面 | `M-base` 的 Page/Card/Field/Amount/Badge/Button/Sheet |
| 平台元素 | `M-native` 的 Input/Text |
| 入口 | `enterQuote({mode:"edit",quoteId})`，prefs 一次消费 |

不导入 DOM 版 `MobileActionBar` 或 `ApprovalSheet`。

## 布局

390 单列：状态与客户 → 样品数量 → 单价与总额 → 风险 → 依据折叠 → diff → 确认凭据。

1. 底部一个主行动。
2. 键盘出现时保持当前字段与保存按钮可见。
3. 预留 tabbar 与安全区。
4. Sheet 打开隐藏 tabbar，关闭恢复。
5. 长数字不缩字遮单位；逐行展开改价。

## 交互

1. 有权草稿主行动“确认价格”，Button loading/disabled。
2. 无定稿权用文字原因与允许动作，不导航旧审批取消页。
3. 成功主按钮“复制报价”，生成链接为次。
4. H5 剪贴板失败显示可选文本；Weapp 用真实适配能力，不声称已调用系统分享。
5. 离线不排队自动确认；回前台先刷新权限与版本。
6. 未知结果保留同一操作身份待核对。
7. H5 用 NavBar/back；Weapp 原生返回；从 Tab 恢复不重置成 paste。

## 状态

| 状态 | 渲染 |
| --- | --- |
| 加载 | Loading |
| 空 | EmptyState |
| 错误 | 保留草稿与 `quoteId` |
| 无权限 | 不露报价 |
| 进行中 | 禁双击 |
| 完成 | 读确认回执与当前对象，两版本分开 |
