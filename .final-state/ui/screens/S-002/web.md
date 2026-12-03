---
id: S-002-WEB
owner: 梓人
---

# S-002 Web 渲染

## 组件

| 用途 | 组件 |
| --- | --- |
| 工作台 | `W-quote` 的 `QuoteWorkbench({itemId,quoteId})` |
| 原语 | `W-base` 的 Card/Button/Badge/Spinner/EmptyState |
| 金额 | `W-price` |
| 依据 | `W-source` |
| 差异 | `W-diff` |
| 状态 | `W-status` |

路由：`/items/[id]/quotes/[quoteId]`。

## 布局

| 宽度 | 布局 |
| --- | --- |
| 1440px | 标题与下一步全宽；结果约 2/3，依据与审计约 1/3 |
| 1280–1439px | 依据可折叠 |
| 1024–1279px | 依据覆盖 |
| <1024px 与 390 | 单列；明细逐行卡 |

金额与单位不截断；长名称换行；来源详情可展开。

## 交互

1. 草稿 Card 显示 `state=draft` 与版本；已确认显示 `state=confirmed` 并补凭据。
2. 只读与风险 Badge 带文字。
3. 单价输入有 label、币种与单位。
4. 保存改价后展示 diff；未保存改价禁止直接确认，并说明先保存。
5. 确认按钮 disabled 加“确认中…”；反馈就地保留，不只 toast。
6. 成功焦点到确认摘要；复制文本为主行动，生成链接为次。
7. 未定稿禁分享。

## 状态

加载、空、错误、无权限、进行中、完成按 spec 渲染；冲突面板保留本地原价与新版本。旧审批卡与 URL 只按真实对象映射；缺 `itemId` 提示未关联。返回事项保持筛选与滚动。
