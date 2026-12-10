import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ApprovalItem } from "@weave-order/schema";
import {
  DecisionScheduler,
  UNDO_WINDOW_MS,
  UNDO_WINDOW_SECONDS,
  type PendingDecision,
} from "../src/domain/approval/decision-scheduler";

/**
 * 审批决定调度器的回归。WAN-381 review round 1 阻塞项 1：
 * 单槽 schedule 在 5 秒内收到第二笔决定时先 setPending 再 clearTimers，
 * 上一笔的 timeout 被取消、永不 commit，卡片留在列表里被静默丢弃。
 *
 * 这里只测计时与状态机本身（commit 回调即“调 api.decideApproval 的那一层”），
 * 不渲染 React、不发网络请求。
 */
function draft(id: string): ApprovalItem {
  return {
    id,
    kind: "quote",
    title: `草稿 ${id}`,
    summary: "摘要",
    status: "DRAFT",
    pending: true,
    amountCents: 150000,
    currency: "CNY",
    customerId: "55555555-5555-4555-8555-000000000001",
    createdAt: "2026-12-10T00:00:00.000Z",
    confirmedBy: null,
  };
}

function state(id: string): PendingDecision {
  return { item: draft(id), decision: "APPROVE" };
}

describe("审批决定调度器", () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => {
    vi.clearAllTimers();
    vi.useRealTimers();
  });

  it("单笔决定 5 秒后提交，倒计时从 5 走到 0", () => {
    const onCommit = vi.fn();
    const onChange = vi.fn();
    const scheduler = new DecisionScheduler({ undoWindowMs: UNDO_WINDOW_MS, onCommit, onChange });

    scheduler.schedule(state("a"));
    expect(onCommit).not.toHaveBeenCalled();
    expect(scheduler.state).toEqual({ pending: state("a"), secondsLeft: UNDO_WINDOW_SECONDS });

    vi.advanceTimersByTime(UNDO_WINDOW_MS - 1);
    expect(onCommit).not.toHaveBeenCalled();

    vi.advanceTimersByTime(1);
    expect(onCommit).toHaveBeenCalledTimes(1);
    expect(onCommit).toHaveBeenCalledWith(state("a"));
  });

  it("5 秒内连批两笔：第一笔立刻提交，第二笔 5 秒后提交，谁都不丢", () => {
    const onCommit = vi.fn();
    const onChange = vi.fn();
    const scheduler = new DecisionScheduler({ undoWindowMs: UNDO_WINDOW_MS, onCommit, onChange });

    scheduler.schedule(state("a"));
    scheduler.schedule(state("b"));

    // 新决定到来前先 flush 掉上一笔，而不是取消它的 timeout。
    expect(onCommit).toHaveBeenCalledTimes(1);
    expect(onCommit).toHaveBeenCalledWith(state("a"));
    expect(scheduler.state.pending).toEqual(state("b"));

    vi.advanceTimersByTime(UNDO_WINDOW_MS);
    expect(onCommit).toHaveBeenCalledTimes(2);
    expect(onCommit).toHaveBeenLastCalledWith(state("b"));
  });

  it("旧决定的 settle 不清除新 pending，也不取消它的计时器", () => {
    const onCommit = vi.fn();
    const scheduler = new DecisionScheduler({
      undoWindowMs: UNDO_WINDOW_MS,
      onCommit,
      onChange: vi.fn(),
    });

    scheduler.schedule(state("a"));
    scheduler.schedule(state("b"));
    const first = onCommit.mock.calls[0]?.[0] as PendingDecision;

    scheduler.settle(first);
    expect(scheduler.state.pending).toEqual(state("b"));

    vi.advanceTimersByTime(UNDO_WINDOW_MS);
    expect(onCommit).toHaveBeenCalledTimes(2);
    expect(onCommit).toHaveBeenLastCalledWith(state("b"));
  });

  it("同一张卡同一决定连点两次视为幂等：不再 flush，5 秒后只提交一次", () => {
    const onCommit = vi.fn();
    const onChange = vi.fn();
    const scheduler = new DecisionScheduler({ undoWindowMs: UNDO_WINDOW_MS, onCommit, onChange });

    scheduler.schedule(state("a"));
    scheduler.schedule(state("a"));

    // 第二次 schedule 是同一张卡的重复点击：既不立刻 flush 上一笔，也不重置倒计时。
    expect(onCommit).not.toHaveBeenCalled();
    expect(scheduler.state.pending).toEqual(state("a"));

    vi.advanceTimersByTime(UNDO_WINDOW_MS);
    expect(onCommit).toHaveBeenCalledTimes(1);
    expect(onCommit).toHaveBeenCalledWith(state("a"));
  });

  it("同卡同决定但备注变更：后一次覆盖前一次，不额外 flush，倒计时重置", () => {
    const onCommit = vi.fn();
    const onChange = vi.fn();
    const scheduler = new DecisionScheduler({ undoWindowMs: UNDO_WINDOW_MS, onCommit, onChange });
    const withNote = (note: string): PendingDecision => ({ ...state("a"), note });

    scheduler.schedule(withNote("A"));
    vi.advanceTimersByTime(1000); // 倒计时已走到 4，覆盖后应重新回到 5
    scheduler.schedule(withNote("B"));

    // 同一次决定只提交一次，覆盖时不能把旧备注先 flush 掉。
    expect(onCommit).not.toHaveBeenCalled();
    expect(scheduler.state.pending?.note).toBe("B");
    expect(scheduler.state.secondsLeft).toBe(UNDO_WINDOW_SECONDS);

    vi.advanceTimersByTime(UNDO_WINDOW_MS);
    expect(onCommit).toHaveBeenCalledTimes(1);
    expect(onCommit).toHaveBeenCalledWith(withNote("B"));
  });

  it("已提交的同一决定改备注不会二次提交", () => {
    const onCommit = vi.fn();
    const scheduler = new DecisionScheduler({
      undoWindowMs: UNDO_WINDOW_MS,
      onCommit,
      onChange: vi.fn(),
    });

    scheduler.schedule({ ...state("a"), note: "A" });
    vi.advanceTimersByTime(UNDO_WINDOW_MS); // 已超时，onCommit 已收到 A
    // 提交流程中改备注：维持 no-op，不能对同一单再排一次提交。
    scheduler.schedule({ ...state("a"), note: "B" });
    vi.advanceTimersByTime(UNDO_WINDOW_MS);

    expect(onCommit).toHaveBeenCalledTimes(1);
    expect(onCommit).toHaveBeenCalledWith({ ...state("a"), note: "A" });
  });

  it("已超时进入提交流程的决定不会被下一笔重复 flush", () => {
    const onCommit = vi.fn();
    const scheduler = new DecisionScheduler({
      undoWindowMs: UNDO_WINDOW_MS,
      onCommit,
      onChange: vi.fn(),
    });

    scheduler.schedule(state("a"));
    vi.advanceTimersByTime(UNDO_WINDOW_MS); // a 超时，onCommit(a) 已调用，但 settle 还没来
    scheduler.schedule(state("b"));
    expect(onCommit).toHaveBeenCalledTimes(1);
    expect(onCommit).toHaveBeenCalledWith(state("a"));

    vi.advanceTimersByTime(UNDO_WINDOW_MS);
    expect(onCommit).toHaveBeenCalledTimes(2);
    expect(onCommit).toHaveBeenLastCalledWith(state("b"));
  });

  it("撤销后不再提交", () => {
    const onCommit = vi.fn();
    const scheduler = new DecisionScheduler({
      undoWindowMs: UNDO_WINDOW_MS,
      onCommit,
      onChange: vi.fn(),
    });

    scheduler.schedule(state("a"));
    scheduler.cancel();
    vi.advanceTimersByTime(UNDO_WINDOW_MS);
    expect(onCommit).not.toHaveBeenCalled();
    expect(scheduler.state).toEqual({ pending: null, secondsLeft: 0 });
  });

  it("正常 commit 后 settle 清空 pending", () => {
    const onCommit = vi.fn();
    const scheduler = new DecisionScheduler({
      undoWindowMs: UNDO_WINDOW_MS,
      onCommit,
      onChange: vi.fn(),
    });

    scheduler.schedule(state("a"));
    vi.advanceTimersByTime(UNDO_WINDOW_MS);
    // 生产里 commit 拿到的就是 schedule 存进去的那个 state 引用。
    const committed = onCommit.mock.calls[0]?.[0] as PendingDecision;
    scheduler.settle(committed);
    expect(scheduler.state).toEqual({ pending: null, secondsLeft: 0 });
  });
});
