---
id: UI-PLATFORMS
status: frozen
owner: 梓人
baseline: dd087ceae7fe1a06457c9fa8ab72cfe8286ec3b4
---

# 六端覆盖与导航

依据 [ui-substrate](../architecture/ui-substrate.md) 和产品 [ADR-002](../product/decisions/ADR-002.md)。覆盖级别不是上线程度；全部为候选规范。freeze.yaml=[]，没有 consumed_freeze，不授权实现。

| 端 | 级别 | 真实基底 / 复用 | 覆盖 |
| --- | --- | --- | --- |
| web | A | Next15.5.29 / React19.3.1 / Tailwind3.4.19，现有共享DOM原语 | S-001~004各自web.md；1440/390 CSS px后续验收 |
| mobile | A | Taro4.3.3 / React18.3.1 / SCSS，本地Taro原语 | S-001~004各自mobile.md；H5/Weapp分别验证，RN无交付基底 |
| admin | B | Next15 / React19，本地CSS、ConsoleShell/Field | [admin偏差](platforms/admin.md)，不复制租户业务屏 |
| quote | B | Next15 / React19 SSR，本地CSS | [公开报价偏差](platforms/quote.md)，仅单条报价最小投影 |
| site | C | Astro7.4.13 / Tailwind4.3.5 / MDX | [内容契约](platforms/site.md) |
| print-agent | D | Tauri2，原生HTML/CSS/JS | [窗口/预览壳](platforms/print-agent.md) |

Web现有工作台/小织/事项/资源/设置五入口是路由事实；业务归属仍为事项/资源/设置，聚合/输入不另立账本。保留旧深链；报价待决定必须定位同一对象，不能只到“审批已取消”。不照旧补充稿立刻删除Today或移动五Tab。

移动现有待办/客户/开报价/样品/我的，分别映射事项聚合/资源/报价动作/资源/设置。报价用enterQuote({mode:"edit",quoteId})进入现有Tab；订单发货没有注册路由，S-003/004是拟建渲染契约，交鲁班裁决。缺itemId不猜关联，见 [提案](../archive/ui/proposals.md)。
