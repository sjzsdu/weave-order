---
status: review-ready
owner: 巧匠
baseline: 861f5ffdcf7b0d76e696c8846a640839ca468842
---

# 证据与适用边界

## 固定仓库与平台快照

本轮源码基线 `861f5ffdcf7b0d76e696c8846a640839ca468842`，骨架来源分支 `agent/agent/4ef24c041224`。源码只读；本轮不运行数据库或业务请求。架构 `contracts/` 与 `invariants/` 此时不存在；没有可声称已消费的架构最终态。产品侧提案在 [C-006](contracts/C-006.md)，后续所有者鲁班、裁决织序。

| 证据 | 已读取对象 | 能证明什么 / 不能证明什么 |
| --- | --- | --- |
| 人类决策 | WAN-189 线程 `01a1f868-d175-7032-9d0c-6f72d693f00b`；人类评论 `01a1f877-5c37-77b1-b6b7-ff1b9952efb7`，2026-11-20T10:18:54Z；产品解释 `01a1f879-c034-717f-8482-93f0b3c14942` | D1/D3/D7 为人类选择；D4 为人类授权产品决定后产品选三块。不是仅因文档日期新 |
| 审计 | WAN-228 附件 `01a231ef-38be-7339-84b5-863d4b49bb37`（38,482字节），经CLI下载阅读全文；验收 `01a2345e-6f2a-7210-a575-042671489699` | 原审计四端类型、13纯测试为历史收据；R1/R3/R4为路径推演，不是生产事故 |
| 顺序 | WAN-229 `01a23200-3695-7b7f-8b58-89ba651a8d0b` | S0优先，再S1/S2/S3；非生产发布许可 |
| 财务契约 | WAN-234 ADR附件 `01a23254-a6c1-7d65-a33b-789a1080c571`；验收 `01a23261-799c-75e6-8959-06c8ba041220` | 历史独立一次性库复现重复建账/收款，串行2及并发10；24基线测试。拟议事件事务未实现 |
| 发货契约 | `docs/contracts/WAN-237/WAN-237-shipment-contract.md`；验收 `01a232c6-0b5b-722f-9a36-7f356ecab262` | 草稿占用、确认实发、取消释放、箱及打印冻结；18纯模型通过，不是数据库并发 |
| S3-A | WAN-238验收 `01a232eb-9ced-7998-ad99-423b779b1d9f` | PR177 merge `8abccbcd9b7c41ddd3437465e2aa6d5643f9bdac`；head `9dbec357f22fa7107688bf82c217e046ed2effbc` 独立PASS；31生产纯单元+18模型分别计数。尚未接线 |
| S2-A | WAN-240验收 `01a23347-c15f-7b82-897c-5071992e71fa` | PR179 merge `bce42f576aaf53a5360a9556bb8b6a406710c398`；head `34f4d483afe419dc30091eb1182ff35ed4a88bc3` 独立PASS；历史独立514通过、3Python向量、240日历场景。尚未账本防重 |
| 安全契约 | WAN-231 `01a23203-cc35-7a7e-96fb-998323ddc2cd`；验收 `01a23332-e924-7503-b568-c0b69667db5c` | 六个动作保守白名单及旧报价显式委托例外已验收；不代表实现通过 |
| S0 | WAN-230 `01a2349b-56fa-735a-9eae-9dfe29e3b9f0`，引用独立判定 `01a2349a-2c7a-7922-a589-c42db5ab38eb` | head `f98d551e4302801fdcfe15af02c91b97e2d123f6` FAIL；CI绿不抵消首次根失败和取消自动回收缺口。本轮不动PR175 |
| 平台边界 | WAN-235 拦截 `01a23266-0cc6-78d7-951c-77b36494d975`；恢复线程 `01a23414-3d05-709b-be97-d038043f809c` | 被拦实验仍需平台所述Daybreak access；普通隔离修复与它分开。不重派/改写绕过 |

WAN-230、235 在本轮CLI读取中实际状态均为 `cancelled`（updated 2026-12-02T03:15:26Z），但历史末条评论分别写 in_review / blocked。此处保留差异，不自动恢复；门禁仍未通过。done 的 WAN-232 只表示复核结束，不是S0 PASS。

## 可定位的源码与测试

| 业务 | 源码与测试位置（均相对仓库根） | 本轮判断 |
| --- | --- | --- |
| 确认 | `apps/api/src/kernel/quotes.service.ts:1571`；`packages/schema/src/capabilities.ts`；`apps/api/test/item-quotes.integration.test.ts` | HUMAN + quote.confirm，仅OWNER/MANAGER；锁内版本/过期/幂等与确认审计。HTTP凭据来源问题不能由此推定已修 |
| 发货 | `apps/api/src/kernel/order-shipments.service.ts:48`、`:127`、`:293` | 累计校验仍在事务前，markShipped仍整单100%，R3/R4尚未修复 |
| 数量 | `apps/api/src/kernel/fulfillment-quantities.ts`；`apps/api/test/fulfillment-quantities.test.ts` | 独立纯归集，业务服务没有接入；无并发保证 |
| 应收 | `packages/schema/src/entities.ts`；`apps/api/src/kernel/receivables.service.ts`；`receivable-event-fingerprint.ts`；`apps/api/test/receivable-event-fingerprint.test.ts` | 现行输入没有事件键；新协议是独立纯模块 |
| 分享 | `packages/schema/src/shares.ts`；`apps/api/src/kernel/shares.service.ts`；`apps/api/test/share.integration.test.ts` | 分享事件与报价/订单分离 |
| 输入/导航 | `apps/web/src/inbound-submit.ts`、`use-inbound-submit.ts`；`packages/schema/src/workspace-ia.ts`；`apps/web/src/today-page.tsx`；`apps/mobile/src/pages/today/index.tsx` | 单管线及五入口为实现事实，旧审批CTA仍是待核实修复项 |

本轮没有重新执行上述业务测试、浏览器、CI或实机测试。历史PASS只支持各自SHA和切片；本轮验证见 [validation](validation.md)。
