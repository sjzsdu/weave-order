---
id: UI-TOKENS-BINDINGS
status: frozen
owner: 梓人
baseline: dd087ceae7fe1a06457c9fa8ab72cfe8286ec3b4
---

# 真实绑定与偏差

语义唯一源见 [tokens](tokens.md)；以下实值是绑定证据，不是另创端专用token。基底见 [architecture](../../architecture/ui-substrate.md)。

| 端 | 真实入口 | page / surface / text / action 实值 | 范围 |
| --- | --- | --- | --- |
| web | app/globals.css、tailwind.config.cjs→packages/ui/tailwind-preset.cjs | #F7F4EE / #FFFFFF / #14202B / #1F4E79 | v3手工镜像；preset为构建文件引用，非包export |
| mobile | apps/mobile/src/app.scss | $bg #f7f7f5 / $surface #ffffff / $ink #16181d / $accent #1f6f5c | 本地SCSS；750设计稿，经pxtransform；不等于共享蓝色 |
| admin | apps/admin/app/globals.css :root | --paper #f3f1ec / --surface #fffefb / --ink #1c2430 / --accent #1f4e79 | 本地CSS、radius12px，无共享UI/core/Tailwind依赖 |
| quote | apps/quote/app/globals.css :root | --paper #f6f2ea / --card #fffdfa / --ink #1d1b18 / --accent #0e6b57 | 本地CSS、radius18px、水印/打印规则 |
| site | scripts/sync-tokens.mjs→src/styles/theme.css | 构建期来自共享tokens | v4 @theme；global/legacy保留营销布局，不手改生成主题 |
| print-agent | apps/print-agent/src/styles.css :root | --paper #f7f7f5 / --card #ffffff / --ink #111827 / --indigo #4f46e5 | 本地CSS、radius10px；无共享DOM包 |

Web sans/serif/mono按共享源；官网生成主题但legacy可覆盖；其余端本地字体不保证与共享字体或设备中文字库等价。状态色/阴影/间距尚未全端自动绑定，按已有CSS核对，不擅自升级或改值拉齐。

共享fontSize.lg=20，Web v3 text-lg=16px、text-xl=20px，官网v4 text-lg=20px；20px标题在Web应取现有text-xl，不能复制同名类。移动设计px经转换与CSS px不等价，44px目标须核实际显示尺寸。

React18/19并存：ui peer ^19.0.0，mobile不消费DOM原语，MobileActionBar仍是DOM。core peer >=18和workspace link不证明双版本运行/单React/单Query context通过。保持现有复用，新增跨版本复用须分别验证React18+19、H5+Weapp。Tailwind3/4并存也不宣称兼容通过；本轮未构建或运行视觉兼容测试。
