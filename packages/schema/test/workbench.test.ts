import { describe, expect, it } from "vitest";
import {
  WORKBENCH_SLOT_LIMIT,
  aggregateSectionCounts,
  sortWorkbenchSections,
  truncateWorkbenchSections,
  visibleWorkbenchSections,
} from "../src/workbench";
import type { WorkbenchSectionDescriptor } from "../src/workbench";

const STATES = {
  loading: "skeleton",
  empty: "placeholder",
  error: "inline",
  noCapability: "hidden",
  overflow: "link",
  narrow: "stack",
} as const;

function section(
  overrides: Partial<WorkbenchSectionDescriptor> & { id: string },
): WorkbenchSectionDescriptor {
  return {
    title: overrides.id,
    slot: "main",
    priority: 0,
    load: () => Promise.resolve({}),
    states: STATES,
    ...overrides,
  };
}

describe("工作台分区能力显隐（ADR-0002 规则 1）", () => {
  it("无 requiredCapabilities 的分区对所有成员可见", () => {
    expect(visibleWorkbenchSections([section({ id: "public" })], []).map((s) => s.id)).toEqual([
      "public",
    ]);
  });

  it("requiredCapabilities 命中任一即可见", () => {
    const gated = section({
      id: "gated",
      requiredCapabilities: ["quote.approve", "shipment.write"],
    });
    expect(visibleWorkbenchSections([gated], ["shipment.write"]).map((s) => s.id)).toEqual([
      "gated",
    ]);
    expect(visibleWorkbenchSections([gated], []).map((s) => s.id)).toEqual([]);
  });
});

describe("槽内按 priority 排序（ADR-0002 规则 4）", () => {
  it("小者靠前，同值保持注册顺序", () => {
    const sections = [
      section({ id: "late", priority: 30 }),
      section({ id: "early-a", priority: 10 }),
      section({ id: "early-b", priority: 10 }),
    ];
    expect(sortWorkbenchSections(sections).map((s) => s.id)).toEqual([
      "early-a",
      "early-b",
      "late",
    ]);
  });
});

describe("可见分区截断（ADR-0002 规则 5）", () => {
  it("主列最多 4 个，超出折叠为链接", () => {
    const main = Array.from({ length: 6 }, (_, i) =>
      section({ id: `s${i}`, slot: "main", priority: i }),
    );
    const { visible, overflow } = truncateWorkbenchSections(main, WORKBENCH_SLOT_LIMIT.main);
    expect(visible.map((s) => s.id)).toEqual(["s0", "s1", "s2", "s3"]);
    expect(overflow.map((s) => s.id)).toEqual(["s4", "s5"]);
  });

  it("副列最多 3 个", () => {
    const aside = Array.from({ length: 5 }, (_, i) =>
      section({ id: `a${i}`, slot: "aside", priority: i }),
    );
    const { visible, overflow } = truncateWorkbenchSections(aside, WORKBENCH_SLOT_LIMIT.aside);
    expect(visible).toHaveLength(3);
    expect(overflow).toHaveLength(2);
  });

  it("未超限时不产生溢出", () => {
    const result = truncateWorkbenchSections([section({ id: "only" })], WORKBENCH_SLOT_LIMIT.main);
    expect(result.overflow).toEqual([]);
  });
});

describe("同源计数聚合（ADR-0002 规则 2）", () => {
  it("各分区 count 之和，null 表示不计数", () => {
    expect(aggregateSectionCounts([2, null, 3])).toBe(5);
  });

  it("无分区计数时为 0", () => {
    expect(aggregateSectionCounts([])).toBe(0);
    expect(aggregateSectionCounts([null, null])).toBe(0);
  });
});
