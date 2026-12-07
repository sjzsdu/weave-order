"use client";

import Link from "next/link";
import { useState } from "react";
import { useCapability, useHandleMessage, useInbox } from "@weave-order/core";
import type { InboxMessage } from "@weave-order/schema";
import { Badge, Button } from "@weave-order/ui";
import { useApi } from "@/providers";
import { relativeTime } from "@/format";

/**
 * 小织收件箱（C-001「小织收件箱」读模型的 Web 入口）。
 *
 * 收件箱是读模型、没有独立屏幕，所以它作为小织面板的一段出现，而不是新开路由。
 * 四件事在界面上必须分开说清楚，不能互相冒充：
 * - **加载**：正在读；**读失败**：读不出来（可重试），不是「没有留言」；
 * - **空态**：确实没有待处理留言；
 * - **有数据**：谁问的、问的什么、能跳到哪、只有收件人本人能标记。
 *
 * 标记以服务端结果为准：成功才重读列表，失败行原样留着并给「重试」。
 */
export function InboxPanel() {
  const api = useApi();
  // 没有报价写权限的席位收不到留言；不先渲染一个必然 403 的请求。
  const canView = useCapability(api, "quote.write");
  const inbox = useInbox(api, canView);
  const handle = useHandleMessage(api);
  const [activeEventId, setActiveEventId] = useState<string | null>(null);

  if (!canView) return null;

  const messages = inbox.data ?? [];
  const mark = (eventId: string) => {
    setActiveEventId(eventId);
    handle.reset();
    handle.mutate(eventId);
  };

  return (
    <section data-testid="inbox-panel" className="rounded-lg border border-line bg-surface p-5">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2">
          <h2 className="text-sm font-medium text-ink-700">客户留言</h2>
          {messages.length > 0 && <Badge tone="warning">{messages.length} 条待处理</Badge>}
        </div>
        {inbox.isFetching && messages.length > 0 && (
          <span className="text-xs text-ink-400">正在刷新…</span>
        )}
      </div>

      {/* 读失败 ≠ 没有留言：这两句分开说，用户才知道该重试还是确实没人问。 */}
      {inbox.isError && (
        <div
          role="alert"
          className="mt-3 flex flex-wrap items-center gap-3 rounded-md border border-vermilion-600/30 bg-vermilion-600/10 px-3 py-2 text-sm text-vermilion-600"
        >
          <span className="min-w-0 flex-1 break-words">
            收件箱暂时读不出来：
            {inbox.error instanceof Error ? inbox.error.message : "请稍后再试"}
          </span>
          <button
            type="button"
            onClick={() => void inbox.refetch()}
            className="min-h-9 shrink-0 text-sm text-vermilion-600 underline underline-offset-2"
          >
            重试
          </button>
        </div>
      )}

      {!inbox.isError && !inbox.isLoading && messages.length === 0 && (
        <p className="mt-3 text-sm text-ink-400">
          暂时没有待处理的客户留言。客户在报价链接里提问后，会自动出现在这里。
        </p>
      )}

      {!inbox.isError && inbox.isLoading && messages.length === 0 && (
        <p className="mt-3 text-sm text-ink-400">正在读取客户留言…</p>
      )}

      <ul className="mt-3 space-y-2">
        {messages.map((message) => (
          <InboxRow
            key={message.id}
            message={message}
            busy={handle.isPending && activeEventId === message.eventId}
            onMark={() => mark(message.eventId)}
          />
        ))}
      </ul>

      {/* 失败提示放在列表上方会随着列表滚动跑出视野；固定一条悬浮提示。 */}
      {handle.isError && activeEventId && (
        <div
          role="status"
          className="fixed inset-x-0 top-4 z-50 mx-auto flex w-[min(92vw,640px)] flex-wrap items-center gap-3 rounded-lg border border-vermilion-600/30 bg-surface px-4 py-3 text-sm text-vermilion-600 shadow-card"
        >
          <span className="min-w-0 flex-1 break-words">
            这条留言没标记成功，仍然留在列表里：
            {handle.error instanceof Error ? handle.error.message : "请稍后再试"}
          </span>
          <button
            type="button"
            onClick={() => mark(activeEventId)}
            className="min-h-9 shrink-0 underline underline-offset-2"
          >
            重试
          </button>
          <button
            type="button"
            aria-label="关闭提示"
            onClick={() => handle.reset()}
            className="min-h-9 shrink-0 px-2 text-ink-400 hover:text-ink-900"
          >
            ✕
          </button>
        </div>
      )}
    </section>
  );
}

function InboxRow({
  message,
  busy,
  onMark,
}: {
  message: InboxMessage;
  busy: boolean;
  onMark: () => void;
}) {
  const [expanded, setExpanded] = useState(false);
  const long = message.message.length > 60;

  return (
    <li className="rounded-md border border-line px-3 py-2">
      <div className="flex flex-wrap items-baseline justify-between gap-2">
        <div className="flex min-w-0 items-baseline gap-2">
          <Link
            href={`/panorama/customers/${encodeURIComponent(message.customerId)}`}
            className="truncate text-sm font-medium text-ink-900 underline-offset-2 hover:underline"
          >
            {message.customerName}
          </Link>
          {message.lineIndex !== null && (
            <span className="shrink-0 text-xs text-ink-400">第 {message.lineIndex + 1} 行</span>
          )}
        </div>
        <span className="shrink-0 text-xs text-ink-400">{relativeTime(message.createdAt)}</span>
      </div>

      <p
        className={
          expanded
            ? "mt-1 whitespace-pre-wrap break-words text-sm text-ink-700"
            : "mt-1 line-clamp-2 break-words text-sm text-ink-700"
        }
      >
        {message.message}
      </p>

      <div className="mt-2 flex flex-wrap items-center gap-3">
        {long && (
          <button
            type="button"
            aria-expanded={expanded}
            onClick={() => setExpanded(!expanded)}
            className="text-xs text-ink-500 underline underline-offset-2"
          >
            {expanded ? "收起" : "看全文"}
          </button>
        )}
        {message.itemId && (
          <Link
            href={`/items/${encodeURIComponent(message.itemId)}`}
            className="text-xs text-indigo-600 underline underline-offset-2"
          >
            查看事项{message.itemStage ? `（${message.itemStage}）` : ""}
          </Link>
        )}
        <span className="ml-auto">
          {message.canHandle ? (
            <Button variant="secondary" onClick={onMark} disabled={busy}>
              {busy ? "标记中…" : "标记已处理"}
            </Button>
          ) : (
            <span className="text-xs text-ink-400">仅收件人可标记</span>
          )}
        </span>
      </div>
    </li>
  );
}
