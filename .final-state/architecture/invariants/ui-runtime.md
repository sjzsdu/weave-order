---
id: A-INV-UI-RUNTIME
owner: 鲁班
---

# UI 运行时

| 约束 | 规则 |
| --- | --- |
| 宽屏 | 桌面工作区按宽窗口设计；窄窗口不破坏登录、租户与业务读取 |
| 代表视口 | 1440 与 390 CSS px 必须可用；200% 文字缩放不丢关键值 |
| 共享 | Web 与移动共享领域语义与格式化，不共享 DOM；移动不导入 `packages/ui` DOM 原语 |
| Tailwind | web v3 与 site v4 并存；不对视觉等价做承诺 |
| 计算 | 金额、税额、数量由 `apps/api/src/kernel` 计算，UI 只展示 |
| 路由 | 报价待决定统一到 `quoteId`；缺 `itemId` 停待关联 |
| 无障碍 | WCAG 2.2 AA；触控目标 44px；状态不只靠颜色 |

## 路由

| 端 | 读取 | 准备/确认 |
| --- | --- | --- |
| web | `/panorama/orders/:orderId` | `/shipping/:orderId` |
| mobile | 订单履约页（mockup s-003） | 发货准备页（mockup s-004） |

未注册路由必须安全降级为“暂不支持”，不得渲染半成品页面。注册后复用 [C-002](../contracts/C-002.md) 的同一投影与锁。

## 桌面端一级导航

| 新版（默认） | 旧版 |
| --- | --- |
| `/workbench`、`/xiaozhi`、`/items`、`/resources`、`/settings` | `/today`、`/approvals`、`/panorama/*`、`/logs` |

## 移动端 Tab

`/pages/today`（待办）、`/pages/customers`（客户）、`/pages/quote`（开报价）、`/pages/samples`（样品）、`/pages/more`（我的）。审批、小织与相机为二级页；小织复用桌面端 `/xiaozhi` 的会话与确认卡。

## 回滚

保留界面契约与路由参数；回滚只撤入口与未注册路由，不改产品状态机、不重写已确认数据。
