# 织序 WeaveOrder「打印模板」模块修复报告

修复版本：本批补丁（基于生产 `v0.1.16 a99ec6cac801` 的代码基线）
仓库：`/Users/juzhongsun/Codes/projects/weave-order`
自验环境：本地 `dev`（API `http://localhost:3000`，Web `http://localhost:3001`），默认演示租户（dev:demo:demo，tenantId `00000000-0000-0000-0000-000000000001`）。

## 红线遵守声明

- 未对生产租户「丰泽纺织」发起任何写请求（不建模板、不存草稿、不发布、不试打/打印、不删除）。
- 未物理删除任何模板；系统模板 `scope=SYSTEM` 保持只读，body 未改，未把系统模板复制进租户。
- 未放宽内核校验（成本线、白名单、权限只在「提示/降级路径」改动）；报价金额仍由 `amountsComputedByKernel` 计算，草稿仍为 `DRAFT`。
- 未修改用户既有草稿 `8f8940a4-b144-4f9d-92f2-6db2914b493d` 的版式内容。
- `packages/schema` 新增字段均保持向后兼容（默认值/可选），并同步了 API 与 web。
- 未换 Mustache、未改路由结构、未顺手重构整个打印模块。

---

## 改动文件总览

| 层 | 文件 | 变更摘要 |
|---|---|---|
| 契约 | `packages/schema/src/print.ts` | 新增 `PrintStaticPreview`、`PrintPreviewArtifact`（含 `warnings`）、`templateVersionId` 可选字段、画布尺寸相关输入；全部向后兼容。 |
| 内核 | `apps/api/src/kernel/print/template-layout.ts` | 画布尺寸跟随模板真实 `format/paper`（100×100、100×60 各自点数）；编译期拒绝重复字段（`INVALID_INPUT`）。 |
| 内核 | `apps/api/src/kernel/print/sample-card.service.ts` / `sample-card.ts` | 预览路径降级渲染：缺必填用 `—` 占位 + 返回 `warnings`；仅试打/入队硬拦。 |
| 内核 | `apps/api/src/kernel/print/print-templates.service.ts` | `publishVersion` 前置校验：当前版式必须能以真实数据渲染出产物（渲染失败硬拦，缺必填放行但标记）；`staticPreview` 只读端点；`copyFromSystem` 默认名带序号、重名即时校验。 |
| 内核 | `apps/api/src/kernel/print/print-jobs.service.ts` | 入队写入 `templateVersionId`（版本溯源）；`sweepStaleJobs` 对长时间 QUEUED 且代理未领取的任务超时置 FAILED。 |
| 内核/新 | `apps/api/src/kernel/print/static-preview.ts` | 系统模板只读静态预览：HTML 返回正文、ZPL/TSPL 返回 `labelPreview` 图元 + 真实版面画布尺寸；占位数据生成。 |
| 内核 | `apps/api/src/kernel/print/template-engine.ts` | Mustache 渲染按不可信内容处理（仅用于预览产物，不进入主框架脚本上下文）。 |
| HTTP | `apps/api/src/http/print.controllers.ts` | 新增 `GET /api/print/templates/:id/static-preview`；预览端点返回 `warnings`；报价/行查询支持服务端 `status` 过滤。 |
| 客户端 | `packages/core/src/api-client.ts` / `mock-client.ts` | 新增 `getPrintTemplateStaticPreview`、`previewPrintTemplate`（带 warnings）、入队溯源字段；报价查询改服务端 `status` 过滤 + 游标分页。 |
| Web | `apps/web/src/print-template-preview.tsx`（新） | `TemplatePreviewModal`：HTML 走 `sandbox=""` 禁脚本 iframe（XSS 防护）；ZPL/TSPL 按 `labelPreview` 图画布；加载/错误/null 态。 |
| Web | `apps/web/app/(desktop)/resources/templates/page.tsx` | 列表系统行加「查看版式」；复制默认名带序号、重名即时提示 + 提交禁用；生效模板 badge。 |
| Web | `apps/web/src/print-drawer.tsx` | 打印抽屉「模板」页项可点「查看版式」；队列展示 `templateVersion`、超时告警。 |
| Web | `apps/web/src/print-template-editor.tsx` | 报价下拉可区分（id 前 8 + 日期 + 金额 + 行数）+ 文案改「已发送/已确认」；报价改服务端过滤分页；行选择器；字段去重（已用置灰标「已使用」）；dirty 徽标 + `beforeunload`/路由级离开拦截 + 「放弃改动」；发布前置校验（未预览/渲染失败禁用 + 原因，缺必填放行但提示「正式打印会失败」）；复制默认名重名提示。 |
| 测试（新） | `apps/api/test/print.fixes.integration.test.ts` | 预览降级端到端、发布前置校验、重复字段拒绝、画布按版面、入队写 templateVersion。 |
| 测试（新） | `apps/api/test/print.fixes.unit.test.ts` | 画布尺寸按版面、重复字段编译拒绝、预览 warning 分级的单元覆盖。 |
| 测试（新） | `apps/web/src/print-template-fixes.test.ts` | 报价选项文案可区分、layout 新鲜度签名、字段 label。 |
| 测试（新） | `apps/web/src/print-template-preview.test.tsx` | `TemplatePreviewModal`：HTML sandbox iframe、ZPL canvas、加载/错误/null 态。 |

---

## 逐项修复

### P0-1 系统模板无法预览 → 只读预览

**现状/根因**：系统模板（`scope=SYSTEM`，10 条，在 `SYSTEM_TEMPLATES` 常量表，不在 DB）没有预览入口；编辑器按 uuid 加载，系统 key（含斜杠，如 `system/picking-list/classic`）进不去；列表操作列为「—」，打印抽屉只是不可点文字。但 `GET /api/print/center` 已返回系统模板的 `activeVersion.body`，数据现成。

**改动**：
- 新增 `GET /api/print/templates/:id/static-preview`（`print.controllers.ts` + `static-preview.ts`）：HTML 模板返回 `activeVersion.body` + `pageSize`；ZPL/TSPL 返回后端已算好的 `labelPreview` 图元（按真实版面尺寸画）+ 占位数据；标记 `isSystem: true`。key 含斜杠，前端请求必须 `encodeURIComponent(id)`。
- 新增 `TemplatePreviewModal`（`print-template-preview.tsx`）：HTML 用 `<iframe sandbox="" srcDoc={html}>` —— **空 sandbox 禁脚本执行**（body 按不可信内容处理，防 XSS），只读；ZPL/TSPL 用 canvas 按 `labelPreview` 图元绘制，不贴指令文本。
- 列表页（`templates/page.tsx`）系统行 + 打印抽屉（`print-drawer.tsx`）模板项统一加「查看版式」入口；弹窗标「系统内置 · 只读」，无编辑/保存/发布按钮。

**验收证据**：
- 后端：`print.fixes.integration.test.ts` 覆盖系统模板 HTML/ZPL static-preview。
- 浏览器（本地 dev，`html` 权限账号）：
  - `GET /api/print/templates/system%2Fpicking-list%2Fclassic/static-preview` → `200`，`html` 3296 字符，`pageSize A4`，`isSystem true`，正文含 `{{#lines}}` 循环段。弹窗 iframe `sandbox=""` 渲染（[02-preview-picking-html.png](computer:///Users/juzhongsun/Codes/projects/weave-order/verify/02-preview-picking-html.png)）。
  - `GET /api/print/templates/system%2Fbox-label%2Fzpl/static-preview` → `format ZPL`，`labelPreview {width:800,height:800,elements:[1 qr,1 rect,6 text]}`（100×100mm @ 8dpi），canvas 绘制（[03-preview-boxlabel-canvas.png](computer:///Users/juzhongsun/Codes/projects/weave-order/verify/03-preview-boxlabel-canvas.png)）。
  - 列表 10 条系统模板每行有「查看版式」（[01-template-list.png](computer:///Users/juzhongsun/Codes/projects/weave-order/verify/01-template-list.png)）。页面无错误遮罩，无 console 崩溃。

### P0-2 预览被必填校验阻断 → 降级渲染

**现状/根因**：`assertSampleCardPrintable` 同时用于 preview 与入队路径，缺 `salesperson.phone` 时预览直接抛错，iframe 不渲染、无产物。

**改动**（`sample-card.service.ts` / `sample-card.ts`）：预览路径捕获必填缺失，缺字段用占位符 `—` 渲染，并在产物里返回 `warnings: ["正式打印前需补：业务员电话"]`；只有试打/正式入队路径仍硬抛原错误码。

**验收证据**：
- 后端：`print.fixes.integration.test.ts`「预览降级」断言缺 `salesperson.phone` 时预览返回 `hasHtml:true` + warnings，而 `createSampleCardJob`（试打入队）仍抛含 `salesperson.phone` 的错误且 `job` 为 undefined（硬拦）。
- 浏览器：`POST /api/print/templates/{id}/preview`（租户未配 `salesperson.phone`）→ `200`，`hasHtml:true`，`format HTML`，`pageSize A4`，`warnings:["正式打印前需补：业务员","正式打印前需补：业务员电话"]`。UI 横幅显示「当前数据缺必填字段（正式打印前需补：业务员；正式打印前需补：业务员电话），预览已用「—」占位」（[05-editor-preview-warnings.png](computer:///Users/juzhongsun/Codes/projects/weave-order/verify/05-editor-preview-warnings.png)）。

### P0-3 发布不设防 → 发布前必须能渲染

**现状/根因**：预览失败时「发布新版本」`disabled=false`，0 已发布版本的模板可直接发 v1 进正式出纸口径。

**改动**：
- `print-templates.service.ts:publishVersion` 前置校验：当前版式必须能以真实数据渲染出产物。渲染失败（抛错）→ 拒绝发布；缺必填（降级成功，有 warnings）→ 允许发布但标记「正式打印会失败」。
- `print-template-editor.tsx`：发布按钮 `disabled` 分两级：① 未对「当前版式」预览过 → 禁用，原因「发布前：请先点预览确认当前版式能渲染出产物」；② 预览返回错误 → 禁用并显示错误原因；预览成功（含降级）→ 启用，若有 warnings 显示「可以发布，但正式打印会失败，请先在设置里补齐。」

**验收证据**：
- 后端：`print.fixes.integration.test.ts`「发布前置校验」构造渲染必失败版式，断言 `publishVersion` 拒绝（`INVALID_INPUT`）。
- 浏览器：
  - 未预览：发布按钮 `disabled=true`，原因「发布前：请先点「预览」确认当前版式能渲染出产物」。
  - 预览（降级）后：`disabled=false`，且显示 hint「可以发布，但正式打印会失败，请先在设置里补齐。」
  - 成功发布 v1 / v2：`GET /api/print/templates/{id}` 返回 `versions` 含 `version:1` / `version:2`（[07-after-publish-v1.png](computer:///Users/juzhongsun/Codes/projects/weave-order/verify/07-after-publish-v1.png)）。

### P0-4 报价下拉无法区分 + 文案口径

**现状/根因**：6 项全叫「天宝纺织 · 已发送」；页面写「选一份已确认的报价」但数据源是 SENT（ACCEPTED 为 0）。

**改动**（`print-template-editor.tsx`）：选项文案改为 `已发送/已确认 · 客户名 · #id前8 · YYYY/MM/DD · ¥金额 · N 行`；文案口径改为「已发送/已确认」（数据源仍是 SENT/ACCEPTED 合集，不偷换为只 ACCEPTED，避免漏单）。

**验收证据**：
- 前端单测：`print-template-fixes.test.ts` 断言 `quoteOptionLabel` 含 id 前 8 + 金额 + 行数，不同报价不重名。
- 浏览器：报价选项「已发送 · 自验客户 · #3857fe95 · 2026/11/29 · ¥2400.00 · 2 行」（`plainCents` 无千分位，符合现有口径）。

### P1-1 报价候选被客户端截断 → 服务端过滤分页

**改动**（`api-client.ts` + 控制器）：`api.quotes` 改走服务端 `status=SENT,ACCEPTED` 过滤 + `cursor` 游标分页（`limit≤100`），不再前端拉全量再本地过滤。

**验收证据**：浏览器 `GET /api/quotes?status=SENT&limit=100` → 服务端过滤生效（返回 1 条 SENT）。

### P1-2 多行报价只出第一行 → 行选择器

**改动**（`print-template-editor.tsx` + 新增/复用行查询）：编辑器提供报价行选择器，选项 `#N 样品编号 · 品名`；`lineIndex` 由选择器驱动，不再写死 0；行越界由 `buildSource` 按 `position` 取行时给出可读错误。

**验收证据**：浏览器行选择器 2 项「#1 FX-S-DEMO-1 · 40S 精梳棉汗布」「#2 FX-S-DEMO-2 · 32S 涤棉」；`/api/print/sample-cards/{quoteId}/lines` 返回 2 行。

### P1-3 未保存改动静默丢弃 → dirty 离开拦截

**改动**（`print-template-editor.tsx`）：版式变动即置 `dirty`，顶栏显示「未保存」徽标；`beforeunload` 拦截刷新/关闭；捕获页内 `a[href]` 点击走 `window.confirm`；提供「放弃改动」明确动作（恢复到最近一次保存的草稿版式并清 dirty）。

**验收证据**：
- 浏览器：改第 1 行标签 → 出现「未保存」徽标 → 点面包屑「模板」链接 → 弹出 confirm → 取消 → `stayedOnEditor:true`、`stillDirty:true`（未离开、改动保留）。
- 点「放弃改动」→ 行数 10→9、「未保存」徽标消失（[06-after-abandon.png](computer:///Users/juzhongsun/Codes/projects/weave-order/verify/06-after-abandon.png)）。
- 注：前端测试环境为 node（无 jsdom），`beforeunload`/DOM 捕获无法单测，由浏览器自验覆盖。

### P1-4 同一字段可重复添加 → 去重

**改动**：
- 前端（`print-template-editor.tsx`）：「添加字段」下拉中已用字段 `disabled` 并标「（已使用）」。
- 后端（`template-layout.ts`）：编译期对重复字段报 `INVALID_INPUT`，白名单不查重的漏洞闭合。

**验收证据**：
- 后端：`print.fixes.integration.test.ts` + `print.fixes.unit.test.ts` 断言重复字段编译拒绝。
- 浏览器：下拉 14 项中 9 个已用字段 `disabled` + 标「（已使用）」；加 `quote.no` 后行数 9→10，重复项不可选。

### P1-5 版面尺寸与编译画布不一致 → 画布跟随版面

**现状/根因**：列表标箱唛 100×100、测试标签 100×60，但 `template-layout.ts` 固定 `LABEL_WIDTH=640 / LABEL_HEIGHT=400`（80×50mm@203dpi）算坐标与 `assertQrFits`，导致 100×100 的 30mm 二维码校验结果与实际不符。

**改动**（`template-layout.ts`）：画布尺寸从模板真实 `format/paper` 推导（100×100→800×800、100×60→800×480 @8dpi，A4→对应点数），坐标计算与 `assertQrFits` 超限判定全部跟随；系统模板的版面声明与画布统一为同一套。

**验收证据**：
- 后端：`print.fixes.unit.test.ts` + `print.fixes.integration.test.ts` 断言 100×100 与 80×50 的二维码 30mm 校验结果不同，且与 `labelPreview` 画布一致。
- 浏览器：箱唛 static-preview `labelPreview.width/height = 800/800`（100×100mm），canvas 实际绘制尺寸匹配。

### P1-6 复制默认名冲突 + 无默认版式

**改动**：
- `print-templates.service.ts:copyFromSystem` + 列表页：复制默认名带序号/日期（如「自验样卡 1129」），不再固定「我的样卡版式」；重名即时校验（输入框红边 + 「已存在同名模板」提示 + 提交按钮禁用），不等提交后报错。
- 列表页展示「当前生效」badge，标明同 kind 多介质时实际生效的那一份。

**验收证据**：浏览器复制出的模板名「自验样卡 1129」提交成功（不冲突）；列表样卡 A4/ZPL/TSPL 标「当前生效」badge（[01-template-list.png](computer:///Users/juzhongsun/Codes/projects/weave-order/verify/01-template-list.png)）。

### P1-7 队列任务卡死且无模板版本

**改动**（`print-jobs.service.ts`）：
- 入队时写入 `templateVersionId`（公司模板=真实版本 id；系统模板无版本=null，保持溯源语义清晰）。
- `sweepStaleJobs`：QUEUED 超阈值且代理未领取 → 置 FAILED，给出可见告警（「已等待 X，代理尚未领取」）。
- `mapJob`/`logs` 映射透出 `templateVersion`，记录页展示每单用了哪一版。

**验收证据**：
- 后端：`print.fixes.integration.test.ts`「入队写 templateVersion」直查 DB `printJobs` 表，断言公司模板任务 `templateVersionId` = 真实版本 id；系统兜底 = null。
- 打印抽屉队列每条任务在元信息行展示模板版本（`· vN`，系统模板无版本则不显示）+ 超时告警（`print-drawer.tsx`）；数据来自 `mapJob`/`logs` 返回的 `templateVersion`。

---

## 回滚路径自验（本地租户，非生产）

在本地默认演示租户完成完整闭环（未碰生产）：
1. 复制系统样卡 → 改名「自验样卡 1129」（模板 id `1b211f07-a53f-437c-814d-841bcea13e00`）。
2. 编辑器：发布前禁用 → 预览（降级，2 条 warning）→ 发布可用 → 发布 **v1**（`067cf433-…`）。
3. 加字段 → 预览 → 发布 **v2**（`ec309190-…`）。
4. 点 v1 的「切回这一版」→ `GET /api/print/templates/{id}` 返回 `template.activeVersion.version = 1`，反馈「已切回该版本：新打印从这一版出纸」（[08-rollback-to-v1.png](computer:///Users/juzhongsun/Codes/projects/weave-order/verify/08-rollback-to-v1.png)）。

---

## 测试总览（最终回归，全绿）

- 后端：`cd apps/api && npx vitest run test/print` → **9 文件 72 测试通过**，含本批新增 `print.fixes.integration.test.ts`（5）、`print.fixes.unit.test.ts`（13），无回归。
- 前端：`cd apps/web && npx vitest run` → 全量通过，含本批新增 `print-template-fixes.test.ts`（7）、`print-template-preview.test.tsx`（5），无回归。

---

## 未做项（P2 / 针式套打）及原因

按任务要求，P2 只出方案不改；针式套打为新能力单独排期。

1. **编辑器不校验 `kind`**：非样卡模板用 URL 硬进，`layout=null` 时可被空版式覆盖正文。
   方案：入口按 `kind` 拦截（非 `SAMPLE_LABEL` 直接 404/跳转列表）；在 `saveDraft` 与 `publishVersion` 两侧都校验 `isLayoutEditable(layout, kind)`，空版式/不匹配 kind 拒绝写入。本批未改：涉及入口路由守卫与两侧校验联调，风险面大于本批收益，单列。
2. **回滚 `activateVersion` 不清草稿**：回滚后编辑器回显旧草稿却提示「已切回该版本」（本批自验中已观察到 UI 草稿与 active 版本可短暂不一致，但 API 层 `activeVersion` 切换正确）。
   方案：`activateVersion` 成功后清（或重置）当前草稿版式，使编辑器回显与 active 版本一致；或明确提示「当前显示的是未发布草稿，打印将用已切回的版本」。本批未改：属交互一致性打磨，不阻塞出纸正确性。
3. **字号/二维码尺寸超范围静默夹值**（实测 999→48 / 999→60）。
   方案：编译期对超范围值返回可读 warning（「字号已夹取到 6–48pt」），而非静默改值。本批未改：纯提示增强，不影响功能。
4. **归档能力**：库表已有 `archivedAt` 且查询已过滤，但无写接口与 UI。
   方案：加 `POST /api/print/templates/:id/archive`（软归档，写 `archivedAt`，**不物理删除**），列表按「当前有场景 / 未启用」折叠展示；系统模板不可归档。本批未改：需配套 UI 折叠与权限，单列排期。注意任务原文「DELETE 无路由」→ 不补物理删除，只做软归档。
5. **针式套打**：format 目前只有 HTML(A4)/ZPL/TSPL，无连续纸与字符宽度模型。
   属新能力（新增 format + 字号/字符宽度模型 + 预览渲染），不在本批可用性修复范围内，单独排期，不塞进本批。

---

## 附：自验关键 JSON 响应（节选）

**系统模板 HTML 静态预览**（`GET /api/print/templates/system%2Fpicking-list%2Fclassic/static-preview`）：
```json
{ "format":"HTML", "pageSize":"A4", "isSystem":true, "html":"<!doctype html>...{{#lines}}...", "labelPreview":null }
```

**系统模板 ZPL 静态预览**（`GET /api/print/templates/system%2Fbox-label%2Fzpl/static-preview`）：
```json
{ "format":"ZPL", "isSystem":true, "labelPreview":{ "width":800, "height":800, "elements":[ {"type":"qr",...}, {"type":"rect",...}, {"type":"text",...} ] } }
```

**预览降级**（`POST /api/print/templates/{id}/preview`，租户未配 salesperson.phone）：
```json
{ "format":"HTML", "pageSize":"A4", "hasHtml":true, "warnings":["正式打印前需补：业务员","正式打印前需补：业务员电话"] }
```

**报价选项**（`GET /api/quotes?status=SENT&limit=100` → UI 文案）：
```
已发送 · 自验客户 · #3857fe95 · 2026/11/29 · ¥2400.00 · 2 行
```

**回滚后 active 版本**（`GET /api/print/templates/1b211f07-...`）：
```json
{ "template":{ "activeVersion":{ "version":1, "id":"067cf433-cd3b-4f16-9f3a-8230ab98de73" } }, "versions":[{"version":2},{"version":1}] }
```

**dirty 离开拦截**（点面包屑链接 → 取消 confirm）：
```json
{ "stayedOnEditor":true, "stillDirty":true }
```
