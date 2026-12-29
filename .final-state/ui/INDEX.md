# UI 最终态索引

效果图是视觉契约，不进入生产构建；规则以 `../product/` 与 `../architecture/` 为准。视觉入口：[index.html](index.html)。

## Web

| ID | 标题 | 状态 | 效果图 |
| --- | --- | --- | --- |
| S-001 | 输入理解与事项接续 | active | [s-001-input-capture](mockups/web/s-001-input-capture/s-001-input-capture.html) |
| S-002 | 报价改价与有权人确认 | active | [s-002-quote-workspace](mockups/web/s-002-quote-workspace/s-002-quote-workspace.html) |
| S-003 | 订单分批发货进度 | active | [s-003-order-progress](mockups/web/s-003-order-progress/s-003-order-progress.html) |
| S-004 | 发货准备、确认与取消 | active | [s-004-shipment-prep](mockups/web/s-004-shipment-prep/s-004-shipment-prep.html) |
| S-005 | 工作台 · 宿主 + 分区注册 | active | [s-005-workbench](mockups/web/s-005-workbench/s-005-workbench.html) |
| S-007 | 客户 · 列表与客户全景 | active | [s-007-customers](mockups/web/s-007-customers/s-007-customers.html) |
| S-008 | 样品 · 图墙与抽屉 | active | [s-008-samples](mockups/web/s-008-samples/s-008-samples.html) |
| S-009 | 资源 · 概览与草稿确认 | active | [s-009-resources](mockups/web/s-009-resources/s-009-resources.html) |
| S-010 | 应收 · 列表与对账单 | active | [s-010-receivables](mockups/web/s-010-receivables/s-010-receivables.html) |
| S-011 | 打印中心（队列 / 模板 / 设备 / 记录） | active | [s-011-print-center](mockups/web/s-011-print-center/s-011-print-center.html) |
| S-012 | 小织 · 专属会话、收件箱与确认卡 | active | [s-012-xiaozhi](mockups/web/s-012-xiaozhi/s-012-xiaozhi.html) |
| S-019 | 商机 · 四页签与挖掘 | active | [s-019-opportunities](mockups/web/s-019-opportunities/s-019-opportunities.html) |
| S-020 | 设置 · 13 分栏一层直达 | active | [s-020-settings-sections](mockups/web/s-020-settings-sections/s-020-settings-sections.html) |

| ID | 标题 | 状态 | 替代 | 文件 |
| --- | --- | --- | --- | --- |
| S-006 | 事项 · 列表与详情 | superseded | S-005 | [s-006-items](mockups/web/s-006-items/s-006-items.html) |
| S-013 | 设置 · 成员与权限 | superseded | S-020 | [s-013-settings-members](mockups/web/s-013-settings-members/s-013-settings-members.html) |
| S-014 | 设置 · 字段选项与编号规则 | superseded | S-020 | [s-014-settings-fields](mockups/web/s-014-settings-fields/s-014-settings-fields.html) |
| S-015 | 设置 · 计量 / 导入 / 审计 / 用量 | superseded | S-020 | [s-015-settings-data](mockups/web/s-015-settings-data/s-015-settings-data.html) |

## 移动端

| ID | 标题 | 状态 | 效果图 |
| --- | --- | --- | --- |
| S-001 | 输入与接续 | active | [mobile s-001](mockups/mobile/s-001-input-capture/s-001-input-capture.html) |
| S-002 | 报价与确认 | active | [mobile s-002](mockups/mobile/s-002-quote-workspace/s-002-quote-workspace.html) |
| S-003 | 分批发货进度 | active | [mobile s-003](mockups/mobile/s-003-order-progress/s-003-order-progress.html) |
| S-004 | 发货准备 | active | [mobile s-004](mockups/mobile/s-004-shipment-prep/s-004-shipment-prep.html) |
| M-001 | 待办 | active | [m-001-todo](mockups/mobile/m-001-todo/m-001-todo.html) |
| M-002 | 客户 | active | [m-002-customers](mockups/mobile/m-002-customers/m-002-customers.html) |
| M-003 | 开报价 | active | [m-003-quote](mockups/mobile/m-003-quote/m-003-quote.html) |
| M-004 | 样品图墙 | active | [m-004-samples](mockups/mobile/m-004-samples/m-004-samples.html) |
| M-005 | 审批 | active | [m-005-approvals](mockups/mobile/m-005-approvals/m-005-approvals.html) |
| M-006 | 相机 | active | [m-006-camera](mockups/mobile/m-006-camera/m-006-camera.html) |
| M-007 | 我的 | active | [m-007-me](mockups/mobile/m-007-me/m-007-me.html) |

## 其他端

| ID | 标题 | 状态 | 效果图 |
| --- | --- | --- | --- |
| S-016 | 公开样卡（客户扫码打开） | active | [sample-card](mockups/quote/sample-card/sample-card.html) |
| S-017 | 平台 · 租户详情与账单 | active | [s-017-tenant-billing](mockups/admin/s-017-tenant-billing/s-017-tenant-billing.html) |
| S-018 | 平台 · 用量 / 价格 / 配置 / 复核 | active | [s-018-usage-pricing](mockups/admin/s-018-usage-pricing/s-018-usage-pricing.html) |
| — | 平台控制面 · 租户 / 成员 / 审计 | active | [platform-console](mockups/admin/platform-console/platform-console.html) |
| — | 公开报价页 · 有效 / 已确认 / 已过期 | active | [public-quote](mockups/quote/public-quote/public-quote.html) |
| — | 官网首页 | active | [home](mockups/site/home/home.html) |
| — | 打印代理窗口 | active | [print-window](mockups/print-agent/print-window/print-window.html) |

## 系统

| 文件 | 内容 |
| --- | --- |
| [system/component-map.md](system/component-map.md) | 视觉元素 → 真实实现导入路径与 propose-new 清单 |
