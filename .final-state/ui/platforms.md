---
id: UI-PLATFORMS
owner: 梓人
---

# 六端覆盖与导航

技术栈与组件归属以 [A-UI-SUBSTRATE](../architecture/ui-substrate.md) 为准；本层只定义界面语义与渲染。级别表示设计覆盖范围，不表示上线状态。

| 端 | 级别 | 框架 | 覆盖 |
| --- | --- | --- | --- |
| web | A | Next 15 / React 19 / Tailwind 3 | S-001~S-004 的 web 渲染；共享 DOM 原语 |
| mobile | A | Taro 4 / React 18 / SCSS | S-001~S-004 的 mobile 渲染；H5 与 Weapp 分测 |
| admin | B | Next 15 / React 19 / 本地 CSS | [admin](platforms/admin.md)，不复制租户业务屏 |
| quote | B | Next 15 SSR / React 19 / 本地 CSS | [quote](platforms/quote.md)，单条报价最小投影 |
| site | C | Astro 7 / Tailwind 4 / MDX | [site](platforms/site.md) |
| print-agent | D | Tauri 2 / 原生 HTML/CSS/JS | [print-agent](platforms/print-agent.md)，仅连接、设备、任务与预览 |

## Web 导航

| 一级入口 | 路由 | 业务归属 |
| --- | --- | --- |
| 工作台 | `/workbench` | 事项聚合与待决定卡 |
| 小织 | `/xiaozhi` | 智能体对话与跟进 |
| 事项 | `/items` | 事项账本 |
| 资源 | `/resources` | 客户、样品、报价、模板 |
| 设置 | `/settings` | 组织、成员、字段、编号、打印、导入、审计、用量 |

规则：

1. 工作台与资源是聚合与入口，不另立业务账本。
2. 旧深链继续可用；报价待决定必须落到同一 `quoteId`。
3. 旧版 IA 的 `/today`、`/approvals`、`/panorama/*`、`/logs` 保留路由；新版把确认入口收进报价工作台。

## Mobile 导航

| Tab | 路由 | 业务归属 |
| --- | --- | --- |
| 待办 | `pages/today` | 事项聚合与待批 |
| 客户 | `pages/customers` | 客户资源 |
| 开报价 | `pages/quote` | 报价动作 |
| 样品 | `pages/samples` | 样品资源 |
| 我的 | `pages/more` | 公司、同步、身份、设备 |

规则：

1. 报价编辑经 `enterQuote({mode:"edit",quoteId})` 进入报价 Tab，参数经 prefs 一次消费。
2. 订单与发货页面目标路由见 [A-INV-002](../architecture/invariants/ui-runtime.md)；未注册前明确提示“移动端暂不支持”。
3. 缺 `itemId` 时不猜关联，停在待关联状态。

## 其他端

- admin：独立平台账号与平台角色，不接租户业务 API。
- quote：`/s/[token]` 公开页，无租户会话，不显示成本、毛利、内部备注。
- site：只做内容与登录/联系入口，不承载业务操作。
- print-agent：只做连接、设备、任务与预览，不做订单确认、财务或模板编辑。
