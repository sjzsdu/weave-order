# 最终态入口

状态：freeze.yaml 含 v1（WAN-244）与 v2（WAN-251）两条冻结记录，均已合并至 main 并启用。以 freeze.yaml 为冻结事实，历史报告和各层正文中的“未冻结/空记录/待下一层”等表述均为历史快照，明确标注为历史，不覆盖当前版本记录。

入口：[product/INDEX.md](product/INDEX.md)、[ui/INDEX.md](ui/INDEX.md)、[architecture/INDEX.md](architecture/INDEX.md)、[收编报告](adoption-report.md)。

| 目录 | 写者 | 内容 |
| --- | --- | --- |
| `product/` | 巧匠 | 产品定位、问题、路线图、产品契约与决策 |
| `ui/` | 梓人 | 多端覆盖、语义 token、真实组件映射、屏幕与流程 |
| `architecture/` | 鲁班 | 系统、逐端 UI 基底、契约、模块与不变量 |
| `archive/` | 织序协调迁移 | 保留历史原文及其来源、替代关系 |
| `freeze.yaml` | 织序 | 只追加的冻结记录，v1 历史条目不可改写 |

收编顺序：product → ui → architecture → 织序冻结 → 人审阅首版。
首次建立时，product 完成后由鲁班先提供 `architecture/ui-substrate.md` 作为 UI 的必读前置；
这一步仅核实既有技术约束，完整 architecture 收编仍在 UI 之后进行。不得由 UI 或协调者代写架构层。

每层所有者维护 `INDEX.md`，列出全部规范、稳定 ID、状态及历史文档的替代关系。
事实、有效决策、提案与未验证项须分开。不得通过收编宣称代码已符合目标设计。
React 18/19、Tailwind 3/4 的既有并存需显式记录，本任务不统一依赖、不改业务代码。

冻结记录包含 `version`、`frozen_at`、三层 commit SHA、`scope` 与 `approved_by`；
冻结前逐层核实内容、引用、INDEX 与提交一致。记录只追加，纠错发新版本。
首版冻结与收编报告经真实人类审阅通过后，才允许派发 `consumed_freeze: 1` 的实现任务。
实现者读冻结 SHA 对应的全量目录，用 git diff 定位变更；包公独立复核，生产发布另需授权。

CI 对仅改最终态目录、docs Markdown/HTML 或根 README 的 push/PR 使用 `paths-ignore`，
不触发全量构建。`docs/` 中的可执行脚本不在忽略范围；混合源码或 workflow 变更仍跑 CI。
此设置不取消必需检查：若仓库保护要求被过滤的检查，缺失检查仍是合并阻塞，禁止绕过。
tag 发布与 nightly 工作流保持其原有触发规则。
