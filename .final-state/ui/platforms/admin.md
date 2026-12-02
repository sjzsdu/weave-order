---
id: UI-PLATFORM-ADMIN
status: frozen
owner: 梓人
baseline: dd087ceae7fe1a06457c9fa8ab72cfe8286ec3b4
---

# Admin B级偏差

参照语义 [状态模式](../system/patterns/states-and-recovery.md)；平台角色/危险动作与租户C-003分离。仅使用A-shell ConsoleShell({actor,children})、A-field Field/CheckboxField与原生控件，本地CSS；无ui/core依赖，不擅自接租户API。

当前ConsoleShell断点860px：以上常驻侧栏，以下抽屉导航、换页收起并归还焦点；正文表单保持label/错误关联，不复制Web断点。加载/空/上游错误/无权限/进行中/完成均沿通用模式，但完成指平台配置/复核回执，不是业务定稿。D1取消报价审批不删除平台“待复核”或双人复核。

保留当前总览/租户/订阅账单/用量/套餐价格/设置/支持/审计用途，不扩本次业务屏。break-glass只展示租户同意、复核、有效期等授权簿记，不把授权批准写成已可查看业务数据。租户编号规则在Web settings，不能迁到admin。

历史Track F表格/价格是历史配置与控制面来源，不发布新价格。无权时解释平台权限不足，无读权不回显配置秘密；失败保留可安全编辑值；敏感配置变更先影响预览再沿既有复核，不在UI绕开。
