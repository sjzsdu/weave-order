---
id: A-DIAG-SEQ
owner: 鲁班
---

# 时序图（核心流程）

每个时序图标注参与方、锁、幂等键与失败分支。锁序、错误码与回滚以对应契约为准：报价 [C-001](../contracts/C-001.md)、发货 [C-002](../contracts/C-002.md)、应收 [C-003](../contracts/C-003.md)。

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
  W->>API: POST /intents {text, attachmentIds, clientRequestId}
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
  AG->>AG: 调 T-001~T-007 工具（找样/查历史/建议价）
  alt 缺客户/样品/数量（阻断项）
    INT->>DB: NEEDS_INPUT + pendingQuestions（≤20）
    API-->>W: 理解卡（槽位、待补问题、字段出处）
    W-->>U: 显示理解卡
  else 信息齐备
    AG->>K: 生成报价草稿（T-004）
    K->>DB: 计算行金额=单价×数量（整数分）、合计
    K-->>AG: 草稿 + 权威金额
    INT->>DB: SUCCEEDED + draft.quoteId
    API-->>W: 理解卡 + 草稿指针
  end
  U->>W: 确认/纠正理解卡
  W->>API: POST /intents/:id/confirm
  API->>DB: 产出业务草稿（仍为 DRAFT 报价）
  Note over U,DB: 草稿不自动确认；见 SEQ-02 报价确认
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
  participant API as quotes.service#confirmDraft
  participant DB as PostgreSQL 租户库

  S->>W: 编辑草稿（携带读取时 version）
  W->>API: PATCH /quotes/:id {version, lines, remarks}
  alt 版本已被他人前进
    API-->>W: 409 版本冲突，保留草稿
  else 版本一致
    API->>DB: version+1，写版本历史与逐行差异
    API-->>W: 新 version + baselineSnapshot
  end
  M->>W: 点击"确认"（同一 idempotencyKey）
  W->>API: POST /quotes/:id/confirm {expectedVersion, idempotencyKey, actor=HUMAN}
  API->>DB: 行锁报价行
  API->>API: 校验：DRAFT + 未过期 + 版本一致 + 人 + quote.confirm
  alt 已过期
    API-->>W: 422，提示重新确认有效期
  else 无权限
    API-->>W: 403，不泄露成本与内部字段
  else 通过
    API->>DB: 状态=SENT，confirmedBy/At，version+1，同事务写 QUOTE_CONFIRMED 审计
    API->>DB: 写幂等回执（quoteId/确认人/版本/来源）
    API-->>W: 回执（被确认版本/提交后版本）
  end
  Note over W,DB: 同键重放：已 SENT 返回首次回执，不重复加版本<br/>同键不同报价/版本/动作：409
```

## SEQ-03 客户打开分享链接（只读投影）

分享独立于报价与订单；客户意向不改报价状态。

```mermaid
sequenceDiagram
  autonumber
  participant C as 客户（浏览器）
  participant Q as quote 端（Next SSR）
  participant API as shares 服务
  participant DB as PostgreSQL 租户库

  C->>Q: 打开 https://.../q/{token}
  Q->>API: GET /public/shares/{token}
  API->>DB: 查分享（token 只存哈希，按哈希定位）
  alt 已撤销 / 租户关分享 / 已过期
    API-->>Q: 410 失效
    Q-->>C: 提示链接失效/过期
  else requirePhoneTail=true
    API-->>Q: 需手机后四位
    C->>Q: 输入后四位
    Q->>API: 校验（与联系人手机快照匹配）
    alt 不匹配
      API-->>Q: 403
    end
  end
  API->>DB: 读报价只读最小投影（编号/行/数量/单价/合计/业务员名片）
  Note over API: 不下发成本、毛利、内部备注、其他客户
  API-->>Q: 投影 + 有效期
  Q-->>C: 渲染报价（只读）
  C->>Q: 接受 / 按行留言（≤1000 字）
  Q->>API: POST /public/shares/{token}/intent {action, message}
  API->>DB: 写分享事件（访问/接受/留言/PDF 下载）
  Note over API,DB: 意向不改报价状态、不自动建订单<br/>重复接受返回首次接受时间
```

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

  Mer->>W: 创建发货单（携带订单可建量快照）
  W->>API: POST /orders/:id/shipments {idempotencyKey, lines}
  API->>DB: 锁订单 → 校验租户/订单/请求键
  alt 快照过时（可建量已变）
    API-->>W: 409 + 最新可建量，UI 重读调整
  else 通过
    API->>DB: 写发货单（DRAFT）、指纹、行、审计；占用 +R
  end
  Mer->>W: 拣货扫码（商品码）
  W->>API: POST /shipments/:id/pick-scan {code, qty}
  API->>DB: 锁发货单 → 累计拣货数量 → 写 PICK 事件
  Mer->>W: 建箱 + 装箱明细
  W->>API: POST /shipments/:id/boxes {boxNo, lines}
  API->>DB: 锁发货单 → 写箱（OPEN）与行 → 审计
  Mer->>W: 一键打印（拣货单+箱唛+发货单）
  W->>P: POST /print/jobs {kind, copies, idempotencyKey}
  P->>DB: 同父锁 → 按"单据+版本+份数"去重 → 写只读快照 → 入队 QUEUED
  PA->>P: 领取（仅 QUEUED 可领取）
  P->>DB: 状态 SENT
  PA->>PA: 驱动打印机出纸，回报 DONE/FAILED
  PA->>P: POST /print/jobs/:id/result
  P->>DB: PRINTING → DONE/FAILED；失败存 lastError（机器可读）
  Mer->>W: 扫码复核（先扫箱唛再扫商品码）
  W->>API: POST /shipments/:id/verify-scan {boxQr, code, qty}
  API->>DB: 锁发货单 → 累计复核数量 → 写 VERIFY 事件
  alt 复核数量 ≠ 箱内应有量
    API->>DB: 标记差异（MISMATCH）
    Note over API,DB: 差异未核对前禁止打印与发货
  end
  Mer->>W: 差异处理（填原因）→ 确认发货
  W->>API: POST /shipments/:id/ship {idempotencyKey}
  API->>DB: 锁订单+发货单 → 重读箱/扫码/差异
  alt 地址为空 / 有未处理差异 / 数量不一致
    API-->>W: 422 拒绝
  else 通过
    API->>DB: 占用 R 转实发 S，发货单=SHIPPED，订单=SHIPPED，progress=100，审计
  end
```

失败分支：

- 打印领取未结束：禁止取消与释放；已实发：拒绝编辑/取消，只允许补打。
- 未知创建/确认结果：按原请求键查询，不新键重试；重试打印生成新任务 ID。

## SEQ-05 登记回款（财务记账）

```mermaid
sequenceDiagram
  autonumber
  actor F as 财务（FINANCE）
  participant W as web 应收页
  participant API as receivables.service
  participant DB as PostgreSQL 租户库

  F->>W: 登记回款 {receivableId, amount, paidAt, note, 凭证图片}
  W->>API: POST /receivables/:id/payments {amount, paidAt, proofObjectKey, idempotencyKey}
  API->>DB: 锁应收（锁序：成员升序→客户→订单→应收）
  API->>API: 校验 amount>0 且 ≤ 未收余额
  alt 超过未收余额
    API-->>W: 422 拒绝
  else 通过
    API->>DB: 写回款流水 → 重算 paidAmount/balance
    alt paidAmount=0
      API->>DB: status=PENDING（或 OVERDUE）
    else 0<paid<应收
      API->>DB: status=PARTIAL
    else paid=应收
      API->>DB: status=PAID，paidAt
    end
    API->>DB: 同事务写审计
    API-->>W: 更新后应收 + 状态
  end
  Note over W,DB: 回款不删除；记账错误由接口冲销（负数事件）<br/>事件表与幂等回执为计划态（见 C-003）
```
