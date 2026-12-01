# WAN-239 桌面报价人工确认

D1 在本片替代旧桌面报价金额审批与“批准即发送”文案。寄样仍用原审批接口；不改变后端权限、业务账本、手机或导航。

## 设计与可行性

当前实际导航 `工作台 → /workbench → TodayPage`，新 IA 和旧 IA 都可进入。复用 `QuoteWorkbench`，增加 `/quotes/:quoteId`，允许旧报价没有 itemId；实际存在的 itemId 仍用于返回事项。旧事项报价路由继续使用同一组件。`/approvals?id=:id&kind=quote` 在两种 IA 都替换为该 quoteId 的工作面；无 id 给恢复入口，非法/无权对象用服务端错误说明恢复。旧 composer DRAFT 只提供核对确认入口，分享禁用。

可行性核对：`GET /quotes?status=DRAFT&limit=20&cursor=...` 提供客户及状态；列表缺规格/数量/单价，使用已有 `GET /quotes/:id` 补齐已加载卡片（每页最多 20 个详情请求，按需加载下一页）。不存在必须补齐的后端字段。列表与详情均走原 HTTP client/Zod，不修改共享 mock 或生产鉴权。客户名在工作面读已有客户详情；不根据技术 ID 猜客户名。

| 状态                          | 可见事实与行动                                                            |
| ----------------------------- | ------------------------------------------------------------------------- |
| 加载                          | 明确读取中，不制造待办或“全部处理完”                                      |
| 无 DRAFT / 无寄样待办         | 显示空态和建客户/业务全景入口                                             |
| 有 DRAFT                      | 每张卡显示客户、规格、数量单位、单价与合计；进入自己的 quoteId            |
| 信息不全 / 过期               | 禁止确认，回事项/报价列表补齐并重新生成                                   |
| 可确认                        | 查看实时依据、改价保存，再明确点击确认；有未保存输入时阻止确认            |
| 无 capability                 | 保留可读报价，禁用确认；说明 OWNER/MANAGER + 有效人类会话，服务端拒绝为准 |
| 401 / 403 / 404 / 409         | 重新登录、联系负责人、回工作台选择、刷新核对；不转旧金额审批              |
| 网络 / 5xx / 无法解析确认回执 | 结果未知，冻结改价，重试保留原版本与幂等键；同步 ref 锁阻止并行请求       |
| SENT / ACCEPTED               | 已确认价格；刷新报价/事项/待办；不推断客户收到                            |
| 复制 / 分享链接               | 用户独立触发；复制失败保留文本，生成链接不代表发送或客户已收              |

未知确认的 key/version 按租户 + membership + quoteId 保存到 sessionStorage（不含凭据），同一标签页刷新/重新登录返回后可以重试；存储不可用时当前页面仍保留重试。标签页关闭后的未知结果需重新读取对象状态。已知拒绝清理当前尝试，未知结果的再次拒绝保留尝试。成功回执先更新报价缓存，再刷新各读模型。

## 复现（不启动真实业务 API 或数据库）

```sh
pnpm install --frozen-lockfile --offline
pnpm --filter @weave-order/schema build
pnpm --filter @weave-order/core build
pnpm --filter @weave-order/ui build
pnpm --filter @weave-order/web test
pnpm --filter @weave-order/core test
pnpm --filter @weave-order/web typecheck
pnpm --filter @weave-order/core typecheck
pnpm --filter @weave-order/web lint
pnpm --filter @weave-order/core lint
pnpm exec eslint e2e/specs/desktop-quote-mock
pnpm exec tsc -p e2e/tsconfig.json --noEmit
pnpm --filter @weave-order/web build
pnpm exec playwright test --config e2e/desktop-quote.config.ts
git diff --check
```

独立 Playwright 配置只启动生产构建的 Next web，`API_PROXY_TARGET` 指向关闭的本机端口，所有 `/api/**` 请求由测试层拦截。不会执行默认 journey-a 的 seed/globalSetup，不启动真实 API、迁移、demo 或数据库。真实 HTTP client 及实际 Chromium 渲染参与验证，后端是 mock。两视口分别为 1440×1000、390×1000；截图含完整页面，断言页面不横向溢出。

六态映射：待办为 normal/empty/loading/error/denied/long；工作面为 normal/无效对象404（由深链测试验证）/loading/error/denied/long，另含缺信息、过期、401、服务端确认403/409/500、未知结果、确认成功和主动分享。依据与主行动均使用真实组件。

现有桌面 journey-a 会写真实库，本片未运行。没有同环境、经批准的像素基线，因此未执行像素 diff、未更新任何基线；当前截图交独立视觉审查。macOS Chromium 结果不冒充 Linux CI 像素一致性。

## 交付与门禁

最终实际执行计数、候选 head SHA、浏览器版本、截图与日志在 issue 附件证据包和 PR 描述；不把过程运行累计成最终通过数。首轮 4 个浏览器用例中 3 通过、1 夹具失败：样单用例复用了 mock 报价批准动作，导致读取时已经“已决策”，已修正夹具为独立寄样回执，原断言保留。390px 发现原工作面 grid 子项最小宽度导致明细表撑宽页面，局部增加 min-w-0 修复；保留整页宽度断言。开发服务器的 Next DevTools 遮挡底部工作台导航，所以最终改用生产构建进行 mock 回归，不隐藏产品节点或强制点击。初始 lint 的剪贴板 stub require-await 与 Card 不支持 role 的类型错误已修复。

S0/WAN-230 是真实授权/审计与最终旅程验收依赖。尚未验证 OIDC/浏览器会话、ACTIVE membership、OWN/TEAM/ALL、跨租户、PAT 拒绝和事务审计计数。S0 通过后，需针对同候选 SHA 的确认一次性栈补验，不能凭 mock 结果合并。不部署、不联系客户、不自行合并；由织序安排包公独立复核当前 head。

回退：revert 本片提交并重建 web，无迁移或数据库回滚。环境变量沿用现有运行方式，无新增产品配置；本配置中端口仅供独立 mock 验证。部署仍遵循根 README，本片不执行上线。

## 首轮独立 FAIL 返工

基线 `074e29fc8b18dfe7e5660bc71ef9db54b081f15c` 的两项独立发现均有效：待办卡按详情隐藏但计数仍按列表 DRAFT；分享本地夹具遗漏 `QuoteShareStatsList.quoteId`，原测试只检查创建请求数，不能证明分享面板成功读取。原 58 条通过数不代表这两项已验收。

修复后，待办 hook 集中读取详情并导出一组最新有效对象，卡片、标题/徽章、正在进行与空态共用。详情读取期间保持加载态，详情失败仍保留原报价的读取恢复入口。新增两种竞态回归：旧列表两条 DRAFT + 详情全部 SENT，剩余 0；一条 SENT 一条 DRAFT，剩余 1。两者都验证卡片数量、计数及空态一致。

本地分享夹具补齐 quoteId，创建后的列表返回对应链接的合法统计记录。保留原请求数断言，额外要求首次空列表正常读取、创建后读取到 1 条链接与“等待查看”、没有原始校验错误和错误提示，再截图。未修改共享 mock、后端或手机。

复用包公附件 `01a2330a-7a3a-766a-beed-08df8b8e7028` 的原补测脚本重跑（由实现者执行，不构成新的独立判定）。新完整 SHA、最终执行计数、双视口竞态/分享截图、失败复现日志及附件来源哈希见本轮证据包。S0 门禁及无像素基线的限制维持不变。
