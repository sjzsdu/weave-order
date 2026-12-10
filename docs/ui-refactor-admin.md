# 织序 UI 执行报告 · admin 平台控制台（platform-console / s-017 / s-018）

- 仓库：`/home/sjz/Codes/weave-order`
- 唯一视觉真相：`.final-state/ui/mockups/admin/**`（本次**未修改** `.final-state` 下任何文件）
- 负责范围：`apps/admin/app/**`、`apps/admin/src/**`（**未触碰** `apps/web`、`apps/mobile`、`apps/api`、`apps/platform-api`、`packages/**`）
- 验证环境：platform-api 3002（独立库 `weave_platform_ui`）+ admin 3003，演示身份 `dev:owner` / `dev:owner2`
- 视口：Playwright 1440×900；截图目录 `.screenshots/`

---

## 1. 改了哪些文件

### 1.1 样式基座

| 文件 | 变更 | 对照效果图 |
| --- | --- | --- |
| `apps/admin/app/globals.css` | 整体重写（2 509 行）。落地 `_shared/base.css` + `_shared/app.css` 的 token（`--page #f7f4ee` / `--surface #ffffff` / `--ink #14202b` / `--ink2 #3d4b57` / `--muted #6b6257` / `--faint #8a8175` / `--rule #e3ded4` / `--rule-soft #efeae1` / `--accent #1f4e79` / `--accent-soft #e9f0f7` / `--accent-line #b9ccde` / `--moss #3f6b4f` / `--moss-soft #edf3ee` / `--amber #b07a2a` / `--amber-soft #faf2e3` / `--danger #b23a2e` / `--danger-soft #faece9`）；新增浅色顶栏 + 206px 侧栏网格外壳，`.pagehead/.eyebrow/.title-row/.ph-meta/.ph-actions`、`.stats/.stat`、`.panel/.tabs`、`.card/.card-head/.card-body/.card-foot`、`.table`、`.badge/.tag/.chip`、`.btn`（primary/secondary/ghost/danger/danger-ghost/small/tiny/block）、`.pill/.tenant-cell/.tenant-logo/.mini`、`.kv/.list/.detail-grid/.member-row/.side-box/.audit-row`、`.timeline/.notice/.progress/.empty`、`.q-row/.danger-row/.bg-count/.cfg-row/.sw/.cfg-val/.rule-row/.sum-row`、`.table-toolbar`、`details.card > summary`；旧类名全部保留别名（`--paper/--ok/--warn/--nav/--line` 等），未破坏既有页面的选择器 | s-017 / s-018 |
| `apps/admin/public/fonts/InstrumentSans-Regular.ttf`、`InstrumentSans-Bold.ttf`、`GeistMono-Regular.ttf` | 新增。源：`.final-state/ui/mockups/_shared/fonts/`，`globals.css` 用 `@font-face` 引用 | s-017 / s-018 |

### 1.2 控制台外壳

| 文件 | 变更 | 对照效果图 |
| --- | --- | --- |
| `apps/admin/src/console-shell.tsx` | 重写为浅色顶栏（织 mark + 织序 + 「平台」chip + 面包屑 + 「平台管理员」badge + 蓝底头像首字）+ 浅色侧栏（13 个 `nav-link`、16×16 描边 SVG 图标、租户/待复核计数 chip、`.nav-group .label` 分组、live-dot「双人复核已开启」+ 退出 + 操作者/角色 meta） | s-017 / s-018 |
| `apps/admin/app/(console)/layout.tsx` | 新增 `loadCounts()`（租户数 + 待复核数，读取失败降级为不显示徽标），把 `counts` 传给外壳；保留 401→login / 403→no-access 分流 | s-017 / s-018 |

### 1.3 页面重排

| 文件 | 变更 | 对照效果图 |
| --- | --- | --- |
| `apps/admin/app/(console)/tenants/page.tsx` | 重排为：eyebrow「平台控制面 · 租户」+ 标题 + 数量 badge + meta + 导出 CSV + 开通租户；4 张统计卡（MRR / 活跃租户 / 逾期账单 / 待复核）；`panel` + `tabs`（租户列表 / 成员与席位 / 平台审计）+ 快照时间；8 列表格（logo 块 / 套餐 / 席位 / 状态 pill / 本月 agent 动作 / MRR / 到期 / 行内操作）；筛选条移入面板内 `.table-toolbar`；保留 `q` / `status` / `plan` 查询与 `provision=1` 直开弹窗 | platform-console |
| `apps/admin/app/(console)/tenants/[id]/page.tsx` | 重排为：页头 badge + meta + 全部账单 / 发送催缴 / 发起复核；左列租户概览 `kv.two` + 逾期 & break-glass `notice` + 折叠的账号配置与开通链接、套餐席位表单；订阅与账单表（账期 / 金额 / 状态 / 发票 / 登记回款·查看）+ 合同价覆盖折叠；危险操作卡；平台审计时间线；右列用量摘要 `q-row` + 折叠 14 天趋势 + 存储/短信/LLM kv、Break-glass 卡、底部 brown notice「平台不展示租户业务数据」 | s-017 |
| `apps/admin/app/(console)/usage/page.tsx` | 态一「用量与价格」：租户用量表 + 价格表 + 异常折叠 + 右栏 `GovernanceRail` | s-018 |
| `apps/admin/app/(console)/settings/config/page.tsx` | 态二「租户配置」：`cfg-row`（布尔值用 `.sw` 状态指示、其余 `.cfg-val`）；发布新版本与历史版本/回滚折叠；右栏配置摘要 | s-018 |
| `apps/admin/app/(console)/approvals/page.tsx` | 态三「复核队列」：操作 / 租户 / 发起人 / 复核人 / 风险 / 提交时间 / 状态 / 处理 8 列 + segmented 状态切换 + 右栏复核摘要 | s-018 |
| `apps/admin/app/(console)/page.tsx`、`pricing/page.tsx`、`billing/page.tsx`、`audit/page.tsx` | 页头换成效果图 `.pagehead` 结构（eyebrow / 标题 / badge / meta / 动作区） | s-017 / s-018 |

### 1.4 新增组件与工具

| 文件 | 用途 |
| --- | --- |
| `apps/admin/src/tenant-row-action.tsx` | 新建：租户表格行内「暂停 / 恢复 / 转正」（`POST /tenants/:id/status`），按状态切换可用动作 |
| `apps/admin/src/export-csv.tsx` | 新建：浏览器端导出当前租户列表为 CSV（效果图页头的「导出」） |
| `apps/admin/src/approval-row-actions.tsx` | 新建：复核队列「批准 / 驳回」，批准需二次确认（`POST /approvals/:id/decide`） |
| `apps/admin/src/governance-rail.tsx` | 新建：s-018 右栏「摘要 + 风险与规则 + 最近平台审计」三态共用 |
| `apps/admin/src/format.ts` | 新增 `moneyShort()`、`REGION_LABEL`、`tenantPillClass()`、`snapshotTime()`、`overdueDays()`、`isoDay()`、`shortRef()`、`ROLE_SHORT_LABEL` |
| `apps/admin/src/time.tsx` | 新增 `mode="iso"`（YYYY-MM-DD）；既有 `day()` / `datetime` 行为不变 |
| `apps/admin/src/actions.tsx` | `ActionButton` 新增 `tiny` 与 `btn-secondary` / `btn-danger-ghost` 变体；`ProvisionTenantDialog` 新增 `label` prop（默认「开通公司」保持 a11y 测试文案，租户列表页传「开通租户」）；`TenantStatusActions` 改写为 `.danger-row` 形态 |

**未改动任何测试文件。**

---

## 2. 截图

对照稿（把冻结效果图渲染成 PNG，便于逐像素比对）：

- `.screenshots/mock-admin/platform-console.png`
- `.screenshots/mock-admin/s-017-tenant-billing.png`
- `.screenshots/mock-admin/s-018-usage-pricing.png`

本次实现（1440×900）：

| 截图 | 路由 | 对照效果图 |
| --- | --- | --- |
| `.screenshots/admin-tenants.png` | `/tenants` | platform-console |
| `.screenshots/admin-tenants-members.png` | `/tenants?view=members` | platform-console |
| `.screenshots/admin-tenants-audit.png` | `/tenants?view=audit` | platform-console |
| `.screenshots/admin-tenant-detail.png` | `/tenants/{云锦纺织}` | s-017 |
| `.screenshots/admin-tenant-detail-overdue.png` | `/tenants/{恒信织造}`（逾期态） | s-017 |
| `.screenshots/admin-usage-pricing.png` | `/usage` | s-018 态一 |
| `.screenshots/admin-config.png` | `/settings/config` | s-018 态二 |
| `.screenshots/admin-review-queue.png` | `/approvals`（发起人视角） | s-018 态三 |
| `.screenshots/admin-review-queue-decide.png` | `/approvals`（`owner2` 视角，可见批准/驳回） | s-018 态三 |
| `.screenshots/admin-overview.png` | `/` | s-017 / s-018 |
| `.screenshots/admin-pricing.png` | `/pricing` | s-017 / s-018 |
| `.screenshots/admin-billing.png` | `/billing` | s-017 / s-018 |
| `.screenshots/admin-audit.png` | `/audit` | s-017 / s-018 |
| `.screenshots/admin-support.png` | `/support` | s-017（Break-glass） |
| `.screenshots/admin-feature-flags.png` | `/settings/feature-flags` | s-018 |
| `.screenshots/admin-llm.png` | `/settings/llm` | s-018 |
| `.screenshots/admin-identity.png` | `/settings/identity` | s-018 |
| `.screenshots/admin-invoicing.png` | `/settings/invoicing` | s-018 |

页面度量（实测）：顶栏 **56px**、侧栏 **206px**、main **1234px**、`body` 基准字号 **13.5px** —— 与 s-017 / s-018 的 `.sidebar { flex: 0 0 206px }`、`.topbar { flex: 0 0 56px }` 一致。

复现脚本（临时文件，未入库）：`.capture-admin.mjs`（抓 11 屏）、`.capture-admin-rest.mjs`（抓其余 7 屏）、`.render-admin.mjs`（渲染效果图对照稿）。

---

## 3. 测试结果

```
export PATH="$HOME/.nvm/versions/node/v22.23.4/bin:$PATH"
cd apps/admin && pnpm typecheck   → 通过，无输出
cd apps/admin && pnpm test        → Test Files 16 passed (16)
                                    Tests      138 passed (138)
```

分项全绿：`styles.test.ts` 16、`console-shell.test.tsx` 3、`a11y.test.tsx` 15、`page-metadata.test.ts` 7、`time.test.tsx` 4、`format.test.ts` 9、`safe-next.test.ts` 22、`middleware.test.ts` 7、`feature-flag.test.ts` 8、`session-cookie.test.ts` 6、`form-validation.test.ts` 7、`api-error.test.ts` 8、`json-error.test.ts` 4、`app/auth/**` 22。

测试对实现的硬约束（均已满足，未改测试）：

- `console-shell.test.tsx`：13 个 `class="nav-link"`、当前项 `class="nav-link active"` + `aria-current="page"`、`id="console-nav"`、`<main id="main" class="main" tabindex="-1">`、移动端 `mobile-bar` / `sidebar-backdrop` / `sidebar-close`。
- `styles.test.ts`：`:focus-visible` 轮廓色 `outline: 2px solid #0b5fff` + `box-shadow: 0 0 0 2px #fff`、`.skip-link`、`fieldset.field{border:0}`、`.form.row{align-items:start}`、`dialog.modal::backdrop`、`.provision-dialog .form.row`。
- `a11y.test.tsx`：开通弹窗默认文案「开通公司」（租户列表页通过 `label` prop 覆盖成「开通租户」，组件默认值不变）。
- `page-metadata.test.ts`：浏览器标签页模板 `"%s · 万鸟科技"`（见 §4 未对齐点）。

---

## 4. 仍未对齐的点（逐条，不含糊）

### 4.1 外壳层

1. **顶栏深浅差异**：`platform-console.html` 自带内联样式，顶栏是深色（`background: var(--ink)`）且侧栏 `flex: 0 0 218px`；s-017 / s-018 用 `_shared/app.css`，顶栏是浅色且侧栏 `flex: 0 0 206px`。本次**统一采用 s-017 / s-018 的浅色顶栏 + 206px 侧栏**（三屏共享一套外壳，路由切换不换壳），因此「租户列表」这一屏的顶栏与侧栏宽度与 platform-console 效果图差 12px、色板相反；内容区（页头 / 统计卡 / 面板 / 表格）与效果图一致。
2. **浏览器标签页标题仍是「万鸟科技」**：效果图外壳品牌是「织序 / 平台」，但 `src/page-metadata.test.ts` 把 `layout.tsx` 的 `template: "%s · 万鸟科技"` 与 `default: "万鸟科技 · 平台总管理端"` 钉死。改标题会直接让测试变红，本任务不改测试，故未动；页面内品牌（顶栏织 mark + 织序 + 「平台」chip）已按效果图。
3. **效果图顶栏的演示态切换器没有做**：`演示 / 正常 / 欠费停服 / Break-glass / 说明` 是 mockup 的演示工具条，不是产品功能，未实现。

### 4.2 平台控制面数据边界导致的内容缺口（不伪造）

4. **成员与席位 tab 没有成员数据**：控制面不存在平台成员表。页面显示诚实空态「控制面不保存租户成员」+「成员与角色属于租户业务数据，控制面只读订阅规模；成员权限请到租户 Web 设置内维护。这里不展示任何租户业务数据。」，右侧仍给「席位与账单」摘要（已用席位 / 席位单价 / 本期账单 / 付款状态）。效果图的成员列表无法对齐。
5. **打印页数与意图次数无采集**：效果图用量摘要与用量表都有「打印 1,240 页」「意图 320 次」。控制面不采集业务侧打印页数与意图数，页面显示「—」并在用量表脚注写明「控制面不采集打印页数」；「意图」列显示接口实到值（0 次）。**不写死演示数据**。
6. **存储用量多为 0**：控制面只从用量接口拿到部分租户的存储量，其余为 `0.0 GB`（真实返回值，非占位）。
7. **超额列当前全为「—」**：超额判定实现了两种控制面算得出的口径——agent 动作超额（`agentActionsUsed > agentActionsQuota`，显示 `agent +N`）与席位超上限（`seats > 套餐 seatMax`，显示「席位已满」）。本机演示库没有租户触发，所以当前 10 行都是「—」；**打印页数与意图次数的超额判不出来**（控制面不采集这两个数），页面脚注写明「超额按价格表在下期账单计收；token 只核算成本，不进账单。控制面不采集打印页数。」。
8. **「发送催缴」没有控制面接口**：改为跳转 `/billing?tenantId=…&status=OVERDUE`（订阅账单页筛出逾期账单），且仅在该租户确有逾期账单时出现——不是效果图里的直接催缴动作。

### 4.3 字段口径与文案

9. **席位列口径是「已购席位 / 套餐席位上限」**（如 `8 / 10`），不是效果图暗示的「已用席位」。控制面没有租户级成员席位计数，只有套餐含席位数（`seatMin`–`seatMax`）与租户购买的席位数。效果图的「席位已满」徽标落在 s-018 用量表的**超额列**（按 `seats > 套餐 seatMax` 判定），租户列表页没有这枚徽标——两处口径与位置按各自效果图分别实现。
10. **租户标识用 slug 而不是效果图里的 `T-0007`**：控制面租户主键是 UUID，`T-0007` 是 mockup 的编号。页面显示 slug（`yunjin-textile`）与租户 ID 短码；效果图的公司所在城市（杭州 / 绍兴）控制面没有该字段，改显控制面真实存在的区域（华东 / 华北 / 华南 / 香港）。
11. **套餐列用控制面真实套餐码**（`PRO` / `STARTER` / `TRIAL` / `ENTERPRISE`），效果图用的是业务侧档位名（Scale / Growth / Trial / Starter）。
12. **状态与账单状态词表不同**：控制面枚举是 `SUSPENDED`（效果图 `PAUSED`）、`ISSUED` / `PAID` / `RED_FLUSH`（效果图 `待付` / `已付`）；页面显示控制面原始码 + 中文标签，不改枚举。
13. **MRR 统计卡没有环比**：效果图是「¥186,400 / +8.2% 环比」，控制面没有历史 MRR 快照，卡片副文案改为「活跃订阅月度合计」，**不编造环比数字**。
14. **活跃租户卡的分母口径不同**：效果图是 `12 / 18`（活跃 / 全部），实现是 `5 / 10`（活跃 / 全部，同口径）；副行「试用 3 · 暂停 1」来自真实状态计数。
15. **价格表内容来自真实价格本**：效果图 5 行（标准版 / 专业版 / 席位 / 打印 / 存储超额），实现是控制面价格本的 4 项（试用 Trial / 基础 Starter / 专业 Pro / 企业 Enterprise），带真实单价与生效日；改价需双人复核的说明保留在卡头右侧。
16. **审计目标引用改用短码**：控制面审计 `targetId` 是 36 位 UUID，效果图是 `T-0017` / `INV-0874` 这类短码。实现取前 8 位加省略号（`2c4db974…`），完整值保留在 `title` 属性里（仅 `/audit` 明细页）。

### 4.4 治理与权限

17. **配置开关是只读状态指示**：`.sw` 只显示当前生效值，编辑入口在页面下方的「发布新版本」表单（发布即版本化，可回滚，改动写入平台审计）。效果图的 `.sw` 同样不带编辑态，一致。
18. **复核队列「处理」列**：发起人视角显示「发起人不可自批」；换一位平台 Owner 身份后显示「批准 / 驳回」，批准需二次确认（见 `.screenshots/admin-review-queue-decide.png`）。危险操作（暂停 / 注销 / 改价 / 红冲 / Break-glass）全部走既有复核流程，发起人不可自批。
19. **Break-glass 卡**：显示「未申请 / 只读 · 保密」态与申请入口；控制面只返回申请记录，没有「授权态」运行时态，页面对 `ACTIVE` 请求显示授权中、否则显示未申请。
20. **平台审计条数随数据**：效果图 3–4 条，本机演示库只有 1–4 条，条数是真实返回；空态为「还没有平台审计记录 / 平台审计只追加，与租户审计分开记录。」。

### 4.5 其它页面

21. **`/support`、`/settings/feature-flags`、`/settings/llm`、`/settings/identity`、`/settings/invoicing`、`/pricing`、`/billing`、`/audit`、`/` 没有单独效果图**：按 s-017 / s-018 的 `.pagehead` + `.card` 结构重排页头与内容块，视觉语言一致，细节不对应到某张效果图。
22. **`/tenants` 的筛选条不在效果图里**：效果图租户列表无筛选控件；「保留现有查询」是本任务硬要求，故保留 `q` / `status` / `plan` 三项筛选，并按效果图 `.table-toolbar` 排布（放在 tab 面板内、表格上方）。

---

## 5. 业务逻辑、权限与错误态保留情况

- **数据边界**：admin 全部走 `platformFetch` 指向独立 platform-api（`PLATFORM_API_URL`），不连业务租户库；页面文案与右栏 notice 显式声明「平台不展示租户业务数据」。
- **保留**：租户搜索 / 状态 / 套餐查询（`q` / `status` / `plan`）、`provision=1` 直开开通弹窗、开通租户表单、危险操作复核流程（暂停 / 恢复 / 转正 / 注销 → `purge-request`）、发票登记回款 / 查看、复核决策、价格表与配置版本历史、平台审计与 Break-glass 入口、401→login / 403→no-access 分流。
- **分页说明**：控制面 `GET /platform/api/tenants` 只接受 `q` / `status` / `plan` 三个过滤参数，一次返回全量匹配结果——**控制面与重排前的 admin 都没有分页**，本次也没有凭空造一个（效果图也没有分页控件）。
- **权限裁剪**：管理端不重复实现角色矩阵，授权由控制面服务端校验（发起人不可自批、只读角色写入被拒）；服务端 403 / 业务错误统一以行内 `role="alert"` 文案呈现（`toErrorMessage`）。界面层只做两件事：把「发起人不可自批」显式写进处理列、并对不可自批的行不渲染批准/驳回按钮；平台审计与配置右栏均为只读卡（卡头标「只读」）。
- **错误态**：列表 / 详情 / 用量 / 配置 / 审计读取失败均为明确错误文案 + 不伪造数据；空集合走诚实空态（`.empty`）而非占位行。
- **没有新增写死字段**：金额、席位、状态、日期、审计条目全部来自现有 schema 与控制面接口。

---

## 6. 演示环境备注

- 截图使用独立控制面库 `weave_platform_ui`（`docker exec weave-order-postgres psql -U weave -d postgres -c "CREATE DATABASE weave_platform_ui"`），避免污染共享的 `weave_platform`（该库有其它 agent 的测试残留数据）。
- 演示数据全部通过**真实控制面 API** 写入：10 个租户——8 个与效果图同名（云锦纺织 / 嘉禾面料 / 蓝海贸易 / 恒信织造 / 南岸服饰 / 云想家纺 / 锦程制衣 / 华绸集团），另加 2 个带用量数据的租户（华瑞制衣 / 青禾纺织）；另有 5 张账单（含 1 张真实 OVERDUE）、2 条待复核、5 条配置版本。
- 复现步骤（截图用的是**独立控制面库**，不污染共享 `weave_platform`）：

  ```bash
  export PATH="$HOME/.nvm/versions/node/v22.23.4/bin:$PATH"
  docker exec weave-order-postgres psql -U weave -d postgres -c "CREATE DATABASE weave_platform_ui"
  PLATFORM_DATABASE_URL="postgres://weave:weave@localhost:5433/weave_platform_ui" pnpm --filter @weave-order/control-db migrate
  PLATFORM_DATABASE_URL="postgres://weave:weave@localhost:5433/weave_platform_ui" pnpm --filter @weave-order/platform-api seed
  cd apps/platform-api && PORT=3002 PLATFORM_DATABASE_URL="postgres://weave:weave@localhost:5433/weave_platform_ui" pnpm dev
  cd apps/admin && PLATFORM_API_URL="http://localhost:3002" pnpm dev
  # 另开一个终端（仓库根）：
  node .capture-admin.mjs        # 11 屏主流程
  node .capture-admin-rest.mjs   # 其余 7 屏
  node .render-admin.mjs         # 渲染 3 张效果图对照稿
  ```

- 临时脚本（`.capture-admin.mjs`、`.capture-admin-rest.mjs`、`.render-admin.mjs`）与 `.screenshots/` 均**未入库**。
