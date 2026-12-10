import type { IntentView } from "@weave-order/schema";

/**
 * 「最近说过的话」的排序与摘要口径（WAN-223）。
 *
 * 数据直接复用 `/api/intents`：不新建会话表，也不复制一套查询。
 * 面板与浮标预览卡片必须用同一份排序，否则两个地方会给出不同的「最近」，
 * 用户点开发现对不上，比没有预览更伤信任。
 */

/**
 * 排序权重：越小越靠前。
 *
 * - 0：有产出物、且还在等人确认（草稿待批 / 缺信息待补）——回来就是要决定这些。
 * - 1：还在跑。
 * - 2：其余（已完成、已失败、已撤销）。
 */
export function intentRank(intent: IntentView): number {
  const produced = intent.draft !== null;
  const failed = intent.status === "FAILED" || intent.status === "TIMEOUT";
  const cancelled = intent.status === "CANCELLED";
  if (produced && !failed && !cancelled) return 0;
  if (intent.status === "NEEDS_INPUT") return 0;
  if (intent.status === "QUEUED" || intent.status === "RUNNING") return 1;
  return 2;
}

/** 同一权重内按时间倒序：最近说的排前面。 */
export function sortRecentIntents(items: IntentView[]): IntentView[] {
  return [...items].sort((a, b) => {
    const rank = intentRank(a) - intentRank(b);
    if (rank !== 0) return rank;
    return b.createdAt.localeCompare(a.createdAt);
  });
}

/**
 * 是否还在等确认的草稿：缺信息（NEEDS_INPUT）或已产出草稿。
 *
 * 失败 / 超时 / 已撤销的输入即使留下草稿也不算待办——那件活已经不用人管了，
 * 再把它数进「待确认草稿」就是虚高。
 */
export function isPendingDraftIntent(intent: IntentView): boolean {
  if (
    intent.status === "FAILED" ||
    intent.status === "TIMEOUT" ||
    intent.status === "CANCELLED"
  ) {
    return false;
  }
  return intent.draft !== null || intent.status === "NEEDS_INPUT";
}

/** 列表里显示的标题：用户自己的原话最贴切，截断到一行读得完的长度。 */
export function intentTitle(intent: IntentView): string {
  const text = intent.text.trim().replace(/\s+/g, " ");
  if (text.length <= 40) return text;
  return `${text.slice(0, 40)}…`;
}

/** 浮标里要露出的那几条：先要人处理的，再要新的。 */
export function pickRecentIntents(items: IntentView[], limit: number): IntentView[] {
  return sortRecentIntents(items).slice(0, Math.max(0, limit));
}

/** 状态徽章的口径：服务端给中文状态，前端只决定颜色。 */
export function intentTone(intent: IntentView): "info" | "success" | "warning" | "danger" | "neutral" {
  if (intent.status === "FAILED" || intent.status === "TIMEOUT") return "danger";
  if (intent.status === "NEEDS_INPUT") return "warning";
  if (intent.status === "SUCCEEDED") return intent.draft ? "success" : "neutral";
  if (intent.status === "QUEUED" || intent.status === "RUNNING") return "info";
  return "neutral";
}
