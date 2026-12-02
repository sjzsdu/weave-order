---
status: review-ready
owner: 梓人
baseline: dd087ceae7fe1a06457c9fa8ab72cfe8286ec3b4
---

# UI 最终态索引

WAN-247候选，优先报价确认与订单分批发货。当前消费基线为98b01159b04addf5d9ec44852fdd6f5279c01c69；全量消费product 28、UI 31及architecture 12份Markdown，架构契约已收编为目标约束。freeze=[]，无consumed_freeze，不自行冻结/启用/合并/发布；阶段可消费不等于独立PASS。

阅读顺序：platforms→system→S-001~004语义与分端渲染→F-001/002→accessibility→线框→proposals/sources/validation。S/F首次分配即永久保留；未来废弃以superseded+superseded_by保留，不重编号。表中review-ready是候选状态，含propose-new组件，非已实现声明。

| ID | 文件 | 状态 | 摘要 |
| --- | --- | --- | --- |
| — | [archive.md](archive.md) | review-ready | UI导航与原字节证据清单 |
| — | [INDEX.md](INDEX.md) | review-ready | UI 最终态索引 |
| — | [accessibility/requirements.md](accessibility/requirements.md) | review-ready | 无障碍与逐端验收要求 |
| F-001 | [flows/F-001.md](flows/F-001.md) | review-ready | F-001 需求到报价确认与人工分享 |
| F-002 | [flows/F-002.md](flows/F-002.md) | review-ready | F-002 订单分批安排到实发进度 |
| — | [platforms/admin.md](platforms/admin.md) | review-ready | Admin B级偏差 |
| — | [platforms/print-agent.md](platforms/print-agent.md) | review-ready | Print-agent D级窗口与预览壳 |
| — | [platforms/quote.md](platforms/quote.md) | review-ready | Quote B级公开页偏差 |
| — | [platforms/site.md](platforms/site.md) | review-ready | Site C级内容契约 |
| — | [platforms.md](platforms.md) | review-ready | 六端覆盖与导航 |
| — | [proposals.md](proposals.md) | review-ready | 跨层缺口与提案 |
| — | [review/validation.md](review/validation.md) | review-ready | 静态验证与后续验收 |
| — | [review/wireframes.md](review/wireframes.md) | review-ready | 关键屏幕线框与状态证据 |
| S-001 | [screens/S-001/mobile.md](screens/S-001/mobile.md) | review-ready | S-001 Mobile 渲染 |
| S-001 | [screens/S-001/spec.md](screens/S-001/spec.md) | review-ready | S-001 输入理解与事项接续 |
| S-001 | [screens/S-001/web.md](screens/S-001/web.md) | review-ready | S-001 Web 渲染 |
| S-002 | [screens/S-002/mobile.md](screens/S-002/mobile.md) | review-ready | S-002 Mobile 渲染 |
| S-002 | [screens/S-002/spec.md](screens/S-002/spec.md) | review-ready | S-002 报价改价与有权人确认 |
| S-002 | [screens/S-002/web.md](screens/S-002/web.md) | review-ready | S-002 Web 渲染 |
| S-003 | [screens/S-003/mobile.md](screens/S-003/mobile.md) | review-ready | S-003 Mobile 渲染 |
| S-003 | [screens/S-003/spec.md](screens/S-003/spec.md) | review-ready | S-003 订单分批发货进度 |
| S-003 | [screens/S-003/web.md](screens/S-003/web.md) | review-ready | S-003 Web 渲染 |
| S-004 | [screens/S-004/mobile.md](screens/S-004/mobile.md) | review-ready | S-004 Mobile 渲染 |
| S-004 | [screens/S-004/spec.md](screens/S-004/spec.md) | review-ready | S-004 发货准备、确认与取消 |
| S-004 | [screens/S-004/web.md](screens/S-004/web.md) | review-ready | S-004 Web 渲染 |
| — | [sources.md](sources.md) | review-ready | 支撑交互与来源处置 |
| — | [system/component-map.md](system/component-map.md) | review-ready | 可解析组件地图 |
| — | [system/components.md](system/components.md) | review-ready | 组件组合 |
| — | [system/patterns/navigation.md](system/patterns/navigation.md) | review-ready | 导航与返回 |
| — | [system/patterns/states-and-recovery.md](system/patterns/states-and-recovery.md) | review-ready | 状态与恢复 |
| — | [system/tokens.bindings.md](system/tokens.bindings.md) | review-ready | 真实绑定与偏差 |
| — | [system/tokens.md](system/tokens.md) | review-ready | 唯一语义 token |

## 来源、边界与移交

[sources](sources.md)逐路径映射41份旧docs，另明确README旧审批/3+1适用边界；产品既有10份原字节archive复用，不重复归档。已按织序限定授权插入旧UI来源导航并复用原字节归档，清单见archive.md。product负责D1/D3/D4/D7裁决，substrate负责选栈，UI负责本层语义与渲染，不复制架构或业务账本。

事实：真实导出/依赖/本地样式与现有路由。设计要求：断点、布局、焦点、状态反馈。待验证：真实运行/兼容/设备、G-01~07契约；三者分别记录，不把样例线框当客户证据。Admin/quote为B偏差，site C内容，print-agent D窗口；非主线复杂设置/模板屏不冒充A级全覆盖。

交付仅本层目录，完整文件清单见上表；静态验证见review/validation。架构已集成，剩余接口细化/实现验证及整体独立复核交织序安排；首版人审后才可派实现。没有另开PR，汇总由WAN-244完成。
