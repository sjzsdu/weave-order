---
status: review-ready
owner: 巧匠
baseline: 861f5ffdcf7b0d76e696c8846a640839ca468842
---

# 产品唯一入口与完整清单

本层为WAN-245候选，等待织序验收；尚未冻结或启用。先全量读本目录，再用git diff定位变化。`review-ready`表示文档可审查，不代表业务实现通过；ADR的accepted指既有决策有效，提案不冒充已确认。稳定P/ADR/C编号从本层首次分配，此后不重用、不重编号；审计附件P-01等历史提案编号与本层P-001不是重编号关系。

必读顺序：vision→全部problems/contracts/decisions→roadmap→evidence→docs-ownership/archive/validation。架构contracts/invariants尚缺，产品侧跨层提案见C-006。

| ID | 文件 | 内容 | 状态 |
| --- | --- | --- | --- |
| — | [INDEX.md](INDEX.md) | 产品总索引 | review-ready |
| — | [archive.md](archive.md) | 原字节归档清单 | review-ready |
| C-001 | [contracts/C-001.md](contracts/C-001.md) | 报价确认与分享语义 | review-ready |
| C-002 | [contracts/C-002.md](contracts/C-002.md) | 订单分批发货数量与进度 | review-ready |
| C-003 | [contracts/C-003.md](contracts/C-003.md) | 角色、数据权威与平台边界 | review-ready |
| C-004 | [contracts/C-004.md](contracts/C-004.md) | 应收回款重放与待裁决金额规则 | review-ready |
| C-005 | [contracts/C-005.md](contracts/C-005.md) | 默认样卡、模板与打印结果 | review-ready |
| C-006 | [contracts/C-006.md](contracts/C-006.md) | 连续工作与跨层待裁决提案 | review-ready |
| C-007 | [contracts/C-007.md](contracts/C-007.md) | 支持能力、设置与指标的产品边界 | review-ready |
| ADR-001 | [decisions/ADR-001.md](decisions/ADR-001.md) | D1 报价取消阻塞审批 | accepted |
| ADR-002 | [decisions/ADR-002.md](decisions/ADR-002.md) | D4 业务归属与现有聚合输入入口 | accepted-with-implementation-gap |
| ADR-003 | [decisions/ADR-003.md](decisions/ADR-003.md) | D3 默认模板先行与分期 | accepted |
| ADR-004 | [decisions/ADR-004.md](decisions/ADR-004.md) | D7 无登录链接与接受意向 | accepted |
| ADR-005 | [decisions/ADR-005.md](decisions/ADR-005.md) | 旧分期、商业口径与未验证目标 | accepted-for-adoption |
| ADR-006 | [decisions/ADR-006.md](decisions/ADR-006.md) | 小织入口连续性与历史事项关联 | partially-accepted-proposal |
| — | [docs-ownership.md](docs-ownership.md) | docs 全量 Markdown/HTML 归属 | review-ready |
| — | [evidence.md](evidence.md) | 证据与适用边界 | review-ready |
| P-001 | [problems/P-001.md](problems/P-001.md) | 一条需求走到有权人确认报价 | review-ready |
| P-002 | [problems/P-002.md](problems/P-002.md) | 分批发货准确显示已发与未发 | review-ready |
| P-003 | [problems/P-003.md](problems/P-003.md) | 凭据来源与角色范围不能绕过人工责任 | review-ready |
| P-004 | [problems/P-004.md](problems/P-004.md) | 应收与回款重试不重复记账 | review-ready |
| P-005 | [problems/P-005.md](problems/P-005.md) | 默认样卡可信出纸并可恢复补打 | review-ready |
| P-006 | [problems/P-006.md](problems/P-006.md) | 输入成为可校正资源与连续事项 | review-ready |
| P-007 | [problems/P-007.md](problems/P-007.md) | 同版本验收结果能核对并交付 | review-ready |
| P-008 | [problems/P-008.md](problems/P-008.md) | 租户配置与平台管理保持隔离 | review-ready |
| — | [roadmap.md](roadmap.md) | 路线图与退出门禁 | review-ready |
| — | [validation.md](validation.md) | 收编验证与未完成项 | review-ready |
| — | [vision.md](vision.md) | 织序产品最终态 | review-ready |

## 归属及历史导航

- [docs完整逐文件归属](docs-ownership.md)：覆盖所有Markdown/HTML，架构归鲁班、UI归梓人、运行手册归神机、历史验收归包公；产品语义有明确替代关系。
- [原字节archive清单](archive.md)：原路径、archive路径、blob/SHA256及替代范围，旧路径保留全文与产品superseded导航。
- [冲突裁决](decisions/ADR-001.md)：D1；ADR-002 D4；ADR-003 D3；ADR-004 D7；ADR-005旧计划与门禁；ADR-006入口与D9未定。
- [本轮实际验证与剩余项](validation.md)。

本层不写UI、架构、freeze或源码。后续由织序集成为WAN-244单PR；首版冻结须三层自洽及人审。本轮无独立PR、无合并/发布/生产数据动作。
