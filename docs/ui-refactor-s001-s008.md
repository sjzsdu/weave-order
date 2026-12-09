# 织序 UI 执行报告 · s-001 / s-002 / s-007 / s-008

- 仓库：`/home/sjz/Codes/weave-order`
- 唯一视觉真相：`.final-state/ui/mockups/web/**`（本次**未修改** `.final-state` 下任何文件）
- 验证环境：`node scripts/dev.mjs web api`（web 3001 / api 3000），演示租户 dev:demo:demo
- 视口：Playwright 1440×900；截图目录 `.screenshots/`

---

## 1. 改了哪些文件

### 1.1 本任务范围内（用户指定清单）

| 文件 | 变更 | 对照效果图 |
| --- | --- | --- |
| `apps/web/src/inbound-composer.tsx` | 重排理解态结构（页头 / 原文与原件 / 识别字段 / 出处与置信 / 底部动作条；右列匹配客户、上下文、缺项、接续目标） | s-001 |
| `apps/web/src/inbound-composer.module.css` | 新建：从效果图复制规则并改类名 | s-001 |
| `apps/web/app/(desktop)/inbound/page.tsx` | 去掉 `max-w-3xl` 窄容器，改由组件自己排版；补 `submitter` | s-001 |
| `apps/web/src/quote-workbench.tsx` | 重排工作台（页头 / 报价明细 / 本次改价 / 审计；右列依据、风险、确认记录） | s-002 |
| `apps/web/src/quote-workbench.module.css` | 新建 | s-002 |
| `apps/web/src/customer-360.tsx` | 重写客户全景面板（页头信息、2×2 mini-stat、联系人、动态时间线、动作网格、权限提示、脚注） | s-007 |
| `apps/web/src/customer-360.module.css` | 新建 | s-007 |
| `apps/web/app/(desktop)/panorama/customers/page.tsx` | 重排客户列表页（页头 / 工具条 / 稠密表格 / 右列全景） | s-007 |
| `apps/web/app/(desktop)/panorama/customers/customers.module.css` | 新建 | s-007 |
| `apps/web/app/(desktop)/panorama/customers/[id]/page.tsx` | 重排为「页头 + 客户全景 + 客户上下文」两列 | s-007 |
| `apps/web/app/(desktop)/panorama/customers/[id]/customer-detail.module.css` | 新建 | s-007 |
| `apps/web/app/(desktop)/panorama/customers/[id]/review/page.tsx` | 改为共用审阅页外壳 | s-007/s-008 风格 |
| `apps/web/app/(desktop)/panorama/samples/page.tsx` | 重排样品图墙（页头 / 筛选条 / 4 列图墙 / 滚动加载） | s-008 |
| `apps/web/app/(desktop)/panorama/samples/samples.module.css` | 新建 | s-008 |
| `apps/web/app/(desktop)/panorama/samples/[id]/review/page.tsx` | 改为共用审阅页外壳 | s-008 风格 |
| `apps/web/app/(desktop)/panorama/resource-review-panel.tsx` | 新建：审阅页外壳（页头 + ResourceReview） | s-007/s-008 风格 |
| `apps/web/app/(desktop)/panorama/review.module.css` | 新建：审阅页样式（含对 ResourceReview 内部的 `:global` 覆写） | s-007/s-008 风格 |

### 1.2 超出用户清单的两个文件（**需要确认**）

| 文件 | 变更 | 原因 |
| --- | --- | --- |
| `apps/web/src/sample-drawer.tsx` + `apps/web/src/sample-drawer.module.css`（新建） | 样品详情抽屉改成 s-008 右侧 452px 抽屉形态：抽屉头（编号为主标题 + 品名·品类·颜色 + 状态徽章 + 「编号写入后不变」）、图片区（4 列缩略图 + 主图标记）、规格 kv 表、价格阶梯（新增「与底线差」列）、规则脚注、底部动作条（归档 / 编辑 / 建寄样单 / 打印标签 / 新建报价单） | s-008 效果图标题就是「样品 · **图墙与抽屉**」，抽屉占屏 1/3；`sample-drawer.tsx` 只被 `panorama/samples/page.tsx`（本次负责文件）引用，不影响其它 agent 的页面 |
| `e2e/specs/desktop/gallery-layout.spec.ts` | 只改列数断点期望：桌面 5 列 → **4 列**（跟随 s-008 的 `.wall { grid-template-columns: repeat(4, …) }`），并修正注释 | 视觉重排必然改变列数；不改这条 e2e 会直接红 |

未触碰：`apps/web/src/desktop-shell.tsx`、`apps/web/app/weave.css`、`apps/web/app/globals.css`、`packages/ui/tailwind-preset.cjs`、`packages/schema/**`、`.final-state/**`。

---

## 2. 截图

对照稿（把冻结效果图渲染成 PNG，便于逐像素比对）：

- `.screenshots/mock/s-001-input-capture.png`
- `.screenshots/mock/s-002-quote-workspace.png`
- `.screenshots/mock/s-007-customers.png`
- `.screenshots/mock/s-008-samples.png`

本次实现：

| 截图 | 路由 |
| --- | --- |
| `.screenshots/cur-s-001-draft.png` | `/inbound?text=…`（草稿态） |
| `.screenshots/cur-s-001-understanding.png` | `/inbound?text=…`（理解态） |
| `.screenshots/cur-s-002-workbench.png` | `/items/0a7075db-…/quotes/4eb59631-…` |
| `.screenshots/cur-s-007-customers-list.png` | `/panorama/customers` |
| `.screenshots/cur-s-007-customer-360.png` | `/panorama/customers/774d1d18-…` |
| `.screenshots/cur-s-008-samples-list.png` | `/panorama/samples` |
| `.screenshots/cur-s-008-sample-review.png` | `/panorama/samples/4003bde8-…/review` |
| `.screenshots/cur-s-008-sample-drawer.png` | `/panorama/samples`（点开样品抽屉） |
| `.screenshots/cur-s-007-customer-review.png` | `/panorama/customers/774d1d18-…/review` |

页面度量（4 屏实测一致）：顶栏 **56px**、侧栏 **218px**、main **1222px**（内容全宽）、`body` 基准字号 **13.5px**。

复现脚本（临时文件，未入库）：`.capture-all.mjs`（抓 4 屏）、`.render-mockup.mjs`（渲染效果图）、`.check-drawer.mjs`（复刻 e2e 对抽屉的 DOM 断言）。

---

## 3. 测试结果

```
cd apps/web && pnpm exec tsc --noEmit        → 通过，无输出
cd apps/web && pnpm exec vitest run --testTimeout=30000
  → Test Files 32 passed (32)
  → Tests      193 passed (193)
```

- 抽屉的 e2e 关键 DOM 用 `.check-drawer.mjs` 等价复刻并全绿：`编码/品名/成分/品类/克重/单位/状态/图片` 各 1 处、`成本底线` 表格行 = `¥1.00`、`打印标签`/`关闭`/`建寄样单`/`归档`/`编辑`/`新建报价单` 各 1 个、`寄样记录` 1 处、抽屉几何 = `{x:988, y:56, w:452, h:844}`。
- **e2e 套件本身没能在本机跑**（需要 e2e 种子数据与凭据，本机库里图片种子已被清理）。

---

## 4. 仍未对齐的点（逐条，不含糊）

### s-001 统一输入页

1. **匹配客户卡没有候选 radio**：效果图是「N 个候选」+ 候选列表；本机库对这句原话 **0 候选**，页面显示诚实空态「暂未匹配到客户，可手动选择」+「未选定客户前不会继续；不默认第一项。」候选 radio 组件已实现（真实候选会显示「N 张未决报价 · 最近 MM-DD」）。
2. **识别字段卡头右侧**：效果图是纯文本「逐字段可纠正」；实现保留了「我理解的是 [报价]」下拉（kind 纠正属既有业务逻辑，不能删）。
3. **上下文 chip 不可移除**：效果图每个 chip 带 ×；上下文已随提交落库，没有移除 API，页面文案写明「上下文已随这条原话提交；不能在表单里单独移除」。
4. **识别字段只有 3 行**（客户 / 样品 / 数量），效果图是 6 行（多 颜色 / 克重 / 门幅 / 价格）：真实抽取只产出 3 个槽位，缺的不编。
5. **页头右侧多一个「新输入」按钮**（效果图只有说明文案）。
6. **客户行仍是原生 `<select>`**（做成文本框外观）：服务端只认 `slots.customerId`，自由文本客户名不被采纳，改真文本框会破坏功能。

### s-002 报价工作台

1. **报价明细 head 右侧文案**不同：效果图「单价不含税 · 含税另计」；实现「单价可改 · 金额由内核重算」——`QuoteDraft` **没有税额字段**。
2. **字段行**：效果图 客户 / 联系人 / **交期** / 币种；实现 客户 / 联系人 / **有效期至** / 币种——`QuoteDraft` 只有 `validityDays / expiresAt`，没有交期字段。
3. **金额层级**：效果图 小计 / 税额 / 合计税后；实现 小计 / 合计（schema 无税，不得新增写死字段）。
4. **建议价列**：本例 `provenance.unitPrice.previousValue` 为空，显示「—」并在价格下方显示「按建议价」（诚实空态）。
5. **依据卡首行**：效果图是客户原话引用块；实现从「样卡」开始——报价读模型里没有原话正文。
6. **页头多一个「回到事项」按钮**（导航便利）。

### s-007 客户

1. **默认筛选是 `owner="mine"`**（产品默认），效果图演示态是「全部客户」。切到「全部」时徽章会切成蓝色 `info`，与效果图一致。
2. **工具条多一个「管理等级」链接**：等级治理入口必须保留。
3. **客户全景动作区 5 个按钮**（效果图 4 个），多出「录入客户回复」（既有功能入口，也是「最近联系」来源之一）。
4. **客户名下第三行**：效果图「客户自 2019 年合作」；实现「最近往来 MM-DD HH:mm」——读模型只有 `lastContactAt`，没有合作起始年。
5. `/panorama/customers/[id]` 独立页**没有单独效果图**，按 s-007 右列 + 上下文卡组合排布。

### s-008 样品

1. **图墙行高固定 288px**：效果图用 `1fr` 随视口伸缩（1440×900 下约 308px）。固定值保证行高一致、可稳定滚动加载，但与视口高度不再联动。
2. **卡片规格行取「成分 · 克重 · 门幅」**（效果图口径）；颜色移到抽屉头显示。
3. **卡片底部多一行寄样进度徽标**（效果图没有）：`e2e/specs/desktop/sample-shipments.spec.ts` 断言卡片上必须有 `[data-testid="sample-shipment-badge"]`。
4. **筛选条右端多了「寄样汇总 + 字段选项」**：寄样汇总是 e2e 断言的 `[data-testid="sample-shipment-summary"]`；字段选项是品类/成分治理入口。
5. **卡片没有「打印标签 / 一键补图」底部动作条**（效果图也没有）：两个入口都移到了抽屉底部（`打印标签` 在抽屉、`编辑` 在抽屉），e2e 走的也是抽屉入口。
6. **克重区间改成输入后 400ms 自动生效**（效果图没有「应用」按钮）；`min > max` 仍然拦截并报错、不发请求。
7. **本机库里 38555 个样品全部没有图片**，所以卡片显示「待补图」占位（效果图是织纹渐变占位图）。有图时卡片会显示真实缩略图 + 「N 张图」角标。
8. **抽屉规格仍是表格**，保留效果图 kv 里没有的「编码 / 品名 / 状态 / 图片 / 成本底线 / 创建时间」行：`e2e/specs/desktop/sample-detail.spec.ts` 断言这些标签可见、且「成本底线」必须是 `tr > td` 结构。
9. **抽屉没有单独的「成本底线」虚线框**：成本底线留在规格表里，避免同一个数字在抽屉里出现两次；等价信息由价格阶梯的「与底线差」列承担。
10. **草稿态的逐字段出处 chip（名片 / 标签 / 模型 / 人工）没做**：效果图只在草稿态出现，出处需要字段矩阵，而抽屉当前读的是样品读模型。

### 审阅页（客户 / 样品）

1. **没有独立效果图**，按 s-007/s-008 页头风格排：eyebrow + 标题 + 状态徽章 + meta + 返回按钮。
2. **`ResourceReview` 是共享组件，未改**：用审阅页自己的 CSS Module `:global()` 把它内部的卡片换成效果图形态（1px 描边 / 12px 圆角 / 淡阴影 / 紧凑输入框），并隐藏它自带的标题卡——标题、说明、状态徽章都移到了页头，**没有丢内容**。
3. **审阅页里编码类字段显示原始值**：样品的「计价单位」显示 `meter`、客户的「等级」显示 `REGULAR`——字段矩阵里存的就是原始码/编码，中文化（米 / 常规）要改共享组件 `apps/web/src/resource-review.tsx`，未在本次范围。

### 跨 agent 的问题（不是本次改动引入，但会让 e2e 变红）

- `e2e/specs/desktop/sample-detail.spec.ts` 与 `sample-shipments.spec.ts` 用 `page.locator("aside")` 定位抽屉。共享外壳未提交的改动把侧栏从 `<nav>` 换成了 `<aside class="wx-sidebar">`（`apps/web/src/desktop-shell.tsx`，不在我的可改范围），于是 `aside` 命中 2 个元素 → Playwright strict mode 报错。两种修法二选一：侧栏换回 `<nav>`，或 e2e 改成 `page.locator("aside[aria-label='样品详情']")`。
- e2e 截图用例会命中我按效果图删掉的卡片「打印标签」按钮；`sample-label-print.spec.ts` 走的是抽屉入口，不受影响。

---

## 5. 业务逻辑与权限保留情况

- 保留：搜索防抖、品类/颜色/克重/状态筛选、分页与滚动加载、寄样进度批量查询、导入 CSV、新建 / 编辑样品、以图找样、字段选项治理、建寄样单、打印标签、新建报价单 / 加入草稿报价单、归档。
- 权限裁剪：报价工作台的成本与毛利按 OWNER / MANAGER / FINANCE 裁剪（无权限时显示「当前角色不可查看成本与毛利。」）；样品成本底线仍由服务端按 `sample.cost.view` 裁剪，抽屉无权限时该行显示「—」且价格阶梯不出现「与底线差」列。
- 错误态：图墙读失败、寄样进度读失败、克重区间非法、空图墙 / 无匹配结果，均为明确文案 + 可重试入口，没有伪造数据。
- 没有新增写死字段：金额、数量、单位、交期、税额一律只来自现有 schema。
