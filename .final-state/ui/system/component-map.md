# 组件映射

技术栈与共享包以 `../architecture/ui-substrate.md` 为准；共享包只使用根导出，不使用深层 export。语义 token 唯一事实源为 `@weave-order/ui` 的 `dist/tokens.js`。

## 外壳与通用原语

| 设计元素 | 真实导入路径 / 类 | 归属 | 状态 |
| --- | --- | --- | --- |
| 桌面侧栏分组与窄屏底部 4 项 | `apps/web/src/desktop-nav.ts`（`SIDEBAR_GROUPS`、`MOBILE_NAV`）；`.wx-sidebar` / `.wx-nav-item` | web | resolved |
| 顶栏、面包屑、头像 | `apps/web/app/weave.css`（`.wx-app`、`.wx-brand`、`.wx-crumb`、`.wx-avatar`） | web | resolved |
| card / badge / button / 空态 / 加载 | `@weave-order/ui`（`packages/ui/dist/index.js`：`Card`、`Badge`、`Button`、`EmptyState`、`Spinner`）；`.wx-card` / `.wx-badge` / `.wx-btn` / `.wx-empty` | 共享 UI + web | resolved |
| table / notice / progress / skeleton / 输入 | `apps/web/app/weave.css`（`.wx-table`、`.wx-notice`、`.wx-progress`、`.wx-section-skeleton`、`.wx-input`） | web | resolved |
| 金额与数量格式化 | `@weave-order/ui`（`packages/ui/dist/index.js`：`MoneyText`、`formatMoney`）；`@weave-order/schema`（`packages/schema/dist/index.js`） | 共享 UI + schema | resolved |

## 工作台 S-005

| 设计元素 | 真实导入路径 / 类 | 归属 | 状态 |
| --- | --- | --- | --- |
| 宿主、页头同源徽章、主副两槽、溢出折叠 | `apps/web/src/workbench-host.tsx`（`WorkbenchHost`、`SectionBoundary`） | web | resolved |
| 分区描述符与六类边界 | `@weave-order/schema`（`WORKBENCH_SLOT_LIMIT`、`WorkbenchSectionDescriptor`、`SectionStates`）；`apps/web/src/workbench-section.ts` | schema + web | resolved |
| 一句话开工 / 待关注四组 / 小织合并时间线 / 今日 / 收件箱 / 开张清单 | `apps/web/app/(desktop)/workbench/page.tsx` | web | resolved |
| 打印中心抽屉 | `apps/web/app/weave.css`（`.wx-card` / `.wx-notice` 全局抽屉形态） | web | resolved |

## 商机与挖掘 S-019

| 设计元素 | 真实导入路径 / 类 | 归属 | 状态 |
| --- | --- | --- | --- |
| 四页签、计数、进度条、忽略二次确认、转客户跳转、不可达兜底 | `apps/web/app/(desktop)/panorama/opportunities/page.tsx` | web | resolved |
| 关键词 chips 弹层与行内校验 | `apps/web/app/(desktop)/panorama/opportunities/mining-keywords-dialog.tsx` | web | resolved |
| 商机与挖掘状态/错误码 | `@weave-order/schema`（`packages/schema/dist/index.js`：`Opportunity`、`OpportunityMiningState`、`OPPORTUNITY_MINING_KEYWORD_LIMIT`） | schema | resolved |

## 设置 13 分栏 S-020

| 设计元素 | 真实导入路径 / 类 | 归属 | 状态 |
| --- | --- | --- | --- |
| 13 分栏一层直达左栏与 `?section=` 回落 | `@weave-order/schema`（`SETTINGS_NAV_GROUPS`、`SETTINGS_NAV_ITEMS`）；`apps/web/app/(desktop)/settings/settings-nav.tsx`（`SettingsNav`、`resolveSectionKey`） | schema + web | resolved |
| 页面外壳与只读态分流 | `apps/web/app/(desktop)/settings/page.tsx`、`settings.module.css` | web | resolved |
| 成员与权限 | `apps/web/app/(desktop)/settings/members-section.tsx` | web | resolved |
| 权限一览矩阵 | `apps/web/app/(desktop)/settings/permissions-section.tsx`；`@weave-order/schema`（`CAPABILITY_ROLES`） | web + schema | resolved |
| 字段选项与编号规则两列交互 | `apps/web/app/(desktop)/settings/code-rules-section.tsx` | web | resolved |
| 小织会话与租户模型覆盖 | `apps/web/app/(desktop)/settings/model-section.tsx` | web | resolved |

## propose-new

无。本轮所有设计元素均映射到 `origin/main` 已存在的真实路径与样式类；未引入新组件、新框架或新依赖。
