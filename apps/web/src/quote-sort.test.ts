import { describe, expect, it } from "vitest";
import { sortQuotesByUpdatedAt } from "./quote-sort";

function quote(id: string, updatedAt: string, createdAt = updatedAt) {
  return { id, updatedAt, createdAt };
}

describe("报价列表排序（WAN-403 B10）", () => {
  it("按最近更新倒序，而不是后端给的创建时间顺序", () => {
    const rows = [
      quote("a", "2026-11-23T09:00:00Z", "2026-11-22T09:00:00Z"),
      quote("b", "2026-11-22T10:00:00Z", "2026-11-23T10:00:00Z"),
      quote("c", "2026-11-23T11:00:00Z", "2026-11-22T11:00:00Z"),
    ];
    expect(sortQuotesByUpdatedAt(rows).map((row) => row.id)).toEqual(["c", "a", "b"]);
  });

  it("同一更新时间用 id 兜底，顺序稳定", () => {
    const rows = [quote("z", "2026-11-23T09:00:00Z"), quote("a", "2026-11-23T09:00:00Z")];
    expect(sortQuotesByUpdatedAt(rows).map((row) => row.id)).toEqual(["a", "z"]);
  });

  it("不修改传入的数组", () => {
    const rows = [quote("a", "2026-11-22T09:00:00Z"), quote("b", "2026-11-23T09:00:00Z")];
    const sorted = sortQuotesByUpdatedAt(rows);
    expect(rows.map((row) => row.id)).toEqual(["a", "b"]);
    expect(sorted.map((row) => row.id)).toEqual(["b", "a"]);
  });
});
