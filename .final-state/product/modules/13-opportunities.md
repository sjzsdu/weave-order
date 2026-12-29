# 商机与挖掘

商机是从公开渠道挖掘出的潜在客户线索。商机页在桌面导航「资源」组内，入口 `/panorama/opportunities`；线索由人筛选后忽略或转为客户。

## 1. 功能清单

| 能力 | 支持 | 说明 |
| --- | --- | --- |
| 商机列表 | 是 | `GET /api/opportunities?status=`；按 `createdAt` 倒序；`status` 不传查全部 |
| 四页签 | 是 | 待筛选 `open`、挖掘中 `mining`、已转客户 `converted`、已忽略 `ignored`；`?tab=` 深链直达 |
| 页签计数 | 是 | 与列表同源；`counts.mining = active ? openCount : 0`；挖掘中页签展示同一批 `open` 候选池 |
| 挖掘任务状态 | 是 | `GET /api/opportunities/mining`；返回 `active`、`found`、`error`、`lastRunAt`；无状态行按未开始渲染 |
| 挖掘关键词配置 | 是 | `GET/PUT /api/opportunities/mining/config`；1–10 个关键词，单个 ≤64 字符；弹层内 chips 编辑，行内校验 |
| 发起挖掘 | 是 | `POST /api/opportunities/mining`；同步入队并返回入队后状态，管道在请求外执行 |
| 挖掘进度 | 是 | 运行期间每 4 秒刷新列表与状态；顶部进度条按 `found / 20` 显示，结束后按 `found` 给结果提示 |
| 忽略商机 | 是 | `POST /api/opportunities/:id/ignore`；前端二次确认；终态不可撤销 |
| 转为客户 | 是 | `POST /api/opportunities/:id/convert`；先跳 `/panorama/customers?new=1&opportunityId=&name=` 建客户，再绑定 `customerId`；转后跳客户详情 |
| 手动添加客户 | 是 | 页头跳 `/panorama/customers?new=1`，不生成商机条目 |
| 搜索/筛选商机 | 否 | 列表只按状态页签切换，无关键字搜索与多维筛选 |
| 编辑商机 | 否 | 公司名、来源、匹配理由写入后不可改 |
| 恢复已忽略/已转商机 | 否 | 终态，不提供撤销 |
| 小织会话商机工具 | 未实现 | 工具目录未登记商机读取或挖掘工具 |

## 2. 字段

### 2.1 商机 `opportunities`

| 字段 | 类型 | 必填 | 默认 | 说明 |
| --- | --- | --- | --- | --- |
| `id` | UUID | 是 | 自动生成 | 商机 ID |
| `tenantId` | UUID | 是 | 会话注入 | 租户隔离 |
| `companyName` | 文本(255) | 是 | — | 公司名称；同租户 `open`/`converted` 同名去重 |
| `source` | 文本(64) | 是 | — | 来源渠道名，原文展示，不建字典外键 |
| `reason` | 文本 | 是 | 空串 | 一句话匹配理由；抽取契约 1–2000 字符 |
| `status` | 枚举 | 是 | `open` | `open`、`converted`、`ignored` |
| `customerId` | UUID 引用客户 | 否 | `null` | 转客户后指向同租户客户；`ON DELETE RESTRICT` |
| `createdAt` | 时间 | 是 | 当前时间 | 列表排序依据 |
| `updatedAt` | 时间 | 是 | 当前时间 | 状态变更时更新 |

### 2.2 挖掘任务状态 `opportunity_mining_state`

| 字段 | 类型 | 必填 | 默认 | 说明 |
| --- | --- | --- | --- | --- |
| `tenantId` | UUID | 是 | — | 主键，每租户一行 |
| `active` | 布尔 | 是 | `false` | 任务是否运行中 |
| `found` | 整数 | 是 | `0` | 本轮已发现并落库条数；进度条与结果提示口径 |
| `error` | 文本 | 否 | `null` | 业务语言失败原因，不透网关原文 |
| `lastRunAt` | 时间 | 否 | `null` | 入队与结算时间；同时作为本轮运行令牌 |
| `updatedAt` | 时间 | 是 | 当前时间 | 进度与结算更新时间 |

### 2.3 挖掘关键词配置 `opportunity_mining_config`

| 字段 | 类型 | 必填 | 默认 | 说明 |
| --- | --- | --- | --- | --- |
| `tenantId` | UUID | 是 | — | 主键，每租户一行 |
| `keywords` | 文本数组 | 是 | `[]` | 去重后的关键词；空数组 = 尚未配置 |
| `createdAt` / `updatedAt` | 时间 | 是 | 当前时间 | 配置时间 |

### 2.4 抽取线索 `MiningLead`

| 字段 | 类型 | 约束 | 说明 |
| --- | --- | --- | --- |
| `companyName` | 文本 | 1–255 | 写入前 trim；缺字段整条丢弃 |
| `source` | 文本 | 1–64 | 来源渠道名，如「公开搜索」 |
| `reason` | 文本 | 1–2000 | 一句话匹配理由 |

## 3. 状态与流转

### 商机条目

| 当前状态 | 可流转到 | 触发方式 |
| --- | --- | --- |
| `open` | `ignored` | `POST /api/opportunities/:id/ignore` |
| `open` | `converted` | `POST /api/opportunities/:id/convert`，需同租户 `customerId` |
| `converted` / `ignored` | 终态 | 不再接受操作 |

### 挖掘任务

| 当前状态 | 可流转到 | 触发方式 |
| --- | --- | --- |
| 未开始 / 已结算 | `active=true` | `POST /api/opportunities/mining` 入队成功 |
| `active=true` | `active=false`，`error=null` | 管道跑完，保留已落库线索 |
| `active=true` | `active=false`，`error` 非空 | 渠道/模型失败或 5 分钟超时，保留已落库线索 |

## 4. 业务规则

1. 关键词保存先 trim 再判空与去重，至少 1 个、最多 10 个，单个 ≤64 字符；未配置时发挖掘任务返回 `MINING_NOT_CONFIGURED`，前端先弹配置面板。
2. 配置面板保存成功后立即发起本轮挖掘；无配置错误 `MINING_NOT_CONFIGURED` 也引导打开配置面板。
3. 并发闸在数据库层收口：仅 `active=false`、`lastRunAt` 为空或超过 6 分钟陈旧的租户行可入队；重复入队返回 `MINING_ALREADY_ACTIVE`。
4. 入队将 `active=true`、`found=0`、`error=null` 并写入 `lastRunAt`；管道在 `runDetached` 重开的租户会话中执行，不占用请求的 RLS 连接。
5. 管道按关键词依次处理：公开页面摘要（标题、链接、摘要）→ 模型抽取 `MiningLead` → 批内 trim 去重 → 同租户 `open`/`converted` 同名跳过 → 落库 `status=open` → 更新 `found` → 结算。
6. 只处理 provider 返回的公开页面摘要，不抓正文、不抽取联系方式。
7. 单轮线索上限 20 条；触顶即停止剩余关键词的搜索与抽取，进度条按同一上限渲染。
8. 单轮硬超时 5 分钟；超时或渠道/模型失败时结算业务语言 `error`，不透内部地址与网关原文；已发现条目保留。
9. 未配置公开搜索渠道时显式失败 `MINING_CHANNEL_NOT_CONFIGURED`，不返回假空结果。
10. 入队时的 `lastRunAt` 是本轮运行令牌；结算后迟到的 provider 结果丢弃，陈旧执行器不得改写新一轮状态或线索。
11. 抽取使用任务标签 `OPPORTUNITY_LEADS`；`LLM_PROVIDER=openai-compatible` 且 `settings.allowExternal=true` 时走外部模型，否则本地规则实现。
12. 列表与四页签计数由同一批行计算；`found` 只用于进度条，不参与页签徽章计数。
13. 忽略与转客户的 `status='open'` 条件并入 `UPDATE ... WHERE`，并发双击第二次命中 0 行，不覆盖已有终态。
14. 转客户校验 `customerId` 属于同一租户；客户不存在返回 `RESOURCE_NOT_FOUND`。
15. 所有读接口校验 `opportunity.read`，写接口校验 `opportunity.convert` 且仅接受人类成员；页面无能力时显示不可达兜底。

## 5. 权限

| 操作 | 所需能力 | 允许角色 |
| --- | --- | --- |
| 查看商机列表、挖掘状态、关键词配置 | `opportunity.read` | 全部 7 种角色 |
| 保存挖掘关键词 | `opportunity.convert` | OWNER、MANAGER、SALES、MERCHANDISER、SAMPLE_ADMIN |
| 发起挖掘 | `opportunity.convert` | OWNER、MANAGER、SALES、MERCHANDISER、SAMPLE_ADMIN |
| 忽略商机 | `opportunity.convert` | OWNER、MANAGER、SALES、MERCHANDISER、SAMPLE_ADMIN |
| 转为客户 | `opportunity.convert` | OWNER、MANAGER、SALES、MERCHANDISER、SAMPLE_ADMIN |
| 新建客户（转客户前置动作） | `customer.write` | OWNER、MANAGER、SALES、MERCHANDISER、SAMPLE_ADMIN |

`opportunity.convert` 与 `customer.write` 角色集合一致；FINANCE、VIEWER 只读商机。侧栏「商机」项未声明能力门槛，由路由页与接口做第二道校验。

## 6. 租户可配置

| 配置项 | 位置 | 影响 |
| --- | --- | --- |
| 挖掘关键词 | 商机页 > 挖掘范围 | 本轮搜索与抽取的范围；页头显示关键词个数 |
| 小织模型覆盖 | 设置 > 小织模型 | 挖掘抽取使用的网关、模型、白名单、自带 Key；用量记在本租户 |

| 不可配置 | 说明 |
| --- | --- |
| 单轮线索上限 | 固定 20 条 |
| 单轮硬超时 | 固定 5 分钟 |
| 关键词个数与长度 | 固定 1–10 个、单个 ≤64 字符 |
| 公开搜索渠道地址与密钥 | 平台环境变量配置，不落库、不进日志 |
| 商机字段与状态机 | 固定为 `open` / `converted` / `ignored` |

契约 `PUT /api/settings/llm` 还支持 `allowExternal`、`dailyTokenBudget` 等字段，设置页未暴露对应控件。
