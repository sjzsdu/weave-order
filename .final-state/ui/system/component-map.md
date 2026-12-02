---
id: UI-COMPONENT-MAP
status: frozen
owner: 梓人
baseline: dd087ceae7fe1a06457c9fa8ab72cfe8286ec3b4
---

# 可解析组件地图

路径相对仓库根，端内路径按相对import使用。existing只证明静态存在/导出，不代表新业务契约已实现。原生main/section/table/input/button/details是DOM平台语义元素，不是新库。

| key | status | 符号 / 真实导入入口 | 静态来源与限制 |
| --- | --- | --- | --- |
| W-base | existing | Button, Card, Badge, Spinner, EmptyState from @weave-order/ui | packages/ui/src/primitives.tsx经src/index.ts导出；Web v3；Button无loading prop，用disabled+文字；Card有state/version |
| W-price | existing | MoneyText from @weave-order/ui | packages/ui/src/money-text.tsx；money/size/muted，仅格式化不计算 |
| W-diff | existing | DiffRow from @weave-order/ui | packages/ui/src/diff-row.tsx；diff:RevisionDiff，保留前后值 |
| W-source | existing | ProvenanceChip, ProvenanceList from @weave-order/ui | packages/ui/src/provenance-chip.tsx；entry/entries，真实来源才适配 |
| W-status | existing | StatusRail from @weave-order/ui | packages/ui/src/status-rail.tsx；steps:{key,label,status}[]；done/current/todo/failed，不做进度计算 |
| W-quote | existing | QuoteWorkbench, QuoteBasisCard from apps/web/src/quote-workbench.tsx | 端内导出；Workbench {itemId,quoteId}；确认与恢复仍待验收 |
| W-input | existing | InboundDrawer, openInbound from apps/web/src/inbound-drawer.tsx | 端内全局抽屉，options沿源码，不编造itemId参数 |
| W-tenant | existing | TenantSwitcher from apps/web/src/tenant-switch.tsx | 端内选择器，沿真实props，不另写会话协议 |
| W-number | existing | CodeRulesSection from apps/web/app/(desktop)/settings/code-rules-section.tsx | {canEdit:boolean}，租户设置而非平台admin |
| M-base | existing | Page, Card, Button, Badge, Field, Sheet, Loading, EmptyState, OfflineBanner, NavBar, Amount, Stat from apps/mobile/src/components/ui.tsx | Taro本地；Button loading/disabled/block；Sheet open/title/onClose/footer；Badge无success tone，成功配文字+accent；焦点/读屏有缺口 |
| M-native | existing | View, Text, Input from @tarojs/components | apps/mobile/package.json依赖4.3.3；SCSS，非DOM |
| Q-page | existing | QuoteClient from apps/quote/app/[token]/quote-client.tsx | {token,data,initialLang}；data:QuotePageData；场景组件+本地CSS |
| Q-error | existing | LinkErrorPage from apps/quote/app/[token]/link-error.tsx | {code,token,lang}；沿ClientErrorCode，不私造后端错误码 |
| A-shell | existing | ConsoleShell from apps/admin/src/console-shell.tsx | 控制面外壳，不接租户业务数据 |
| A-field | existing | Field, CheckboxField from apps/admin/src/form-field.tsx | 本地表单+原生控件，不依赖共享UI |
| C-layout | existing | default BaseLayout / Header / Footer from apps/site/src/layouts/BaseLayout.astro、apps/site/src/components/Header.astro、apps/site/src/components/Footer.astro | Astro default组件，不是JS包具名export |
| D-shell | existing | 原生控件，无组件import | apps/print-agent/src/index.html、main.js、styles.css；preview.js仅演示 |

共享根exports→dist/index.js，tokens子入口→dist/tokens.js；无@weave-order/ui/button等深层export。ApprovalSheet虽然存在，本报价规范不用它恢复审批。

## 待建组件（全部 status: propose-new，无现成导入）

| key / status | 拟议归属 / 名称 | 拟议API / 理由 |
| --- | --- | --- |
| N-summary / propose-new | @weave-order/web，apps/web/src/fulfillment-summary.tsx；FulfillmentSummary | {view:FulfillmentView,stale:boolean}，逐行/逐单位数量及异常；StatusRail不能代替数量投影 |
| N-editor / propose-new | @weave-order/web，apps/web/src/shipment-editor.tsx；ShipmentEditor | {orderId,shipmentId?,snapshot,onSaved,onClose}；订单发货与寄样QuoteShipments不同，不误用寄样组件 |
| N-mobile / propose-new | @weave-order/mobile，apps/mobile/src/components/order-fulfillment.tsx、shipment-preparation.tsx；OrderFulfillment / ShipmentPreparation | 前者{orderId,onOpenShipment}，后者{orderId,shipmentId?,onReturn}；Taro本地组合，当前没有对应路由，不用DOM或相机运单模式冒充 |

FulfillmentView/snapshot是待架构定义的展示契约名称，非现有schema或可发送字段。命名、序列化、回执见 [提案](../../archive/ui/proposals.md)。不引入新组件库，不擅自扩大共享包。
