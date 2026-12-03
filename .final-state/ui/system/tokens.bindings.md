---
id: UI-TOKENS-BINDINGS
owner: 梓人
---

# 各端绑定与偏差

语义源见 [tokens](tokens.md)；技术基底见 [A-UI-SUBSTRATE](../../architecture/ui-substrate.md)。

| 端 | 真实入口 | page / surface / text / action | 范围 |
| --- | --- | --- | --- |
| web | `app/globals.css`、`tailwind.config.cjs` → `packages/ui/tailwind-preset.cjs` | `#F7F4EE` / `#FFFFFF` / `#14202B` / `#1F4E79` | Tailwind 3 手工镜像；preset 是构建文件引用，非包 export |
| mobile | `apps/mobile/src/app.scss` | `$bg #f7f7f5` / `$surface #ffffff` / `$ink #16181d` / `$accent #1f6f5c` | 本地 SCSS；750 设计稿经 pxtransform |
| admin | `apps/admin/app/globals.css :root` | `--paper #f3f1ec` / `--surface #fffefb` / `--ink #1c2430` / `--accent #1f4e79` | 本地 CSS；radius 12px；无共享 ui/core |
| quote | `apps/quote/app/globals.css :root` | `--paper #f6f2ea` / `--card #fffdfa` / `--ink #1d1b18` / `--accent #0e6b57` | 本地 CSS；radius 18px；含水印与打印规则 |
| site | `scripts/sync-tokens.mjs` → `src/styles/theme.css` | 构建期来自共享 tokens | Tailwind 4 `@theme`；legacy 营销布局不手改生成主题 |
| print-agent | `apps/print-agent/src/styles.css :root` | `--paper #f7f7f5` / `--card #ffffff` / `--ink #111827` / `--indigo #4f46e5` | 本地 CSS；radius 10px；无共享 DOM 包 |

## 偏差

| 项 | 事实 |
| --- | --- |
| 字号 | 共享 `fontSize.lg=20`；Web v3 `text-lg=16px`、`text-xl=20px`；官网 v4 `text-lg=20px`。20px 标题在 Web 用 `text-xl` |
| 字体 | Web 按共享 sans/serif/mono；其他端本地字体，不保证与共享字体或设备中文字库等价 |
| 状态色/阴影/间距 | 尚未全端自动绑定；按各端 CSS 核对，不擅自改值拉齐 |
| 移动尺寸 | 750 设计稿经转换，CSS px 不等价；44px 目标按实际显示尺寸核 |
| React | `ui` peer `^19.0.0`；mobile React 18；不向 React 18 承诺共享 DOM 组件 |
| Tailwind | v3 与 v4 并存；视觉兼容未构建 |
