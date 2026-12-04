---
id: A-UI-SUBSTRATE
owner: 鲁班
---

# UI 基底

| 端 | 栈 | 样式 |
| --- | --- | --- |
| web | Next 15 / React 19 / Tailwind 3 | `app/globals.css` + `packages/ui/tailwind-preset.cjs` |
| mobile | Taro 4 / React 18 | 本地 `app.scss`，750 设计稿转换 |
| admin | Next 15 / React 19 | `app/globals.css` 本地 CSS 变量，无 Tailwind |
| quote | Next 15 SSR / React 19 | `app/globals.css` 本地 CSS 变量，无 Tailwind |
| site | Astro 7 / Tailwind 4 / MDX | `src/styles/theme.css` 由 `scripts/sync-tokens.mjs` 生成 |
| print-agent | Tauri 2 / 原生 HTML/CSS/JS | `src/styles.css` |

## 共享包

| 包 | 入口 | 用途 | 边界 |
| --- | --- | --- | --- |
| `@weave-order/schema` | `dist/index.js` | 领域类型、能力枚举、工具入参、ID、编号、计量、打印 | 无副作用 |
| `@weave-order/ui` | `dist/index.js`、`dist/tokens.js` | DOM 原语、token、共享样式 | 不依赖业务包与 core |
| `@weave-order/core` | `dist/index.js` | API 客户端、React Query hooks、离线队列、意图槽位 | 不依赖 UI 原语 |
| `@weave-order/db` | `dist/index.js` | 租户业务库 schema、连接、迁移、租户会话 | 仅服务端 |
| `@weave-order/control-db` | `dist/index.js` | 平台控制库 `control` schema | 仅 platform-api |
| `@weave-order/notify` | `dist/index.js` | 出站通知最小契约（webhook） | 无 SDK |
| `@weave-order/shared` | `dist/index.js` | 预留公共工具骨架 | 暂无生产逻辑 |

## 版本与兼容

| 项 | 事实 |
| --- | --- |
| React | `ui` peer `^19.0.0`；mobile 为 React 18 |
| Tailwind | web v3 与 site v4 并存；不做视觉兼容承诺 |
| 移动端 | 微信小程序与 H5 共用 Taro 组件，但导航、剪贴板、安全区分测 |
| 共享 UI | 移动端不导入 DOM 原语；缺失组件标 `propose-new` |

## 规则

1. 共享包根导出；不使用深层 export。
2. `ui` 不依赖 `core`、业务 schema 或应用代码。
3. 金额/数量计算只在 `apps/api/src/kernel`，UI 不累加权威值。
4. 组件地图只列真实路径；缺失先提案，不造库。
5. 语义 token 以 `@weave-order/ui` 的 `dist/tokens.js` 为唯一来源；site 经 `sync-tokens.mjs` 生成 `theme.css`，各端只消费不各自定义品牌色。
