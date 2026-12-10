import { describe, expect, it } from "vitest";
import type { IntentView } from "@weave-order/schema";
import {
  intentRank,
  intentTitle,
  isPendingDraftIntent,
  pickRecentIntents,
  sortRecentIntents,
} from "./xiaozhi-recent";

function intent(overrides: Partial<IntentView> & { id: string }): IntentView {
  return {
    tenantId: "t1",
    text: "给青禾服饰报 500 米 32S 精梳棉",
    source: "today",
    status: "SUCCEEDED",
    statusLabel: "已完成",
    executorState: "CONNECTED",
    notice: null,
    failureReason: null,
    draft: null,
    attachments: [],
    understanding: null,
    cancellableUntil: null,
    createdAt: "2026-11-30T00:00:00.000Z",
    updatedAt: "2026-11-30T00:00:00.000Z",
    startedAt: null,
    finishedAt: null,
    cancelledAt: null,
    ...overrides,
  };
}

/**
 * WAN-223：面板与浮标预览共用一份「最近」。
 *
 * 用户打开小织面板最高频的场景是「回来看看上次那件事要不要我做决定」，
 * 所以有产出物、还在等人确认的必须排在最前；同一档内按时间倒序。
 */
describe("最近对话排序", () => {
  it("有产出物待确认的排在最前", () => {
    const draft = intent({
      id: "draft",
      status: "SUCCEEDED",
      statusLabel: "草稿待批",
      draft: { kind: "quote", id: "q1", title: "青禾报价" },
      createdAt: "2026-11-01T00:00:00.000Z",
    });
    const newer = intent({ id: "newer", createdAt: "2026-11-30T00:00:00.000Z" });

    expect(sortRecentIntents([newer, draft]).map((entry) => entry.id)).toEqual(["draft", "newer"]);
    expect(intentRank(draft)).toBeLessThan(intentRank(newer));
  });

  it("缺信息等补齐的也算等人处理", () => {
    const needs = intent({ id: "needs", status: "NEEDS_INPUT", statusLabel: "还差信息" });
    const done = intent({ id: "done" });
    expect(sortRecentIntents([done, needs]).map((entry) => entry.id)).toEqual(["needs", "done"]);
  });

  it("同一档内按时间倒序", () => {
    const older = intent({ id: "older", createdAt: "2026-11-01T00:00:00.000Z" });
    const newer = intent({ id: "newer", createdAt: "2026-11-30T00:00:00.000Z" });
    expect(sortRecentIntents([older, newer]).map((entry) => entry.id)).toEqual(["newer", "older"]);
  });

  it("失败的不占前排：有产出物待批的仍排前面", () => {
    const failed = intent({
      id: "failed",
      status: "FAILED",
      statusLabel: "没办成",
      createdAt: "2026-11-30T00:00:00.000Z",
    });
    const draft = intent({
      id: "draft",
      status: "SUCCEEDED",
      statusLabel: "草稿待批",
      draft: { kind: "quote", id: "q1", title: "青禾报价" },
      createdAt: "2026-11-01T00:00:00.000Z",
    });
    expect(sortRecentIntents([failed, draft]).map((entry) => entry.id)).toEqual(["draft", "failed"]);
  });

  it("浮标只露前几条，且取的是排序后的那几条", () => {
    const items = [
      intent({ id: "a", createdAt: "2026-11-01T00:00:00.000Z" }),
      intent({ id: "b", createdAt: "2026-11-02T00:00:00.000Z" }),
      intent({ id: "c", createdAt: "2026-11-03T00:00:00.000Z" }),
      intent({ id: "d", createdAt: "2026-11-04T00:00:00.000Z" }),
    ];
    expect(pickRecentIntents(items, 3).map((entry) => entry.id)).toEqual(["d", "c", "b"]);
  });
});

describe("待确认草稿口径", () => {
  it("缺信息与已产出草稿都算待确认", () => {
    expect(isPendingDraftIntent(intent({ id: "needs", status: "NEEDS_INPUT" }))).toBe(true);
    expect(
      isPendingDraftIntent(
        intent({ id: "draft", draft: { kind: "quote", id: "q1", title: "报价" } }),
      ),
    ).toBe(true);
  });

  it("失败、超时、已撤销的残留草稿不再算待办", () => {
    for (const status of ["FAILED", "TIMEOUT", "CANCELLED"] as const) {
      expect(
        isPendingDraftIntent(
          intent({ id: status, status, draft: { kind: "quote", id: "q1", title: "报价" } }),
        ),
      ).toBe(false);
    }
  });

  it("已完成且没有产出物的输入不算待确认", () => {
    expect(isPendingDraftIntent(intent({ id: "done" }))).toBe(false);
  });
});

describe("最近对话标题", () => {
  it("原话就是标题，过长才截断", () => {
    expect(intentTitle(intent({ id: "x", text: "报个价" }))).toBe("报个价");
    const long = intentTitle(intent({ id: "x", text: "啊".repeat(80) }));
    expect(long.length).toBe(41);
    expect(long.endsWith("…")).toBe(true);
  });

  it("换行压成一行，不占两行位置", () => {
    expect(intentTitle(intent({ id: "x", text: "第一行\n第二行" }))).toBe("第一行 第二行");
  });
});
