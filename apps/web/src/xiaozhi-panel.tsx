"use client";

import Link from "next/link";
import { useEffect, useRef, useState } from "react";
import { useSearchParams } from "next/navigation";
import { useApprovals, useIntentChannel } from "@weave-order/core";
import { Badge, Button } from "@weave-order/ui";
import { useApi } from "@/providers";
import { relativeTime } from "@/format";
import { openInbound } from "@/inbound-drawer";
import { InboxPanel } from "@/inbox-panel";
import { submitInbound } from "@/inbound-submit";
import { intentTitle, intentTone, sortRecentIntents } from "@/xiaozhi-recent";

/**
 * 小织面板（`/xiaozhi`）。
 *
 * 它不是另一个提交表单的地方，而是「你和小织的对话面」：三块内容——
 * 状态条（现在有几件事等你）、最近说过的话、随时能开口的输入框。
 * 工作台管业务状态流，面板管对话与延续，两者共用 `/api/intents` 同一份数据。
 */
export function XiaozhiPanel() {
  const api = useApi();
  const approvals = useApprovals(api);
  const channel = useIntentChannel(api);
  const [text, setText] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [expandedId, setExpandedId] = useState<string | null>(null);
  const inputRef = useRef<HTMLTextAreaElement | null>(null);

  // 首页「说句话，小织就开工」带着 ?compose=1 过来：光标直接落在输入框里。
  const searchParams = useSearchParams();
  const compose = searchParams.get("compose") === "1";
  useEffect(() => {
    if (compose) inputRef.current?.focus();
  }, [compose]);

  const pendingCount = approvals.data?.items.length ?? 0;
  const recent = sortRecentIntents(channel.items).slice(0, 10);

  const send = async () => {
    const value = text.trim();
    if (!value || busy) return;
    setBusy(true);
    setError(null);
    try {
      const result = await submitInbound(api, { text: value });
      setText("");
      // 提交完不等页面跳转：理解卡就地浮出来，用户始终没离开小织。
      openInbound({ mode: "review", inboundId: result.inboundId });
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "没发出去，请稍后再试");
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="mx-auto max-w-3xl space-y-5">
      <section className="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-line bg-surface px-4 py-3">
        <div className="flex items-center gap-2">
          <span
            aria-hidden
            className="flex h-9 w-9 items-center justify-center rounded-full bg-indigo-600 text-sm font-semibold text-white"
          >
            织
          </span>
          <div>
            <p className="text-sm font-semibold text-ink-900">小织在值守</p>
            <p className="mt-0.5 text-xs text-ink-500">随时可以派活</p>
          </div>
        </div>
        {pendingCount > 0 && <Badge tone="warning">{pendingCount} 件等你决定</Badge>}
      </section>

      {/* 客户留言收件箱：读模型没有独立屏幕，落在小织面板里（C-001 v7）。 */}
      <InboxPanel />

      <section className="rounded-lg border border-line bg-surface p-5">
        <label htmlFor="xiaozhi-panel-input" className="block text-sm font-medium text-ink-700">
          对小织说
        </label>
        <textarea
          id="xiaozhi-panel-input"
          ref={inputRef}
          value={text}
          onChange={(event) => setText(event.target.value)}
          onKeyDown={(event) => {
            if ((event.metaKey || event.ctrlKey) && event.key === "Enter") {
              event.preventDefault();
              void send();
            }
          }}
          rows={3}
          maxLength={4000}
          placeholder="比如：给青禾服饰报 32S 精梳棉 500 米的价格"
          className="mt-2 w-full resize-y rounded-md border border-line bg-paper/40 px-3 py-2 text-sm text-ink-900 outline-none focus:border-indigo-600"
        />
        {error && (
          <p className="mt-2 rounded-md border border-vermilion-600/30 bg-vermilion-600/10 px-3 py-2 text-sm text-vermilion-600">
            {error}
          </p>
        )}
        <div className="mt-2 flex flex-wrap items-center justify-between gap-2">
          <span className="text-xs text-ink-400">⌘/Ctrl + Enter 发送</span>
          <div className="flex items-center gap-3">
            <button
              type="button"
              className="text-xs text-ink-500 underline underline-offset-2"
              onClick={() => openInbound({ mode: "enhance" })}
            >
              更多选项
            </button>
            <Button variant="primary" onClick={() => void send()} disabled={busy || !text.trim()}>
              {busy ? "正在发送…" : "发给小织"}
            </Button>
          </div>
        </div>
      </section>

      <section className="rounded-lg border border-line bg-surface p-5">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h2 className="text-sm font-medium text-ink-700">最近说过的话</h2>
          {channel.isLoading && <span className="text-xs text-ink-400">正在读取…</span>}
        </div>

        {/*
         * 读失败 ≠ 没有记录：这两句必须分开说。
         * 失败时说「读不出来」，用户才知道要重试；说成「还没有记录」会让人以为真没说过。
         */}
        {channel.listError && (
          <p className="mt-3 rounded-md border border-vermilion-600/30 bg-vermilion-600/10 px-3 py-2 text-sm text-vermilion-600">
            最近说过的话暂时读不出来：{channel.listError}
          </p>
        )}

        {!channel.listError && recent.length === 0 && !channel.isLoading && (
          <p className="mt-3 text-sm text-ink-400">
            还没有记录。上面说一句，小织做完的事会留在这里。
          </p>
        )}

        <ul className="mt-3 space-y-2">
          {recent.map((intent) => {
            const expanded = expandedId === intent.id;
            return (
              <li key={intent.id} className="rounded-md border border-line">
                <button
                  type="button"
                  aria-expanded={expanded}
                  onClick={() => setExpandedId(expanded ? null : intent.id)}
                  className="flex w-full items-center justify-between gap-3 px-3 py-2 text-left"
                >
                  <span className="min-w-0">
                    <span className="block truncate text-sm text-ink-900">{intentTitle(intent)}</span>
                    <span className="mt-0.5 block text-xs text-ink-400">
                      {relativeTime(intent.createdAt)}
                    </span>
                  </span>
                  <Badge tone={intentTone(intent)}>{intent.statusLabel}</Badge>
                </button>
                {expanded && (
                  <div className="border-t border-line px-3 py-2">
                    <p className="whitespace-pre-wrap text-sm text-ink-700">{intent.text}</p>
                    <div className="mt-2 flex flex-wrap items-center gap-3">
                      {intent.draft && (
                        <Link
                          href={`/approvals?id=${encodeURIComponent(intent.draft.id)}&kind=${intent.draft.kind}`}
                          className="text-sm text-indigo-600 underline underline-offset-2"
                        >
                          去审批「{intent.draft.title}」
                        </Link>
                      )}
                      {intent.understanding && !intent.draft && (
                        <button
                          type="button"
                          className="text-sm text-indigo-600 underline underline-offset-2"
                          onClick={() =>
                            openInbound({ mode: "review", inboundId: intent.id })
                          }
                        >
                          看看小织理解得对不对
                        </button>
                      )}
                    </div>
                  </div>
                )}
              </li>
            );
          })}
        </ul>
      </section>
    </div>
  );
}
