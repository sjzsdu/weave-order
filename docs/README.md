# 文档与证据

当前规范入口：[产品](../.final-state/product/INDEX.md)、[UI](../.final-state/ui/INDEX.md)、[架构](../.final-state/architecture/INDEX.md)；冻结版本以 [freeze.yaml](../.final-state/freeze.yaml) 为准。

- [生产环境清单](media-production-checklist.md)：生产变量、启动门禁与发布前检查。§4.1 的 dotenv 块由 `apps/api/test/production-env-gate.test.ts` 直接读取，改动须同步。
- `acceptance/`：验收证据，说明当时的观察结果，不证明当前版本通过。
- `design/`：历史设计稿，只作背景解释。

其他历史文档只存在于 git 历史，不在工作区保留副本。
