# 事项与工作台

事项是绑定客户、样品与数量的业务聚合根，数据模型与接口仍在服务端保留，桌面导航入口已移除。工作台是打开产品后的第一屏，采用「宿主 + 分区注册」骨架，承载待关注四组、小织合并时间线与输入入口。

## 1. 功能清单

### 事项（服务端保留，前端入口已移除）

| 能力 | 支持 | 说明 |
| --- | --- | --- |
| 事项列表 | 保留 | `GET /api/items`；支持 `status`、`filter=mine`、`sampleId`、`cursor`、`limit` |
| 新建事项 | 保留 | `POST /api/items`；需客户、样品、数量齐备 |
| 查看详情 | 保留 | `GET /api/items/:id`；含客户/样品投影与 `allowedTransitions` |
| 状态迁移 | 保留 | `POST /api/items/:id/transition` |
| 撤销状态迁移 | 保留 | `POST /api/items/:id/transition/undo`；一次性令牌，60 秒内 |
| 完成事项 | 保留 | `POST /api/items/:id/complete`；须存在 `SENT`/`ACCEPTED` 报价 |
| 事项下报价 | 保留 | `GET/POST /api/items/:id/quotes` |
| 事项时间线 | 保留 | 读取 `entityType=item` 的审计事件 |
| 一级导航入口 | 否 | 「事项」已从侧栏与移动端底部导航移除；`/items` 307 到 `/workbench` |
| 事项列表/详情页面 | 否 | 无前端页面；只读存档与前端恢复未实现 |

### 工作台

| 分区 | 槽位 | 功能 |
| --- | --- | --- |
| `intent.entry` 一句话开工 | 主 | 输入条跳 `/xiaozhi?compose=1`；深链追问条并入同一分区 |
| `attention` 待关注 | 主 | 一张卡内四组：等你决定、有异常、待发货、待收款；组头计数与行同源 |
| `agent.timeline` 小织 | 主 | 合并原「小织在做/正在进行/最近动态」：上部进行中意图与运行事件，下方按自然日分组历史；失败/超时可重试，未终态可撤销 |
| `summary.today` 今日 | 副 | 标题结论 + 完成/待决定/客户三个数字 |
| `inbox` 收件箱 | 副 | 客户报价分享留言的未处理行与「标记已处理」 |
| `onboarding` 开张清单 | 副 | 仅新工作台或未完成时注册；4 步：建客户、建样品、起报价、确认报价；收起/跳过存服务端 |
| 打印中心入口 | 页头动作 | 全局抽屉，不占一级导航 |

### 导航形态

| 端 | 形态 | 入口 |
| --- | --- | --- |
| 桌面侧栏 | 顶层「工作台、小织」；资源组「商机、客户、样品、模板」；交易组「报价、订单」；设置组「工作区」 | `SIDEBAR_GROUPS`；`⌘1` 工作台、`⌘2` 小织、`⌘,` 设置 |
| 桌面窄屏底部 | 4 项 | 工作台、小织、资源、设置（`MOBILE_NAV`）；仅新 IA 显示 |
| 旧 IA 附加 | 「更多」组 | 审批（`quote.approve`）、日志（`audit.read.own`）；`workspaceIA=legacy` 或 `weave_ia=legacy` 时出现，其余侧栏入口不变 |
| 独立 Taro 移动端 | 5 个底部 tab | 待办、客户、开报价、样品、我的；见 [12-mobile.md](12-mobile.md) |

## 2. 字段

### 2.1 事项 `items`

| 字段 | 类型 | 必填 | 默认 | 说明 |
| --- | --- | --- | --- | --- |
| `status` | 枚举 | 是 | `IN_PROGRESS` | `IN_PROGRESS`、`WAITING_INPUT`、`WAITING_DECISION`、`COMPLETED`、`CLOSED` |
| `customerId` | 客户 | 是 | — | 非 `DRAFT`/`ARCHIVED` 客户 |
| `sampleId` | 样品 | 是 | — | 非 `DRAFT`/`ARCHIVED` 样品 |
| `quantityMilli` | 数量(千分之一) | 是 | — | 数量，与样品单位一致 |
| `unit` | 枚举 | 是 | 样品单位 | 米、千克、码、件 |
| `currentStage` | 文本(64) | 否 | 系统写入 | 展示阶段 |
| `nextAction` | 文本(255) | 否 | 系统写入 | 下一步动作 |
| `sourceIntentId` | 意图 | 否 | — | 来源意图 |
| `createdBy` | 成员 | 是 | 当前用户 | 创建人 |

### 2.2 创建结果

| 结果 | 含义 |
| --- | --- |
| `CREATED` | 新建成功，写 `ITEM_CREATED` 审计 |
| `CONTINUED` | 命中同客户 + 同样品 + 同数量 + 同单位的非终态事项，返回已有事项 |
| `NEEDS_INPUT` | 缺客户/样品/数量，不落库，返回缺失字段 |

### 2.3 工作台分区描述符 `WorkbenchSectionDescriptor`

| 字段 | 类型 | 说明 |
| --- | --- | --- |
| `id` | 文本 | 稳定标识，如 `attention` |
| `title` | 文本 | 分区标题 |
| `slot` | 枚举 | `main` / `aside` |
| `priority` | 整数 | 槽内升序，同值保持注册顺序 |
| `requiredCapabilities` | 能力数组 | 命中任一即可见；缺省全员可见 |
| `count` | 函数 | 返回徽章计数；`null` 不计数 |
| `load` | 函数 | 分区自取数据 |
| `states` | 结构 | 六类边界自声明：`loading`、`empty`、`error`、`noCapability`、`overflow`、`narrow` |

槽内上限：`main` 4 个、`aside` 3 个；超出的分区折叠为「还有 N 个分区」链接。

### 2.4 待关注四组

| 组 | 计数单位 | 可见能力（任一） | 去向 |
| --- | --- | --- | --- |
| 等你决定 | 件 | `quote.approve`、`sampleShipment.confirm` | `/approvals`，含批准/拒绝单据与小织确认卡 |
| 有异常 | 项 | `quote.write`、`shipment.write`、`receivable.read` | 驳回单据、发货差异、超期应收 |
| 待发货 | 单 | `shipment.write`、`shipment.confirm` | `/panorama/orders` |
| 待收款 | 笔 | `payment.record` | `/panorama/receivables` |

## 3. 状态与流转

### 事项

| 当前状态 | 可流转到 | 触发方式 |
| --- | --- | --- |
| `IN_PROGRESS` | `WAITING_INPUT` | 缺少信息 |
| `IN_PROGRESS` | `WAITING_DECISION` | 已有方案，等拍板 |
| `IN_PROGRESS` | `COMPLETED` | 存在 `SENT`/`ACCEPTED` 报价 |
| `WAITING_INPUT` | `IN_PROGRESS` | 补齐信息 |
| `WAITING_INPUT` | `CLOSED` | `/transition` 转终态 |
| `WAITING_DECISION` | `IN_PROGRESS` | 确认或改价后继续 |
| `WAITING_DECISION` | `CLOSED` | `/transition` 转终态 |
| `COMPLETED` / `CLOSED` | 终态 | 不再接受迁移或撤销 |

- `WAITING_INPUT` 与 `WAITING_DECISION` 不直连。
- 非终态迁移后 60 秒内可凭一次性令牌撤销；撤销写 `ITEM_STATUS_REVERTED` 审计。
- 完成写 `ITEM_COMPLETED` 审计，记录证据报价 ID；已关闭事项不能标记完成。

### 分区边界

| 阶段 | 行为 |
| --- | --- |
| `loading` | 骨架占位；刷新时保留上一版正文 |
| `error` | 卡内错误条与重试，不拖垮整页 |
| `empty` | 分区自报空态文案 |
| `noCapability` | 无能力分区不进 DOM |
| `overflow` | 超出槽位上限折叠为链接 |

## 4. 业务规则

1. 只有在客户、样品、数量三项齐备且非草稿/归档时才创建事项；单位须与样品一致；缺项返回 `NEEDS_INPUT`。
2. 同客户 + 同样品 + 同数量 + 同单位存在非终态事项时返回 `CONTINUED`，不重复建。
3. 完成必须有可观察业务结果：优先按 `quotes.itemId` 匹配 `SENT`/`ACCEPTED` 报价；仅 `itemId` 为空的老报价退回同客户 + 同样品匹配。
4. 状态迁移、撤销、完成都写审计；关闭为终态，通过 `/transition` 到 `CLOSED`。
5. 事项前端入口已移除：`/items` 307 到 `/workbench`；`packages/schema` 的 `WORKSPACE_NAV` 常量仍含 `/items`，但桌面壳不消费该常量。
6. 工作台宿主只认分区自报的 `count()`，页头徽章 = 可见分区计数之和，不在页头另算一遍；「待关注」四组共享一张卡，徽章与「等你决定」组同源。
7. 「等你决定」组显示小织确认卡与待审批单据；无 `quote.approve` 且无 `sampleShipment.confirm` 的成员页头不显示「N 件等你决定」。
8. 「有异常」组超期项需同时具备 `receivable.read` 与 `payment.record`；组头计数取摘要全量 `overdueCount`，不受列表截断影响。
9. 小织合并时间线只列最近 4 条意图；进行中只数 `QUEUED`/`RUNNING`/`NEEDS_INPUT`；历史按自然日分组，最多 10 条事件。
10. 开张清单完成判定只看服务端统计；收起/跳过存服务端，换设备一致。
11. 动态只显示后端投影好的业务事件，不在前端拼接客户名/样品名等敏感信息。
12. 待发货列表展示订单号、客户、已发/总量、发货单张数与差异标记；最多 6 行，超出给出「查看全部」链接。

## 5. 权限

| 操作 | 所需能力 | 允许角色 |
| --- | --- | --- |
| 查看工作台 | 登录 + 数据范围 | 全部 |
| 事项读接口 | 登录 + 数据范围 | 全部 |
| 新建事项 | 登录 + 数据范围 | 全部 |
| 事项状态迁移 | `item.write` | OWNER、MANAGER、SALES、MERCHANDISER、SAMPLE_ADMIN |
| 撤销状态迁移 | 未校验 `item.write`；仅校验一次性令牌与有效期 | 登录用户；待确认是否补齐能力校验 |
| 完成事项 | 未校验 `item.write`；仅校验存在 `SENT`/`ACCEPTED` 报价 | 登录用户；待确认是否补齐能力校验 |
| 批准「等你决定」报价 | `quote.confirm` | OWNER、MANAGER |
| 批准寄样草稿 | `sampleShipment.confirm` | OWNER、MANAGER、SALES |
| 批准小织确认卡 | 卡片声明的能力 | 仅当前待办人；无能力只能转交 |
| 待发货分组 | `shipment.write` 或 `shipment.confirm` | OWNER、MANAGER、MERCHANDISER |
| 待收款分组 | `payment.record` | OWNER、MANAGER、FINANCE |
| 有异常分组（驳回） | `quote.write` | OWNER、MANAGER、SALES |
| 有异常分组（发货差异） | `shipment.write` | OWNER、MANAGER、MERCHANDISER |
| 有异常分组（超期应收） | `receivable.read` + `payment.record` | OWNER、MANAGER、FINANCE |

## 6. 租户可配置

| 配置项 | 位置 | 影响 |
| --- | --- | --- |
| 工作区形态 | 租户设置 `workspaceIA`，会话级 cookie `weave_ia` 可覆盖 | 默认 `new`；`legacy` 时在侧栏追加「更多」组，并保留 `/today`、`/panorama` 旧页与审批队列 |
| 开张清单 | 服务端记录 | 新租户引导步骤与收起/跳过状态 |

不支持租户自定义事项字段、阶段文案、状态机或工作台分区注册表。
