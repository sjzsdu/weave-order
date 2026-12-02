<!-- UI-SUPERSEDED-BEGIN -->
> UI superseded：本文仅输入/主线状态、布局及组件等UI替代范围以[screens/S-001/spec.md](../.final-state/ui/screens/S-001/spec.md)、[system/patterns/navigation.md](../.final-state/ui/system/patterns/navigation.md)为准；非主线复杂页面不冒充全屏覆盖，产品/架构导航及技术、运行、历史证据保持原用途。
<!-- UI-SUPERSEDED-END -->

> **架构 superseded（仅技术范围）**：见[现行架构](../.final-state/architecture/modules/domain.md)与[收编范围及原字节](../.final-state/architecture/sources.md)。下文保留历史、锚点与明确限定的操作/验收参考，不覆盖现行架构。

> **产品口径 superseded（候选，待冻结）**：入口连续性产品语义由ADR-002/ADR-006与C-006收编；实现组织/回退步骤仍为架构与UI历史来源，待对应所有者复核。
> 当前入口：[产品最终态](../.final-state/product/INDEX.md)；原始字节：[历史全文](../.final-state/archive/product/docs/adr-xiaozhi-redesign.md)。下文保留原文，非产品实施授权；未收编的技术/UI部分以归属清单为准。

# ADR: 小织体验改造（路由拆分、抽屉化、单一管线）

| Field     | Value                                                       |
|-----------|-------------------------------------------------------------|
| Status    | Accepted                                                    |
| Date      | 2026-11-30                                                  |
| Deciders  | 鲁班（架构）、巧匠（产品设计）、孙巨中                        |
| Version   | 1                                                           |

---

## 上下文

小织入口从 `/xiaozhi` 开始，但 URL 只是 `/inbound` 页面的转发壳。用户点「说句话，小织就开工」后跳到一个表单驱动、字段密集的「统一输入」面板——认知错位。浮标和独立页是两个完全断开的形态：浮标发完话跳到整页，之前的输入消失了。`⌘K` 和导航「小织 ⌘4」最终都走到同一份整页代码，行为重叠。

更深层原因：提交逻辑写在 `InboundComposer` 内部（upload + submit 内联），浮标无法复用，导致四个入口各自为政，上传路径不同（整页不做图片压缩而浮标做了）、MIME 白名单两份拷贝。

## 决策

### AD-1 路由职责拆分

`/xiaozhi` 不再是 `/inbound` 的转发壳。改为独立的小织面板（状态条 + 最近对话列表 + 快速输入）。`/inbound` 保留为完整态入口，作为所有业务深链的兜底（客户 360 / 样品 / 开张清单不 404）。

**理由：** 一条路由一个心智模型。用户到 `/xiaozhi` 预期的是"跟助手说话"，到 `/inbound` 预期的是"完整录入"。

### AD-2 全局输入抽屉 `InboundDrawer`

把 `InboundComposer`（整页组件）变成可嵌入卡片，外面包一层全局抽屉宿主 `InboundDrawer`，挂在 `DesktopShell` 里。任何页面都能 `openInbound({ text, context, mode })`，三档形态：

| mode      | 显示内容                         | 调用场景                          |
|-----------|----------------------------------|-----------------------------------|
| `lite`    | 纯文本框 + 发送按钮              | 浮标发送、⌘K 输入、面板快捷输入    |
| `enhance` | InboundComposer 完整嵌入           | 浮标拖图后开增强档、面板点更多选项 |
| `review`  | 仅理解卡校对                      | 提交成功后回调                    |

**理由：** 用户永远知道自己还在哪个业务页面。不用整页跳转就能完成一次完整的录入流程。

### AD-3 单一提交管线 `useInboundSubmit`

将 `submitInbound`（文件校验 → 图片压缩 → presign PUT → POST /api/inbound → 幂等键）从 `InboundComposer` 内部抽成两个层级：

1. **`inbound-submit.ts`**：纯函数 `submitInbound(api, { text, files, context })`，不依赖 React，被四处调用。
2. **`use-inbound-submit.ts`**：React Hook 包一层 UI 状态（submitting/error/onSuccess onError），给组件层用。

四入口共享同一条管线：浮标 → 调 hook → 走 drawer enhance → 同一个 submit 函数。不再有各入口各自的上传逻辑。

**理由：** DRY 不是唯一目的。关键是行为一致：同一张 6MB 手机照，无论从哪个入口提交，都会经过同一套压缩 + presign + 幂等流程。如果未来要改上传策略，只改一处。

### AD-4 复用 intents 做最近对话

不新建"会话"表。小织面板的最近对话直接复用 `GET /api/intents?limit=`（已有 IntentView 含原文、状态、理解卡快照、产出物）。P0 不需要新接口、新表、新迁移。

**理由：** 现有数据已覆盖展示需求。等真需要多轮上下文延续再上 session 实体。

### AD-5 文案替换

按产品建议的对照表批量替换技术术语："对象存储"/"JSON"/"不会猜"/"执行"/"自动判断"/"模型" 全部改为面向用户的友好文案。

## 后果

### 正面

- **四条入口行为一致**：同一份 `submitInbound` 被四处调用，不存在上传差异。
- **上下文不丢失**：浮标发言后开抽屉继续补附件或校对理解卡，无需整页跳转。
- **维护成本下降**：上传逻辑、MIME 白名单、文件名处理只有一份来源。
- **可回滚**：`/inbound` 保留不动，老深链不受影响。

### 负面 / 风险

- **`inbound-composer.tsx` 变大**：虽然删掉了 upload+submit，但多了 hook 集成代码和 variant 分支。长期来看考虑拆为 `_input-section.tsx` + `_understanding-card.tsx`。
- **全局 Drawer 状态管理**：`openInbound` 需要一个跨页可用的调度机制。当前用模块级状态，后续可能需要 Context 封装。

### 未决

| P   | 方向                                  | 触发条件                     |
|-----|---------------------------------------|------------------------------|
| P1  | 高置信 autoStart：无待确认时直接执行   | 后端 executor 加 small switch |
| P1  | 导航「小织」待办角标                  | 有 pending inbound 时 badge   |
| P2  | 面板内直接做决定（不跳审批页）        | 用户反馈集中                  |
| P2  | 真·会话实体（多轮上下文延续）         | intents 不够用的时候          |

## 可回滚点

1. `apps/web/app/(desktop)/xiaozhi/page.tsx` 恢复为一行 `export { default } from "../inbound/page"` —— 回退到旧路由转发。
2. `inbound-composer.tsx` git revert 即可：原来的 upload+submit 是备份好的。
3. `openInbound()` 在 desktop-shell.tsx 中被移除、CommandBar onSubmit 恢复 `router.push(/inbound?...` —— 关闭抽屉化。

## 相关文件

| 文件                                    | 作用             |
|-----------------------------------------|------------------|
| `src/use-inbound-submit.ts`             | 单一提交管线 Hook |
| `src/inbound-submit.ts`                 | 纯函数提交管线    |
| `src/inbound-drawer.tsx`                | 全局抽屉宿主      |
| `src/desktop-shell.tsx`                 | 布局宿主 + ⌘K 集成 |
| `src/xiaozhi-panel.tsx`                 | 小织面板页面      |
| `app/(desktop)/xiaozhi/page.tsx`        | /xiaozhi 路由     |
| `app/(desktop)/inbound/page.tsx`        | /inbound 完整态    |
