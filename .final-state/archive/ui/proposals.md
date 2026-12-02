---
status: review-ready
owner: 梓人
baseline: 98b01159b04addf5d9ec44852fdd6f5279c01c69
---

# 契约消费与剩余移交

当前已全量消费product/UI/architecture；架构已收编目标约束，不等于实现或独立验收通过。原UI提交6c788fcc8573fc68d25c0b188f08833d88a36c34基于dd087ce时“无architecture/contracts”是历史事实，不能作为当前结论。

| 项 | 当前已有约束 | 剩余工作 |
| --- | --- | --- |
| G-01 | [A-C-001](../architecture/contracts/C-001.md)、[账本不变量](../architecture/invariants/ledger.md)：可信人工/授权、版本、原键与回执绑定；未知保原键/版本先核对 | DTO细化、兼容信封和报价专用只读查询形状待接口评审，不发明路由；只有SENT而无匹配凭据仍待核对，接线未验证 |
| G-02 | [A-C-002](../architecture/contracts/C-002.md)：服务端一致快照，精确千分位规范十进制整数字符串，禁止bigint直接JSON/不安全Number转换 | 具体DTO字段/兼容信封待接口设计；UI不自算账本；实际读模型接线未验证 |
| G-03 | A-C-002：订单→发货单→箱/打印锁序、键/指纹/业务/审计原子，确认冻结及设备可信结束、原键恢复边界 | 事务/设备/客户端实现与实库验收未完成；旧无键仅查事实人工核对，不盲重发 |
| G-04 | [运行时不变量](../architecture/invariants/ui-runtime.md)：Taro本地页面、最小ID深链、身份/租户校验、原上下文返回 | 实际路由注册/接线、H5与Weapp无障碍未验证，不能把待实现称未收编 |
| G-05 | [A-ADR-001](../architecture/decisions/ADR-001.md)：D9显式关联/结果唯一引用仍提案 | 待织序裁决，不猜历史关联或回填 |
| G-06 | [A-C-003](../architecture/contracts/C-003.md)：事件与恢复约束已收编 | 财务累计/禁零/取消/冲销仍提案；不扩财务屏或自动结清 |
| G-07 | 运行时不变量已约束React18/19、TW3/4、单React/Query context与端内组件 | 构建产物/运行兼容/视觉/读屏/真机未验证，不改依赖伪造一致 |

数量负值只在剩余/可建异常事实等允许范围保留；字符串无指数/前导零/负零，进度0–100整数。具体字段和旧响应兼容在接口评审敲定，不以新命名冒充现有Schema。确认/提交未知始终保原键/版本先核对，无可信事实保持待核对。

织序已裁决UI不凭百分比自行推进阶段；最后一笔合规确认事务逐行齐量无异常时由内核推进SHIPPED，部分保留CONFIRMED/IN_PRODUCTION，不推导COMPLETED/送达/结清。冻结仍为空，交整体独立复核及首版人审；PR175/WAN-230 FAIL与WAN-235边界保持，不恢复实验。
