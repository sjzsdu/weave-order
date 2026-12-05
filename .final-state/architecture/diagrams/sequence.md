---
id: A-DIAG-SEQ
owner: 鲁班
---

# 时序图（核心流程）

每个时序图标注参与方、锁、幂等键与失败分支。锁序以对应契约为准：报价 [C-001](../contracts/C-001.md)、发货 [C-002](../contracts/C-002.md)、应收 [C-003](../contracts/C-003.md)。

状态码统一取 `packages/schema/src/common.ts` 的 `statusForFailureCode(code, reason)`：入参非法 `INVALID_INPUT` → 400、权限拒绝 → 403、资源不存在 → 404、冲突类 reason（`VERSION_CONFLICT` / `INVALID_STATE_TRANSITION` / `IDEMPOTENCY_KEY_CONFLICT` / 各类 `*_EXISTS` / `CONTACT_*` / `INTENT_*`）→ 409、其余 `KERNEL_REJECTED` 业务拒绝 → 422。除上述外其余按同一张表：`AMOUNT_NOT_AUTHORITATIVE` → 422、`UPSTREAM_UNAVAILABLE` → 502、`INTERNAL` → 500。HTTP 面与工具层共用这张表，图上不另立口径。

## SEQ-01 统一输入 → 理解卡 → 报价草稿 → 人确认

小织（智能体）只起稿，金额与最终确认由内核与人完成。

```mermaid
sequenceDiagram
  autonumber
  actor U as 用户（web/mobile）
  participant W as web/mobile 端
  participant API as apps/api
  participant INT as intents.service
  participant AG as agent/executor
  participant K as kernel（quotes/pricing）
  participant DB as PostgreSQL 租户库

  U->>W: 粘贴原话 + 拍照（≤20 附件）
  W->>API: POST /api/intents {text, attachmentIds, clientRequestId}
  API->>DB: 校验 clientRequestId 幂等（8-128）
  alt 同键已存在
    DB-->>API: 返回原意图
    API-->>W: 原意图 ID + 当前状态
  else 新键
    API->>DB: 落 QUEUED 意图 + 原件引用
    API-->>W: 立即返回意图 ID
  end
  W->>API: 轮询/SSE 意图状态
  AG->>INT: 领取 QUEUED → RUNNING
  AG->>AG: 按权限检索并调用工具组（找样/查历史/建议价/起稿）
  Note over AG,DB: ACTION/TERMINAL 工具不直接执行，生成确认卡，见 SEQ-06
  alt 缺客户/样品/数量（阻断项）
    INT->>DB: NEEDS_INPUT + pendingQuestions（≤20）
    API-->>W: 理解卡（槽位、待补问题、字段出处）
    W-->>U: 显示理解卡
  else 信息齐备
    AG->>K: 调用 quote.createDraft 生成草稿
    K->>DB: 计算行金额=单价×数量（整数分）、合计
    K-->>AG: 草稿 + 权威金额
    INT->>DB: SUCCEEDED + draft.quoteId
    API-->>W: 理解卡 + 草稿指针
  end
  U->>W: 确认/纠正理解卡
  W->>API: POST /api/inbound/:id/revise {slots, fields}
  API->>DB: 只更新理解卡与就绪度（saveUnderstanding，不执行）
  U->>W: 点「开始执行」
  W->>API: POST /api/inbound/:id/start {}
  API->>DB: 有值字段置 CONFIRMED、空值仍待补；意图恢复 RUNNING
  API-->>W: 202 + 意图详情（草稿由执行器异步产出）
  Note over AG,DB: 理解卡齐备时执行器首轮产出草稿；人改卡后由 start 恢复执行<br/>草稿不自动确认；见 SEQ-02 报价确认
```

失败分支：

- 执行器未接入：`executorState=NOT_CONNECTED`，界面显式提示"尚未接入"，不得返回空成功。
- 执行超 60 秒：意图置 `TIMEOUT`，可重试；终态前 10 分钟可撤销（`cancellableUntil`）。
- 在线提交失败不能静默入队（移动端规则）；离线入队带 `opId` 幂等。

## SEQ-02 报价确认（人拍板）

只接受 HUMAN 身份 + `quote.confirm`；客户端不能自报 HUMAN。

```mermaid
sequenceDiagram
  autonumber
  actor S as 销售（有 quote.write）
  actor M as 经理（有 quote.confirm）
  participant W as web 报价工作台
  participant API as quotes.service
  participant DB as PostgreSQL 租户库

  S->>W: 编辑草稿（携带读取时 baseVersion）
  W->>API: POST /api/quotes/revise {quoteId, baseVersion, source, instruction, reasonId?, lines?, addItems?, validityDays?, remarks?}
  alt 版本已被他人前进
    API-->>W: 409（VERSION_CONFLICT），保留草稿
  else 版本一致
    API->>DB: 行锁报价行 → version+1，写版本历史与逐行 diff
    API-->>W: data {draft, revision, diff, requirement, escalated}（HTTP 外层为 {ok, data}）
  end
  Note over W,DB: 事项内改价是另一入口：POST /api/quotes/:id/revise（{baseVersion, lines:[{lineIndex, unitPrice}]}），只改单价、不新增行
  M->>W: 点击"确认"（同一 idempotencyKey）
  W->>API: POST /api/quotes/:id/confirm {baseVersion, idempotencyKey}
  API->>DB: 行锁报价行
  API->>API: 校验：DRAFT + 未过期 + 版本一致 + 人 + quote.confirm（身份由登录态经 human.run 构造，客户端不自报）
  alt 已过期
    API-->>W: 422（KERNEL_REJECTED / QUOTE_EXPIRED），提示重新确认有效期
  else 无权限
    API-->>W: 403，不泄露成本与内部字段
  else 通过
    API->>DB: 状态=SENT，confirmedBy/At，version+1，同事务写 QUOTE_CONFIRMED 审计
    API->>DB: 写幂等回执（quoteId/确认人/版本/来源）
    API-->>W: 回执（被确认版本/提交后版本）
  end
  Note over W,DB: 同键重放：已 SENT 返回首次回执，不重复加版本<br/>同键不同报价/版本/动作：409
```

## SEQ-03 分享事实链与客户留言投递

分享独立于报价与订单；客户意向不改报价状态。已实现：`GENERATED`（与 `quote_shares` 同事务写入，`shares.service.ts:371-381`）、`VIEWED` / `PDF_DOWNLOADED` / `ACCEPTED` / `QUESTION_ASKED` / `REVOKED`、留言投递行 `quote_share_message_outbox` 与 `item_timeline_events` 投影（delivery worker 在 `share-delivery.service.ts`）。计划/未实现：`COPIED` / `SENT` 两个事件及 `POST /api/shares/:id/copy`、`/mark-sent` 两个接口。口径见 [C-001](../contracts/C-001.md)。

```mermaid
sequenceDiagram
  autonumber
  actor S as 业务员（web/mobile）
  actor C as 客户（浏览器）
  participant W as web / quote 端
  participant API as shares 服务（内核）
  participant DB as PostgreSQL 租户库
  participant OUT as quote_share_message_outbox
  participant J as delivery worker
  participant IT as item_timeline_events（事项时间线/收件箱读模型）

  Note over S,DB: 生成（已实现）→ 复制 → 标记已发送（后两步计划/未实现）
  S->>W: 生成分享链接
  W->>API: POST /api/quotes/:id/shares {expiresInDays? 1..90，默认 14（服务端忽略）, requirePhoneTail? 默认 false, allowPdf? 默认 true, contactId?}
  Note over W,DB: 请求体即 CreateQuoteShareInput（packages/schema/src/shares.ts:120-129，.strict()）；quoteId 取路径参数，服务层覆盖 body（shares.service.ts:290）<br/>requirePhoneTail 生效：接受时未带或后 4 位不符 → 400 PHONE_TAIL_REQUIRED / PHONE_TAIL_MISMATCH（shares.service.ts:646-660）；allowPdf 生效：关闭时下载 → 403 PDF_DISABLED（shares.service.ts:776-783）<br/>expiresInDays 为 schema 保留字段（1..90，默认 14；shares.ts:123）：服务端忽略该字段，链接有效期严格等于报价 expiresAt（shares.service.ts:311-313），移动端 mock 仍按该字段计算（server.ts:941），待裁决
  API->>DB: 校验 SENT + 未过期 + 开关开启；写 quote_shares + GENERATED（同事务）
  API-->>S: 明文 token（只返回一次）
  S->>W: 复制 / 标记已发送（前端入口未提供）
  W->>API: POST /api/shares/:id/copy 或 /api/shares/:id/mark-sent（计划/未实现，无路由）
  API->>DB: 写 COPIED（窗口去重） / SENT（每链接唯一，首次成功）（计划/未实现）
  Note over S,DB: 复制不等于送达；去重口径见 C-001<br/>现有分享写路由只有 POST /api/shares/:id/revoke（shares.controllers.ts:241）

  C->>W: 打开 https://.../s/{token}
  W->>API: GET /api/public/quotes/{token}
  API->>DB: 按 tokenHash 定位；校验开关/撤回/过期/尾号
  alt 链接生效
    API->>DB: 读最小投影；写 VIEWED（share+ipHash 10 分钟窗口；?track=0 不写）
    Note over API: 不下发成本、毛利、内部备注、其他客户
    API-->>C: 只读报价 + 有效期
  else 关开关 / token 不匹配 / 报价非 SENT
    API-->>C: 404 INVALID_LINK（不泄露分享是否存在）
  else 过期 / 撤回
    API-->>C: 410 EXPIRED / REVOKED
  end
  C->>W: 接受 / 按行留言（≤1000 字）/ 下载 PDF
  W->>API: POST /api/public/quotes/{token}/accept、/questions、/pdf
  alt 接受
    API->>DB: 查首次 ACCEPTED；无则写 ACCEPTED（重复返回首次时间）
  else 留言
    API->>DB: 同事务写 QUESTION_ASKED 事件 + OUT(PENDING, event_id 唯一)
    API-->>C: eventId + createdAt
    J->>OUT: 领取 PENDING（next_attempt_at 到期）
    J->>DB: 读 QUESTION_ASKED.meta + share 路由
    J->>IT: 追加投影行（event_id 唯一；item_id 为空则仅收件箱可见）
    alt 投影成功
      J->>OUT: status=DELIVERED, delivered_at
    else 投影失败
      J->>OUT: attempts+1, next_attempt_at 退避, last_error
      Note over J,OUT: 仍为 PENDING；attempts 耗尽转 DEAD 并告警<br/>事件与投递行都不删除
    end
  else 下载 PDF
    API->>DB: allowPdf 校验后写 PDF_DOWNLOADED
  end
  Note over C,DB: 意向不改报价账本、不自动建订单

  S->>W: 撤回链接
  W->>API: POST /api/shares/:id/revoke
  API->>DB: 写 revokedAt + REVOKED（每链接唯一）；此后公开读写全部 410
```

失败分支：

- 留言投递失败不影响客户回执：第一笔事务提交后客户即拿到 `eventId`，worker 失败只改投递行。
- 关开关 / token 不匹配 / 报价非 SENT → 404 `INVALID_LINK`（不泄露分享是否存在）；过期 / 撤回 → 410 `EXPIRED` / `REVOKED`。内部统计仍只读历史；撤回不回滚已入队留言。
- 尾号校验开启时 `PHONE_TAIL_REQUIRED` / `PHONE_TAIL_MISMATCH` → 400，不写任何客户事件。

## SEQ-04 发货全流程（拣货 → 建箱 → 复核 → 确认发货）

锁序：订单 → 发货单 → 箱/打印任务。并发 60+60 最多一笔占用成功。

```mermaid
sequenceDiagram
  autonumber
  actor Mer as 跟单员（MERCHANDISER）
  participant W as web/mobile 发货页
  participant API as order-shipments.service
  participant P as print-jobs.service
  participant PA as print-agent
  participant DB as PostgreSQL 租户库

  Mer->>W: 创建发货单（选订单行与数量）
  W->>API: POST /api/orders/:id/shipments {items[{orderItemId, quantity{value, unit}}], carrier?, trackingNumber?, address?}
  API->>DB: 锁订单 → 校验租户/订单/单位/可建量
  alt 超过订单可发数量
    API-->>W: 422（KERNEL_REJECTED / QUANTITY_EXCEEDED），消息带订购/已发/本次数量，UI 重读调整
  else 通过
    API->>DB: 写发货单（DRAFT）、行、审计；占用 +R
  end
  Note over W,API: 契约要求创建带请求键 + 指纹：同键同指纹回首次视图、不同指纹 409（C-002.md:31 写模型、C-002.md:42 规则 2）；确认结果未知时按原请求键查询、不新键重试（C-002.md:70 失败语义）<br/>代码当前：CreateShipmentInput 无 idempotencyKey 且 .strict()（packages/schema/src/entities.ts:109-126），ship 只接路径参数（print.controllers.ts:582）<br/>待产品裁决：补代码，或改 C-002
  Mer->>W: 拣货扫码（商品码）
  W->>API: POST /api/shipments/:id/pick-scan {code, qty}
  API->>DB: 锁发货单 → 累计拣货数量 → 写 PICK 事件
  Mer->>W: 建箱 + 装箱明细
  W->>API: POST /api/shipments/:id/boxes {boxNo, lines}
  API->>DB: 锁发货单 → 写箱（OPEN）与行 → 审计
  Mer->>W: 一键打印（拣货单+箱唛+发货单）
  W->>P: POST /api/print/jobs {kind, copies, idempotencyKey}
  P->>DB: 同父锁 → 按"单据+版本+份数"去重 → 写只读快照 → 入队 QUEUED
  PA->>P: 领取（仅 QUEUED 可领取）
  P->>DB: 状态 SENT
  PA->>PA: 驱动打印机出纸，回报 DONE/FAILED
  PA->>P: POST /api/print/agent/result {jobId, ...}（代理 token 鉴权，job id 在 body）
  P->>DB: PRINTING → DONE/FAILED；失败存 lastError（机器可读）
  Mer->>W: 扫码复核（先扫箱唛再扫商品码）
  W->>API: POST /api/shipments/:id/verify-scan {boxQr, code, qty}
  API->>DB: 锁发货单 → 累计复核数量 → 写 VERIFY 事件
  alt 复核数量 ≠ 箱内应有量
    API->>DB: 标记差异（MISMATCH）
    Note over API,DB: 差异未核对前禁止打印与发货
  end
  Mer->>W: 差异处理（填原因）→ 确认发货
  W->>API: POST /api/shipments/:id/ship（不读请求体；契约要求带请求键 + 指纹，见上方标注）
  API->>DB: 锁订单+发货单 → 重读箱/扫码/差异
  alt 无箱 / 数量不一致 / 差异未核对 / 缺收货地址且无联系电话（内核 markShipped 硬闸）
    API-->>W: 422（KERNEL_REJECTED）拒绝
  else 通过
    API->>DB: 占用 R 转实发 S，发货单=SHIPPED，订单=SHIPPED，progress=100，审计
  end
```

失败分支：

- 打印领取未结束：禁止取消与释放；已实发：拒绝编辑/取消，只允许补打。
- 未知创建/确认结果：按原请求键查询，不新键重试；重试打印生成新任务 ID（C-002 要求，代码当前无请求键，见下条）。
- **待裁决（契约 vs 代码）**：创建/确认的请求键 + 指纹在代码中不存在 —— `CreateShipmentInput`（`packages/schema/src/entities.ts:109-126`）无 `idempotencyKey` 且 `.strict()`，`ship`（`apps/api/src/http/print.controllers.ts:582`）只接路径参数、不读 body。C-002 写模型与规则 2 要求「同键同指纹回首次视图、不同指纹 409」，两条路需产品裁决：补代码（`idempotencyKey` + 指纹 + 唯一约束），或改 C-002 与上图删掉该要求。裁决前图内请求体按代码现状写，不按契约写。

## SEQ-05 登记回款（财务记账）

```mermaid
sequenceDiagram
  autonumber
  actor F as 财务（FINANCE）
  participant W as web 应收页
  participant API as receivables.service
  participant DB as PostgreSQL 租户库

  F->>W: 登记回款 {receivableId, amount, paidAt, note, 凭证图片}
  W->>API: POST /api/receivables/:id/payments {amount, paidAt, proofObjectKey, idempotencyKey}
  API->>DB: 锁应收（锁序：成员升序→客户→订单→应收）
  API->>API: PositiveMoney 校验 amount>0（0 额按入参非法拒绝）
  alt amount ≤ 0
    API-->>W: 400（INVALID_INPUT），连回款都进不来
  else 超过未收余额
    API-->>W: 422（KERNEL_REJECTED / PAYMENT_EXCEEDS_REMAINING）拒绝
  else 通过
    API->>DB: 写回款流水 → 重算 paidAmount/balance
    alt 0<paid<应收
      API->>DB: status=PARTIAL
    else paid=应收
      API->>DB: status=PAID，paidAt
    end
    API->>DB: 同事务写审计
    API-->>W: 更新后应收 + 状态
  end
  Note over W,DB: PENDING 是应收创建时的初始状态，recordPayment 只写 PAID/PARTIAL<br/>OVERDUE 由读模型按 status+dueDate 派生显示，不是落库状态<br/>回款不删除；记账错误由接口冲销（负数事件）；事件表与幂等回执为计划态（见 C-003）
```

## SEQ-06 小织会话：工具调用 → 确认卡 → 人批准 → 内核执行

会话内的执行类与终态动作不直接落库；先生成确认卡，由具备对应能力的人批准后调用原内核契约，幂等键与审计沿用原动作。契约见 [C-004](../contracts/C-004.md)。

```mermaid
sequenceDiagram
  autonumber
  actor S as 会话所有者
  actor A as 有能力的批准人
  participant W as 小织会话（web/mobile）
  participant API as apps/api/agent
  participant CF as confirmations.service
  participant K as 领域内核（如 quotes.service）
  participant DB as PostgreSQL 租户库

  S->>W: “把这张报价确认掉”
  W->>API: POST /agent/sessions/:id/messages {text, clientRequestId}
  API->>API: 解析意图 → 选择 quote.confirm 工具（TERMINAL）
  API->>CF: 创建确认卡（幂等：tool_call_id）
  CF->>DB: 落卡 PENDING + 审计
  API-->>W: 卡片（对象、金额、变更前后、所需能力、24h）
  alt 所有者具备 quote.confirm
    S->>W: 批准
    W->>CF: POST /confirmations/:id/approve {idempotencyKey}
  else 所有者无能力
    S->>W: 转交经理
    W->>CF: POST /confirmations/:id/transfer {assigneeId}
    CF->>DB: 更新待办人 + 审计
    A->>W: 在工作台或会话打开待办
    W->>CF: approve {idempotencyKey}
  end
  CF->>DB: 锁卡 → 校验 PENDING/未过期/能力/数据范围/版本
  alt 无权限 / 已过期 / 已转交
    CF-->>W: 403 / 422 CONFIRM_EXPIRED / 409
  else 通过
    CF->>K: 调用原内核（同一幂等键）
    K->>DB: 终态 + 版本 + 审计
    K-->>CF: 结果
    CF->>DB: 卡片 APPROVED + 结果
    CF-->>W: 结果
    W-->>S: 系统消息写回原会话
  end
  Note over CF,DB: 执行失败不回退卡片；重试用新请求键，业务幂等键不变
```

失败分支：

- 执行器未接入：`EXECUTOR_NOT_CONNECTED`，不落草稿、不出卡。
- 额度耗尽：`QUOTA_EXCEEDED`，不创建工具调用。
- 卡片 24 小时未处理：`EXPIRED`，重新发起生成新工具调用。
- 批准后内核失败：工具调用 `FAILED`，卡片保持 `APPROVED`；重试用新请求键，业务幂等键不变。
