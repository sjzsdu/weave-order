import { describe, expect, it } from "vitest";
import {
  ConvertOpportunityInput,
  MemberRole,
  Opportunity,
  OpportunityListResponse,
  OpportunityMiningStatus,
  OpportunityStatus,
  hasCapability,
} from "../src";

/**
 * 商机 v1 契约的独立校验。
 *
 * 这里断言的是「接口两边都认的读模型」：列表计数同源、状态三态封闭、
 * 挖掘状态独立表达。不依赖后端，也不依赖数据库。
 */

const OPEN = {
  id: "aa000001-0000-4000-8000-000000000001",
  companyName: "无锡恒力织造有限公司",
  source: "公开信息",
  reason: "近 30 天发布 600T 涤塔夫求购，与贵司产品重合",
  status: "open",
  customerId: null,
  createdAt: "2026-12-17T00:00:00.000Z",
};

describe("商机契约", () => {
  it("状态三态封闭：挖掘中不是条目状态", () => {
    expect(OpportunityStatus.options).toEqual(["open", "converted", "ignored"]);
    expect(OpportunityStatus.safeParse("mining").success).toBe(false);
  });

  it("条目读模型：open 无客户，converted 必须带去向客户 id", () => {
    expect(Opportunity.parse(OPEN)).toMatchObject({ status: "open", customerId: null });
    const converted = Opportunity.parse({ ...OPEN, status: "converted", customerId: OPEN.id });
    expect(converted.customerId).toBe(OPEN.id);
    expect(Opportunity.safeParse({ ...OPEN, customerId: "not-a-uuid" }).success).toBe(false);
  });

  it("列表响应：四页签计数与条目来自同一份读模型", () => {
    const response = OpportunityListResponse.parse({
      opportunities: [OPEN],
      counts: { open: 1, mining: 1, converted: 0, ignored: 0 },
    });
    expect(response.opportunities).toHaveLength(1);
    expect(response.counts.open).toBe(1);
    expect(() =>
      OpportunityListResponse.parse({
        opportunities: [],
        counts: { open: 1, mining: 0, converted: 0, ignored: 0 },
      }),
    ).not.toThrow(); // counts 是服务端聚合结果，契约不要求与当前页条数自洽
    expect(
      OpportunityListResponse.safeParse({ opportunities: [], counts: { open: -1 } }).success,
    ).toBe(false);
  });

  it("挖掘状态：active / found / error 独立表达，失败不丢已发现数", () => {
    const mining = OpportunityMiningStatus.parse({
      active: false,
      found: 4,
      error: "挖掘服务暂时不可用",
      lastRunAt: "2026-12-17T00:00:00.000Z",
    });
    expect(mining).toMatchObject({ active: false, found: 4, error: "挖掘服务暂时不可用" });
    expect(
      OpportunityMiningStatus.safeParse({ active: true, found: -1, error: null }).success,
    ).toBe(false);
  });

  it("转客户绑定只收合法 customerId", () => {
    expect(ConvertOpportunityInput.parse({ customerId: OPEN.id })).toEqual({
      customerId: OPEN.id,
    });
    expect(ConvertOpportunityInput.safeParse({ customerId: "bad" }).success).toBe(false);
  });
});

describe("商机能力", () => {
  const allRoles = MemberRole.options;

  it("opportunity.read 全员默认可见", () => {
    for (const role of allRoles) expect(hasCapability(role, "opportunity.read")).toBe(true);
  });

  it("opportunity.convert 沿用 customer.write 的角色清单", () => {
    for (const role of allRoles) {
      expect(hasCapability(role, "opportunity.convert")).toBe(
        hasCapability(role, "customer.write"),
      );
    }
  });
});
