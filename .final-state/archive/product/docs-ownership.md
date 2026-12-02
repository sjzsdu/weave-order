---
status: review-ready
owner: 巧匠
baseline: 861f5ffdcf7b0d76e696c8846a640839ca468842
---

# docs 全量 Markdown/HTML 归属

本表枚举基线docs目录的全部Markdown/HTML（大小写不敏感）；图片/PDF/JSON/探针脚本保持原用途，不计文档总数。产品层仅替代产品语义，架构和UI后续由其所有者收编；原文混合内容与锚点保留，不假称他层已完成。入口链接原路径相对仓库根，归档另见archive。

文档总计 **41**；产品/混合原字节归档 **10**；其他 **31**。

| 原路径 | 归属/用途 | 后续所有者 | 当前处理与剩余范围 |
| --- | --- | --- | --- |
| `docs/acceptance/wan-198/README.md` | 历史验收/视觉证据 | 包公；梓人参考 | 保留原用途，非当前产品规范，不把历史截图/模板当本轮运行证据 |
| `docs/acceptance/wan-198/decode-summary.md` | 历史验收/视觉证据 | 包公；梓人参考 | 保留原用途，非当前产品规范，不把历史截图/模板当本轮运行证据 |
| `docs/acceptance/wan-198/scan-record-template.md` | 历史验收/视觉证据 | 包公；梓人参考 | 保留原用途，非当前产品规范，不把历史截图/模板当本轮运行证据 |
| `docs/acceptance/wan-199/README.md` | 历史验收/视觉证据 | 包公；梓人参考 | 保留原用途，非当前产品规范，不把历史截图/模板当本轮运行证据 |
| `docs/adr-xiaozhi-redesign.md` | 产品/混合来源 | 巧匠；剩余技术鲁班、UI梓人 | 产品已收编并原字节归档；旧全文加产品superseded导航；精确范围见archive |
| `docs/ai-native-workbench-architecture.md` | 混合：架构为主/产品 | 鲁班（架构）、梓人（UI） | 架构待WAN-248收编；产品受ADR-001~006、C-001~006约束；D9矛盾保留待裁决 |
| `docs/ai-native-workbench-design-supplement.md` | 产品/混合来源 | 巧匠；剩余技术鲁班、UI梓人 | 产品已收编并原字节归档；旧全文加产品superseded导航；精确范围见archive |
| `docs/ai-native-workbench-requirements.html` | 产品/混合来源 | 巧匠；剩余技术鲁班、UI梓人 | 产品已收编并原字节归档；旧全文加产品superseded导航；精确范围见archive |
| `docs/architecture-and-tech-stack.md` | 架构/多端 | 鲁班 | 待WAN-246/248逐端核manifest/lock，不按文档数字升级 |
| `docs/architecture.html` | 架构图/历史 | 鲁班 | 待WAN-248核实际依赖和实现，不作完成声明 |
| `docs/casdoor-login-copy.md` | UI登录文案/外部配置 | 梓人、神机 | 待UI收编文案，外部Casdoor配置另行授权，不由本文操作 |
| `docs/cli-and-agent-access.md` | 认证/工具/运行 | 鲁班 | 待核S0凭据来源；旧approve scope不授权报价人工定稿 |
| `docs/code-numbering-customization.md` | 编号架构/UI提案 | 鲁班、梓人 | C-007保留产品范围；规则/并发/设置UI待收编，非已交付声明 |
| `docs/contracts/WAN-237/README.md` | 已验收契约/探针历史 | 鲁班 | C-002采纳产品语义，事务/设备细节待WAN-248收编；原文状态以验收评论补充 |
| `docs/contracts/WAN-237/WAN-237-shipment-contract.md` | 已验收契约/探针历史 | 鲁班 | C-002采纳产品语义，事务/设备细节待WAN-248收编；原文状态以验收评论补充 |
| `docs/data-ownership.md` | 领域/运行步骤 | 鲁班 | C-003继承归属语义，技术/回填步骤待收编；不授权实际apply |
| `docs/demo-tenant.md` | 历史环境提案 | 鲁班 | 被environments的产品环境选择替代（不新增demo/AuthMode/快照），保留技术历史，待架构标精确范围 |
| `docs/development-guide.md` | 工程规范/混合产品 | 鲁班 | G1~9/G11等技术规范保留待收编；G10报价审批句由ADR-001替代；端约束待ui-substrate |
| `docs/development-plan.md` | 产品/混合来源 | 巧匠；剩余技术鲁班、UI梓人 | 产品已收编并原字节归档；旧全文加产品superseded导航；精确范围见archive |
| `docs/e2e-acceptance.md` | 历史验收/手工清单 | 包公 | P-007复用证据，不恢复旧审批，不把历史测试当新SHA PASS |
| `docs/environments.md` | 环境决策/运行 | 鲁班、神机 | C-007沿用环境边界；技术来源保留，无环境操作 |
| `docs/image-search.md` | 检索架构/运维证据 | 鲁班 | C-007承接产品边界；provider/索引待架构核实 |
| `docs/local-dev-storage.md` | 开发运行手册 | 神机、鲁班 | 保留，仅开发环境排障 |
| `docs/media-production-checklist.md` | 生产运行手册/历史验证 | 神机、鲁班 | 保留，涉及生产必须当次批准，不作本轮完成证据 |
| `docs/media-thumbnails.md` | 媒体实现/维护手册 | 鲁班、神机 | 保留技术及维护用途，待架构收编约束，不执行治理 |
| `docs/multi-tenant-selection.md` | 登录架构/UI | 鲁班、梓人 | C-007保留产品意图；会话/选择器技术与UI待对应层收编 |
| `docs/ocr-spike.md` | 研究/实现与样本证据 | 鲁班、巧匠 | P-006/C-006继承待确认语义；保留研究，洗水标不代表面料样本准确率 |
| `docs/product-design.md` | 产品/混合来源 | 巧匠；剩余技术鲁班、UI梓人 | 产品已收编并原字节归档；旧全文加产品superseded导航；精确范围见archive |
| `docs/receivable-events-v1.md` | 纯协议实现说明 | 鲁班 | C-004保留产品协议边界；架构待收编，纯模块不是防重 |
| `docs/sample-card-p0b.md` | 样卡领域/UI/运行 | 鲁班、梓人 | C-005继承用户结果，技术/设备来源待收编；实机未验收 |
| `docs/screenshots/wan-183/README.md` | 历史验收/视觉证据 | 包公；梓人参考 | 保留原用途，非当前产品规范，不把历史截图/模板当本轮运行证据 |
| `docs/screenshots/wan-184/README.md` | 历史验收/视觉证据 | 包公；梓人参考 | 保留原用途，非当前产品规范，不把历史截图/模板当本轮运行证据 |
| `docs/screenshots/wan-185/README.md` | 历史验收/视觉证据 | 包公；梓人参考 | 保留原用途，非当前产品规范，不把历史截图/模板当本轮运行证据 |
| `docs/semantic-search.md` | 检索架构/运维证据 | 鲁班 | C-007承接产品边界；stub与真实语义区分，技术待收编 |
| `docs/site-launch-runbook.md` | 官网运行手册 | 神机、范蠡 | 保留运行/内容用途，不是产品规范或本轮发布授权 |
| `docs/t0-foundation.md` | 架构/历史契约 | 鲁班 | 待WAN-248对现行schema核对，历史冻结不是final-state首版冻结 |
| `docs/track-a-kernel.md` | 产品/混合来源 | 巧匠；剩余技术鲁班、UI梓人 | 产品已收编并原字节归档；旧全文加产品superseded导航；精确范围见archive |
| `docs/track-b-agents.md` | 产品/混合来源 | 巧匠；剩余技术鲁班、UI梓人 | 产品已收编并原字节归档；旧全文加产品superseded导航；精确范围见archive |
| `docs/track-e-quote-share.md` | 产品/混合来源 | 巧匠；剩余技术鲁班、UI梓人 | 产品已收编并原字节归档；旧全文加产品superseded导航；精确范围见archive |
| `docs/track-f-platform-admin.md` | 产品/混合来源 | 巧匠；剩余技术鲁班、UI梓人 | 产品已收编并原字节归档；旧全文加产品superseded导航；精确范围见archive |
| `docs/track-g-print.md` | 产品/混合来源 | 巧匠；剩余技术鲁班、UI梓人 | 产品已收编并原字节归档；旧全文加产品superseded导航；精确范围见archive |

Track A~G范围已逐项对账：独立文档只有A/B/E/F/G；C（桌面）、D（移动）在development-plan/guide与现有源码，不能凭命名补造历史文件。README不属于docs扫描，但其报价审批/3+1/旧完成段落是已知历史口径，产品解释由ADR-001/002/005替代；README骨架入口已由织序加入，本轮不跨改。architecture及development-guide未改原文，旧审批产品句不能覆盖本层决策；鲁班后续完成技术范围归档与导航。
