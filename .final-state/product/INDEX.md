---
id: P-INDEX
status: frozen
owner: 巧匠
baseline: 861f5ffdcf7b0d76e696c8846a640839ca468842
freeze_version: 2
---

# 产品唯一入口与完整清单

本层为 freeze v2 产品候选，等待织序集成与验收；尚未启用。先全量读本目录，再用git diff定位变化。`frozen`仅表示文档版本固定，不代表业务实现通过；ADR的accepted指既有决策有效，提案不冒充已确认。稳定P/ADR/C编号从本层首次分配，此后不重用、不重编号；审计附件P-01等历史提案编号与本层P-001不是重编号关系。

必读顺序：vision→全部problems/contracts/decisions→roadmap。产品侧跨层提案见C-006。

| ID | 文件 | 内容 | 状态 |
| --- | --- | --- | --- |
| P-INDEX | [INDEX.md](INDEX.md) | 产品总索引 | frozen |
| C-001 | [contracts/C-001.md](contracts/C-001.md) | 报价确认与分享语义 | frozen |
| C-002 | [contracts/C-002.md](contracts/C-002.md) | 订单分批发货数量与进度 | frozen |
| C-003 | [contracts/C-003.md](contracts/C-003.md) | 角色、数据权威与平台边界 | frozen |
| C-004 | [contracts/C-004.md](contracts/C-004.md) | 应收回款重放与待裁决金额规则 | frozen |
| C-005 | [contracts/C-005.md](contracts/C-005.md) | 默认样卡、模板与打印结果 | frozen |
| C-006 | [contracts/C-006.md](contracts/C-006.md) | 连续工作与跨层待裁决提案 | frozen |
| C-007 | [contracts/C-007.md](contracts/C-007.md) | 支持能力、设置与指标的产品边界 | frozen |
| ADR-001 | [decisions/ADR-001.md](decisions/ADR-001.md) | D1 报价取消阻塞审批 | frozen |
| ADR-002 | [decisions/ADR-002.md](decisions/ADR-002.md) | D4 业务归属与现有聚合输入入口 | frozen |
| ADR-003 | [decisions/ADR-003.md](decisions/ADR-003.md) | D3 默认模板先行与分期 | frozen |
| ADR-004 | [decisions/ADR-004.md](decisions/ADR-004.md) | D7 无登录链接与接受意向 | frozen |
| ADR-005 | [decisions/ADR-005.md](decisions/ADR-005.md) | 旧分期、商业口径与未验证目标 | frozen |
| ADR-006 | [decisions/ADR-006.md](decisions/ADR-006.md) | 小织入口连续性与历史事项关联 | frozen |
| P-001 | [problems/P-001.md](problems/P-001.md) | 一条需求走到有权人确认报价 | frozen |
| P-002 | [problems/P-002.md](problems/P-002.md) | 分批发货准确显示已发与未发 | frozen |
| P-003 | [problems/P-003.md](problems/P-003.md) | 凭据来源与角色范围不能绕过人工责任 | frozen |
| P-004 | [problems/P-004.md](problems/P-004.md) | 应收与回款重试不重复记账 | frozen |
| P-005 | [problems/P-005.md](problems/P-005.md) | 默认样卡可信出纸并可恢复补打 | frozen |
| P-006 | [problems/P-006.md](problems/P-006.md) | 输入成为可校正资源与连续事项 | frozen |
| P-007 | [problems/P-007.md](problems/P-007.md) | 同版本验收结果能核对并交付 | frozen |
| P-008 | [problems/P-008.md](problems/P-008.md) | 租户配置与平台管理保持隔离 | frozen |
| P-ROADMAP | [roadmap.md](roadmap.md) | 路线图与退出门禁 | frozen |
| P-VISION | [vision.md](vision.md) | 织序产品最终态 | frozen |

## 决策导航

- [冲突裁决](decisions/ADR-001.md)：D1；ADR-002 D4；ADR-003 D3；ADR-004 D7；ADR-005旧计划与门禁；ADR-006入口与D9未定。

本层不写UI、架构、freeze或源码。后续由织序集成为WAN-251；本候选不授权合并、启用、发布或生产数据动作。
