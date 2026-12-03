---
id: A-UI-SUBSTRATE
owner: 鲁班
---

# 六端 UI 技术基底

本文件是 UI 选栈、组件库、样式和 token 来源的唯一架构口径。不变量见 [A-INV-002](invariants/ui-runtime.md)。产品 C-001/C-002 约束报价与发货语义；技术可渲染不等于产品能力已验收。

## 端清单

| 端 | 框架 | 组件来源 | 样式方案 |
| --- | --- | --- | --- |
| [`apps/web`](../../apps/web/) | Next + React 19.3 | `@weave-order/ui`（shadcn 风格），自有组件 | Tailwind 3.4 + PostCSS |
| [`apps/admin`](../../apps/admin/) | Next + React 19.3 | 原生 HTML 控件，[`ConsoleShell`](../../apps/admin/src/console-shell.tsx)、[`Field`](../../apps/admin/src/form-field.tsx) | 原生 CSS，`:root` 变量绑定 |
| [`apps/quote`](../../apps/quote/) | Next SSR + React 19.3 | 端内组件如 [`QuoteClient`](../../apps/quote/app/%5Btoken%5D/quote-client.tsx) | 原生 CSS，`:root` 变量绑定 |
| [`apps/mobile`](../../apps/mobile/) | Taro 4.3 + React 18.3 | `@tarojs/components`，[`src/components/ui.tsx`](../../apps/mobile/src/components/ui.tsx) | SCSS，设计宽度 750 |
| [`apps/site`](../../apps/site/) | Astro 7.4 + MDX | 端内布局组件 | Tailwind 4.3 via Vite |
| [`apps/print-agent`](../../apps/print-agent/) | Tauri 2.12 + Rust | 原生 HTML/JS，[`index.html`](../../apps/print-agent/src/index.html) | 原生 CSS，`:root` 变量绑定 |

数据契约走 `@weave-order/schema`；业务逻辑走 `@weave-order/core`。打印壳不建立租户业务 UI。官网只用于构建期 token 子路径，不带 React DOM 组件或业务 hooks。

## 包与版本

- `@weave-order/ui` 根入口公开组件（`dist/index.js`，源头 [`src/index.ts`](../../packages/ui/src/index.ts)）；tokens 独立子入口（`dist/tokens.js`，源头 [`src/tokens.ts`](../../packages/ui/src/tokens.ts)）。无深层子路径 export。`MobileActionBar` 是 DOM 组件，不是 Taro 原语。
- `ui` React peer `^19.0.0`，锁定 `19.3.1`；mobile React `18.3.31`。**不向 React 18 作兼容承诺**。共享 `@weave-order/ui` 不可直接接 Taro。
- `core`（[`src/index.ts`](../../packages/core/src/index.ts)）React peer `>=18`、TanStack Query peer `>=5`，提供 API client、hooks 和离线逻辑。保留现有复用，不引入 React 19 专用 API 到 mobile；新跨端复用须另验两个运行时。
- Tailwind 3 preset 由 Web 手工镜像 [`packages/ui/tailwind-preset.cjs`](../../packages/ui/tailwind-preset.cjs)；Tailwind 4 由官网生成绑定。同名类不同值：例如 `text-lg` Web 为 16px，官网为 20px。基准为 [`packages/ui/src/tokens.ts`](../../packages/ui/src/tokens.ts)，各端按 [`system/tokens.bindings.md`](../../ui/system/tokens.bindings.md) 列映射与偏差。
- `propose-new` 组件须附拟议 API、归属包、为什么现有组合不够，交架构裁决。
