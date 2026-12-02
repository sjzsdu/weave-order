> **架构 superseded（仅技术范围）**：见[现行架构](../.final-state/architecture/contracts/C-003.md)与[收编范围及原字节](../.final-state/architecture/sources.md)。下文保留历史、锚点与明确限定的操作/验收参考，不覆盖现行架构。

# 应收与回款事件 v1（WAN-240）

本切片实现 WAN-234 ADR 的纯值契约和指纹。没有生产调用方，也没有实现账本防重。
契约来源：WAN-234 附件 `01a23254-a6c1-7d65-a33b-789a1080c571`，
及其独立契约 PASS；本切片依据 WAN-240 明确允许先行，不解除 S0 门禁。

## 使用入口

- `@weave-order/schema` 导出 `CreateReceivableEventV1`、`RecordPaymentEventV1`、
  `ReceivableEventNamespaceV1`（严格 Zod schema 及规范化后的同名类型）。
- `apps/api/src/kernel/receivable-event-fingerprint.ts` 导出
  `fingerprintCreateReceivableV1(unknown)`、`fingerprintRecordPaymentV1(unknown)`，
  返回 `{ payload, version: 1, canonical, hash }`；非法输入抛 Zod 校验错误。
- `receivableEventNamespaceV1(unknown)` 返回四元组的 JSON 字符串：
  `[tenantId, action, targetId, eventKey]`。这只是编码，不证明授权或数据库唯一性。
  建应收 target 是订单，回款 target 是应收。未来调用方必须从可信服务端上下文
  决定 tenant/action，核对 target 与载荷目标一致；不要接受客户端自报授权。

## 固定字节协议

无额外空白的 `JSON.stringify`，按以下顺序组成数组，对 UTF-8 字节求 SHA-256，
返回小写十六进制。event key、tenant 不进入载荷哈希，不能用载荷哈希代填事件键。

```text
[1,"create",orderId,amountMinor,currency,dueDateUtc]
[1,"record_payment",receivableId,amountMinor,currency,paidAtUtcOrNull,noteOrNull,proofKeyOrNull]
```

输入仍使用现有字段形状 `amount: { amount, currency }` 和 `proofObjectKey`。
本契约独立于现行 `CreateReceivableInput` / `RecordPaymentInput`，
不向旧接口添加 idempotencyKey，不修改 DTO、路由或全仓基础时间 schema。

- UUID 复用 EntityId 校验并转小写。
- 时间复用 Timestamp 的 UTC 限制，并检查实际日历有效性，输出 JS ISO 毫秒形式。
  亚毫秒精度按 JS Date 截至毫秒；非法日期不滚动到下月，时区偏移不接受。
- Money 复用非负安全整数与 CNY/USD/EUR/HKD；回款额必须大于零。
  建应收允许零，沿用现行范围，不裁决累计额度、取消释放或冲销规则。
- paidAt 缺省或 null 为 null，模块不读取当前时间。
- note 缺省/null 为 null；空串、空白、Unicode 原样保留，不 trim 或做 Unicode 归一化。
- proofObjectKey 缺省/null/空串为 null；其余原样保留。
  note/proof 沿用 255/512 长度上限；顶层及 Money 未知字段拒绝。
- 凭证前缀和目标授权尚未执行，本模块接受的 key 不意味着已获准使用。

## 离线复现

```sh
pnpm install --frozen-lockfile --offline
pnpm exec turbo run build --filter=@weave-order/api^...
pnpm --filter @weave-order/api exec vitest run test/receivable-event-fingerprint.test.ts
pnpm --filter @weave-order/schema test
pnpm --filter @weave-order/schema --filter @weave-order/api typecheck
pnpm exec eslint packages/schema/src/receivable-events.ts packages/schema/src/index.ts apps/api/src/kernel/receivable-event-fingerprint.ts apps/api/test/receivable-event-fingerprint.test.ts
```

API 测试位于既有 `test/*.test.ts` 默认发现路径；根 `pnpm test` 的 Turbo API test
会发现它，无需增加单独测试入口。本轮只运行上面的离线检查，不运行根全套，
以免既有集成测试自动探测数据库。硬编码 canonical/hash 向量独立用 Python
标准库 JSON/UTF-8/hashlib 计算后固化，覆盖 Unicode 和 JSON 转义。

## 后续接线门禁

S0 授权独立通过且织序明确派工后，才能接入事务、HTTP 和客户端。
届时每次重放先验证当前人类凭据、ACTIVE 成员及 OWN/TEAM/ALL 目标范围，
再查询完整四元命名空间；凭证须验证租户/应收前缀。
事件主键唯一性、锁序、业务/审计/回执同事务、冲突映射和失败重试，
均须新增实库与 HTTP 独立验收。还需裁决累计额度、更正与冲销边界。
本轮未运行实库、故障注入、授权竞争、迁移、客户端、端到端或性能验证，
纯单元 PASS 不代表 S2 完成。
