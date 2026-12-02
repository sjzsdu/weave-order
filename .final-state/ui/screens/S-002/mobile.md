---
id: S-002-MOBILE
status: frozen
owner: 梓人
baseline: dd087ceae7fe1a06457c9fa8ab72cfe8286ec3b4
---

# S-002 Mobile 渲染

现有 `/pages/quote/index`，通过enterQuote({mode:"edit",quoteId})和现有prefs入口一次消费。M-base Page/Card/Field/Amount/Badge/Button/Sheet、M-native Input/Text，不能导入DOM版MobileActionBar或ApprovalSheet。

390单列：状态/客户→样品数量→单价/总额→风险→依据折叠→diff→确认凭据。底部一主行动，键盘出现时保持当前编辑字段和保存按钮可见，预留tabbar/安全区；sheet打开沿现有sheetTabBar隐藏tabbar，关闭恢复。长数字不缩字遮单位；按行展开改价，提供明确保存/取消。

有权草稿主行动“确认价格”，Button loading/disabled；无定稿权用文字原因和允许动作，不导航旧审批取消页。现有审批decision调用不代表可信确认已接线，须G-01/G-04收口。成功主按钮“复制报价”，生成链接次按钮；H5剪贴板失败显示可选文本，Weapp用真实适配能力，不能声称已调用系统分享。

加载Loading；空EmptyState；失败保留草稿/quoteId；无读权不露报价；进行中禁双击；完成读确认回执与当前对象，二者版本分开。离线不排队自动确认，后台返回先刷新权限/版本；确认结果未知保同一操作身份待核对，持久化恢复目标按架构C-001，接线仍待验证。

H5返回用NavBar/back，Weapp原生返回；从Tab恢复不能重置成paste。原事项入口在移动无统一映射时提示来源待关联，不猜历史ID。
