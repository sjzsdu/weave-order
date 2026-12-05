---
id: A-DIAG-SWIM
owner: 鲁班
---

# 泳道图（人 / 智能体 / 系统内核 / 代理 / 平台）

泳道按"谁有权拍板"分：人（HUMAN）、小织（智能体，查询/起稿；执行与终态需人确认）、系统内核（确定性计算，不可绕开）、设备代理（print-agent）、平台控制面。确认边界是本产品的核心不变量：智能体与前端都不能写权威金额或终态。

## SW-01 报价工作流（人确认 vs 智能体起稿）

```mermaid
flowchart LR
  subgraph HUMAN[人 · 销售/经理]
    A1[粘贴客户原话/拍照] --> A2[在工作台看理解卡]
    A2 --> A3{信息够吗}
    A3 -- 缺项 --> A4[补客户/样品/数量]
    A4 --> A2
    A3 -- 够 --> A5[确认理解卡]
    A8[经理: 点击确认] --> A9[幂等键提交]
    A7[在会话确认卡批准] --> A9
  end
  subgraph AGENT[小织 · 智能体]
    B1[意图入队 QUEUED] --> B2[按权限检索并调用工具组]
    B2 --> B3[产出槽位/建议价/草稿]
    B3 --> B4[草稿落库 DRAFT]
    B2 --> B5[执行/终态工具生成确认卡]
    B5 --> A7
  end
  subgraph KERNEL[系统内核 · 确定性]
    C1[行金额=单价×数量] --> C2[合计=行求和]
    C3[校验 权限+版本+有效期+DRAFT] --> C4[状态=SENT + version+1 + 审计]
    C5[低于成本底线?]
  end
  subgraph DB[租户库]
    D1[(报价/版本/审计)]
  end

  A1 --> B1
  B4 --> A2
  A5 --> B4
  B3 --> C1
  C5 -- 是且无 override --> E1[422 拒绝并提示差额]
  C5 -- 否 --> C2
  A9 --> C3
  C3 -- 通过 --> C4
  C4 --> D1
  C3 -- 403/409/422 --> E2[返回明确错误码]
```

泳道边界：

- 智能体（AGENT）：可查询、产出槽位/建议价/`DRAFT` 草稿；`ACTION`/`TERMINAL` 只生成确认卡，不写 `SENT`、不写总额、不越发起人数据范围。
- 内核（KERNEL）：所有金额计算与状态推进只在此发生；前端与智能体不得累计权威值。
- 人（HUMAN）：`quote.confirm` 只能由具备该能力的人执行，客户端不能自报 HUMAN；执行类与终态动作可在会话确认卡批准，也可在工作台确认，两者共用同一幂等键。

## SW-02 发货执行泳道（现场跟单 vs 打印代理）

```mermaid
flowchart TB
  subgraph MER[跟单员 · 现场]
    M1[创建发货单] --> M2[拣货扫码 PICK]
    M2 --> M3[建箱装箱]
    M3 --> M4[一键打印]
    M4 --> M5[扫码复核 VERIFY]
    M5 --> M6{数量一致?}
    M6 -- 差异 --> M7[人工核对并填原因]
    M7 --> M5
    M6 -- 一致 --> M8[确认发货]
  end
  subgraph API[apps/api · 内核+锁]
    P1[锁订单 校验可建量] --> P2[写发货单/箱/事件]
    P3[打印队列 去重+快照]
    P4[锁订单+发货单 占用转实发]
  end
  subgraph PA[print-agent · 设备代理]
    Q1[领取 QUEUED 任务] --> Q2[驱动打印机出纸]
    Q2 --> Q3[回报 DONE/FAILED]
  end
  subgraph DB[租户库]
    R1[(发货单/箱/扫码事件/打印任务)]
  end

  M1 --> P1
  P1 -- 422 超出可发量 --> M9[消息带订购/已发/本次量 重读调整]
  P1 --> P2
  M3 --> P2
  M4 --> P3
  P3 --> Q1
  Q3 --> P3
  M8 --> P4
  P2 --> R1
  P4 --> R1
```

泳道边界：

- 跟单员（MER）：所有现场动作的发起者；差异未核对前不能打印与发货。
- API 内核：按锁序（订单 → 发货单 → 箱/打印任务）串行化；`DONE/FAILED` 只是任务结束，不等于出纸，只信代理可信回执。
- print-agent：只在客户局域网驱动打印机，不做订单确认与财务。

## SW-03 平台控制面泳道（开通 → 出账 → Break-glass）

```mermaid
flowchart LR
  subgraph OPS[平台运维/客服]
    O1[开通公司: 建租户+试用订阅] --> O2[生成一次性开通链接]
    O5[收到支持工单] --> O6{需要业务数据?}
  end
  subgraph PLATFORM[platform-api · control schema]
    T1[写租户/订阅/用量日聚合]
    T2[账单自动生成 席位费+超额]
    T3[双人复核队列]
  end
  subgraph OUTBOX[control_sync_outbox]
    S1[worker 投递开通事件]
  end
  subgraph TENANTDB[租户业务库]
    U1[(按租户 RLS 隔离)]
  end
  subgraph GLASS[Break-glass 流程]
    G1[租户同意] --> G2[平台 Owner 复核] --> G3[签发 ≤60 分钟只读凭证]
    G3 --> G4[业务读取由租户侧执行 并记租户审计]
  end

  O1 --> T1
  T1 --> S1 --> U1
  T2 -- 红冲/改价/注销 --> T3
  O6 -- 是 --> G1
```

泳道边界：

- 平台（PLATFORM）只持账号、订阅、用量聚合与账单，不存租户业务明细。
- Break-glass 不直接读业务库，而是签发限时只读凭证，读取在租户侧发生并记租户审计。
- 危险操作（注销租户、强制改套餐、价格生效、红冲）走双人复核，发起人不能自批。

## SW-04 移动端离线同步泳道

```mermaid
flowchart LR
  subgraph DEV[手机端 · 离线队列]
    D1[在线操作] --> D2{在线?}
    D2 -- 是 --> D3[直接提交]
    D2 -- 否 --> D4[本地入队 opId 幂等]
    D4 --> D5[照片存持久存储 不 base64]
  end
  subgraph API[apps/api]
    E1[按 opId 幂等处理]
    E2{版本冲突?}
  end
  subgraph HUMAN[用户]
    F1[冲突确认: 用服务端版本/重新排队/丢弃]
  end

  D3 --> E1
  D4 --> E3[恢复后按入队时间序补传]
  E3 --> E1
  E1 -- 409 --> E2
  E2 -- 冲突 --> F1
  F1 --> E3
```

泳道边界：

- 分享链接不排队，必须联网由服务端签发，token 不落本地。
- 离线队列按租户隔离，切换公司不会串投。
- 在线提交失败不能静默入队。
