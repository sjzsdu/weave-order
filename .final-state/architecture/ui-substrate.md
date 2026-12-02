---
id: A-UI-SUBSTRATE
status: frozen
owner: 鲁班
baseline: 911966dee34d49e36c346be08cce425db80f2a9d
---

# 六端 UI 技术基底

WAN-248 在 `6c788fcc8573fc68d25c0b188f08833d88a36c34` 复核 WAN-246 的基底；六端不换栈。组件归属、React / Query context、混版样式和移动接线按 [A-INV-002](invariants/ui-runtime.md)。

本文件是 UI 选栈、组件库、样式和 token 来源的唯一架构口径。只收编集成基线已存在的能力，不升级、统一或引入依赖。织序验收后供梓人设计，不授权实现或冻结。[产品 C-001](../product/contracts/C-001.md) 和 [C-002](../product/contracts/C-002.md) 约束报价与发货语义；技术可渲染不等于产品能力已验收。公开报价、平台管理、租户与打印壳保留各自边界，不因视觉复用合并权限或数据面。[C-006](../product/contracts/C-006.md) 中 D9 历史关联及财务提案不在此定案。

## 版本事实

每项以各端 `package.json` 声明 → 根 [`pnpm-lock.yaml`](../../pnpm-lock.yaml) 的对应 `importers` 解析值表示；只省略 lock 的 peer 后缀，不以 transitives 反推端已采用的技术。打印 Rust 依赖另以 Cargo manifest/lock 为准。表中 `React/DOM` 表示两项版本相同；解析值不是部署或实机验收收据。

| 端 | manifest → lock | 样式构建边界 |
| --- | --- | --- |
| [`web`](../../apps/web/package.json) | Next `^15.5.6` → `15.5.29`；React/DOM `^19.2.0` → `19.3.1` | Tailwind `^3.4.19` → `3.4.19`；PostCSS/Autoprefixer。 |
| [`admin`](../../apps/admin/package.json) | Next `^15.5.29` → `15.5.29`；React/DOM `^19.2.0` → `19.3.1` | 原生 CSS，无 Tailwind 绑定。 |
| [`quote`](../../apps/quote/package.json) | Next `^15.5.29` → `15.5.29`；React/DOM `^19.2.0` → `19.3.1` | 原生 CSS，无 Tailwind 绑定。 |
| [`mobile`](../../apps/mobile/package.json) | Taro CLI、React 框架插件、组件、H5/Weapp 平台插件 `4.3.3` → `4.3.3`；React/DOM `^18.3.1` → `18.3.1`；Webpack `5.91.0` → `5.91.0` | Taro + SCSS，非 Tailwind。 |
| [`site`](../../apps/site/package.json) | Astro `^7.4.13` → `7.4.13`；`@astrojs/mdx` `^8.1.6` → `8.1.6` | Tailwind 与 `@tailwindcss/vite` 均为 `^4.3.5` → `4.3.5`。 |
| [`print-agent`](../../apps/print-agent/package.json) | `@tauri-apps/cli` `^2.12.6` → `2.12.6`；Rust `tauri` [`"2"`](../../apps/print-agent/src-tauri/Cargo.toml) → [`2.12.7`](../../apps/print-agent/src-tauri/Cargo.lock) | Rust/Tauri WebView 壳，HTML、原生 CSS、原生 JS，无 React/Tailwind。 |

## 六端组件与样式入口

### `apps/web` — 租户工作面

- Next App Router + React DOM；复用 `@weave-order/ui` 的自有 shadcn 风格组件，如 `Button`、`Card`、`Badge`、`StatusRail`，以及本端 `apps/web/src/` 的现有组件。shadcn 是风格说明，不是可直接导入的外部组件库。业务 hooks/API client 走 `@weave-order/core`，契约走 `@weave-order/schema`。
- [`app/globals.css`](../../apps/web/app/globals.css) 引入 Tailwind 3；[`tailwind.config.cjs`](../../apps/web/tailwind.config.cjs) 通过直接文件路径加载 [`packages/ui/tailwind-preset.cjs`](../../packages/ui/tailwind-preset.cjs)，扫描本端及 `packages/ui/src`。只在这条绑定内使用现有 v3 语义工具类与草稿态类，不把官网 v4 类名直接拿来用。

### `apps/admin` — 平台控制面

- Next App Router + React DOM；优先使用本端 [`ConsoleShell`](../../apps/admin/src/console-shell.tsx)、[`Field` / `CheckboxField`](../../apps/admin/src/form-field.tsx) 与原生 HTML 控件；`@weave-order/schema` 可用，未依赖 `@weave-order/ui` 或 `@weave-order/core`，不能把租户端组件/API client 标成现成复用。
- [`app/globals.css`](../../apps/admin/app/globals.css) 的 `:root` 是当前运行绑定（如 `--paper`、`--accent`、`--nav`、`--radius`）。用本端类和变量；即使部分品牌值相同，也不是共享 preset 或自动同步。

### `apps/quote` — 对外轻页面

- Next App Router SSR，公开报价页挂 `/s/[token]`，组件使用 React DOM、原生 HTML 与现有端内模块，如 [`QuoteClient`](../../apps/quote/app/%5Btoken%5D/quote-client.tsx)、[`LinkErrorPage`](../../apps/quote/app/%5Btoken%5D/link-error.tsx)。这些是端内场景组件而非共享原语。数据契约走 `@weave-order/schema`；无 `@weave-order/ui` 或 `@weave-order/core` 依赖，不借用租户 UI 或其会话。
- [`app/globals.css`](../../apps/quote/app/globals.css) 中 `:root` 的 `--paper`、`--card`、`--accent` 等是本端绑定；保留本端 CSS（含水印和打印规则），不套用租户 Tailwind。

### `apps/mobile` — Taro H5/PWA 与微信小程序

- 复用 `@tarojs/components` 的 `View`、`Text`、`Input` 等及本端 [`src/components/ui.tsx`](../../apps/mobile/src/components/ui.tsx) 的 `Page`、`Card`、`Button`、`Sheet` 等；手势已有 [`SwipeCard`](../../apps/mobile/src/components/SwipeCard.tsx)。H5 也使用 Taro 组件，不能因为它运行在浏览器就把 DOM 组件作为 H5/Weapp 共用方案。平台差异经现有 Taro 适配或受控平台分支；业务逻辑用已在消费的 `core` 与 `schema`。
- [`config/index.ts`](../../apps/mobile/config/index.ts) 指定 750 设计宽度，Weapp 启用 px 转换，H5 有自己的尺寸/浏览器适配；以 [`src/app.scss`](../../apps/mobile/src/app.scss) 和端内样式为当前绑定。`$accent: #1f6f5c` 不同于共享 `indigo600: #1F4E79`；源码注释称数值对齐，不表示自动同步或实际同值。设计映射语义，不复制一套新的 token 事实源。
- manifest 有 H5 和 Weapp 构建脚本及插件；RN 仅见描述和配置占位，没有对应构建脚本或平台依赖证据，不纳入当前可交付 UI，Weapp 也不因脚本存在视为发布或真机通过。

### `apps/site` — 官网与帮助中心

- Astro 静态 HTML + Astro 组件/MDX；复用本端 [`BaseLayout.astro`](../../apps/site/src/layouts/BaseLayout.astro)、[`Header.astro`](../../apps/site/src/components/Header.astro)、[`Footer.astro`](../../apps/site/src/components/Footer.astro) 与既有内容布局。`@weave-order/ui` 只用于构建期 token 子路径，不把 React DOM 组件或业务 hooks 带进内容站。
- [`astro.config.mjs`](../../apps/site/astro.config.mjs) 接 Vite 的 Tailwind 4 插件；[`scripts/sync-tokens.mjs`](../../apps/site/scripts/sync-tokens.mjs) 从 `@weave-order/ui/tokens` 生成 [`src/styles/theme.css`](../../apps/site/src/styles/theme.css) 的 `@theme`，不手改生成物。[`global.css`](../../apps/site/src/styles/global.css) 引入主题、utilities 与 [`legacy.css`](../../apps/site/src/styles/legacy.css)，不启用 Tailwind preflight；官网布局用本端 `legacy.css` 常量，不当成业务组件规格。

### `apps/print-agent` — 本地打印壳

- [`tauri.conf.json`](../../apps/print-agent/src-tauri/tauri.conf.json) 的 `frontendDist` 指向本端 `src`；复用 [`index.html`](../../apps/print-agent/src/index.html) 的原生控件、[`main.js`](../../apps/print-agent/src/main.js) 的壳交互。只描述窗口、连接、设备与预览/状态反馈，不在壳内建立租户业务 UI 或模板编辑系统。
- [`styles.css`](../../apps/print-agent/src/styles.css) 的 `:root` 是壳层绑定（如 `--indigo`、`--card`、`--line`），不引入共享 DOM 包。浏览器 [`preview.js`](../../apps/print-agent/src/preview.js) 是演示桥接，不是 Tauri IPC、打印回执或实物出纸验证。

## 包与跨端边界

- [`packages/ui/package.json`](../../packages/ui/package.json) 公开 `@weave-order/ui`（`dist/index.js`，源头 [`src/index.ts`](../../packages/ui/src/index.ts)）与 `@weave-order/ui/tokens`（`dist/tokens.js`，源头 [`src/tokens.ts`](../../packages/ui/src/tokens.ts)），无组件深层子路径或 preset 子路径 export。组件用根入口；tokens 用独立子入口；Web 的 preset 是现有构建文件引用，不是包的公共 API。`MobileActionBar` 虽有 mobile 名称，仍是 DOM 渲染组件，不是 Taro 原语。
- `ui` React peer 为 `^19.0.0`；`ui`、[`core`](../../packages/core/package.json) 均以 React dev 依赖 `^19.2.0`、类型 `^19.2.2` 开发，锁定 React `19.3.1`、类型 `19.3.0`；mobile 的类型 `^18.3.12` 锁定 `18.3.31`。`ui` 不向 React 18 作兼容承诺。`core` 根入口（[`src/index.ts`](../../packages/core/src/index.ts)）含 API client、hooks、离线逻辑，React peer `>=18`、TanStack Query peer `>=5`；web/mobile 已链接该包，但 peer 范围与 workspace link 不能证明运行时单 React、单 Query context 或双版本行为一致。保留已有复用，不引入 React 19 专用 API 到 mobile 消费路径；任何新的跨版本复用须另验两个运行时和 H5/Weapp 构建与关键交互。
- 共用语义和值的基准为 `packages/ui/src/tokens.ts`，并不宣称每端已接入。Tailwind 3 preset 是手工镜像，Tailwind 4 是生成绑定；不能按同名类推断同值：例如 `text-lg` 在 Web preset 为 16px，在官网生成主题为 20px。`draftClassName` 依赖 Web 类绑定，不是各端渲染契约。管理、公开报价、移动、打印壳的现有本地值作为实际绑定记录，不改源码强行拉齐。UI 在 `tokens.bindings.md` 按语义列各端映射、未绑定和偏差，不复制或分叉语义源。
- UI 组件地图应列实际导入入口、符号、端与所需样式绑定，不把同名本地原语视为同一实现。缺组件标 `propose-new`，附拟议 API、归属包、为什么现有组件/组合不够；交架构裁决，不自选新库或预先扩大共享面。

## 历史差异与验证边界

- [`README.md`](../../README.md)、[官网 README](../../apps/site/README.md) 的 Astro 5 过时；父任务的 Astro 7.4 为粗粒度，实际 `7.4.13`。父任务 Web Next `15.5.6` 是 manifest 范围起点，锁为 `15.5.29`。`apps/web` manifest 描述同时提到 E3，但公开 SSR `/s` 由独立 `apps/quote` 基底承接。
- [开发指南](../archive/docs/development-guide.md)、[技术栈旧稿](../archive/docs/architecture-and-tech-stack.md) 及 token 源码注释中的 admin 共享 UI/Tailwind、移动数值对齐、RN 与未来 `apps/desktop` 壳等表述，须与本文件的现有绑定/构建事实区分。`apps/print-agent` 不是规划的 `apps/desktop`。旧 [workbench 架构](../archive/docs/ai-native-workbench-architecture.md) 不取代已集成产品对确认、分享与打印分期的裁决。
- 本轮验证范围：六个 app 及 `ui/core` 的 manifest、pnpm importer/peer、Cargo manifest/lock、实际配置/样式入口、包 exports 与典型组件符号，均按基线静态核查。未安装依赖、运行全量 CI、构建或渲染验证，也未验证跨版本 hooks、token 视觉等价、H5/Weapp 真机、WebView 与真实打印。未来复核应验证 web/mobile 的 React 与 Query context 单一、关键 hook/组件交互、两套移动构建，以及端内 token 状态与设备/打印差异；未通过不得标兼容。
