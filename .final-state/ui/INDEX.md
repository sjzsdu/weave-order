---
id: UI-INDEX
status: frozen
owner: 梓人
baseline: dd087ceae7fe1a06457c9fa8ab72cfe8286ec3b4
freeze_version: 2
---

# UI 最终态索引

本层为 freeze v2 UI 候选，等待织序集成与独立复核；尚未启用。优先报价确认与订单分批发货，架构契约已收编为目标约束。输入 product SHA 为 982476dd04a9b5a9d207e6e1dcc82c195f0fd163；先全量阅读，再用 git diff 定位变化。无 consumed_freeze: 2 实现授权，不自行启用/合并/发布；阶段可消费不等于独立PASS。

阅读顺序：platforms→system→S-001~004语义与分端渲染→F-001/002→accessibility。S/F首次分配即永久保留；未来废弃以superseded+superseded_by保留，不重编号。表中 frozen 仅表示文档版本固定，含 propose-new 组件、待验证项与未决提案，非已实现或已批准声明。

| ID | 文件 | 状态 | 摘要 |
| --- | --- | --- | --- |
| UI-INDEX | [INDEX.md](INDEX.md) | frozen | UI 最终态索引 |
| UI-ACCESSIBILITY | [accessibility/requirements.md](accessibility/requirements.md) | frozen | 无障碍与逐端验收要求 |
| F-001 | [flows/F-001.md](flows/F-001.md) | frozen | F-001 需求到报价确认与人工分享 |
| F-002 | [flows/F-002.md](flows/F-002.md) | frozen | F-002 订单分批安排到实发进度 |
| UI-PLATFORM-ADMIN | [platforms/admin.md](platforms/admin.md) | frozen | Admin B级偏差 |
| UI-PLATFORM-PRINT-AGENT | [platforms/print-agent.md](platforms/print-agent.md) | frozen | Print-agent D级窗口与预览壳 |
| UI-PLATFORM-QUOTE | [platforms/quote.md](platforms/quote.md) | frozen | Quote B级公开页偏差 |
| UI-PLATFORM-SITE | [platforms/site.md](platforms/site.md) | frozen | Site C级内容契约 |
| UI-PLATFORMS | [platforms.md](platforms.md) | frozen | 六端覆盖与导航 |
| S-001-MOBILE | [screens/S-001/mobile.md](screens/S-001/mobile.md) | frozen | S-001 Mobile 渲染 |
| S-001 | [screens/S-001/spec.md](screens/S-001/spec.md) | frozen | S-001 输入理解与事项接续 |
| S-001-WEB | [screens/S-001/web.md](screens/S-001/web.md) | frozen | S-001 Web 渲染 |
| S-002-MOBILE | [screens/S-002/mobile.md](screens/S-002/mobile.md) | frozen | S-002 Mobile 渲染 |
| S-002 | [screens/S-002/spec.md](screens/S-002/spec.md) | frozen | S-002 报价改价与有权人确认 |
| S-002-WEB | [screens/S-002/web.md](screens/S-002/web.md) | frozen | S-002 Web 渲染 |
| S-003-MOBILE | [screens/S-003/mobile.md](screens/S-003/mobile.md) | frozen | S-003 Mobile 渲染 |
| S-003 | [screens/S-003/spec.md](screens/S-003/spec.md) | frozen | S-003 订单分批发货进度 |
| S-003-WEB | [screens/S-003/web.md](screens/S-003/web.md) | frozen | S-003 Web 渲染 |
| S-004-MOBILE | [screens/S-004/mobile.md](screens/S-004/mobile.md) | frozen | S-004 Mobile 渲染 |
| S-004 | [screens/S-004/spec.md](screens/S-004/spec.md) | frozen | S-004 发货准备、确认与取消 |
| S-004-WEB | [screens/S-004/web.md](screens/S-004/web.md) | frozen | S-004 Web 渲染 |
| UI-COMPONENT-MAP | [system/component-map.md](system/component-map.md) | frozen | 可解析组件地图 |
| UI-COMPONENTS | [system/components.md](system/components.md) | frozen | 组件组合 |
| UI-NAVIGATION | [system/patterns/navigation.md](system/patterns/navigation.md) | frozen | 导航与返回 |
| UI-STATES-AND-RECOVERY | [system/patterns/states-and-recovery.md](system/patterns/states-and-recovery.md) | frozen | 状态与恢复 |
| UI-TOKENS-BINDINGS | [system/tokens.bindings.md](system/tokens.bindings.md) | frozen | 真实绑定与偏差 |
| UI-TOKENS | [system/tokens.md](system/tokens.md) | frozen | 唯一语义 token |

## 来源、边界与移交

product负责D1/D3/D4/D7裁决，substrate负责选栈，UI负责本层语义与渲染，不复制架构或业务账本。

事实：真实导出/依赖/本地样式与现有路由。设计要求：断点、布局、焦点、状态反馈。待验证：真实运行/兼容/设备、G-01~07契约；三者分别记录，不把样例线框当客户证据。Admin/quote为B偏差，site C内容，print-agent D窗口；非主线复杂设置/模板屏不冒充A级全覆盖。

交付仅本层目录，完整文件清单见上表。架构已集成，剩余接口细化/实现验证及整体独立复核交织序安排；v2 独立复核、集成与启用由织序安排，汇总由 WAN-251 完成。
