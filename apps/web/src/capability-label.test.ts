import { describe, expect, it } from "vitest";
import { CAPABILITY_LABEL, capabilityLabel } from "./capability-label";

/**
 * WAN-404 F01：权限键是内部标识（`customer.write` 之类），不是给用户看的文案。
 * 前端所有展示位置共用这一份业务语言，键只允许留在 tooltip / 开发者视图。
 */
describe("权限键的业务语言", () => {
  it("已知权限键映射为业务结果语言", () => {
    expect(capabilityLabel("customer.write")).toBe("维护客户 / 联系人");
    expect(capabilityLabel("quote.approve")).toBe("审批报价");
    expect(capabilityLabel("contact.pii.view")).toBe("查看联系人手机 / 邮箱");
  });

  it("未知权限键不把原始 key 摆到用户眼前", () => {
    const label = capabilityLabel("some.future.capability");
    expect(label).not.toContain(".");
    expect(label).toBe("相关操作");
  });

  it("每个展示标签都不是 `domain.action` 形态", () => {
    for (const label of Object.values(CAPABILITY_LABEL)) {
      expect(label, `权限文案不能是原始键：${label}`).not.toMatch(/^[a-z][A-Za-z0-9]*\./);
    }
  });
});
