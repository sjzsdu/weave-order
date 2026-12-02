---
status: review-ready
owner: 巧匠
baseline: 861f5ffdcf7b0d76e696c8846a640839ca468842
---

# 原字节归档清单

仅归档本层使用的产品及混合历史来源。所有原文以基线原始字节复制，旧路径保留全文和显著产品superseded导航，保护锚点与邻接资源；没有把其他层宣布为已完成。原blob为Git对象SHA1，SHA256为文件内容校验。归档是证据，不是第二份有效规范。

| 原路径 | archive路径 | 原blob | SHA256 | 替代范围 |
| --- | --- | --- | --- | --- |
| `docs/product-design.md` | `.final-state/archive/product/docs/product-design.md` | `69584eb44c629b5382f62eed28642704d2e8b7a8` | `3819be03f3ed45a4b135f410800931b074dba1d6b7b95e34101976510b13181e` | 产品定位/范围/旅程/分期/权限与指标口径由vision、roadmap、P-001~008、C-001~006及ADR-001~006替代；UI视觉/组件和架构模型仅保留历史来源，待梓人/鲁班收编；商业价格不在本轮变更。 |
| `docs/ai-native-workbench-requirements.html` | `.final-state/archive/product/docs/ai-native-workbench-requirements.html` | `2c0a541950f2b4eaa053ba3ae182e85302700a3d` | `67d7005c7a8314f80fdc306927291138c88bbaefa2d5a4eddb6f4aa9f8c8007c` | 产品需求由vision、P-001~008、C-001~006及ADR-001~004替代，尤其打印/自定义模板分期；本文交互示意不是已验收UI。 |
| `docs/ai-native-workbench-design-supplement.md` | `.final-state/archive/product/docs/ai-native-workbench-design-supplement.md` | `dbd868e939e9a002c95152ed2df06a303e260e2e` | `2df8a80419cf47d2026816dba7347e5c61df4062b6df4212b47c34f0d0daa3de` | 产品决策/旅程/分期由vision、roadmap、P/C与ADR替代；布局、组件、迁移技术提案保留历史来源，分别待UI/架构所有者收编。 |
| `docs/development-plan.md` | `.final-state/archive/product/docs/development-plan.md` | `624fa6e6019b2a3b5a82d5422777e9d700ec9436` | `f6515210530bba8fdc88c7444115e9cb94fd996327337fb137c832fb6f6c9db1` | 全表产品阶段/范围与验收顺序由roadmap及ADR-001~005替代；技术任务拆解仅历史计划，不是当前实现授权。 |
| `docs/adr-xiaozhi-redesign.md` | `.final-state/archive/product/docs/adr-xiaozhi-redesign.md` | `531142b2ac88d9d3454a4ad4e4fa8d74558db1e7` | `8a03c80072dd46346f4d2b283d322416e2cb997215b901aeebe82414cb5e1113` | 入口连续性产品语义由ADR-002/ADR-006与C-006收编；实现组织/回退步骤仍为架构与UI历史来源，待对应所有者复核。 |
| `docs/track-a-kernel.md` | `.final-state/archive/product/docs/track-a-kernel.md` | `142bf8ddf10e96f461881e9532b484440e8985cc` | `378ea2e926d43a3a802b61856e7dadeed4b46f3c42891b0e7ebe49760dc5948d` | 报价审批/额度升级的产品语义由ADR-001与C-001替代；其余内核/HTTP/模型/测试为历史实现资料，待鲁班收编，不能由本文恢复报价审批。 |
| `docs/track-b-agents.md` | `.final-state/archive/product/docs/track-b-agents.md` | `2028e027459f7a8db6257b96ed901c64cd6fca35` | `7b136bbc1c20412a9c011916a5aa83710a4a22b311aea11398fbd65df24279fa` | 报价仅在审批窗口确认的产品承诺由ADR-001与C-001替代，现行范围见roadmap；工具/LLM/计量技术来源待鲁班收编。 |
| `docs/track-e-quote-share.md` | `.final-state/archive/product/docs/track-e-quote-share.md` | `19899d16f7868f123718ee7b2d9226668151ea01` | `126b1fa666e5eeae55ce6a5bc667fa473193f1e31cb9813fe3b8010c72b3be4e` | 批准/分享/接受的产品语义由ADR-004与C-001替代；分享技术接口与测试保留历史来源待鲁班，客户页UI待梓人。 |
| `docs/track-f-platform-admin.md` | `.final-state/archive/product/docs/track-f-platform-admin.md` | `de21766fc24212de8f5407b70b8cecc0c9b9a619` | `fd2f82d2502f0f69787e2be78808ce1223336bf354ec9b7d005e12ef510bc70d` | 产品边界、商业化状态由vision、P-008与C-003收编；价格配置及控制面技术/运行资料原样保留，不在本轮改变价格或取消平台复核；待鲁班/梓人收编。 |
| `docs/track-g-print.md` | `.final-state/archive/product/docs/track-g-print.md` | `97c85f697352110f30e6388d0a28a275450778c3` | `bc6f75193a7d1ea4cfb24b974466307858ebb29f93102547d2b31c921f18d208` | 打印投入顺序及可观察完成口径由ADR-003、C-002/C-005替代；协议/渲染/设备技术保留历史来源待鲁班，UI待梓人；不宣称物理恰好一次出纸。 |

链接检查见validation。归档里的历史相对路径按原路径解释，阅读可从旧路径（保留全文）进入；archive原文不修字节。旧有失效来源不伪造文件补齐，详列待后续所有者处理。
