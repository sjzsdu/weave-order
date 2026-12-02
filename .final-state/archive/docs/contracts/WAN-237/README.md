> **架构 superseded（仅技术范围）**：见[现行架构](../../../.final-state/architecture/contracts/C-002.md)与[收编范围及原字节](../../../.final-state/architecture/sources.md)。下文保留历史、锚点与明确限定的操作/验收参考，不覆盖现行架构。

# WAN-237 来源与 WAN-238 实现边界

这里保存已独立通过的**契约准备**原件；原件字节不变，所以其开头仍写“待独立复核”。后续 PASS 评论 `01a232bd-c80d-7767-9b69-d03e23a427b9` 仅验收契约准备，不代表本片生产模块、数据库并发或 S3 业务交付通过。WAN-238 实现须由织序安排包公对当前 head 独立复核。

固定源码基线：main `00ba18ef7367df2237192e7c2e68c4d78f2095cc`。来源：WAN-228 §9 S3 / §10 P-04，WAN-237 首轮修订评论 `01a232b9-4a88-7e85-8cfc-90d241b95402`。附件均经 Multica CLI 下载并校验 SHA256：

| 文件                         | 附件 ID                              | SHA256                                                           |
| ---------------------------- | ------------------------------------ | ---------------------------------------------------------------- |
| WAN-237-shipment-contract.md | 01a232b9-4903-7439-be8b-355ca220ffba | 46dab5e80361f1f3ffa683e299c4f577aa1e1353d839c2adba80e6d506853c92 |
| WAN-237-probe.test.mjs       | 01a232b9-49f0-7082-bb3f-97ede8e9706e | 20f75b5ec796cd783b8b4006eaf164c1130912f6e707b6f3d9111cfd5247893c |
| WAN-237-check-receipt.mjs    | 01a232b9-4a3b-7300-8546-2038a234b087 | 22f9731c19467737180f35526aed194cd65b0409d09062e5ab800ced01c192cb |

## 本片模块

`apps/api/src/kernel/fulfillment-quantities.ts` 只依赖 Zod、现有 schema、money/errors 纯函数。`aggregateFulfillmentQuantities` 接受订单行的 `id/quantity` 投影与发货单的 `id/status/items` 投影（也可传完整 schema 对象），调用方必须提供同一租户、同一订单、同一一致读取快照内的事实。模块不执行授权、事务或订单阶段转换。

每个输入先经现有 Quantity 校验，再用 quantityToMilli 舍入；单位不换算。所有累计、差值、比例乘法均用 bigint，返回值名以 Milli 结尾。调用方在接入严格 HTTP schema 时必须显式设计序列化/安全数值转换，不能直接 JSON.stringify 或无守卫 Number 转换。

同订单行的不同明细 ID 全部累计，`facts` 保留明细顺序、原数量与取消记录的独立副本；重复订单行 ID、发货单 ID 或发货明细 ID 明确拒绝，避免 join 重复被默默算账。缺行、单位错、非法状态/结构、数量非法或舍入归零均抛 KernelError，details.reason 可机器判断。输入完整对象的非投影字段不进入计算。

`lines` 与 `byUnit` 保留真实实发、占用、未发、可建量（包括负数）。历史超发返回 OVER_SHIPPED，仍有占用且可建量为负返回 OVER_RESERVED；不修复、截断或自动取消。`total` 仅同单位时有值，混合单位为 null。仅无异常且每行实发等于订购量时 fullyShipped 为 true；其余进度最高 99%，百分比不能代替异常标记。原订单的 CONFIRMED/IN_PRODUCTION/COMPLETED/CANCELLED 阶段由后续持锁层保留并裁决。

`validateShipmentQuantityRequest` 复用相同归集和逐输入校验，同行请求先以 bigint 累计；历史异常或超过可建量抛 QUANTITY_EXCEEDED。它只验证给定快照，不证明并发安全，也不应阻止取消未发单来释放历史超占用。

## 离线运行

仓库根执行，无新增环境变量，无需 Nest/PG/Redis。依赖按锁文件安装；包 build 均仅执行 TypeScript 编译，不运行迁移或连接数据库。

```sh
pnpm install --frozen-lockfile
pnpm --filter @weave-order/schema --filter @weave-order/db --filter @weave-order/control-db --filter @weave-order/notify build
pnpm --filter @weave-order/api exec vitest run test/fulfillment-quantities.test.ts --reporter=default --reporter=json --outputFile.json=test-results/wan-238.json
pnpm --filter @weave-order/api typecheck
pnpm exec eslint apps/api/src/kernel/fulfillment-quantities.ts apps/api/test/fulfillment-quantities.test.ts
git diff --check
```

生产模块直接测试：31 执行 / 31 通过 / 0 失败 / 0 跳过。初次运行因依赖未编译收集失败；随后 29 通过 / 2 失败暴露完整对象投影兼容及测试请求携带明细 ID 的问题，均修正并重跑。最终命令与 head SHA 以 WAN-238 交付收据为准。

原模型另行运行：`node --test --test-reporter=tap docs/contracts/WAN-237/WAN-237-probe.test.mjs`，18 执行 / 18 通过 / 0 失败 / 0 跳过（15 条内存模型、3 条合成收据）。它不导入生产模块，不能计入上述 31 条生产单元，也不能冒称真实集成。

## 下一片精确接线

| 文件                                            | 接入点与条件                                                                                                                                                           |
| ----------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| apps/api/src/kernel/order-shipments.service.ts  | create / markShipped / 后续取消入口：订单锁→发货锁，READ COMMITTED 锁后后续语句复读，创建/确认用同一归集检查，阶段投影与一次审计同事务；取消释放沿用完整设备任务门禁。 |
| apps/api/src/kernel/orders.service.ts           | getById / list / confirm：读一致快照的逐行数量；订单确认不能覆盖已发阶段。                                                                                             |
| apps/api/src/kernel/workbench.service.ts        | listOrders / getOrderFunnel / getOrderDetail：实发完成行、进度和阶段与同一快照一致。                                                                                   |
| apps/api/src/kernel/print/print-view.service.ts | getShipmentView / listPendingShipping / buildDocumentView：累计仅实发、逐单位展示，本批打印仍用本批事实。                                                              |

后续还必须完整落实原契约列出的 print-jobs 六入口冻结与快照、HTTP、严格 schema/core/web 消费端、创建键及追加迁移；不能只替换上述四处算式后声称 S3 完成。

本片未接线，运行行为不变；无 UI、环境变量、部署配置或历史迁移变化。S0/WAN-230 继续阻塞事务接线、真实数据库验收和最终交付。未运行数据库、SQL、HTTP/设备或集成测试，跳过集成不计通过。S0 后须在已核对的一次性栈落实原契约四文件 12 矩阵并用原收据校验器验收，纯单元与模型结果均不能替代。当前无需部署；回退本片可 revert 实现提交，不涉及数据回滚。
