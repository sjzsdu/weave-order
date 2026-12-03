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
    K[quote-kernel]
    S[packages/schema]
  end
  subgraph 服务端
    API[apps/api]
    AI[apps/ai]
    DB[(PostgreSQL)]
    R[(Redis)]
  end
  subgraph 控制面
    A[admin]
    PA[platform-api]
    B[(billing)]
  end
  W --> UI
  W --> K
  M --> S
  Q --> K
  W --> API
  M --> API
  Q --> API
  P --> API
  API --> DB
  API --> R
  API --> AI
  A --> PA
  PA --> B
  PA -. 只读授权 .-> API
  API --> S
  K --> S
```

## 端与职责

| 端 / 包 | 职责 | 不负责 |
| --- | --- | --- |
| web | 租户桌面工作区、设置、打印中心 | 平台控制面、公开报价 |
| mobile | 现场待办、客户、报价、样品、相机 | 批量导入、成员权限、模板编辑 |
| admin | 平台租户、订阅、账单、用量、配置、审计 | 租户业务数据 |
| quote | 单条报价公开投影 | 成本、毛利、内部备注 |
| site | 官网与登录/联系入口 | 业务操作 |
| print-agent | 连接、设备、任务、预览 | 订单确认、财务、模板编辑 |
| packages/ui | DOM 原语、token、共享样式 | 业务逻辑、core 依赖 |
| quote-kernel | 金额与报价确定性计算 | 权限、持久化、UI |
| packages/schema | 契约与领域类型 | 运行时副作用 |
| apps/api | 租户业务 API、权限、持久化、事件 | 平台计费 |
| apps/ai | 解析、建议价、智能体能力 | 业务定稿 |
| platform-api | 平台控制面 API、RBAC、审计 | 租户业务数据 |

## 依赖方向

`web/mobile/quote -> quote-kernel + schema`；`web -> ui`；`api/ai -> schema + kernel`；`admin -> platform-api`。共享包不反向依赖应用，`ui` 不依赖业务包。

## 主流程

1. 输入经 `apps/api` 归一、解析、匹配，形成可纠正字段与事项。
2. 报价在 `quote-kernel` 计算，`apps/api` 校验权限与版本后确认。
3. 确认生成公开分享事实，客户查看与意向不自动建订单。
4. 订单来自业务入口，发货按一致快照与锁推进占用/实发。
5. 应收由订单已确认事实生成，回款按事件幂等入账。
6. 打印任务由 `apps/api` 排队，`print-agent` 领取并回报可信结果。

## 控制面

平台控制面只持租户账号、订阅、用量聚合、账单与平台配置。Break-glass 只产生只读授权与审计，业务读取由租户侧执行。平台审计与租户审计分库分表。

## 一致性

| 主题 | 规则 |
| --- | --- |
| 金额 | 整数分 |
| 数量 | 千分之一单位整数 |
| 报价 | 版本化；确认后 `version+1` |
| 发货 | 按订单行与单位；占用与实发分开 |
| 应收 | 事件数组哈希幂等；余额只读投影 |
| 审计 | 只追加，快照裁剪敏感字段 |
| 隔离 | 租户 ID 强制过滤；平台不越界读业务数据 |
