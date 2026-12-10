import { describe, expect, it } from "vitest";
import { AuditAction } from "../src/kernel";
import {
  ACTOR_TYPE_LABEL,
  AUDIT_ACTION_LABEL,
  actorTypeLabel,
  auditActionLabel,
  UNKNOWN_AUDIT_ACTION_LABEL,
} from "../src/labels";

describe("审计文案", () => {
  it("每个 AuditAction 都有中文文案，不会把枚举丢给用户", () => {
    const missing = AuditAction.options.filter((action) => !AUDIT_ACTION_LABEL[action]);
    expect(missing).toEqual([]);
  });

  it("未知动作走通用话术", () => {
    expect(auditActionLabel("SOMETHING_NEW")).toBe(UNKNOWN_AUDIT_ACTION_LABEL);
    expect(auditActionLabel("SOMETHING_NEW")).not.toMatch(/^[A-Z_]+$/);
  });

  it("identity 与动作类型都说人话", () => {
    expect(auditActionLabel("MEMBERSHIP_REVOKED")).toBe("撤销了成员邀请");
    expect(actorTypeLabel("AGENT")).toBe("智能体");
    expect(actorTypeLabel("HUMAN")).toBe("人工");
    expect(actorTypeLabel(null)).toBe("系统");
    expect(Object.keys(ACTOR_TYPE_LABEL)).toEqual(["AGENT", "HUMAN", "SYSTEM"]);
  });
});

describe("成员角色与审计实体文案", () => {
  it("角色一律中文，未知值不裸输出", async () => {
    const { memberRoleLabel, MEMBER_ROLE_LABEL } = await import("../src/labels");
    expect(memberRoleLabel("SALES")).toBe("销售");
    expect(memberRoleLabel("OWNER")).toBe("负责人");
    expect(memberRoleLabel("SOMETHING_ELSE")).toBe("成员");
    expect(Object.keys(MEMBER_ROLE_LABEL)).toHaveLength(7);
  });

  it("审计实体名不暴露数据库表名", async () => {
    const { auditEntityLabel } = await import("../src/labels");
    expect(auditEntityLabel("sample_shipment")).toBe("寄样单");
    expect(auditEntityLabel("membership")).toBe("成员");
    expect(auditEntityLabel("internal_thing")).toBe("业务记录");
    expect(auditEntityLabel(null)).toBe("业务记录");
  });
});

describe("审计摘要", () => {
  it("事项状态迁移带上前值 → 后值，同类记录不再逐字相同", async () => {
    const { auditSummaryLabel, itemStatusLabel } = await import("../src/labels");
    expect(itemStatusLabel("WAITING_DECISION")).toBe("待决定");

    const forward = auditSummaryLabel({
      action: "ITEM_STATUS_CHANGED",
      entityType: "item",
      before: { status: "IN_PROGRESS" },
      after: { status: "WAITING_DECISION" },
    });
    const back = auditSummaryLabel({
      action: "ITEM_STATUS_CHANGED",
      entityType: "item",
      before: { status: "WAITING_DECISION" },
      after: { status: "IN_PROGRESS" },
    });

    expect(forward).toBe("事项状态 进行中 → 待决定");
    expect(back).toBe("事项状态 待决定 → 进行中");
    expect(forward).not.toBe(back);
    expect(forward).not.toMatch(/IN_PROGRESS|WAITING_DECISION/);
  });

  it("撤销迁移说明方向", async () => {
    const { auditSummaryLabel } = await import("../src/labels");
    expect(
      auditSummaryLabel({
        action: "ITEM_STATUS_REVERTED",
        entityType: "item",
        before: { status: "WAITING_INPUT" },
        after: { status: "IN_PROGRESS" },
      }),
    ).toBe("撤销状态变更：待补充 → 进行中");
  });

  it("没有快照时回退通用摘要，不编造迁移值", async () => {
    const { auditSummaryLabel } = await import("../src/labels");
    expect(
      auditSummaryLabel({ action: "ITEM_STATUS_CHANGED", entityType: "item", before: null, after: null }),
    ).toBe("变更了事项状态 · 业务事项");
    expect(
      auditSummaryLabel({
        action: "CUSTOMER_RENAMED",
        entityType: "customer",
        entityLabel: "云锦",
        before: { name: "云锦" },
        after: { name: "云锦服饰" },
      }),
    ).toBe("修改了客户名称 · 云锦");
  });
});
