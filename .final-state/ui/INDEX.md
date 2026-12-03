---
id: UI-INDEX
owner: 梓人
---

# UI 最终态索引

本层定义六端界面的目标契约：屏幕、字段、动作、状态、权限与端差异。产品规则见 [产品索引](../product/INDEX.md)，技术基底见 [A-UI-SUBSTRATE](../architecture/ui-substrate.md)。

## 端与覆盖

| 端 | 级别 | 框架 | 覆盖 |
| --- | --- | --- | --- |
| web | A | Next 15 / React 19 / Tailwind 3 | S-001~S-004 的 web 渲染；1440 与 390 CSS px |
| mobile | A | Taro 4 / React 18 / SCSS | S-001~S-004 的 mobile 渲染；H5 与微信小程序分测 |
| admin | B | Next 15 / React 19 / 本地 CSS | 平台控制面，见 [admin](platforms/admin.md) |
| quote | B | Next 15 SSR / React 19 / 本地 CSS | 公开报价页，见 [quote](platforms/quote.md) |
| site | C | Astro 7 / Tailwind 4 / MDX | 官网，见 [site](platforms/site.md) |
| print-agent | D | Tauri 2 / 原生 HTML/CSS/JS | 打印代理窗口，见 [print-agent](platforms/print-agent.md) |

## 屏幕

| ID | 屏幕 | 产品依据 |
| --- | --- | --- |
| S-001 | 输入理解与事项接续 | [资源录入与统一输入](../product/modules/07-resources-inbound.md)、[事项与工作台](../product/modules/08-items-workbench.md) |
| S-002 | 报价改价与有权人确认 | [报价](../product/modules/03-quotes.md) |
| S-003 | 订单分批发货进度 | [订单与发货](../product/modules/04-orders-shipping.md) |
| S-004 | 发货准备、确认与取消 | [订单与发货](../product/modules/04-orders-shipping.md) |

## 效果图

1440 桌面 HTML 效果图，用于视觉评审；标准见 [效果图标准](system/mockups.md)。

| 屏幕 | 效果图 | 状态 |
| --- | --- | --- |
| S-001 | [打开](mockups/s-001-input-capture/s-001-input-capture.html) | 待决定 / 待补充 / 完成 |
| S-002 | [打开](mockups/s-002-quote-workspace/s-002-quote-workspace.html) | 草稿 / 已确认 / 无确认权 |
| S-003 | [打开](mockups/s-003-order-progress/s-003-order-progress.html) | 部分发货 / 全部实发 / 只读 |
| S-004 | [打开](mockups/s-004-shipment-prep/s-004-shipment-prep.html) | 准备中 / 已确认 / 已取消 |

## 流程

| ID | 流程 | 产品依据 |
| --- | --- | --- |
| F-001 | 输入 → 理解 → 报价确认 → 人工分享 | [报价](../product/modules/03-quotes.md)、[资源与输入](../product/modules/07-resources-inbound.md) |
| F-002 | 订单分批安排 → 占用 → 实发 | [订单与发货](../product/modules/04-orders-shipping.md) |

## 系统

| 文档 | 内容 |
| --- | --- |
| [platforms](platforms.md) | 六端覆盖与导航 |
| [tokens](system/tokens.md) | 唯一语义 token |
| [bindings](system/tokens.bindings.md) | 各端真实绑定与偏差 |
| [components](system/components.md) | 组件组合 |
| [component-map](system/component-map.md) | 可解析组件地图 |
| [navigation](system/patterns/navigation.md) | 导航与返回 |
| [states](system/patterns/states-and-recovery.md) | 状态与恢复 |
| [accessibility](accessibility/requirements.md) | 无障碍要求 |
| [mockups](system/mockups.md) | 效果图标准、文件结构与验收 |

## 文档规则

1. 每个屏幕固定写：目标与入口、角色权限、数据与字段、动作（有/无）、状态、端差异、异常恢复。
2. 一句话只表达一个事实；能用表格不用段落；不写设计理念、过程、评审记录与空话。
3. 组件只写真实可解析的导入路径；缺失组件标 `propose-new`。
4. 权限以 `@weave-order/schema` 的能力为准；无权限不渲染业务数据，不只隐藏按钮。
5. 只写当前真相；未实现或待验证的内容显式标注，不写成既成事实。
6. 每个屏幕必须有可打开的 1440 HTML 效果图；风格固定，按 [效果图标准](system/mockups.md) 执行。
