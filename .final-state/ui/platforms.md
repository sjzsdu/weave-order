---
id: UI-PLATFORMS
owner: 梓人
---

# 六端覆盖与导航

技术栈与复用来源以 [A-UI-SUBSTRATE](../architecture/ui-substrate.md) 为准，本层只定义语义与渲染。级别是设计覆盖范围，不是上线程度。

| 端 | 级别 | 真实基底 | 覆盖 |
| --- | --- | --- | --- |
| web | A | Next15.5.29 / React19.3.1 / Tailwind3.4.19，共享 DOM 原语 | S-001~004 各自 web.md；1440/390 CSS px |
| mobile | A | Taro4.3.3 / React18.3.1 / SCSS，本地 Taro 原语 | S-001~004 各自 mobile.md；H5 与 Weapp 分测，RN 无基底 |
| admin | B | Next15 / React19，本地 CSS、ConsoleShell/Field | [admin](platforms/admin.md)，不复制租户业务屏 |
| quote | B | Next15 / React19 SSR，本地 CSS | [quote](platforms/quote.md)，单条报价最小投影 |
| site | C | Astro7.4.13 / Tailwind4.3.5 / MDX | [site](platforms/site.md) |
| print-agent | D | Tauri2，原生 HTML/CSS/JS | [print-agent](platforms/print-agent.md)，仅窗口与预览 |

Web 工作台、小织、事项、资源、设置五入口是路由事实；业务归属仍是事项/资源/设置，聚合与输入不另立账本。旧深链保留，报价待决定必须落到同一 quoteId。

移动五 Tab（待办列表、客户、开报价、样品、我的）分别映射事项聚合、资源、报价动作、资源、设置。报价编辑经 `enterQuote({mode:"edit",quoteId})` 进入报价 Tab，参数经 prefs 一次消费。发货屏路由见 [A-INV-002](../architecture/invariants/ui-runtime.md)；缺 itemId 时不猜关联。
