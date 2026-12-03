---
id: S-002-WEB
owner: 梓人
---

# S-002 Web 渲染

现有 `/items/[id]/quotes/[quoteId]` 使用 W-quote 的 QuoteWorkbench({itemId,quoteId})；W-base 的 Card/Button/Badge/Spinner/EmptyState、W-price、W-source、W-diff、W-status 按 [地图](../../system/component-map.md)。依据与差异适配实际返回形状，不凭空生成来源。

1440：标题与下一步全宽，结果约 2/3、依据与审计约 1/3；1280~1439 依据可折叠，1024~1279 覆盖，<1024 单列，390 明细逐行卡而非缩窄宽表。总额与单位不截断，长名称换行，来源详情可展开。

草稿 Card state=draft version；已确认 state=confirmed 并补凭据。只读与风险 Badge 带文字；单价输入用 label 加币种与单位，保存改价后展示 diff，未保存改价禁止直接确认并说明先保存。确认按钮 disabled 加“确认中…”，反馈就地保留，不只 toast。成功焦点到确认摘要，复制文本为主行动，生成链接为次；未定稿禁分享。

加载、空、错误、无权、进行中、完成逐 spec 渲染，冲突面板保留本地原价与新版本。旧审批卡与 URL 只按真实对象映射到本屏，缺 itemId 提示未关联，不做生产自动回填。返回事项保持筛选与滚动，深链冷启动有回事项出口。
