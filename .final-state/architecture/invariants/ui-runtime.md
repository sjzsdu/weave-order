---
id: A-INV-002
owner: 鲁班
---

# UI 运行时与展示边界（G-04、G-07）

- 每个可运行端只加载自己的 React 与同一 TanStack Query context：Web React 19，Taro React 18。共享 `@weave-order/ui` 根是 DOM + React 19 peer，不可直接接 Taro；可跨端共享的仅限无渲染 token/类型/逻辑。以后要共享渲染，必须证明各目标兼容或保留适配器。**UI 不得从百分比自行改订单阶段**。

- Web Tailwind 3 扫描共享 UI 源；官网 Tailwind 4 由 token 生成 `@theme`，不互用 preset、生成 CSS 或版本特有工具类。Taro SCSS，Admin/Quote/打印壳原生 CSS。语义由 [UI tokens](../../ui/system/tokens.md) 对齐，实际绑定按 [tokens.bindings](../../ui/system/tokens.bindings.md)。颜色不能独作成功/错误提示。

- Web 复用现有 `StatusRail` 表示流程与 DOM 原语表示状态；它不是数量投影。仅在服务端提供经 Zod 校验的同快照数据后共享展示模型；不抽跨端 DOM 组件。

- [Taro 路由](../../../apps/mobile/src/app.config.ts) 已有报价编辑入口但未注册订单/发货页。目标是两个本地页面注册、深链最小携带 orderId/shipmentId、登录/租户校验后重读并可返回原上下文。未接线时明确未支持。

- Button/Sheet 使用本地 Taro 原语，确认必须可聚焦、有可读名称及忙/禁用文字，焦点返回、关闭、错误提示、安全区/键盘分别覆盖。遵守 [UI 无障碍约定](../../ui/accessibility/requirements.md)，不把源代码或 H5 截图当 Weapp/设备 PASS。

未激活前保留现有路由与样式。如新页面、缓存或运行时验收失败，仅撤下新入口并保留原有可用流程，不回退已提交事实。
