---
id: A-DIAG-ER
owner: 鲁班
---

# ER 图（领域实体关系）

本图给开发一个直读的数据骨架。表名、字段与枚举以 `packages/db/src/schema/` 为准，精度以 [账本不变量](../invariants/ledger.md) 为准；与 product 口径的冲突在图内就地标注。本图只标主键、外键与关系基数，不重复列字段。

## ER-1 交易主链（客户 → 报价 → 订单 → 发货 → 应收）

```mermaid
erDiagram
  TENANT ||--o{ MEMBER : "拥有"
  TENANT ||--o{ CUSTOMER : "拥有"
  TENANT ||--o{ SAMPLE : "拥有"
  TENANT ||--o{ FIELD_OPTION : "拥有"
  TENANT ||--o{ CODE_RULE : "拥有"

  CUSTOMER ||--o{ CONTACT : "有（最多一个主联系人）"
  CUSTOMER ||--o{ QUOTE : "发起"
  CUSTOMER ||--o{ ORDER : "下单"
  CUSTOMER ||--o{ RECEIVABLE : "产生"
  CUSTOMER ||--o{ CUSTOMER_REPLY : "收到"
  CUSTOMER ||--o{ ITEM : "作为参与方"

  SAMPLE ||--o{ SAMPLE_IMAGE : "有（最多一张主图）"
  %% 价格阶梯是 samples.price_tiers JSONB 数组，见 SAMPLE.priceTiers；不是独立表
  SAMPLE ||--o{ ITEM : "作为参与方"

  QUOTE ||--o{ QUOTE_LINE : "含（≤200 行）"
  QUOTE ||--o{ QUOTE_REVISION : "版本历史"
  QUOTE ||--o{ QUOTE_SHARE : "确认后生成分享（可多条）"
  QUOTE_SHARE ||--o{ QUOTE_SHARE_EVENT : "追加事实"
  QUOTE_SHARE_EVENT ||--o| QUOTE_SHARE_MESSAGE_OUTBOX : "QUESTION_ASKED 投递（唯一）"
  QUOTE_SHARE_EVENT ||--o| ITEM_TIMELINE_EVENT : "event_id 唯一投影"
  QUOTE_SHARE_MESSAGE_OUTBOX ||--o| ITEM_TIMELINE_EVENT : "同 event_id 一对一"
  CUSTOMER ||--o{ QUOTE_SHARE_MESSAGE_OUTBOX : "留言归属客户"
  CUSTOMER ||--o{ ITEM_TIMELINE_EVENT : "留言客户"
  ITEM |o--o{ ITEM_TIMELINE_EVENT : "事项时间线（item_id 可空）"
  QUOTE }o--o| ITEM : "从事项起单（可空）"
  QUOTE_LINE }o--|| SAMPLE : "引用样品"

  ORDER ||--o{ ORDER_LINE : "含行"
  ORDER ||--o{ SHIPMENT : "可多次发货"
  ORDER ||--o| RECEIVABLE : "已确认事实生成应收（计划）"
  ORDER }o--o| QUOTE : "来源报价（可空）"
  ORDER_LINE }o--|| SAMPLE : "引用样品"

  SHIPMENT ||--o{ BOX : "含箱（order_boxes）"
  BOX ||--o{ BOX_LINE : "装箱明细（order_box_items）"
  BOX ||--o{ BOX_LABEL : "标签版本（重打 +1，同箱仅一张 ACTIVE）"
  SHIPMENT ||--o{ SCAN_EVENT : "拣货/复核事件（shipment_id 非空、box_id 可空）"
  SHIPMENT ||--o{ PRINT_JOB : "打印任务（快照）"

  RECEIVABLE ||--o{ RECEIVABLE_PAYMENT : "回款流水"

  CUSTOMER {
    text code PK "租户内唯一 C+YYMMDD-NNNN"
    text name
    uuid ownerId FK "成员"
    text tier "customer.tier 选项 code"
    text status "DRAFT/AVAILABLE/ARCHIVED"
  }
  CONTACT {
    uuid id PK
    uuid customerId FK
    text name
    text phone "归一化后唯一（有效联系人内）"
    bool isPrimary "每客户最多一个"
    timestamptz archivedAt "非空即归档"
  }
  SAMPLE {
    text code PK "≤32 字节，进二维码"
    text name
    text category "sample.category 原文"
    text status "DRAFT/AVAILABLE/ARCHIVED（ACTIVE 为历史别名）"
    bigint weightGsm "派生 g/m² 整数"
    bigint widthCm "派生 cm 整数"
    jsonb priceTiers "samples.price_tiers 数组；上限 schema max(20) / product ≤10，待织序裁决"
  }
  QUOTE {
    text code PK "BJ+YYMMDD-NNNN"
    uuid customerId FK
    text status "DRAFT/SENT/REJECTED 落库；ACCEPTED/EXPIRED 为保留只读值"
    int version "改稿/确认 +1"
    bigint totalAmount "整数分，内核计算"
    timestamptz expiresAt
  }
  QUOTE_LINE {
    uuid id PK
    uuid quoteId FK
    uuid sampleId FK
    int position
    bigint quantityMilli "千分之一单位"
    bigint unitPriceAmount "整数分"
    bigint lineTotalAmount "内核=单价×数量"
  }
  QUOTE_SHARE {
    uuid id PK
    uuid tenantId FK "RLS"
    uuid quoteId FK
    uuid contactId FK "可空，配套 contactSnapshot"
    int version "锁定的报价版本"
    text tokenHash "唯一哈希，明文只返回一次"
    timestamptz expiresAt
    timestamptz revokedAt "非空即撤回"
  }
  QUOTE_SHARE_EVENT {
    uuid id PK
    uuid tenantId FK "RLS"
    uuid shareId FK
    text event "GENERATED/VIEWED/PDF_DOWNLOADED/ACCEPTED/QUESTION_ASKED/REVOKED 落库；COPIED/SENT 计划/未实现"
    jsonb meta "留言正文与行号存这里"
    text ipHash "加盐哈希，独立访客"
    text uaHash
    timestamptz createdAt
  }
  QUOTE_SHARE_MESSAGE_OUTBOX {
    uuid id PK
    uuid tenantId FK "RLS"
    uuid eventId FK "QUESTION_ASKED，UNIQUE(tenant,event)"
    uuid shareId FK "撤回后仍可路由"
    uuid customerId FK "路由到事项"
    text assigneeId "收件业务员 share.createdBy"
    int lineIndex "按行提问行号，可空"
    text status "PENDING/DELIVERED/DEAD"
    int attempts "失败次数"
    timestamptz nextAttemptAt "下次重试"
    text lastError "机器可读失败码"
    timestamptz deliveredAt
    timestamptz createdAt
  }
  ITEM_TIMELINE_EVENT {
    uuid id PK
    uuid tenantId FK "RLS"
    uuid eventId FK "quote_share_events，UNIQUE(tenant,event)"
    uuid itemId FK "事项时间线挂载点，可空"
    uuid shareId FK "来源链接，撤回后仍可路由"
    uuid customerId FK "留言客户"
    text assigneeId "收件业务员 share.createdBy"
    int lineIndex "按行提问行号，可空"
    text source "固定 QUOTE_SHARE_QUESTION"
    timestamptz createdAt "取事件事实时间"
    timestamptz handledAt "NULL 即未读/未处理"
    text handledBy "标记人"
  }
  ORDER {
    text code PK "DD+YYMMDD-NNNN"
    uuid customerId FK
    uuid quoteId FK "可空"
    text status "DRAFT/CONFIRMED/SHIPPED 落库；IN_PRODUCTION/COMPLETED/CANCELLED 为枚举值（无写入路径）"
    bigint totalAmount
    int progressPct "0-100，非齐量最高 99"
  }
  SHIPMENT {
    uuid id PK
    uuid orderId FK
    text status "DRAFT/SHIPPED 落库；PACKED/DELIVERED/CANCELLED 为枚举值（无写入路径）"
    text address "确认发货前：地址或客户联系电话至少一个"
    timestamptz shippedAt
  }
  BOX {
    uuid id PK "order_boxes"
    uuid shipmentId FK
    text boxNo
    int seq
    text status "OPEN/PACKED/VOIDED"
  }
  BOX_LABEL {
    uuid id PK "box_labels"
    uuid boxId FK
    int seq "重打 +1；同箱仅一张 ACTIVE"
    text qrPayload
    text status "ACTIVE/VOIDED"
    timestamptz voidedAt "作废保留"
    text voidReason
  }
  SCAN_EVENT {
    uuid id PK "scan_events"
    uuid shipmentId FK "非空"
    uuid boxId FK "可空，拣货事件无箱"
    text type "PICK/VERIFY"
    text result "OK/MISMATCH/UNKNOWN_CODE/WRONG_BOX"
    bigint quantityMilli "千分之一单位"
    text scannedBy
  }
  RECEIVABLE {
    uuid id PK
    uuid orderId FK
    uuid customerId FK
    bigint amount "整数分，>0"
    bigint paidAmount "累计回款"
    bigint balance "=amount-paidAmount"
    text status "PENDING/PARTIAL/PAID 落库；CANCELLED 为枚举值（无写入路径）；OVERDUE 为枚举保留值，仅按 status+dueDate 派生显示"
  }
  RECEIVABLE_PAYMENT {
    uuid id PK
    uuid receivableId FK
    bigint amount "整数分，>0 且 ≤ 未收余额（PositiveMoney）"
    timestamptz paidAt
    uuid recordedBy FK "成员"
  }
```

关系要点：

- `QUOTELINE` 与 `ORDERLINE` 都外键到 `SAMPLE`；样品归档后历史引用不破坏。
- `SAMPLE.priceTiers` 是 `samples.price_tiers` JSONB 数组（`samples.ts:74`），不是 `SAMPLE_PRICE_TIER` 表；照旧图画会建出不存在的表。上限冲突见 `SAMPLE` 字段注，本图按 schema 记、待织序裁决。
- 标签版本在独立表 `box_labels`（`print.ts:275`），`labelSeq`/`labelStatus` 不属于 `BOX`；同箱重打生成新 `seq`，旧标签作废但保留 `voidedAt`。
- `SCAN_EVENT` 挂 `SHIPMENT`：`shipment_id` 非空、`box_id` 可空（`print.ts:297`），拣货事件本就没有箱。
- `QUOTE.status=REJECTED` 已实现，由审批驳回 `POST /api/approvals/decide` 写入（`quotes.service.ts:1770`）；`ACCEPTED`/`EXPIRED` 为契约保留只读值。与 [ST-01](state-machines.md#st-01-报价单) 同口径。
- `QUOTE_SHARE_EVENT` 是分享事实唯一追加账本。已实现：`GENERATED`（与 `quote_shares` 同事务写入，`shares.service.ts:371-381`）、`VIEWED` / `PDF_DOWNLOADED` / `ACCEPTED` / `QUESTION_ASKED` / `REVOKED`，以及 `QUOTE_SHARE_MESSAGE_OUTBOX` 投递行与 `ITEM_TIMELINE_EVENT` 投影（delivery worker 在 `share-delivery.service.ts`）。计划/未实现：`COPIED` / `SENT` 两个事件及 `POST /api/shares/:id/copy`、`/mark-sent` 接口。口径见 [C-001](../contracts/C-001.md)。
- `QUOTE_SHARE_MESSAGE_OUTBOX` 与 `QUESTION_ASKED` 事件一对一（`UNIQUE(tenant,event)`），只存投递状态、不复制留言正文；成功投递后按 `share → quote → item` 追加一行 `ITEM_TIMELINE_EVENT`（`event_id` 唯一），`item_id` 为 NULL 时只进业务员收件箱读模型、不出现在事项时间线；失败不删事件、不写投影行。
- `ITEM_TIMELINE_EVENT` 是事项时间线与业务员收件箱读模型的唯一数据源：按 `item_id` 查事项时间线，按 `assignee_id` 查收件箱（无独立表、无独立屏幕）；事实列只追加，仅 `handled_at`/`handled_by` 由标记动作更新，见 [C-001](../contracts/C-001.md)。
- `ORDER` 桌面端只读，由接口/自动化写入；应收由已确认订单事实生成（当前为累计投影，事件表为计划态）。
- `SHIPMENT` 的占用（`DRAFT/PACKED`）与实发（`SHIPPED/DELIVERED`）分计，见 [C-002](../contracts/C-002.md)。

## ER-2 会话、资源、意图与事项（智能体输入侧）

```mermaid
erDiagram
  AGENT_SESSION ||--o{ AGENT_MESSAGE : "含"
  AGENT_SESSION ||--o{ AGENT_TOOL_CALL : "含"
  AGENT_MESSAGE ||--o{ AGENT_TOOL_CALL : "发起"
  AGENT_TOOL_CALL ||--o| AGENT_CONFIRMATION : "需确认时生成"
  AGENT_SESSION ||--o{ INTENT : "统一输入"
  SOURCE ||--o{ RESOURCE_FIELD : "出处"
  INTENT }o--o{ SOURCE : "附件（≤20）"
  INTENT ||--o| ITEM : "sourceIntentId"
  CUSTOMER_REPLY }o--|| CUSTOMER : "归属"
  CUSTOMER_REPLY }o--o| SHIPMENT : "寄样线程（可空）"
  CUSTOMER_REPLY ||--o| QUOTE : "首次自动生成草稿"

  AGENT_SESSION {
    uuid id PK
    text title
    text status "ACTIVE/ARCHIVED"
    jsonb context "customer/sample/quote/order/item 可空"
    uuid createdBy FK "成员，唯一所有者"
    timestamptz lastActivityAt
    timestamptz retentionUntil
  }
  AGENT_MESSAGE {
    uuid id PK
    uuid sessionId FK
    text role "user/assistant/tool/system"
    text content "≤4000"
    text status "SENDING/SENT/FAILED"
  }
  AGENT_TOOL_CALL {
    uuid id PK
    uuid sessionId FK
    uuid messageId FK
    text toolKey
    text writeLevel "READ/DRAFT/ACTION/TERMINAL"
    text status "RUNNING/SUCCEEDED/FAILED/NEEDS_CONFIRMATION/REJECTED"
    text errorCode
    uuid confirmationId FK
  }
  AGENT_CONFIRMATION {
    uuid id PK
    uuid sessionId FK
    uuid toolCallId FK
    text action
    text targetType
    uuid targetId
    text requiredCapability
    uuid assigneeId FK "待办人，可转交"
    text status "PENDING/APPROVED/REJECTED/EXPIRED/CANCELLED"
    timestamptz expiresAt
  }
  SOURCE {
    uuid id PK
    text kind "IMAGE/PDF/TEXT"
    text objectKey "对象存储，只读不覆盖"
    text sha256 "去重与溯源指纹"
  }
  RESOURCE_FIELD {
    uuid id PK
    text resourceType "customer/contact/sample"
    uuid resourceId
    text fieldName
    jsonb value "克重/门幅为 数值+单位"
    text status "CONFIRMED/PENDING/EDITED/CONFLICT"
    text sourceKind "bizcard/label/history/manual/llm"
  }
  INTENT {
    uuid id PK
    uuid sessionId FK "可空；客户回复入口为空"
    text clientRequestId "幂等键（8-128）"
    text source "session/camera/upload/reply"
    text status "QUEUED/RUNNING/SUCCEEDED/NEEDS_INPUT/FAILED/TIMEOUT/CANCELLED"
    text executorState "NOT_CONNECTED/CONNECTED"
    jsonb draft "quote/sample/customer + id"
    timestamptz cancellableUntil "终态前 10 分钟"
  }
  CUSTOMER_REPLY {
    uuid id PK
    text channel "manual/screenshot"
    text externalId "与 channel 组幂等键"
    uuid customerId FK
    text text "与 objectKey 二选一"
    timestamptz consumedAt "只识别一次"
    uuid quoteDraftId FK "重复提交返回同一"
  }
  ITEM {
    uuid id PK
    uuid customerId FK
    uuid sampleId FK
    bigint quantityMilli "三项齐备才创建"
    text status "IN_PROGRESS/WAITING_INPUT/WAITING_DECISION/COMPLETED/CLOSED"
    uuid sourceIntentId FK
  }
```

关系要点：

- 会话只允许创建人读取；确认卡 `assigneeId` 可转交，待办计数按待办人统计。
- 工具调用只记录 `toolKey`、写级别与结果摘要，不存大对象；终态由确认卡触发原内核契约。
- 所有识别结果先落 `RESOURCE_FIELD` / `INTENT` 草稿，不直接写 `CUSTOMER` / `SAMPLE` 主表；人逐字段确认后才转 `AVAILABLE`。
- `CUSTOMER_REPLY` 按 `(tenant, channel, externalId)` 幂等，一条回复只识别一次、只生成一份报价草稿。

## ER-3 打印与平台控制面

```mermaid
erDiagram
  PRINT_TEMPLATE ||--o{ PRINT_TEMPLATE_VERSION : "版本（发布后不可改）"
  PRINT_AGENT ||--o{ PRINTER : "驱动打印机"
  PRINT_JOB }o--o| PRINT_TEMPLATE_VERSION : "模板版本快照（template_version_id 可空）"
  PRINT_JOB }o--o| BOX : "箱唛重打关联"
  DOCUMENT_SNAPSHOT |o--o{ PRINT_JOB : "单据只读快照（snapshot_id 可空）"

  PLATFORM_TENANT ||--o{ PLATFORM_SUBSCRIPTION : "订阅"
  PLATFORM_TENANT ||--o{ PLATFORM_INVOICE : "账单"
  PLATFORM_TENANT ||--o{ PLATFORM_USAGE_DAILY : "日聚合"
  PLATFORM_TENANT ||--o{ BREAK_GLASS_GRANT : "限时只读授权"
  PLATFORM_PRICING_VERSION ||--o{ PLATFORM_SUBSCRIPTION : "存量按签署版本"

  PRINT_TEMPLATE {
    uuid id PK
    text kind "PICKING_LIST/DELIVERY_NOTE/PACKING_LIST/BOX_LABEL/SAMPLE_LABEL/..."
    text scope "SYSTEM/COMPANY/DOCUMENT_TYPE"
    text format "HTML/ZPL/TSPL"
    uuid activeVersionId FK "当前生效指针"
  }
  PRINT_TEMPLATE_VERSION {
    uuid id PK
    uuid templateId FK
    int version
    text body "HTML 或 ZPL/TSPL"
    timestamptz publishedAt
  }
  PRINT_AGENT {
    uuid id PK
    text tokenHash "注册 token 只存哈希，仅显示一次"
    text status "ONLINE/OFFLINE/DISABLED"
    timestamptz lastSeenAt
  }
  PRINT_JOB {
    uuid id PK
    text idempotencyKey "防重复出纸"
    text status "QUEUED/SENT/PRINTING/DONE/FAILED/CANCELLED"
    int copies "1-20"
    bool isTest
    uuid snapshotId FK "document_snapshots，可空"
    text reprintReason "补打必填"
  }
  DOCUMENT_SNAPSHOT {
    uuid id PK "document_snapshots"
    text kind "打印单据类型"
    uuid documentId "业务单据：发货单/订单/箱"
    jsonb view "字段白名单只读视图"
    text sha256 "内容指纹"
  }
```

- `PRINT_JOB.snapshot_id` 是可空外键指向 `document_snapshots`（`print.ts:187`），不存 sha256 字符串；快照自存 `kind` + `document_id` + 字段白名单 `view` + 内容指纹 `sha256`（`print.ts:140-154`），打印只读快照、不回读业务表。

控制面（`control` schema，平台库）要点：

- `PLATFORM_TENANT` / `SUBSCRIPTION` / `INVOICE` / `USAGE_DAILY` / 平台审计与租户业务库完全分库分表。
- `BREAK_GLASS_GRANT` 只产生“只读凭证 + 审计”，业务读取由租户侧执行并记入租户审计；有效期 ≤60 分钟。
- 租户开通经租户业务库 `control_sync_outbox` 由 worker 投递到平台库，见 [system.md](../system.md) 控制面一节。
