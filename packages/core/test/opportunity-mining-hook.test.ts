import { describe, expect, it } from "vitest";
import { opportunityMiningRefetchInterval } from "../src/hooks";

/** 轮询规则只有一条：active 时每 4 秒刷新，idle / 无数据立刻停，不留持续请求。 */
describe("useOpportunityMining 轮询规则", () => {
  it("active 时返回 4000ms，idle 与无数据时返回 false", () => {
    expect(opportunityMiningRefetchInterval({ state: { data: { active: true } } })).toBe(4000);
    expect(opportunityMiningRefetchInterval({ state: { data: { active: false } } })).toBe(false);
    expect(opportunityMiningRefetchInterval({ state: {} })).toBe(false);
  });
});
