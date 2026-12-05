---
id: A-DIAG-STATE
owner: 鲁班
---

# 状态机图

每个状态机标注合法迁移与触发方。非法迁移一律拒绝，不提供"取消"入口的地方不画取消。

## ST-01 报价单

`REJECTED` 已实现：审批驳回经 `POST /api/approvals/decide` 写入 `status="REJECTED"`（`quotes.service.ts:1770`）；`ACCEPTED`、`EXPIRED` 为契约保留只读值，产品当前不写。过期按时间判定，不落库。与 [ER-1](er.md#er-1-交易主链客户--报价--订单--发货--应收) 同口径。

```mermaid
stateDiagram-v2
  [*] --> DRAFT
  DRAFT --> SENT: 人 + quote.confirm（版本一致 + 未过期）
  DRAFT --> REJECTED: 审批驳回（POST /api/approvals/decide，已实现）
  SENT --> [*]: 终态（不可改、不可作废）
  REJECTED --> [*]: 终态只读
  note right of SENT
    确认时 version+1，记录确认人/时间
    同键重放返回首次回执
    超过 expiresAt 不能确认/分享（时间判定）
  end note
```

## ST-02 订单与发货单

订单：

```mermaid
stateDiagram-v2
  [*] --> DRAFT
  DRAFT --> CONFIRMED: 人工确认（人 + HUMAN，orders.service.ts:271）
  CONFIRMED --> SHIPPED: 发货单确认发货（同事务推进订单，order-shipments.service.ts:310）
  CONFIRMED --> IN_PRODUCTION: 开始生产（计划/未实现）
  IN_PRODUCTION --> SHIPPED: 发货单确认发货（计划/未实现）
  SHIPPED --> COMPLETED: 全部履约完成（计划/未实现）
  DRAFT --> CANCELLED: 接口取消（计划/未实现）
  CONFIRMED --> CANCELLED: 接口取消（计划/未实现）
  IN_PRODUCTION --> CANCELLED: 接口取消（计划/未实现）
  note right of SHIPPED
    最后一次确认可推进订单到 SHIPPED
    不自动到 COMPLETED
  end note
```

订单落库状态只有三处写入：`DRAFT`（`orders.service.ts:198`）、`CONFIRMED`（`orders.service.ts:271`）、`SHIPPED`（`order-shipments.service.ts:310`）。`IN_PRODUCTION` / `COMPLETED` / `CANCELLED` 在 `order_status` 枚举内（`enums.ts:105-112`），但全仓没有写入路径，图上标「计划/未实现」。桌面端订单只读。

发货单：

```mermaid
stateDiagram-v2
  [*] --> DRAFT
  DRAFT --> PACKED: 全部箱封箱并完成复核（计划/未实现）
  DRAFT --> SHIPPED: 确认发货（内核 markShipped 四道硬闸：有箱 + 数量一致 + 差异已核对 + 地址或客户联系电话至少一个；不满足 → 422，order-shipments.service.ts:342-400）
  PACKED --> SHIPPED: 确认发货（同上硬闸，计划/未实现）
  SHIPPED --> DELIVERED: 签收（计划/未实现）
  note right of DRAFT
    CANCELLED 为枚举保留值
    桌面端不提供取消发货单
  end note
```

发货单落库状态只写 `DRAFT`（`order-shipments.service.ts:142`）与 `SHIPPED`（`order-shipments.service.ts:293`）。`PACKED` / `DELIVERED` / `CANCELLED` 在 `order_shipment_status` 枚举内（`enums.ts:114-120`），当前都没有写入路径：箱复核通过只把**箱**置 `PACKED`，不推进发货单。

箱：`order_box_status` 只有 `OPEN` / `PACKED` / `VOIDED`（`enums.ts:239`），没有 `SHIPPED` —— 实发由所属发货单 `SHIPPED` 表达。`OPEN → PACKED` 在该箱复核通过时写入（`print-jobs.service.ts:1846-1856`）；`OPEN → VOIDED` 仅在未复核、无未处理差异、发货单未实发时允许（`print-jobs.service.ts:1603-1627`），已复核或已实发都拒绝作废。

## ST-03 应收与回款

```mermaid
stateDiagram-v2
  [*] --> PENDING
  PENDING --> PARTIAL: 登记部分回款（落库）
  PENDING --> PAID: 一次结清（落库）
  PARTIAL --> PAID: 补齐余额（落库）
  PENDING --> CANCELLED: 接口取消（计划态）
  PARTIAL --> CANCELLED: 接口取消（计划态）
  note right of PENDING
    OVERDUE 由读模型按 status+dueDate 派生显示，不是落库状态
    recordPayment 仍只写 PAID/PARTIAL
  end note
```

落库状态只有 `PENDING` / `PARTIAL` / `PAID`：`PENDING` 是应收创建时的初始状态，`recordPayment` 只写 `PAID` / `PARTIAL`（`receivables.service.ts:345`）。枚举 `receivable_status` 另有 `OVERDUE` 与 `CANCELLED` 两个值（`enums.ts:122-128`），当前代码都不写入：`OVERDUE` 是枚举保留值，由读模型按 `status + dueDate` 派生显示（`workbench.service.ts:683` `deriveReceivableStatus`）；`CANCELLED` 无取消应收的写入路径与接口路由，属计划态。所以上图的 `CANCELLED` 边标「计划态」、`OVERDUE` 只写在注记里，都不作为落库迁移。与 [SEQ-05](sequence.md) 同口径。

回款流水不删除；记账错误通过接口冲销（负数事件）。

## ST-04 打印任务

```mermaid
stateDiagram-v2
  [*] --> QUEUED
  QUEUED --> SENT: 代理领取
  QUEUED --> CANCELLED: 人工取消（仅未领取）
  QUEUED --> FAILED: 排队超 2 小时未领取（读列表时清扫）
  SENT --> PRINTING: 代理开始打印
  SENT --> CANCELLED: 人工取消
  PRINTING --> DONE: 代理回报成功
  PRINTING --> FAILED: 代理回报失败
  FAILED --> QUEUED: 人工重试（新任务 ID）
  CANCELLED --> QUEUED: 人工重试
  note right of DONE
    DONE/FAILED 只是任务结束
    不等于出纸，只信代理可信回执
  end note
```

超时自动失败只清扫 `QUEUED`：入队超过 `STALE_QUEUED_MS`（2 小时，`print-jobs.service.ts:67`）仍未被领取的任务置 `FAILED`（`print-jobs.service.ts:1004-1035`），且这条清扫只在读取任务列表时触发（`print-jobs.service.ts:1040`），没有独立调度器。`SENT` / `PRINTING` 没有超时自动失败路径，只能由代理在 `POST /api/print/agent/result` 回报时转 `DONE` / `FAILED`（`print-jobs.service.ts:1257-1282`）。人工取消只接受 `QUEUED` / `SENT`（`print-jobs.service.ts:1102-1104`）。

## ST-05 意图（小织）

会话内的统一输入仍走此状态机；工具调用与确认卡见 ST-08。

```mermaid
stateDiagram-v2
  [*] --> QUEUED: clientRequestId 落库
  QUEUED --> RUNNING: 执行器领取
  RUNNING --> SUCCEEDED: 产出草稿
  RUNNING --> NEEDS_INPUT: 缺客户/样品/数量
  RUNNING --> FAILED: 执行失败
  RUNNING --> TIMEOUT: 超 60 秒
  QUEUED --> CANCELLED: 用户撤销（终态前 10 分钟）
  RUNNING --> CANCELLED: 用户撤销
  NEEDS_INPUT --> RUNNING: 用户确认理解卡（start）
```

## ST-06 事项

`WAITING_INPUT`（缺信息）与 `WAITING_DECISION`（缺拍板）不能互相直连。

```mermaid
stateDiagram-v2
  [*] --> IN_PROGRESS: 客户+样品+数量齐备
  IN_PROGRESS --> WAITING_INPUT: 缺信息
  IN_PROGRESS --> WAITING_DECISION: 有方案待拍板
  IN_PROGRESS --> COMPLETED: 存在 SENT 报价（完成校验）
  IN_PROGRESS --> CLOSED: 人工关闭（二次确认）
  WAITING_INPUT --> IN_PROGRESS: 补齐信息
  WAITING_INPUT --> CLOSED: 人工关闭
  WAITING_DECISION --> IN_PROGRESS: 确认/改价后继续
  WAITING_DECISION --> CLOSED: 人工关闭
  COMPLETED --> [*]: 终态只读
  CLOSED --> [*]: 终态不可撤销
```

## ST-07 客户与样品

```mermaid
stateDiagram-v2
  [*] --> DRAFT: 识别/拍照/消息产生
  DRAFT --> AVAILABLE: 资源确认页逐字段确认后"确认可用"
  DRAFT --> ARCHIVED: 草稿废弃/被合并
  AVAILABLE --> ARCHIVED: 客户被合并（仅 OWNER）/样品抽屉归档
  ARCHIVED --> AVAILABLE: 撤销合并（限合并后 10 分钟内，仅客户）
```

- 客户归档只能由合并触发，不能手动归档；合并 10 分钟内可撤销。
- 样品归档后当前无恢复入口；归档样品仍被历史报价/订单/寄样引用。
- 存在 `CONFLICT` 字段时不允许"确认可用"。

## ST-08 智能体会话、工具调用与确认卡

会话：`ACTIVE ↔ ARCHIVED`（归档可恢复，不删除）。

工具调用：

| 当前状态 | 可流转到 | 触发方式 |
| --- | --- | --- |
| `RUNNING` | `SUCCEEDED` | 执行成功 |
| `RUNNING` | `FAILED` | 执行失败或超时 |
| `RUNNING` | `NEEDS_CONFIRMATION` | 生成确认卡 |
| `NEEDS_CONFIRMATION` | `SUCCEEDED` | 批准且内核执行成功 |
| `NEEDS_CONFIRMATION` | `FAILED` | 批准后执行失败，或卡片过期 |
| `NEEDS_CONFIRMATION` | `REJECTED` | 人拒绝 |

确认卡：

```mermaid
stateDiagram-v2
  [*] --> PENDING: 工具调用 ACTION/TERMINAL
  PENDING --> APPROVED: 有权限的人批准
  PENDING --> REJECTED: 有权限的人拒绝
  PENDING --> EXPIRED: 超过 24 小时
  PENDING --> CANCELLED: 发起人撤回
  APPROVED --> [*]
  REJECTED --> [*]
  EXPIRED --> [*]
  CANCELLED --> [*]
  note right of PENDING
    同一工具调用最多一张有效卡
    转交只改待办人，不复制卡片
    批准后由内核执行并复用原幂等键
  end note
```
