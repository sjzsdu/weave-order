---
id: A-SYS-001
status: review-ready
owner: 鲁班
baseline: 6c788fcc8573fc68d25c0b188f08833d88a36c34
---

# 织序系统架构

本层以集成基线的 [产品](../product/INDEX.md)、[UI](../ui/INDEX.md) 和仓库为依据。`review-ready` 是可审查，不是实现、独立验收或冻结；`freeze.yaml` 保持空。优先复用现有进程、包和事务，不因收编拆服务、引入新编排器或另立账本。

```mermaid
flowchart LR
    UI[租户 Web / Taro / CLI] --> API[NestJS 租户 API]
    Q[公开报价页] --> API
    DEV[打印代理 HTTP / WSS] --> API
    API --> AUTH[Casdoor / 凭据来源 / 成员和数据范围]
    AUTH --> K[确定性业务内核]
    AUTH --> A[Agent 编排]
    A --> T[Zod 工具与运行上下文]
    T --> K
    K --> DB[(PostgreSQL / RLS / 账本 / 审计)]
    K --> M[对象存储 / 任务与打印队列]
    ADM[Admin] --> CP[独立平台 API / 控制面存储]
    SITE[Astro 官网]
```

- **统一权威**：HTTP、CLI、设备入口与工具先建立服务端上下文，业务状态只能经内核；`@weave-order/schema` 是共享 Zod 契约，`packages/db` 持久化及迁移。依赖保持 `apps → packages` 单向，不允许端侧或 Agent 绕过内核，模型经服务端 provider 适配。对象存储、OCR 源、缓存、搜索索引、任务与聚合视图均不是单据真相。
- **主线**：原件 → 可校正资源或事项 → 报价草稿 → 可信人工确认 → 人工分享；订单与订单发货按单据事实归集，设备结果与实发分离。应收和回款是独立流水，不由客户意向、打印、实发或签收自动推导。
- **控制面**：`apps/platform-api`、`packages/control-db` 管配置、租户、计量和运营；与租户单据的数据库及权限分离。break-glass 簿记不是租户业务读取；不新增支持直读或绕过双人复核。官网仅内容；外部报价仅最小投影。
- **一致性**：先认证并检查范围，再在同一事务对相关事实加锁重验证；业务、投影、成功审计及幂等回执一起提交。异步步骤在提交后消费持久事实；失败保留来源、对象和步骤，允许人工接管，不能把任务成功当业务完成。

模块和运维边界见 [A-MOD-001](modules/domain.md)，安全和运行时不变量见 [A-INV-001](invariants/ledger.md)、[A-INV-002](invariants/ui-runtime.md)，阶段门禁及灰度回退见 [A-ADR-001](decisions/ADR-001.md)。
