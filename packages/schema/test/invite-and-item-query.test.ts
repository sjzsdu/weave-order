import { describe, expect, it } from "vitest";
import { InviteMemberInput, ItemListQuery } from "../src";

describe("邀请成员的输入契约（WAN-383）", () => {
  it("数据范围可配，默认「本人」", () => {
    const parsed = InviteMemberInput.parse({ email: "li@yunjin.cn" });
    expect(parsed.dataScope).toBe("OWN");
    expect(parsed.channel).toBe("email");
    expect(InviteMemberInput.parse({ email: "li@yunjin.cn", dataScope: "ALL" }).dataScope).toBe(
      "ALL",
    );
    expect(InviteMemberInput.parse({ email: "li@yunjin.cn", dataScope: "TEAM" }).dataScope).toBe(
      "TEAM",
    );
  });

  it("数据范围只认 ALL / TEAM / OWN", () => {
    expect(() =>
      InviteMemberInput.parse({ email: "li@yunjin.cn", dataScope: "EVERYONE" }),
    ).toThrow();
  });

  it("仍然不能直接邀请 OWNER", () => {
    expect(() => InviteMemberInput.parse({ email: "li@yunjin.cn", role: "OWNER" })).toThrow();
  });

  it("未知字段一律拒绝（避免标签与控件各说各话）", () => {
    expect(() =>
      InviteMemberInput.parse({ email: "li@yunjin.cn", dataRange: "ALL" }),
    ).toThrow();
  });
});

describe("事项列表筛选（WAN-383）", () => {
  it("可以按样品收窄：样品详情里的「关联事项」用它", () => {
    expect(ItemListQuery.parse({ sampleId: "sample-1" }).sampleId).toBe("sample-1");
    expect(ItemListQuery.parse({}).sampleId).toBeUndefined();
  });

  it("样品 ID 不能是空串", () => {
    expect(() => ItemListQuery.parse({ sampleId: "" })).toThrow();
  });
});
