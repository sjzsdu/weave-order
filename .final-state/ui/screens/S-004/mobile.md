---
id: S-004-MOBILE
status: frozen
owner: 梓人
baseline: dd087ceae7fe1a06457c9fa8ab72cfe8286ec3b4
---

# S-004 Mobile 渲染

N-mobile ShipmentPreparation propose-new，以M-base Page/Card/Field/Button/Sheet/Loading/EmptyState和M-native Input/Text组合；路由待G-04注册，不复用相机运单模式做确认记账。

390单列逐行输入，数值键盘旁保留单位/可建量，明确“保存本次安排”先建占用，不写立即发出。箱/打印折叠但未决项常显；复核Sheet列本单数量/箱快照/后果，底部唯一“确认发货”，取消走独立次行动并复核释放条件。Sheet顶部关闭/系统返回均回原稿；未决写请求不能因关闭而视为取消成功。

加载/空/错误/无权/进行中/完成逐spec渲染；保存失败不清输入，未知结果标待核对；成功展示单据/确认人/时间再回订单重读。离线不提交/排队，回前台校验同租户/角色/快照；设备状态未知不自动重打或释放。H5焦点与软键盘、Weapp读屏和原生返回需分验，不能沿用DOM对话框声明。
