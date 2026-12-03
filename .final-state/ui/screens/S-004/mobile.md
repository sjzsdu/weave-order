---
id: S-004-MOBILE
owner: 梓人
---

# S-004 Mobile 渲染

N-mobile 的 ShipmentPreparation 为 propose-new，以 M-base 的 Page/Card/Field/Button/Sheet/Loading/EmptyState 与 M-native Input/Text 组合；目标路由见 [A-INV-002](../../../architecture/invariants/ui-runtime.md)，不复用相机运单模式做确认记账。

390 单列逐行输入，数值键盘旁保留单位与可建量，明确“保存本次安排”先建占用，不写立即发出。箱与打印折叠但未决项常显；核对 Sheet 列本单数量、箱快照、后果，底部唯一“确认发货”，取消走独立次行动并核对释放条件。Sheet 顶部关闭与系统返回都回原稿；未决写请求不能因关闭而视为取消成功。

加载、空、错误、无权、进行中、完成逐 spec 渲染；保存失败不清输入，未知结果标待核对；成功展示单据、确认人、时间再回订单重读。离线不提交或排队，回前台校验同租户、角色、快照；设备状态未知不自动重打或释放。H5 焦点与软键盘、Weapp 读屏与原生返回需分别实现确认，不沿用 DOM 对话框声明。
