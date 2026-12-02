> 历史报告：以下 WAN-244 收编记录为 v1 冻结时的快照；v2（WAN-251）已合并至 main 并启用。已移出的过程文件链接指向原字节归档，历史清单和待完成描述不代表当前状态。当前规范以三层 INDEX 和冻结记录为准。

# WAN-244 一次性收编候选报告

**注：此为 v1 冻结历史记录，仅保留原始内容。完整最终态请以 freeze.yaml version:2 及 v2 层内 INDEX 为准。**

状态：待整体独立复核，尚未冻结或启用。报告日期：2026-12-02 UTC。业务代码、依赖、迁移与生产环境无变化。

## 候选来源与祖先关系

| 阶段 | 完整提交 |
| --- | --- |
| 骨架（织序） | `861f5ffdcf7b0d76e696c8846a640839ca468842` |
| product（巧匠） | `911966dee34d49e36c346be08cce425db80f2a9d` |
| ui-substrate（鲁班） | `dd087ceae7fe1a06457c9fa8ab72cfe8286ec3b4` |
| UI 首稿（梓人） | `6c788fcc8573fc68d25c0b188f08833d88a36c34` |
| architecture（鲁班） | `98b01159b04addf5d9ec44852fdd6f5279c01c69` |
| UI 收口（梓人） | `f0937f325c4a4cc22771683c7c3cd123abc59f0e` |

以上逐个保留祖先，不 squash/rebase 已交付提交；汇总分支为 `agent/agent/4ef24c041224`。报告及 README 导航由织序另作路径限定提交，其完整 SHA 从本报告所在 PR head 获取，避免自引用 SHA。实际提交不等于独立复核通过。

## 当前有效口径与冲突处置

- D1：报价取消金额/改幅阻塞审批，保留可信有权人工定稿、成本底线、版本和来源审计；SENT 是已确认价格，复制/链接/发送/意向分别记录，接受不自动下单。
- D4：事项/资源/设置是业务归属；现有工作台与小织是聚合/输入入口，保留路由事实，旧 3+1/五 Tab 文案不授权删改导航。D3 默认模板先行，D7 无登录链接及人工分享保留。
- 订单数量逐行逐单位区分实发/占用/未发/可建。UI 不凭百分比更改阶段；按 WAN-237、A-C-002 与织序本轮裁决，最后一笔合规确认事务逐行齐量且无异常时由内核推进 SHIPPED，部分保留 CONFIRMED/IN_PRODUCTION，不推导 COMPLETED、送达或结清。F-002、线框和 S-003/004 已消除歧义。架构 ADR 中原“请协调”保留为已提出的来源记录，本报告记录当前解决结论。
- 六端覆盖 web/mobile A、admin/quote B、site C、print-agent D。组件真实 exports 与 propose-new 分列，token 只有一个语义基准，分端实际偏差显式保留。React18/19、Tailwind3/4、Taro/DOM 与单 Query context 未证明运行兼容。
- UI G-01/02/03 的目标与恢复边界已入架构；G-04/07 已有架构约束，接线/无障碍/兼容尚待验收。数量候选线协议是精确千分位整数字符串和服务端一致快照，具体 DTO/旧响应兼容信封及报价专用只读查询仍留后续接口设计。G-05 D9、G-06 财务累计/禁零/取消/冲销仍为提案，不影响本轮记录既有事实。

依据：[产品证据](archive/product/evidence.md)、[产品 ADR](product/INDEX.md)、[架构契约](architecture/INDEX.md)、[UI 当前移交](archive/ui/proposals.md)。各层验证表的历史基线计数与“待下一层”描述仅属于当时快照，当前集合与完成门禁见本报告。任何目标规则不等于当前源码已生效。

## 来源与归档

41 份旧 docs 的逐项处置分别见 [产品归属](archive/product/docs-ownership.md)、[架构来源](archive/architecture/sources.md)、[UI 来源](archive/ui/sources.md)。30 份唯一原字节归档（product 10、architecture 19、ui 1）；UI 17 份导航中16复用现有归档，仅 casdoor-login-copy 新增 UI 归档。旧文保留全文、锚点和相邻资源，仅插入产品/架构/UI 适用范围导航；研究、历史验收和运行手册维持明确限定用途。其余11份不因本轮变成有效新设计。

精确旧路径→archive→替代文件与 blob/SHA256：[产品原字节清单](archive/product/archive.md)、[架构来源清单](archive/architecture/sources.md)、[UI 原字节清单](archive/ui/archive.md)。README 历史正文保留，顶部统一指向候选三层和本报告；商业价格、外部配置与生产操作未获新授权。

## 实际静态验证

以 UI 收口提交为内容输入，织序独立核验：product/UI/architecture INDEX 集合为28/32/12；493个三层 Markdown 本地文件/目录链接有效；41来源集合完整；30归档与骨架基线原文逐字节相等且登记 blob/SHA256 匹配；30旧路径只插入导航，未删除/修改原文行。UI 收口17旧文移除本次标记导航后与98b0115基线逐字节一致，HTML提示在body内。基线到UI head仅29授权文件，apps/packages/product/architecture/其他archive/freeze均无变化。全收编相对 main 的路径边界仅 final-state、docs、README 与CI工作流；CI只加文档排除。`git diff --check`通过。

报告与 README 导航追加后再核对新增本地链接、diff 与路径范围；报告所列493为上述72份层内文档的精确计数，不含根报告及旧路径导航。不验证外部链接、历史行号或所有锚点；归档相对链接按原路径语境解释，不改原字节。

## 待完成、风险与人工确认

1. 包公对当前完整 PR head 做整体独立复核，结果绑定完整 SHA；各阶段 in_review 不自动 done，WAN-244 继续 in_progress。
2. 独立 PASS 且三层自洽后，仅织序追加 freeze v1，记录 product/UI/architecture 完整 SHA、时间、范围与批准者；当前 freeze.yaml=[]，本报告不伪造 v1。
3. 首版冻结及收编报告必须交真实人类审阅；批准前不启用、不派 consumed_freeze:1 实现。当前无需预先请求人审批未完成冻结。
4. 浏览器、运行构建、数据库/事务、凭据/授权、兼容/读屏、H5/Weapp真机与打印实机本轮均未验证。历史 WAN-234/237/238/240 只支持各自切片；纯数量/指纹模块不是事务、设备或账本防重。
5. PR175/WAN-230 独立 FAIL 与 WAN-235 平台限制不变；不恢复实验。D9/财务另行裁决，生产发布/迁移/真实数据及收费外部动作仍需当次人工授权。

## 三层完整文件清单

### product（28份）

索引：[product/INDEX.md](product/INDEX.md)。

```text
INDEX.md
archive.md
contracts/C-001.md
contracts/C-002.md
contracts/C-003.md
contracts/C-004.md
contracts/C-005.md
contracts/C-006.md
contracts/C-007.md
decisions/ADR-001.md
decisions/ADR-002.md
decisions/ADR-003.md
decisions/ADR-004.md
decisions/ADR-005.md
decisions/ADR-006.md
docs-ownership.md
evidence.md
problems/P-001.md
problems/P-002.md
problems/P-003.md
problems/P-004.md
problems/P-005.md
problems/P-006.md
problems/P-007.md
problems/P-008.md
roadmap.md
validation.md
vision.md
```

### ui（32份）

索引：[ui/INDEX.md](ui/INDEX.md)。

```text
INDEX.md
accessibility/requirements.md
archive.md
flows/F-001.md
flows/F-002.md
platforms.md
platforms/admin.md
platforms/print-agent.md
platforms/quote.md
platforms/site.md
proposals.md
review/validation.md
review/wireframes.md
screens/S-001/mobile.md
screens/S-001/spec.md
screens/S-001/web.md
screens/S-002/mobile.md
screens/S-002/spec.md
screens/S-002/web.md
screens/S-003/mobile.md
screens/S-003/spec.md
screens/S-003/web.md
screens/S-004/mobile.md
screens/S-004/spec.md
screens/S-004/web.md
sources.md
system/component-map.md
system/components.md
system/patterns/navigation.md
system/patterns/states-and-recovery.md
system/tokens.bindings.md
system/tokens.md
```

### architecture（12份）

索引：[architecture/INDEX.md](architecture/INDEX.md)。

```text
INDEX.md
contracts/C-001.md
contracts/C-002.md
contracts/C-003.md
decisions/ADR-001.md
invariants/ledger.md
invariants/ui-runtime.md
modules/domain.md
sources.md
system.md
ui-substrate.md
validation.md
```
