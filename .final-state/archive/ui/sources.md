---
status: review-ready
owner: 梓人
baseline: dd087ceae7fe1a06457c9fa8ab72cfe8286ec3b4
---

# 支撑交互与来源处置

以下是两条主线依赖的支撑规范，不扩新增业务屏或权限；复杂设置/模板编辑器不在首批A类屏完整覆盖。

登录沿Casdoor，“使用公司账号登录”“用户名、邮箱或手机号都可以登录”；应用回跳清洗内部组织/协议错误。不存在账号提示“账号不存在或还没开通”，空用户名“请输入用户名、邮箱或手机号”。外部Casdoor语言包/Display name变更归神机另行授权，本轮不操作。加载/错误/无成员分别解释，不以注册新账号绕过授权。

多租户：只显示服务端允许的租户选择项及可解释不可进入原因；选择/切换成功后重读当前上下文，不信客户端自报tenant。停用/关闭不当作空列表；切换失败留原租户/原稿；未知结果核对当前会话。W-tenant沿真实组件/权限，本地缓存不能决定业务授权，移动使用现有租户入口而非共享DOM。

编号：W-number在租户Web设置，规则预览/错误/保存及canEdit只读说明；不迁平台admin，不改历史编号。样品人工主路径保留必填业务料号，系统规则覆盖自动草稿路径；显式改码提示旧码/二维码失效与重打影响，服务器能力仍为最终约束。无新生产改码操作。

默认样卡：P0a报价不依赖打印；P0b优先默认A4/80×50。预览标样品/报价行、模板版本、份数、纸张，缺电话/字段溢出指向补齐，不清样品、不截断。来源中已确认报价样卡和独立样品标签是两条入口，不用报价草稿外发；独立标签按样品权限不强依赖确认报价。排队/领取/失败/可信设备完成分别显示，补打沿原快照/原因；未知出纸核对设备后再处理。完整打印业务交互保留C-005边界，本次D级仅壳，不新建模板编辑器。历史UI截图与二维码解码仅对应历史SHA/软件证据。

## 全量旧文档映射

基线docs的41份Markdown/HTML逐项处置见下表，与product/docs-ownership集合一致。这里替代的是UI语义/渲染范围，不改产品/架构层，按织序限定授权完成UI导航与归档。非两条主线的既有实现资料保留用途，不能冒充本次完整屏幕覆盖；UI导航/归档已完成，技术段沿已收编架构。

| 来源（仓库相对路径） | UI处置 / 替代文件 | 剩余归属 |
| --- | --- | --- |
| `docs/acceptance/wan-198/README.md` | 保留历史验收/视觉证据用途，非有效新UI规范，不作本次截图 | 包公维护历史；梓人仅参考 |
| `docs/acceptance/wan-198/decode-summary.md` | 保留历史验收/视觉证据用途，非有效新UI规范，不作本次截图 | 包公维护历史；梓人仅参考 |
| `docs/acceptance/wan-198/scan-record-template.md` | 保留历史验收/视觉证据用途，非有效新UI规范，不作本次截图 | 包公维护历史；梓人仅参考 |
| `docs/acceptance/wan-199/README.md` | 保留历史验收/视觉证据用途，非有效新UI规范，不作本次截图 | 包公维护历史；梓人仅参考 |
| `docs/adr-xiaozhi-redesign.md` | 小织/抽屉/输入连续性→S-001、navigation；不采纳待定autoStart | 技术由鲁班；产品ADR-006；复用product原字节归档 |
| `docs/ai-native-workbench-architecture.md` | 布局/画布/状态引用→S-001~004、components；D9不作为已定规则 | 领域/传输/锁序归鲁班，历史关联待织序 |
| `docs/ai-native-workbench-design-supplement.md` | §5~9主线布局/状态/组件→S-001~004、tokens、components、quote偏差、accessibility；不存在的组件名不照抄；旧删除五Tab指令不执行 | 产品裁决优先；迁移/非功能归鲁班；复用product归档 |
| `docs/ai-native-workbench-requirements.html` | FR-01~05交互→S-001/002；打印分期→supporting；示意不作运行证据 | 产品契约优先；历史HTML归档保留原字节，旧路径仅在body内加UI导航 |
| `docs/architecture-and-tech-stack.md` | 端样式/复用断言→tokens.bindings/component-map；基底优先 | 技术全文由鲁班，不复制过时版本 |
| `docs/architecture.html` | 仅历史架构可视化，无本次屏幕替代 | 鲁班处理，不当UI运行证据 |
| `docs/casdoor-login-copy.md` | 登录文案→本文件登录段 | 外部配置神机另行授权，未改原文 |
| `docs/cli-and-agent-access.md` | 无独立UI替代；保留技术/运行/研究用途，主线呈现服从本层S/C引用 | 沿product/docs-ownership原归属，非本次可写层 |
| `docs/code-numbering-customization.md` | 设置/手工改码→本文件编号段；W-number映射 | 取号/并发/数据库由鲁班；旧admin落点已被Web事实替代 |
| `docs/contracts/WAN-237/README.md` | 无独立UI替代；保留技术/运行/研究用途，主线呈现服从本层S/C引用 | 沿product/docs-ownership原归属，非本次可写层 |
| `docs/contracts/WAN-237/WAN-237-shipment-contract.md` | 无独立UI替代；保留技术/运行/研究用途，主线呈现服从本层S/C引用 | 沿product/docs-ownership原归属，非本次可写层 |
| `docs/data-ownership.md` | 无独立UI替代；保留技术/运行/研究用途，主线呈现服从本层S/C引用 | 沿product/docs-ownership原归属，非本次可写层 |
| `docs/demo-tenant.md` | 无独立UI替代；保留技术/运行/研究用途，主线呈现服从本层S/C引用 | 沿product/docs-ownership原归属，非本次可写层 |
| `docs/development-guide.md` | UI组件/交互约束→system/platforms；G10审批用C-001覆盖 | 工程规范由鲁班；不恢复旧审批 |
| `docs/development-plan.md` | 桌面/移动UI任务边界→platforms，当前顺序以product roadmap为准 | 不把旧计划当实施授权；复用product归档 |
| `docs/e2e-acceptance.md` | 保留历史验收/视觉证据用途，非有效新UI规范，不作本次截图 | 包公维护历史；梓人仅参考 |
| `docs/environments.md` | 无独立UI替代；保留技术/运行/研究用途，主线呈现服从本层S/C引用 | 沿product/docs-ownership原归属，非本次可写层 |
| `docs/image-search.md` | 无独立UI替代；保留技术/运行/研究用途，主线呈现服从本层S/C引用 | 沿product/docs-ownership原归属，非本次可写层 |
| `docs/local-dev-storage.md` | 无独立UI替代；保留技术/运行/研究用途，主线呈现服从本层S/C引用 | 沿product/docs-ownership原归属，非本次可写层 |
| `docs/media-production-checklist.md` | 无独立UI替代；保留技术/运行/研究用途，主线呈现服从本层S/C引用 | 沿product/docs-ownership原归属，非本次可写层 |
| `docs/media-thumbnails.md` | 无独立UI替代；保留技术/运行/研究用途，主线呈现服从本层S/C引用 | 沿product/docs-ownership原归属，非本次可写层 |
| `docs/multi-tenant-selection.md` | §7选择/切换交互→本文件租户段与navigation | 会话/安全/端点由鲁班核对，旧ACTIVE限定不覆盖真实TenantChoice不可进入说明 |
| `docs/ocr-spike.md` | 无独立UI替代；保留技术/运行/研究用途，主线呈现服从本层S/C引用 | 沿product/docs-ownership原归属，非本次可写层 |
| `docs/product-design.md` | §5~9主线UI→platforms/S-001~004/system；旧审批卡不恢复；§8.6~7打印→supporting和D壳，§14控制面→admin偏差 | 商业/技术段归其他层；未列复杂页非本次完整覆盖；复用product归档 |
| `docs/receivable-events-v1.md` | 无独立UI替代；保留技术/运行/研究用途，主线呈现服从本层S/C引用 | 沿product/docs-ownership原归属，非本次可写层 |
| `docs/sample-card-p0b.md` | 预览/补齐/补打与样品独立入口→本文件样卡段、D壳 | 技术由鲁班；实机未验收 |
| `docs/screenshots/wan-183/README.md` | 保留历史验收/视觉证据用途，非有效新UI规范，不作本次截图 | 包公维护历史；梓人仅参考 |
| `docs/screenshots/wan-184/README.md` | 保留历史验收/视觉证据用途，非有效新UI规范，不作本次截图 | 包公维护历史；梓人仅参考 |
| `docs/screenshots/wan-185/README.md` | 保留历史验收/视觉证据用途，非有效新UI规范，不作本次截图 | 包公维护历史；梓人仅参考 |
| `docs/semantic-search.md` | 无独立UI替代；保留技术/运行/研究用途，主线呈现服从本层S/C引用 | 沿product/docs-ownership原归属，非本次可写层 |
| `docs/site-launch-runbook.md` | 无独立UI替代；保留技术/运行/研究用途，主线呈现服从本层S/C引用 | 沿product/docs-ownership原归属，非本次可写层 |
| `docs/t0-foundation.md` | 无独立UI替代；保留技术/运行/研究用途，主线呈现服从本层S/C引用 | 沿product/docs-ownership原归属，非本次可写层 |
| `docs/track-a-kernel.md` | 状态/权限呈现→S-002~004 | 内核与技术归鲁班；产品已归档 |
| `docs/track-b-agents.md` | 工具结果/失败呈现→S-001/002、states-and-recovery | Agent技术归鲁班，不恢复审批窗口 |
| `docs/track-e-quote-share.md` | 公开页和失效反馈→platforms/quote.md、F-001 | 接口/分享安全由鲁班；复用product归档 |
| `docs/track-f-platform-admin.md` | 控制面边界/复核呈现→platforms/admin.md | 控制面技术归鲁班；非本次完整管理屏 |
| `docs/track-g-print.md` | 预览/设备反馈→supporting、platforms/print-agent.md | 协议/渲染/设备归鲁班；非完整模板UI |

41来源集合保持；17份实际UI来源已插导航，复用16份既有归档，仅casdoor-login-copy新增UI原字节归档，见 [归档登记](archive.md)。其余24份技术/运行/研究/历史验收保持原用途。README中的旧3+1/审批文案也服从产品ADR与本层platforms，入口导航由织序协调。

当前全量消费架构目标约束，G-01~07状态以 [移交结论](proposals.md) 为准，非业务实现通过；已收编架构不再标为待WAN-248。
