import type { Capability } from "@weave-order/schema";

/**
 * 权限键的用户语言（WAN-404 F01）。
 *
 * `customer.write` 这类键是内部标识，散落到工作台、小织面板的命令卡上，
 * 业务用户读不懂。所有展示位置共用这一份映射；键本身只允许留在
 * tooltip 或开发者视图里，供排障时核对。
 */
export const CAPABILITY_LABEL: Record<Capability, string> = {
  "customer.write": "维护客户 / 联系人",
  "sample.write": "维护样品",
  "sample.cost.view": "查看成本底线",
  "quote.write": "起草 / 修改报价",
  "quote.approve": "审批报价",
  "quote.confirm": "确认最终价格",
  "quote.workbench.view": "使用报价工作台",
  "quote.price.override": "越过建议价定价",
  "sampleShipment.confirm": "确认寄样",
  "item.write": "新建 / 流转事项",
  "shipment.write": "创建发货单",
  "shipment.confirm": "确认发货",
  "pricing.cross_person.read": "查看他人定价",
  "pricing.policy.edit": "编辑定价策略",
  "pricing.policy.edit.company": "编辑公司级定价策略",
  "member.invite": "邀请 / 管理成员",
  "member.owner.grant": "授予老板角色",
  "settings.edit": "编辑组织设置",
  "resource.merge": "合并客户 / 样品",
  "print.template.publish.html": "发布打印模板",
  "print.execute": "发起打印 / 补打",
  "receivable.read": "查看应收",
  "payment.record": "登记回款",
  "panorama.orders.view": "查看订单",
  "audit.read.all": "查看全公司日志",
  "audit.read.own": "查看自己的操作",
  "contact.pii.view": "查看联系人手机 / 邮箱",
  "field_options.manage": "管理字段选项",
  "data.import": "导入数据",
  "billing.view": "查看用量与订阅",
  "opportunity.read": "查看商机",
  "opportunity.convert": "处理商机 / 转客户",
};

/** 展示用标签：服务端将来新增权限键时也不能把原始 key 甩给用户。 */
export function capabilityLabel(capability: string): string {
  return CAPABILITY_LABEL[capability as Capability] ?? "相关操作";
}
