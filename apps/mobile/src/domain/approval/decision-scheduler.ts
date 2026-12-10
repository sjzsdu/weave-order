import type { ApprovalItem } from "@weave-order/schema";

/** 批准 / 驳回。 */
export type ApprovalDecisionKind = "APPROVE" | "REJECT";

/** 一条已记下、等待 5 秒后提交的决定。 */
export interface PendingDecision {
  item: ApprovalItem;
  decision: ApprovalDecisionKind;
  note?: string;
}

export interface SchedulerState {
  pending: PendingDecision | null;
  secondsLeft: number;
}

export interface DecisionSchedulerOptions {
  undoWindowMs: number;
  /** 该提交一笔决定了；由调用方负责真正的 api 调用与缓存更新。 */
  onCommit: (state: PendingDecision) => void;
  /** 倒计时的秒数变了，用来驱动页面重渲染。 */
  onChange: (state: SchedulerState) => void;
}

export const UNDO_WINDOW_MS = 5000;
/** 撤销倒计时的秒数，页面文案与进度条共用，避免两边各写一个 5。 */
export const UNDO_WINDOW_SECONDS = UNDO_WINDOW_MS / 1000;

/**
 * 审批决定的计时与状态机（不含 React、网络、Taro）。
 *
 * 一次决定的生命周期：
 * 1. `schedule` 只记下「待提交」，卡片留在原地，5 秒内可 `cancel`；
 * 2. 超时 `onCommit`：调用方做二次验证 → 调 `api.decideApproval`；
 * 3. 调用方在收尾时调 `settle`，把这一笔从 pending 摘掉；
 * 4. 新决定到来时若上一笔仍在 pending，先把它**立刻提交**再记新的 —— 绝不允许
 *    靠 `clearTimers` 取消上一笔的 timeout 而把它静默丢弃（WAN-381）。
 *
 * `settle` 比对的是 state 引用：连批时上一笔的异步收尾不会把新一笔的 pending
 * 和计时器一起清掉。
 *
 * 同一张卡、同一决定的重复 `schedule`：备注没变则幂等 no-op（不 flush、不重置
 * 倒计时），避免连点「批准」对同一单提交两次（WAN-386）；备注变了则后一次覆盖
 * 前一次（重置 note 与倒计时，但不额外 flush），避免改驳回理由被静默丢弃（WAN-387）。
 */
export class DecisionScheduler {
  private readonly undoWindowMs: number;
  private readonly onCommit: (state: PendingDecision) => void;
  private readonly onChange: (state: SchedulerState) => void;
  private pending: PendingDecision | null = null;
  private secondsLeft = 0;
  /** 当前 pending 是否已经交给 onCommit；超时后到 settle 之间不能再 flush 一次。 */
  private pendingCommitted = false;
  private timeout: ReturnType<typeof setTimeout> | null = null;
  private countdown: ReturnType<typeof setInterval> | null = null;

  constructor(options: DecisionSchedulerOptions) {
    this.undoWindowMs = options.undoWindowMs;
    this.onCommit = options.onCommit;
    this.onChange = options.onChange;
  }

  get state(): SchedulerState {
    return { pending: this.pending, secondsLeft: this.secondsLeft };
  }

  /** 记下决定但不直接提交；上一笔若还悬着，先立刻提交它。 */
  schedule(state: PendingDecision): void {
    const previous = this.pending;
    // 同一张卡、同一个决定在撤销窗口内重复点击。
    if (previous && previous.item.id === state.item.id && previous.decision === state.decision) {
      // 已超时进入提交流程：这一单已在提交，改备注没有意义，维持 no-op，
      // 否则 5 秒后会对同一单再提交一次，重新引入 WAN-386 的重复审批。
      if (this.pendingCommitted) return;
      // 备注没变：连点「批准」的幂等 no-op，不 flush、不重置倒计时（WAN-386）。
      // 否则会先 flush 上一笔、5 秒后再提交新的一笔，对同一单打两次 api.decideApproval。
      if (previous.note === state.note) return;
      // 备注变了：同一次决定改理由（如驳回 A→B），后一次覆盖前一次。
      // 重置 note 与倒计时，但不额外 flush —— 同一单只提交一次（WAN-387）。
      this.armPending(state);
      return;
    }

    // 上一笔还在撤销窗口里：先提交它。若它已经因超时进入提交流程，
    // 再 flush 一次就会重复调 api.decideApproval。
    if (previous && !this.pendingCommitted) this.onCommit(previous);
    this.armPending(state);
  }

  /** 清掉旧计时器，把 state 记为 pending，重启倒计时与提交定时器。 */
  private armPending(state: PendingDecision): void {
    this.clearTimers();
    this.pending = state;
    this.pendingCommitted = false;
    this.secondsLeft = UNDO_WINDOW_SECONDS;
    this.emit();
    this.countdown = setInterval(() => {
      this.secondsLeft = Math.max(0, this.secondsLeft - 1);
      this.emit();
    }, 1000);
    this.timeout = setTimeout(() => {
      this.pendingCommitted = true;
      this.onCommit(state);
    }, this.undoWindowMs);
  }

  /** 撤销：丢弃当前 pending，不提交。 */
  cancel(): void {
    this.clearTimers();
    this.pending = null;
    this.pendingCommitted = false;
    this.secondsLeft = 0;
    this.emit();
  }

  /** 一笔决定提交结束后调用；只有它仍是当前 pending 才清空。 */
  settle(state: PendingDecision): void {
    if (this.pending !== state) return;
    this.clearTimers();
    this.pending = null;
    this.pendingCommitted = false;
    this.secondsLeft = 0;
    this.emit();
  }

  dispose(): void {
    this.clearTimers();
  }

  private emit(): void {
    this.onChange(this.state);
  }

  private clearTimers(): void {
    if (this.timeout) clearTimeout(this.timeout);
    if (this.countdown) clearInterval(this.countdown);
    this.timeout = null;
    this.countdown = null;
  }
}
