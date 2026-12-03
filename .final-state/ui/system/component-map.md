---
id: UI-COMPONENT-MAP
owner: 梓人
---

# 可解析组件地图

路径相对仓库根；端内路径按相对 import。`existing` 只表示静态存在与导出；原生 `section/table/input/button/details` 是平台元素，不是新库。

| key | status | 符号 / 导入入口 | 用途 |
| --- | --- | --- | --- |
| W-base | existing | Button/Card/Badge/Spinner/EmptyState，`@weave-order/ui` → `packages/ui/src/primitives.tsx` | Web 原语；Button 无 loading，用 disabled 加文字 |
| W-price | existing | MoneyText，`@weave-order/ui` → `packages/ui/src/money-text.tsx` | 金额格式化，不做计算 |
| W-diff | existing | DiffRow，`packages/ui/src/diff-row.tsx` | 前后值 diff |
| W-source | existing | ProvenanceChip/ProvenanceList，`packages/ui/src/provenance-chip.tsx` | 真实来源 |
| W-status | existing | StatusRail，`packages/ui/src/status-rail.tsx` | 步骤 rail，不算数量 |
| W-quote | existing | QuoteWorkbench/QuoteBasisCard，`apps/web/src/quote-workbench.tsx` | `{itemId,quoteId}` |
| W-input | existing | InboundDrawer/openInbound，`apps/web/src/inbound-drawer.tsx` | 全局输入抽屉 |
| W-tenant | existing | TenantSwitcher，`apps/web/src/tenant-switch.tsx` | 租户切换 |
| W-number | existing | CodeRulesSection，`apps/web/app/(desktop)/settings/code-rules-section.tsx` | `{canEdit}`，租户设置 |
| M-base | existing | Page/Card/Button/Badge/Field/Sheet/Loading/EmptyState/OfflineBanner/NavBar/Amount/Stat，`apps/mobile/src/components/ui.tsx` | Taro 本地原语 |
| M-native | existing | View/Text/Input，`@tarojs/components` | Taro 4，非 DOM |
| Q-page | existing | QuoteClient，`apps/quote/app/[token]/quote-client.tsx` | `{token,data,initialLang}` |
| Q-error | existing | LinkErrorPage，`apps/quote/app/[token]/link-error.tsx` | `{code,token,lang}` |
| A-shell | existing | ConsoleShell，`apps/admin/src/console-shell.tsx` | 平台外壳 |
| A-field | existing | Field/CheckboxField，`apps/admin/src/form-field.tsx` | 本地表单加原生控件 |
| C-layout | existing | BaseLayout/Header/Footer，`apps/site/src/layouts/BaseLayout.astro` 与同名组件 | Astro 默认组件 |
| D-shell | existing | 原生控件，`apps/print-agent/src/index.html` | 无组件 import |
| N-summary | propose-new | FulfillmentSummary，`apps/web/src/fulfillment-summary.tsx` | `{view,stale}`，逐行逐单位数量与异常 |
| N-editor | propose-new | ShipmentEditor，`apps/web/src/shipment-editor.tsx` | `{orderId,shipmentId?,snapshot,onSaved,onClose}` |
| N-mobile | propose-new | OrderFulfillment/ShipmentPreparation，`apps/mobile/src/components/order-fulfillment.tsx` 与 `shipment-preparation.tsx` | 订单与发货移动组合 |

## 归属

1. 共享包根导出 `dist/index.js`，tokens 子入口 `dist/tokens.js`，无深层 export。
2. `N-summary` 与 `N-editor` 属 `@weave-order/web`；`N-mobile` 属 `@weave-order/mobile`。
3. `FulfillmentView` 是展示契约名，不是 schema。
4. 订单发货不复用寄样 `QuoteShipments`、相机运单或旧 `ApprovalSheet`。
