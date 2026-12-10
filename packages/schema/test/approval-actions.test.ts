import { describe, expect, it } from "vitest";
import { CAPABILITY_ROLES } from "../src/capabilities";
import { approvalActionCapabilities } from "../src/approval";
import type { Capability, MemberRole } from "../src";

/** 从真实能力矩阵派生角色能力，避免测试里手抄一份会过期的白名单。 */
function capsOf(role: MemberRole): Capability[] {
  return (Object.keys(CAPABILITY_ROLES) as Capability[]).filter((capability) =>
    CAPABILITY_ROLES[capability].includes(role),
  );
}

/**
 * 审批页三个动作对应内核三把独立的闸。
 * 回归点：SALES 没有 `quote.confirm`，但内核允许它驳回小额草稿、也允许它改价，
 * 不能再用一个 canDecide 把三个动作一起藏掉。
 */
describe("审批动作按能力分别显隐", () => {
  it("老板 / 主管的报价三个动作都在", () => {
    for (const role of ["OWNER", "MANAGER"] as const) {
      expect(approvalActionCapabilities(capsOf(role), "quote")).toEqual({
        canApprove: true,
        canReject: true,
        canRevise: true,
      });
    }
  });

  it("销售没有定稿权，但仍可驳回与改价报价", () => {
    expect(approvalActionCapabilities(capsOf("SALES"), "quote")).toEqual({
      canApprove: false,
      canReject: true,
      canRevise: true,
    });
  });

  it("没有任何报价能力的人三个动作都没有", () => {
    expect(approvalActionCapabilities(capsOf("FINANCE"), "quote")).toEqual({
      canApprove: false,
      canReject: false,
      canRevise: false,
    });
  });

  it("寄样驳回不查能力键，确认才看 sampleShipment.confirm", () => {
    expect(approvalActionCapabilities(capsOf("SALES"), "sample_shipment")).toEqual({
      canApprove: true,
      canReject: true,
      canRevise: true,
    });
    expect(approvalActionCapabilities([], "sample_shipment")).toEqual({
      canApprove: false,
      canReject: true,
      canRevise: true,
    });
  });

  it("缺哪个能力只关哪个动作，不牵连其它", () => {
    expect(approvalActionCapabilities(["quote.approve", "quote.write"], "quote")).toEqual({
      canApprove: false,
      canReject: true,
      canRevise: true,
    });
    expect(approvalActionCapabilities(["quote.confirm", "quote.write"], "quote")).toEqual({
      canApprove: true,
      canReject: false,
      canRevise: true,
    });
    expect(approvalActionCapabilities(["quote.confirm", "quote.approve"], "quote")).toEqual({
      canApprove: true,
      canReject: true,
      canRevise: false,
    });
  });
});
