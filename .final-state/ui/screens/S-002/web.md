---
id: S-002-WEB
status: frozen
owner: 梓人
baseline: dd087ceae7fe1a06457c9fa8ab72cfe8286ec3b4
---

# S-002 Web 渲染

现有 `/items/[id]/quotes/[quoteId]` 使用W-quote QuoteWorkbench({itemId,quoteId})；W-base Card/Button/Badge/Spinner/EmptyState、W-price、W-source、W-diff、W-status均按 [地图](../../system/component-map.md)。依据/差异须适配实际返回形状，不凭空生成来源。

1440：标题/下一步全宽，结果约2/3、依据/审计约1/3；1280~1439依据可折叠，1024~1279覆盖，<1024单列，390下明细逐行卡而非缩小宽表。总额与单位不截断，长名称换行，来源详细内容可展开。布局数值为设计要求，现有实现待验证。

草稿Card state=draft version；已确认state=confirmed并补凭据。只读/风险Badge带文字；单价输入用label+币种/单位，保存改价后展示diff，未保存改价禁止直接确认并说明先保存。确认用Button disabled+“确认中…”（无loading prop），反馈就地保留，不只toast。成功焦点到确认摘要，复制文本主行动，生成链接次行动；未定稿禁分享。

加载/空/错误/无权/进行中/完成逐S-002 spec渲染，冲突面板保本地原价和新版本。旧审批卡与URL只能按真实对象映射至本屏，缺itemId提示未关联，不做生产自动回填。返回事项保持筛选/滚动，深链冷启动有回事项出口。
