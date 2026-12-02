---
id: A-VAL-001
status: review-ready
---

# WAN-248 验证与独立复核清单

指定集成基线 `6c788fcc8573fc68d25c0b188f08833d88a36c34`。消费 [产品 28 份](../product/INDEX.md)、[UI 31 份](../ui/INDEX.md) 与 WAN-246 基底，再以 `dd087ce..6c788fc` diff 定位新增 UI。业务事实以源码、schema、测试和历史验收分开记录，不把已读测试当作本轮执行。

静态复核范围：INDEX 集合及稳定 ID；三层文档本地引用；41 份来源集合与 `sources.md` 一致；旧路径仅插入架构导航，新归档/复用归档与指定 Git 原文逐字节比较并校验 blob/SHA256；manifest、pnpm importers、Cargo、组件导出与样式入口；路径限定及 Git 空白检查。

| 检查 | 实际结果 |
| --- | --- |
| 索引及来源 | architecture 12、product 28、UI 31 份集合一致；架构已分配 ID 不重复；41 份来源集合一致，19 新归档 + 10 复用归档逐字节、blob 和 SHA256 匹配，12 保留原样；29 个旧路径仅插导航。 |
| 本地引用 | 三层 Markdown 链接及新旧路径导航的本地文件/目录目标可解析；Archive 链接按原路径相对位置核对。未验证外链、历史行号或浏览器渲染。 |
| 技术基底 | 29 对 manifest/lock 项，Tauri Cargo、共享入口及 peer 范围、33 个组件符号和样式/token 入口静态核对通过；未证明加载产物或实机兼容。 |
| 提交边界 | `git diff --check`；与指定基线对比确认 `apps/`、`packages/`、产品/UI 和 freeze 无变更，只有架构、架构归档与对应历史导航。 |

## 尚未执行的验收

- 同一候选 SHA 下的真实认证、授权及范围、冲突/重放、事务回滚，依 [A-ADR-001](decisions/ADR-001.md) 门禁并由包公独立核验。未执行数据库、迁移、业务请求或生产操作。
- Web/Taro 的 React 和 Query context、H5/Weapp 真机、键盘/读屏、样式对比和打印实物均未测。未重跑 WAN-234/237/238/240 的历史测试，无新业务 PASS。
- 织序裁决 D9、财务金额规则和跨层 DTO；协调旧 UI 导航与汇总 PR。在独立验收及首版人审前不声称冻结或启用。
