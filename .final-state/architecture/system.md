---
id: A-SYS-001
owner: 鲁班
---

# 织序系统架构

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

- **统一权威**：HTTP、CLI、设备入口与工具先建立服务端上下文，业务状态只能经内核；`@weave-order/schema` 是共享 Zod 契约，`packages/db` 持久化及迁移。依赖保持 `apps → packages` 单向，不允许端侧或 Agent 绕过内核，模型经服务端 provider 适配。
- **主线**：原件 → 可校正资源或事项 → 报价草稿 → 可信人工确认 → 人工分享；订单与订单发货按单据事实归集；应收和回款是独立流水，不自动推导。
- **控制面**：`apps/platform-api`、`packages/control-db` 管配置、租户、计量和运营；与租户单据的数据库及权限分离。官网仅内容；外部报价仅最小投影。
- **一致性**：先认证并检查范围，再在同一事务对相关事实加锁重验证；失败保留来源，允许人工接管，不能把任务成功当业务完成。

模块和运维边界见 [A-MOD-001](modules/domain.md)，不变量见 [invariants/](invariants/)，决策见 [decisions/ADR-001.md](decisions/ADR-001.md)。
