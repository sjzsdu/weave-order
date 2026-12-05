---
id: A-SYSTEM
owner: 鲁班
---

# 系统总览

```mermaid
flowchart LR
  subgraph 执行面
    W[web]
    M[mobile]
    Q[quote]
    P[print-agent]
  end
  subgraph 共享
    UI[packages/ui]
    CORE[packages/core]
    S[packages/schema]
    DB[packages/db]
  end
  subgraph 服务端
    API[apps/api]
    DB2[(PostgreSQL 租户库)]
    R[(Redis)]
  end
  subgraph 控制面
    A[apps/admin]
    PA[platform-api]
    CDB[(PostgreSQL control schema)]
  end
  W --> UI
  W --> CORE
  W --> S
  M --> CORE
  M --> S
  Q --> S
  W --> API
  M --> API
  Q --> API
  P --> API
  API --> DB2
  API --> R
  API --> S
  A --> PA
  PA --> CDB
  PA -. Break-glass 只读 .-> API
  DB --> DB2
  CDB -. outbox .-> DB2
```

## 端与职责

| 端 / 包 | 职责 | 不负责 |
| --- | --- | --- |
| web | 租户桌面工作区、设置、打印中心 | 平台控制面、公开报价 |
| mobile | 现场待办、客户、报价、样品、相机 | 批量导入、成员权限、模板编辑 |
| admin | 平台租户、订阅、账单、用量、配置、审计 | 租户业务数据 |
| quote | 单条报价公开投影、公开样卡 | 成本、毛利、内部备注 |
| site | 官网、文档、登录入口 | 业务操作 |
| print-agent | 连接、设备、任务领取、预览、结果回报 | 订单确认、财务、模板编辑 |
| cli | 运维与脚本入口 | 业务操作 |
| `@weave-order/ui` | DOM 原语、token、共享样式 | 业务逻辑、core 依赖 |
| `@weave-order/core` | API 客户端、React Query、离线队列、意图槽位 | 服务端写、业务表 |
| `@weave-order/schema` | 契约、领域类型、能力枚举、工具入参 | 运行时副作用 |
| `@weave-order/db` | 租户业务库 schema、连接、迁移、租户会话 | 平台数据 |
| `@weave-order/control-db` | 平台控制库 `control` schema | 租户业务数据 |
| `@weave-order/notify` | 出站通知最小契约（webhook） | 邮件/SMS SDK |
| `@weave-order/shared` | 预留公共工具骨架 | 暂无生产逻辑 |
| apps/api | 租户业务 API、权限、内核、智能体会话与工具、打印队列 | 平台计费 |
| apps/platform-api | 平台控制面 API、RBAC、审计、Break-glass | 租户业务数据 |

## 依赖方向

`web/mobile/quote/admin -> schema`；`web -> core + ui`；`mobile -> core`；`api -> schema + db`；`platform-api -> control-db`。共享包不反向依赖应用；`ui` 不依赖业务包与 core。金额与数量计算在 `apps/api/src/kernel` 内，前端不累计权威值。

## 主流程

1. 输入经小织会话或统一输入进入 `apps/api`，归一、解析、匹配，形成可纠正字段、工具调用与事项。
2. 报价在 `apps/api/src/kernel/quotes.service.ts` + `quote-pricing.service.ts` 计算，`apps/api` 校验权限与版本后确认。
3. 确认生成公开分享事实，客户查看与意向不自动建订单。
4. 订单来自接口/自动化写入；发货按一致快照与锁推进占用/实发。
5. 应收由订单已确认事实生成；回款当前按 `receivables` + `receivable_payments` 累计入账，事件表与幂等回执为计划态。
6. 打印任务由 `apps/api` 排队，`print-agent` 领取并回报可信结果。

## 控制面

平台控制面只持租户账号、订阅、用量聚合、账单与平台配置（`control` schema）。Break-glass 只产生只读授权与审计，业务读取由租户侧执行。平台审计与租户审计分库分表。两库通过 `control_sync_outbox` 对齐租户开通。

## 一致性

| 主题 | 规则 |
| --- | --- |
| 金额 | 整数分 |
| 数量 | 千分之一单位整数 |
| 报价 | 版本化；确认后 `version+1` |
| 发货 | 按订单行与单位；占用与实发分开 |
| 应收 | 当前为累计投影；事件数组哈希幂等为计划态 |
| 审计 | 只追加，按月 RANGE 分区，触发器拒绝 UPDATE/DELETE/TRUNCATE |
| 智能体 | 工具 = 能力 ∩ 数据范围；执行/终态经确认卡，由内核落库 |
| 隔离 | 租户 ID 经 `app.tenant_id` 会话变量强制 RLS；平台不越界读业务数据 |
