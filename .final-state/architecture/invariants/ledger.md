---
id: A-INV-001
owner: 鲁班
---

# 内核写入、授权与恢复不变量

1. **判定是交集**：可信凭据种类和 scope × ACTIVE 成员与角色能力 × 服务器选定租户 × 目标归属。Casdoor/OIDC 认证与本地授权分开；租户会话和 RLS 是一道边界，OWN/TEAM/ALL 是另一道。客户 owner 是 membership ID；TEAM 无组退本人，NULL 仅 ALL 可见。锁内重新核对授权事实，关联变化即放弃该事务。拒绝或重放不产出新成功审计。

2. **敏感动作白名单**：确认报价、确认订单、建/确认订单发货、建应收均 OWNER/MANAGER；回款另容 FINANCE。普通 PAT、AGENT、SYSTEM 不得走这些人工路径。既有 `/api/approvals/decide` 的 `quote + APPROVE` 是唯一显式兼容例外：服务端验证 approve PAT、当前 OWNER/MANAGER、租户、成员、动作、单据及范围，审计记机器来源与委托责任，不标交互人工。

3. **事实与来源**：服务端计算价格、版本、金额、数量；审计只追加，区分凭据来源、主体、成员、目标/租户、动作、必要前后事实及关联请求；历史无来源就显示未知。不记录秘密、令牌和签链。成本、毛利、合同价、客户名单不出公开页或直接送外部模型。输出/存储的 Zod 检查不能取代授权。

4. **原子与重放**：业务行、投影、成功审计、持久化回执同事务；回执构造、审计或约束异常回滚，不消费键。稳定键绑定不可变业务输入，不能拿载荷哈希充当键。已知校验错误修数据后作为新意图；未知提交先查，有键用原键，无键人工核对。

5. **失败与接管**：保留草稿、原件和有权对象引用；显示阶段和可行动原因，不把无权伪装成空、未知伪装失败或成功。来源不明、账本异常、设备报告缺证、历史归属不清转人工；禁客户端补造数量、身份、关联或成功回执。

基线 [`HumanActorService`](../../../apps/api/src/http/human-actor.service.ts) 对满足 scope 的凭据建立 HUMAN 上下文；标签本身不能证明凭据来源。[`capabilities`](../../../packages/schema/src/capabilities.ts)、[data scope](../../../apps/api/src/kernel/data-scope.ts) 与 [RLS](../../../packages/db/sql/rls.sql) 均需独立核对。
