# 织序 UI 全局验收报告 · web 桌面端（s-001 ~ s-015）

- 仓库：`/home/sjz/Codes/weave-order`
- 唯一视觉真相：`.final-state/ui/mockups/web/**`（本次**未修改** `.final-state` 下任何文件）
- 验收范围：`apps/web` 全量路由；只修跨页共享层（`apps/web/src/desktop-shell.tsx` / `apps/web/app/weave.css`），页面级问题退回对应 agent
- 验证环境：`node scripts/dev.mjs web api`（api 3000 / web 3001），演示身份 `dev:demo:demo`
- 视口：Playwright 1440×900；截图目录 `.screenshots/accept/`
- 本次是**验收**，不新增功能；共享层修复 5 项（§4），页面级差异 60+ 条列出（§5），不用「基本一致」结案。

---

## 1. 全量验证结果

### 1.1 类型检查

```
pnpm -r typecheck   → 18 个 workspace 全部 Done，退出码 0
```

`apps/web` / `apps/admin` / `apps/api` / `apps/platform-api` / `apps/mobile` / `apps/quote` / `apps/site` / `apps/cli` / `apps/print-agent` + `packages/{core,db,schema,shared,ui,notify,control-db,test-support}` 全部通过（`apps/site` 0 errors，仅 44 条 zod 废弃提示）。

### 1.2 测试

| workspace | 结果 |
| --- | --- |
| `apps/web` | **32 文件 / 193 用例 全绿**（`pnpm exec vitest run --testTimeout=30000`） |
| `apps/mobile` | 22 文件 / 149 用例 全绿 |
| `apps/admin` | 16 文件 / 138 用例 全绿 |
| `apps/platform-api` | 14 文件 / 119 用例 全绿（单独跑） |
| `packages/schema` | 31 文件 全绿 |
| `packages/ui` | 4 文件 全绿 |
| `packages/core` | 5 文件 全绿 |
| `apps/quote` | 3 文件 全绿 |
| `packages/notify` / `apps/cli` | 各 1 文件 全绿 |
| `apps/api` | 全量并行 **1312/1317 通过，5 个失败**；把这 5 个所在文件单独重跑 **52/52 全绿** |

**`apps/api` 的 5 个失败是并行资源争用，不是真实回归**，证据：

- 失败文件：`agent-tools.integration` / `agent-turn.integration` / `sample-card.integration` / `s3-semantic.integration` / `s4-image-search.integration`，报错全是 `Test timed out`（S3、图像向量检索、A4 PDF 生成、DB 集成同时抢资源）。
- 单独重跑这 5 个文件：**52/52 全绿**（耗时 48.7s，s3/s4 各 46s / 32s，单独跑时余量充足）。
- `apps/platform-api` 在全量 `pnpm test` 并行下有 2 个同样的超时，单独重跑 **11/11 全绿**（4.9s）。
- 本次改动只在 `apps/web`，`apps/api` 一个字节没动。

> 结论：**全仓没有真实测试失败**。但这是**验收发现的环境问题**：全量 `pnpm test` 并行跑会让 DB/S3/向量检索类集成用例假超时。需要 CI 上给这几组串行化或放宽 `testTimeout`，否则 nightly 会持续飘红。

### 1.3 服务状态（验收当时的坑）

接手时 **web 3001 假死**（`/login` 直接超时）、**api 3000 根本没在监听**。`node scripts/dev.mjs web api` 的编排进程已死、只剩孤儿 `next dev`。杀掉重建后：

```
✔ api 就绪（3.1s）http://localhost:3000
✔ web 就绪（7.6s）http://localhost:3001
```

---

## 2. 截图清单

### 2.1 效果图对照稿（把冻结效果图渲染成 PNG，逐像素比对用）

`.screenshots/accept/mock/` 下 14 张：`s-001-input-capture` / `s-002-quote-workspace` / `s-003-order-progress` / `s-004-shipment-prep` / `s-005-workbench` / `s-006-items` / `s-007-customers` / `s-008-samples` / `s-009-resources` / `s-010-receivables` / `s-012-xiaozhi` / `s-013-settings-members` / `s-014-settings-fields` / `s-015-settings-data`

### 2.2 当前实现（1440×900，全量 16 路由 + 2 个交互态）

| 截图 | 路由 | 对照效果图 |
| --- | --- | --- |
| `.screenshots/accept/01-workbench.png` | `/workbench` | s-005-workbench |
| `.screenshots/accept/02-inbound.png` | `/inbound` | s-001-input-capture |
| `.screenshots/accept/03-items.png` | `/items` | s-006-items |
| `.screenshots/accept/03b-items-selected.png` | `/items`（点选第一条后） | s-006-items 右栏选中态 |
| `.screenshots/accept/04-item-detail.png` | `/items/{id}` | s-006-items 右栏 |
| `.screenshots/accept/04b-quote-workspace.png` | `/items/{id}/quotes/{qid}` | s-002-quote-workspace |
| `.screenshots/accept/05-customers.png` | `/panorama/customers` | s-007-customers |
| `.screenshots/accept/06-customer-detail.png` | `/panorama/customers/{id}` | s-007-customers 右栏 |
| `.screenshots/accept/07-samples.png` | `/panorama/samples` | s-008-samples |
| `.screenshots/accept/07b-samples-drawer.png` | `/panorama/samples`（开样品抽屉） | s-008-samples 抽屉态 |
| `.screenshots/accept/08-quotes.png` | `/panorama/quotes` | **无专属效果图** |
| `.screenshots/accept/09-orders.png` | `/panorama/orders` | **无专属效果图**（s-003 是订单详情） |
| `.screenshots/accept/10-order-detail.png` | `/panorama/orders/{id}` | s-003-order-progress |
| `.screenshots/accept/11-shipping.png` | `/shipping/{orderId}` | s-004-shipment-prep |
| `.screenshots/accept/12-resources.png` | `/resources` | s-009-resources |
| `.screenshots/accept/13-resource-templates.png` | `/resources/templates` | s-009-resources（模板无独立稿） |
| `.screenshots/accept/14-receivables.png` | `/panorama/receivables` | s-010-receivables |
| `.screenshots/accept/15-settings.png` | `/settings` | s-013-settings-members |
| `.screenshots/accept/16-xiaozhi.png` | `/xiaozhi` | s-012-xiaozhi |

采集脚本（临时文件，未入库）：`.accept-capture.mjs` / `.accept-extra.mjs` / `.accept-drawer.mjs` / `.accept-metrics.mjs` / `.accept-grid.mjs`。

### 2.3 路由 ↔ 效果图对应关系的一处修正

任务清单把 `/items/[id]` 对到 s-002 是**错的**：s-002 是**报价工作台**，实现里在 `/items/[id]/quotes/{quoteId}`；`/items/[id]` 是**事项详情**，对应的是 s-006 右栏的选中态。本报告已按实际对应关系比对，并补截了 `04b-quote-workspace.png`。

---

## 3. PASS / FAIL 清单

度量口径：两侧用**同一段脚本**测量（`.accept-metrics.mjs`），直接相减，不靠肉眼。

**共享外壳全部 PASS（16/16 路由）**

| 度量 | 效果图 | 实现 | 结论 |
| --- | --- | --- | --- |
| 顶栏高 | 56px | 56px | ✅ |
| 侧栏宽 | 218px | 218px | ✅ |
| 主区宽 | 1222px | 1222px | ✅ |
| 正文字号 | 13.5px | 13.5px | ✅ |
| 卡片圆角 | 12px | 12px | ✅ |
| 主按钮高 | 34px | 34px | ✅ |
| 次按钮高 | 28px | 28px | ✅ |
| 表头字号 | 10.5px | 10.5px | ✅ |

### 3.1 逐屏结论

| # | 路由 | 对照稿 | 外壳 | 内容栅格 | 表格行高 | 结论 | 剩余差异数 |
| --- | --- | --- | --- | --- | --- | --- | --- |
| 01 | `/workbench` | s-005 | ✅ | ✅ 812/348 | ✅ 31 vs 32 | **PASS（1px 内容差）** | 9 |
| 02 | `/inbound` | s-001 | ✅ | ❌ 无栅格 | n/a | **FAIL（页面级）** | 8 |
| 03 | `/items` | s-006 | ✅ | ❌ 380/1fr | n/a | **FAIL（页面级）** | 4 |
| 04 | `/items/{id}` | s-006 右栏 | ✅ | ❌ 无栅格 | n/a | **FAIL（页面级）** | 5 |
| 04b | `/items/{id}/quotes/{qid}` | s-002 | ✅ | ❌ 368/16 | n/a | **FAIL（页面级）** | 8 |
| 05 | `/panorama/customers` | s-007 | ✅ | ✅ 812/348 | ✅ 50 | **PASS（内容差）** | 9 |
| 06 | `/panorama/customers/{id}` | s-007 右栏 | ✅ | ❌ 无栅格 | ❌ 无表格 | **FAIL（页面级）** | 3 |
| 07 | `/panorama/samples` | s-008 | ✅ | n/a 图墙 | n/a | **PASS（数据差）** | 6 |
| 07b | 样品抽屉 | s-008 抽屉 | ✅ | ✅ 452px 抽屉 | n/a | **PASS（几何完全一致）** | 3 |
| 08 | `/panorama/quotes` | **无** | ✅ | ❌ 未用共享卡 | n/a | **无对照稿** | 4 |
| 09 | `/panorama/orders` | **无** | ✅ | ❌ 未用共享卡 | n/a | **无对照稿** | 4 |
| 10 | `/panorama/orders/{id}` | s-003 | ✅ | ❌ 368/16 | n/a | **PASS（页面级小差）** | 6 |
| 11 | `/shipping/{id}` | s-004 | ✅ | ❌ 372/14 | n/a | **PASS（页面级小差）** | 10 |
| 12 | `/resources` | s-009 | ✅ | ✅ 740/420 | n/a | **PASS（度量全一致）** | 6 |
| 13 | `/resources/templates` | s-009 | ✅ | n/a | n/a | **无独立稿** | 3 |
| 14 | `/panorama/receivables` | s-010 | ✅ | ✅ 812/348 | ✅ 49 | **PASS（内容差）** | 4 |
| 15 | `/settings` | s-013 | ✅ | ❌ 604 vs 820 | ❌ 51 vs 49 | **FAIL（页面级）** | 7 |
| 16 | `/xiaozhi` | s-012 | ✅ | ❌ 三列 | n/a | **FAIL（页面级，最大差）** | 8 |

### 3.2 各屏差异明细（截图逐张比对后的原文）

**01 `/workbench`（s-005）** — `.screenshots/accept/01-workbench.png`
1. 顶栏缺 mock 的演示态切换器（`演示 / 今日 / 新租户 / 只读 / 说明`）——效果图演示工具条，非产品功能。
2. 「小织在做」行缺进度条与「催销 / 补字段」行内按钮。
3. 「等你决定」行缺原建议价删除线与差异说明（`低于建议 5.0%`）。
4. 「今天」卡三项数字口径不同（效果图 识别12/起草6/待决定3，实现 完成0/待决定86/客户100）——数据量不同。
5. 「最近动态」右侧标签是「人工完成 / 里程碑」，效果图是 `#ABF2` / `审计` / `失败` 这类单据号。
6. 页头「打印中心」缺「2 待打」计数 badge。
7. 侧栏底部文案「连接 · 默认演示租户」，效果图是「生产环境 · 云锦纺织」。
8. 右下角多出 dev 身份浮标「身份: 织 小织」（`persona-bar.tsx`，dev 功能，mockup 是静态稿没有）。
9. 表格行高 31px vs 效果图 32px（单元格两行内容造成的 1px 差）。

**02 `/inbound`（s-001）** — `.screenshots/accept/02-inbound.png`
1. **效果图是已提交态，实现是空输入态**：原文卡是输入框 + 拖拽上传区，截图没有微信原文引用块与原件缩略图。
2. 识别字段卡是空的（效果图 6 行 + 逐行来源徽章 + 每行「我理解的是[报价]」纠正下拉）。
3. 匹配客户卡空态（效果图 2 个候选 + radio + 「存在歧义,需人工选择,不默认第一项」）。
4. 上下文卡空态（效果图 3 个可删 chip）。
5. 缺项卡空态（效果图 3 项：客户/样品/数量）。
6. 接续目标显示「未关联」，效果图有客户名 + 「报价 尚未创建」。
7. 底部动作条左文与右按钮文案不同（实现「⌘/Ctrl+Enter 提交…」+「发给小织」，效果图「最小集 2/3 先选定客户」+「继续到报价」）。
8. 栅格：效果图 786/368，实现未用共享 `.wx-content`。

**03 `/items`（s-006）** — `.screenshots/accept/03-items.png`、`.screenshots/accept/03b-items-selected.png`
1. 栅格：效果图左列固定 380px + 右列 1fr；实现用自己的 CSS Module 栅格（左列 ~377px）。
2. 右栏缺「事项详情 / 报价 / 状态记录」三卡（`03b` 选中态里详情与状态记录已有，报价卡是空态「尚未报价」）。
3. 缺底部动作条「完成事项 / 关闭事项 / 撤销状态变更 42s」+「完成需存在已确认报价,完成后只读」。
4. 列表项公司名是测试种子名（时间线客户 / 事项客户），效果图是真实公司名。

**04 `/items/{id}`** — `.screenshots/accept/04-item-detail.png`
1. **面包屑显示 UUID**（`事项 / 72faf63e-b4e7-4097-8be3-9fed073458e4`），效果图是业务单号。
2. 报价卡空态（该事项无报价）。
3. 事项详情卡多一行「来源 —」。
4. 多一个「关联订单」卡。
5. 底部动作条文案不同（实现「标记完成 / 关闭事项 / 回到处理中」，效果图「完成事项 / 关闭事项 / 撤销状态变更」+ 右侧说明）。

**04b 报价工作台（s-002）** — `.screenshots/accept/04b-quote-workspace.png`
1. 栅格 368/16 未落地。
2. 面包屑用 UUID（页头 meta 里已有 `BJ261208-0498` 但没进面包屑）。
3. 报价明细卡字段：效果图 客户/联系人/**交期**/币种，实现 客户/联系人/**有效期至**/币种 —— `QuoteDraft` 无交期字段。
4. 金额层级：效果图 小计/**税额 13%**/**含税合计**，实现 小计/**合计** —— schema 无税额字段。
5. 卡头右侧文案：效果图「单价不含税 · 含税另计」，实现「单价不改 金额由内核重算」。
6. 本次单价行缺原建议价对比（效果图 `原 ¥28.00 +12.5%` +「按建议价」）。
7. 依据卡缺顶部**客户原话引用块**（微信引用 + 时间）。
8. 风险卡只有 2 项（毛利/有效期），效果图 4 项（另含起订量、高于建议价）；审计卡只有 1 条且动作为「生成了报价草稿」，效果图是「改价 ¥28.00→¥31.50」这类粒度。

**05 `/panorama/customers`（s-007）** — `.screenshots/accept/05-customers.png`
1. **默认筛选是「负责人: 我的」**（badge 显示「我的客户 90 家」），效果图是「全部 8 家」。
2. 筛选条多一个「管理等级」链接。
3. 表格：未决报价全 0、应收余额全「— / 已结清」、等级全「常规」——效果图有真实金额、逾期红字、A/B/C 三级。
4. 右栏客户全景：「最近往来 11-29 22:59」而不是效果图「客户自 2019 年合作」（读模型无合作起始年）。
5. 联系人 0 位（效果图 2 位带头像/职务/电话/邮箱）。
6. 4 个 mini-stat 全 0。
7. 动作组 5 个但多了「录入客户回复」（既有功能入口）。
8. 右下角多出 dev 身份浮标。

**06 `/panorama/customers/{id}`** — `.screenshots/accept/06-customer-detail.png`
1. 页面标题是「客户全景」，效果图侧栏是「客户 / 客户全景」，且客户全景卡在**列表页右栏**才有完整形态（详情页是另一套）。
2. 「客户上下文」卡 6 项全「未记录」——无数据。
3. 动作组按钮排布 2+2+1（实现）vs 效果图 5 个一行。

**07 `/panorama/samples`（s-008）** — `.screenshots/accept/07-samples.png`
1. 图片占位是灰斜线「待补图 / 点击可补图」，效果图是彩色织纹渐变（库里 38 559 个样品都没图片）。
2. 卡片规格行「规格未填」，效果图「100% 棉·220 g/m²·150 cm」。
3. 缺右上角「N 张图」角标。
4. 没有「草稿」状态卡。
5. 底部「还有 38531 个，加载更多」浮条是实现自带的分页提示，效果图没有。
6. 图墙行高固定 288px（效果图 `1fr` 随视口伸缩，1440×900 下约 308px）。

**07b 样品抽屉** — `.screenshots/accept/07b-samples-drawer.png`
**几何完全一致**：实测 `{x: 988, w: 452, h: 844}`，与效果图 `{x:988, y:56, w:452, h:844}` 相同。
1. 缩略图是「待补图」占位（数据）。
2. 价格阶梯「按打印量升序 · 最多 10 档」缺行（数据）。
3. 规则脚注被抽屉底部裁切（效果图同）。

**08 `/panorama/quotes`** — `.screenshots/accept/08-quotes.png` — **无对照效果图**
1. 页面**没有用共享卡**（`.wx-card` 命中 0），统计卡/表格是裸 Tailwind，`.wx-table` 也没用上。
2. 页头是「报价 / 报价工作台」两行，不是效果图的 eyebrow + h1 + badge + meta 结构。
3. 表格行高 64px（无对照稿）。

**09 `/panorama/orders`** — `.screenshots/accept/09-orders.png` — **无对照效果图**（s-003 是订单详情）
1. 同样没有用共享卡与 `.wx-table`。
2. 页头「← 回全景 / 报价与订单」结构与效果图的 `.pagehead` 不一致。
3. 表格行高 58px。
4. 统计卡是 4 张裸盒子，没有共享卡的描边/阴影。

**10 `/panorama/orders/{id}`（s-003）** — `.screenshots/accept/10-order-detail.png` — **本页对齐度最高**
1. 栅格 368/16 未落地。
2. 订单摘要卡：实现多了「联系人」行、少了「业务员」行；多一行「订单金额 ¥21,450.00」。
3. 多一个「关联单据」卡。
4. 「异常」卡形态不同：效果图是红色高亮卡带「核对行 3」按钮，实现是白色「无 / 未发现超发或负值」。
5. 面包屑缺订单号（`资源 / 订单` → 现已修成 `工作台 / 订单`，单号仍缺）。
6. 发货单卡只有 1 张草稿（效果图 4 张含 SHIPPED / CANCELLED 各态）。

**11 `/shipping/{id}`（s-004）** — `.screenshots/accept/11-shipping.png`
1. 栅格 372/14 未落地。
2. **面包屑用 UUID**（`发货 / 295fa829-c685-4205-9d94-5bec11bfabbc`），效果图是「工作台 / 订单 / SO-… / 发货 / SH-…」。
3. 页头动作缺「保存草稿」「取消发货单」（只有「确认发货 / 返回订单」）。
4. 箱记录多一整行操作（箱号下拉 + 补打原因下拉 +「补打箱噪」+ 作废）。
5. 打印记录卡结构不同：实现多了「拣货单/箱读/箱/发货单」子表与「一键打印 / 打开打印队列」按钮。
6. 本单校验第 3 项文案不同（实现「差异已核对·可领取打印 / 无差异·可打印」）。
7. 多出「订单还有可建量 850 米」提示条 +「新建下一张发货单」按钮。
8. 多出一个「扫码」卡。
9. 审计卡 13 条全是 `web-approver 打印箱噪`，效果图是 3 条人工动作。
10. 状态流转卡底部文案不同。

**12 `/resources`（s-009）** — `.screenshots/accept/12-resources.png` — **度量全部一致（唯一一屏）**
1. 草稿确认卡是**报价**草稿（效果图是客户草稿 + 名片原件行）。
2. 「确认可用」按钮是禁用态 + 「执行器未接入,暂不可执行」——效果图是可点蓝按钮。
3. 原件与出处卡只有 1 条（效果图 2 条带文件大小）。
4. 品类分布的类目名被截断成「针织-mw…」。
5. 客户等级枚举不同（效果图 A级/B级/C级/未分级，实现 常规/VIP/新客/沉睡）。
6. 统计卡副文不同（「按当前数据范围」vs「本月新增 4」）。

**13 `/resources/templates`** — `.screenshots/accept/13-resource-templates.png` — 无独立效果图
1. 面包屑现为「工作台 / 模板」。
2. 页头徽章「系统 10 · 公司 5」与 mock 口径不同。
3. 模板卡是 3 列网格，效果图 s-009 没有这一屏。

**14 `/panorama/receivables`（s-010）** — `.screenshots/accept/14-receivables.png`
1. **回款行的单号是 36 位 UUID**（`c9d3a965-5729-4b11-bafd-5292a32…`），效果图是 `RC-20261022-0041` 业务单号 —— UUID 泄进了业务界面。
2. 面包屑现为「客户 / 应收」，缺中间的**客户名**（效果图「客户 / 苏州云锦服饰 / 应收」）。
3. 对账口径卡 3 行实现带 `▪` 项目符号，效果图是纯文字段落。
4. 多一个「加载更多」按钮。

**15 `/settings`（s-013）** — `.screenshots/accept/15-settings.png` — **结构差最大的一屏**
1. **实现多了一层左侧子页导航**（186px 宽的「成员与权限 / 字段与编号 / 数据与安全」），把内容区第一列从效果图的 820px 压到 604px（**216px 差**）。
2. 右栏多出整张「能力矩阵（只读）」卡（18 个能力 × 7 角色），效果图没有。
3. 页头右上角缺「邀请成员」按钮（效果图有）和「角色固定 7 种」提示。
4. 成员表缺「最近活跃」与「操作（调整）」两列。
5. 角色显示成「badge + 中文名」两段（OWNER 负责人），效果图是纯 chip。
6. 表格行高 51 vs 49。
7. 面包屑只有「设置」，效果图是「设置 / 成员与权限」（tab 是客户端状态，外壳拿不到）。

**16 `/xiaozhi`（s-012）** — `.screenshots/accept/16-xiaozhi.png` — **对齐度最差的一屏**
1. **没有页头**：效果图是 eyebrow「小织 · 专家会话与确认卡」+ h1「小织」+ badge「1 张确认卡待批准」+ meta「林可·OWNER · 数据范围 全部 · 6 个会话 · SESS-251204-018」，实现换成一张「小织在值守 / 会话只属于你…」横条卡。
2. **三列布局完全不同**：效果图 `.content.xz3` = 216px 会话列表 / 1fr 对话区 / 308px 会话上下文 + 确认卡（gap 12）；实现是上下堆叠（客户留言卡 → 最近说过的对话 → 底部两列空态）。
3. **没有会话列表**（效果图按今天/昨天分组 + 状态 pill + 时间），实现是「最近说过的对话」平铺列表。
4. **没有对话区**（效果图有消息流、工具轨迹、理解卡、输入框 + 发送 + 附件），实现是「还没有选中的会话」空态。
5. **没有「会话上下文」卡**（客户/样品/报价/事项 4 行 + 已挂载工具 6 个 + 本月 AI credits 82/500）。
6. **没有「确认卡」**（效果图右下的「批准并执行 / 转交 / 拒绝」+ 动作 / 所需能力 / 金额影响）。
7. 「客户留言」卡是空态说明，效果图是「2 条待处理」+ segmented（待处理/全部已处理/读取失败）。
8. 「可用工具 (98)」清单位置不同（实现左下 vs 效果图右侧「已挂载工具 6 / 6 前权限 41」）。

---

## 4. 本次修的共享层问题（5 项，全部在 `desktop-shell.tsx` / `weave.css`）

### 4.1 侧栏 `<aside>` → `<nav>`：修掉 5 个 e2e 的 strict-mode 回归

**问题**：共享外壳把侧栏从 `<nav>` 改成了 `<aside class="wx-sidebar">`，而样品抽屉 `apps/web/src/sample-drawer.tsx:127` 本身也是 `<aside aria-label="样品详情">`。于是 `page.locator("aside")` 命中 **2 个**元素，Playwright strict mode 直接报错。影响：

- `e2e/specs/desktop/sample-detail.spec.ts:23`
- `e2e/specs/desktop/sample-shipments.spec.ts:33`
- `e2e/specs/desktop/media-status.spec.ts:69` 与 `:114`
- `e2e/specs/desktop/sample-label-print.spec.ts:130`
- `e2e/specs/desktop/sample-detail.spec.ts:102`

**修法**：侧栏改回 `<nav className="wx-sidebar" aria-label="主导航">`（HEAD 里本来就是 `<nav>`）。导航用 `<nav>` 语义也正确。

**验证**：开样品抽屉后实测 `aside` 命中数 = **1**（`["样品详情"]`），`locator("aside").count() = 1` → strict mode 通过。

### 4.2 内容栅格列间距 `.wx-content` gap 16px → 14px

效果图 `_shared/app.css` 基座是 `gap: 14px`；实现写死 16px。修后 `/workbench`、`/panorama/customers`、`/panorama/receivables` 三屏的第一列宽度从 806px 变成 **812px，与效果图完全一致**；`/resources` 从 736 → **740px**，该屏**全部度量一致**。

### 4.3 主区留白按屏分档（`.wx-main` 基线 + 变体）

效果图基座 `.main { padding: 12px 24px 10px }`，只有输入 / 报价 / 订单详情 / 发货准备 4 屏覆写成 `12px 26px 8px`（发货准备再收 2px）。实现原来全局一刀切 `12px 26px 8px`。

修法（`weave.css`）：

```css
.wx-main            { padding: 12px 24px 10px; }   /* 基座 = 效果图基座 */
.wx-main--bleed     { padding: 12px 26px 8px; }    /* 输入 / 报价 / 订单详情 */
.wx-main--bleed-tight { padding: 12px 26px 6px; }  /* 发货准备 */
```

挂载在 `desktop-shell.tsx`（用 `usePathname()`，页面文件不用改）：

```ts
const MAIN_VARIANTS = [
  { match: /^\/inbound/,                    cls: "wx-main--bleed" },
  { match: /^\/items\/[^/]+\/quotes\//,    cls: "wx-main--bleed" },
  { match: /^\/panorama\/orders\/[^/]+/,    cls: "wx-main--bleed" },
  { match: /^\/shipping\//,                cls: "wx-main--bleed-tight" },
  { match: /^\/workbench/,                 cls: "wx-main--compact" },
];
```

### 4.4 工作台表格紧凑化（行高 36px → 31px）

效果图 s-005 用 `.main-compact .table th/td { padding: 6px 10px }`，实现没有这条，`/workbench` 的表头内边距是 7px 12px、行高 36px。修后 6px 10px、行高 31px（效果图 32px，差 1px 来自单元格第二行内容高度）。

### 4.5 面包屑根标签与层级对齐效果图

效果图的 `data-crumb` 明确规定资源类页面挂在**「工作台」**下（不是「资源」）。实现原来一律「资源 / X」，且单段路由（`/items`、`/xiaozhi`、`/inbound`）丢了子项。

修后逐路由实测（`/items` 等 16 条全覆盖）：

| 路由 | 修后 | 效果图 | |
| --- | --- | --- | --- |
| `/workbench` | 工作台 | 工作台 | ✅ |
| `/inbound` | 工作台 / 输入 | 工作台 / 输入 | ✅ |
| `/items` | 工作台 / 事项 | 工作台 / 事项 | ✅ |
| `/panorama/customers` | 工作台 / 客户 | 工作台 / 客户 | ✅ |
| `/panorama/samples` | 工作台 / 样品 | 工作台 / 样品 | ✅ |
| `/panorama/quotes` | 工作台 / 报价 | — | ✅ |
| `/panorama/orders` | 工作台 / 订单 | 工作台 / 订单 | ✅ |
| `/resources` | 工作台 / 资源概览 | 工作台 / 资源概览 | ✅ |
| `/resources/templates` | 工作台 / 模板 | — | ✅ |
| `/panorama/receivables` | 客户 / 应收 | 客户 / 客户名 / 应收 | ⚠️ 缺客户名 |
| `/xiaozhi` | 工作台 / 小织 | 工作台 / 小织 | ✅ |
| `/settings` | 设置 | 设置 / 成员与权限 | ⚠️ 缺 tab 名 |
| `/items/{id}` | 工作台 / 事项 | 工作台 / 事项 / 事项号 | ⚠️ 缺单号 |
| `/panorama/orders/{id}` | 工作台 / 订单 | 工作台 / 订单 / 订单号 | ⚠️ 缺单号 |
| `/shipping/{id}` | 工作台 / 订单 / 发货 | 工作台 / 订单 / 订单号 / 发货 / 发货单号 | ⚠️ 缺 2 个单号 |

---

## 5. 仍未对齐的项（逐条，不用「基本一致」结案）

### 5.1 退回对应 agent 的页面级问题（按严重度排序）

| 严重度 | 归属 | 问题 | 截图 |
| --- | --- | --- | --- |
| **阻断** | 小织页 | 整页结构未做：缺页头、缺三列栅格、缺会话列表、缺对话区、缺会话上下文卡、缺确认卡 | `16-xiaozhi.png` |
| **阻断** | 设置页 | 多出左侧子页导航（186px）把主列压到 604px（效果图 820px）；多出「能力矩阵」整卡；缺页头「邀请成员」按钮 | `15-settings.png` |
| **高** | 报价工作台 | 栅格 368/16 未落地；缺交期字段、缺税额层级、缺依据卡的客户原话引用块、风险卡少 2 项 | `04b-quote-workspace.png` |
| **高** | 输入页 | 整页是空输入态，效果图是已提交态：识别字段 6 行 + 候选客户 radio + 上下文 chip + 缺项 3 项都没实现 | `02-inbound.png` |
| **高** | 发货准备 | 面包屑用 UUID；缺「保存草稿 / 取消发货单」；多了「扫码」整卡与箱记录补打行 | `11-shipping.png` |
| **高** | 应收页 | **回款行单号是 36 位 UUID**（应为 `RC-20261022-0041` 这类业务单号） | `14-receivables.png` |
| **中** | 事项详情 | 面包屑用 UUID；多出「关联订单」卡与「来源」行；底部动作条文案不同 | `04-item-detail.png` |
| **中** | 客户列表 | 默认筛选是「我的」而非「全部」；未决报价/应收余额/等级三列全是空值 | `05-customers.png` |
| **中** | 报价列表 | 完全没走共享卡与 `.wx-table`，页头结构也不是 `.pagehead` | `08-quotes.png` |
| **中** | 订单列表 | 同上；4 张统计卡是裸盒子，没有共享卡描边/阴影 | `09-orders.png` |
| **中** | 事项列表 | 栅格左列 380px 未落地；缺底部动作条 | `03-items.png` |
| **低** | 样品页 | 图墙行高固定 288px（效果图 1fr）；多「加载更多」浮条 | `07-samples.png` |
| **低** | 工作台 | 「小织在做」缺进度条与行内按钮；「等你决定」缺原建议价对比 | `01-workbench.png` |

### 5.2 效果图带、实现没有的演示控件（非产品功能，但影响逐像素比对）

1. 顶栏的演示态切换器（s-001 `演示/待决定/待补充/完成`、s-002 `演示/改价/确认/审计`、s-003 `演示/部分发货/全部发货/只读`、s-004 `演示/准备中/已确认/已取消`、s-005 `演示/今日/新租户/只读/说明`、s-007 `演示/全部客户/我的客户/VIEWER 脱敏`、s-009 `演示/待确认/冲突未处理/已占用`、s-010 `演示/逾期/本月到期/已结清`、s-012 `演示/确认卡待批准/已批准执行中/执行器未接入`、s-013 `演示/成员/邀请成员/角色权限`）——每张效果图顶栏右上都有，是 mockup 的演示工具条。
2. 右下角「说明 / 身份: 织 小织」浮标——效果图右下是「说明」胶囊；实现右下是 dev 身份切换浮标（`persona-bar.tsx`），功能不同。

### 5.3 结构性缺口（效果图有、实现的数据模型里没有）

1. **打印页数 / 意图次数**：s-002、s-004 效果图有「打印 1,240 页」「意图 320 次」，实现不可得（不采集）。
2. **税额**：s-002 报价工作台有税额 13% 与含税合计，`QuoteDraft` 无税字段。
3. **交期**：s-002 报价明细有「交期 2026-01-15」，`QuoteDraft` 无交期字段。
4. **客户合作起始年**：s-007 客户全景有「客户自 2019 年合作」，读模型只有 `lastContactAt`。
5. **回款业务单号**：s-010 有 `RC-20261022-0041`，实现只有 UUID。
6. **事项/订单/发货单业务单号**：s-002 `BJ251203-0001`、s-003 `SO-251128-0003`、s-004 `SH-251203-0002`，实现面包屑用 UUID。

### 5.4 环境与流程类

1. **全量 `pnpm test` 并行会假超时**：apps/api 5 个、apps/platform-api 2 个集成用例在并行下 20s 超时，单独跑全绿。建议 CI 对 DB/S3/向量检索组串行化或放宽 `testTimeout`。
2. **dev 编排进程会死**：验收开始时 web 3001 假死、api 3000 没监听，`scripts/dev.mjs` 编排进程已退出只剩孤儿 `next dev`；需要 `scripts/dev.mjs` 自己兜底或加看门狗。
3. **e2e 本机没跑**：需要 `next build` 生产构建 + 3100/3101 独立端口 + 种子数据，本次未执行整套 e2e；只验证了 5 个受影响的 `locator("aside")` 用例现在 strict mode 不再命中 2 个元素。
4. **演示库数据质量**：本机库里客户/样品/订单大量是测试种子名（发货数量口径客户、时间线客户、事项客户）与 slug 单号（SO-GATES-O-mxeui9e0-5bq04f），与效果图里的真实公司名/单号无法一一对应，逐屏比对时需按「结构对齐、数据不对齐」区分。

---

## 6. 改动文件

| 文件 | 变更 |
| --- | --- |
| `apps/web/src/desktop-shell.tsx` | 侧栏 `<aside>` → `<nav>`（修 e2e strict mode 回归）；面包屑根标签与层级按 `data-crumb` 对齐；新增 `MAIN_VARIANTS` / `mainClassFor()` 按路由给 `<main>` 挂留白与紧凑变体 |
| `apps/web/app/weave.css` | `.wx-main` 基座改 `12px 24px 10px` 并新增 `--bleed` / `--bleed-tight` / `--compact` 变体；`.wx-content` gap 16px → 14px；新增工作台紧凑表格规则 |

**未改动任何测试文件，未改动 `.final-state/**`，未触碰 `apps/web` 之外的任何 workspace。**

复现命令：

```bash
export PATH="$HOME/.nvm/versions/node/v22.23.4/bin:$PATH"
cd apps/web && pnpm exec tsc --noEmit && pnpm exec vitest run --testTimeout=30000
cd /home/sjz/Codes/weave-order && node .accept-capture.mjs && node .accept-extra.mjs
node .accept-metrics.mjs   # 同一套度量代码量「实现」与「效果图」并相减
```
