---
id: UI-TOKENS-BINDINGS
owner: 梓人
---

# 各栈真实绑定与偏差

语义唯一源见 [tokens](tokens.md)。下表是现有绑定，不是另立端专用 token；技术基底见 [A-UI-SUBSTRATE](../../architecture/ui-substrate.md)。

| 端 | 真实入口 | page / surface / text / action | 范围 |
| --- | --- | --- | --- |
| web | app/globals.css、tailwind.config.cjs → packages/ui/tailwind-preset.cjs | #F7F4EE / #FFFFFF / #14202B / #1F4E79 | v3 手工镜像；preset 是构建文件引用，非包 export |
| mobile | apps/mobile/src/app.scss | $bg #f7f7f5 / $surface #ffffff / $ink #16181d / $accent #1f6f5c | 本地 SCSS；750 设计稿经 pxtransform；不等于共享蓝 |
| admin | apps/admin/app/globals.css :root | --paper #f3f1ec / --surface #fffefb / --ink #1c2430 / --accent #1f4e79 | 本地 CSS，radius 12px，无共享 ui/core |
| quote | apps/quote/app/globals.css :root | --paper #f6f2ea / --card #fffdfa / --ink #1d1b18 / --accent #0e6b57 | 本地 CSS，radius 18px，含水印与打印规则 |
| site | scripts/sync-tokens.mjs → src/styles/theme.css | 构建期来自共享 tokens | v4 @theme；legacy 保留营销布局，不手改生成主题 |
| print-agent | apps/print-agent/src/styles.css :root | --paper #f7f7f5 / --card #ffffff / --ink #111827 / --indigo #4f46e5 | 本地 CSS，radius 10px，无共享 DOM 包 |

Web sans/serif/mono 按共享源；官网生成主题但 legacy 可覆盖；其余端本地字体不保证与共享字体或设备中文字库等价。状态色、阴影与间距尚未全端自动绑定，按已有 CSS 核对，不擅自改值拉齐。

共享 fontSize.lg=20，Web v3 text-lg=16px、text-xl=20px，官网 v4 text-lg=20px；20px 标题在 Web 取现有 text-xl。移动设计 px 经转换与 CSS px 不等价，44px 目标核实际显示尺寸。

React18/19 并存：ui peer ^19.0.0，mobile 不消费 DOM 原语，MobileActionBar 仍是 DOM。core peer >=18 与 workspace link 不证明单 React、单 Query context。保持现有复用，新增跨版本复用须分别确认 React18 与 19、H5 与 Weapp 的运行。

Tailwind3/4 并存，不宣称兼容；视觉兼容未构建。
