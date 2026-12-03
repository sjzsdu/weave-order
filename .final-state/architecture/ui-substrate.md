---
id: A-UI-SUBSTRATE
owner: 鲁班
---

# UI 基底

| 端 | 栈 | 构建 | 样式 |
| --- | --- | --- | --- |
| web | Next 15 / React 19 / Tailwind 3 | 工作区原生 Next | `app/globals.css` + `packages/ui/tailwind-preset.cjs` |
| mobile | Taro 4 / React 18 | `@tarojs/cli` | 本地 SCSS，750 设计稿转换 |
| admin | Next 15 / React 19 | 独立工作区 | `app/globals.css` 本地 CSS |
| quote | Next 15 SSR / React 19 | 独立工作区 | `app/globals.css` 本地 CSS |
| site | Astro 7 / Tailwind 4 / MDX | Astro | `src/styles/theme.css` 由 `scripts/sync-tokens.mjs` 生成 |
| print-agent | Tauri 2 | 原生 HTML/CSS/JS | `src/styles.css` |

## 共享包

| 包 | 入口 | 用途 | 边界 |
| --- | --- | --- | --- |
| `@weave-order/schema` | `dist/index.js` | 领域类型、能力、ID、编号、计量、打印 | 无副作用 |
| `@weave-order/quote-kernel` | `dist/index.js` | 金额、税额、舍入、汇总 | 无 IO |
| `@weave-order/ui` | `dist/index.js`、`dist/tokens.js` | DOM 原语、token、共享样式 | 不依赖业务包与 core |
| `@weave-order/web` | `src/index.ts` | web 组合组件 | 依赖 ui/schema |
| `@weave-order/mobile` | `src/index.ts` | Taro 组合组件 | 依赖 schema |

## 版本与兼容

| 项 | 事实 |
| --- | --- |
| React | `ui` peer `^19.0.0`；mobile 为 React 18 |
| Tailwind | v3 与 v4 并存；不做视觉兼容承诺 |
| 移动端 | 微信小程序与 H5 共用 Taro 组件，但导航、剪贴板、安全区分测 |
| 共享 UI | 移动端不导入 DOM 原语；缺失组件标 `propose-new` |

## 规则

1. 共享包根导出；不使用深层 export。
2. `ui` 不依赖 `core`、业务 schema 或应用代码。
3. 金额/数量计算只在 kernel 或服务端，UI 不累加权威值。
4. 组件地图只列真实路径；缺失先提案，不造库。
5. 语义 token 见 [UI tokens](../ui/system/tokens.md)，各端绑定见 [bindings](../ui/system/tokens.bindings.md)。
