"use client";

import { useEffect, useState, useSyncExternalStore } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { queryKeys } from "@weave-order/core";
import type { IntentSource } from "@weave-order/schema";
import { Button } from "@weave-order/ui";
import { useApi } from "@/providers";
import { InboundComposer } from "@/inbound-composer";
import { submitInbound } from "@/inbound-submit";

/**
 * 全局输入抽屉（WAN-223）。
 *
 * 统一输入从「整页表单」降为「弹窗」：用户在任何页面说一句话，抽屉就地浮现，
 * 不离开当前上下文。三档形态对应三种场景：
 *
 * - `lite`   —— 一句话就够：只有文本框和发送按钮（⌘K、面板快速输入）。
 * - `enhance`—— 完整输入：附件拖放 + 理解卡（默认档，浮标带图时也走这里）。
 * - `review` —— 只校对理解卡：已经有 inboundId 时用（例如刚提交完的那一条）。
 *
 * `openInbound()` 是模块级函数：任何组件都能调用，不用层层传 props，
 * 也不用再写 `router.push("/inbound?text=")`。
 */

export type InboundDrawerMode = "lite" | "enhance" | "review";

export interface OpenInboundOptions {
  /** 预填的原话。 */
  text?: string;
  /** 业务上下文（客户 id、样品编号…），提交时原样带给服务端。 */
  context?: Record<string, string>;
  /** 打开后是否把光标放进输入框。 */
  autoFocus?: boolean;
  /** 随话带上的附件（浮标拖进来的图）。 */
  files?: File[];
  /** 抽屉形态；不传时按有没有附件自动选：带图走增强档，纯文字走轻量档。 */
  mode?: InboundDrawerMode;
  /** 校对已有理解卡时传这条 inbound 的 id。 */
  inboundId?: string;
  /** 提交来源，写进服务端记录，便于回头看这句话是从哪儿来的。 */
  source?: IntentSource;
}

interface InboundDrawerState {
  open: boolean;
  mode: InboundDrawerMode;
  text: string;
  context?: Record<string, string>;
  autoFocus: boolean;
  files: File[];
  inboundId?: string;
  source?: IntentSource;
  /** 每次打开自增：内嵌组件按新会话重新初始化，不会带着上一次的残留。 */
  session: number;
}

const CLOSED: InboundDrawerState = {
  open: false,
  mode: "enhance",
  text: "",
  autoFocus: true,
  files: [],
  session: 0,
};

let state: InboundDrawerState = CLOSED;
const listeners = new Set<() => void>();

function setState(patch: Partial<InboundDrawerState>): void {
  state = { ...state, ...patch };
  for (const listener of listeners) listener();
}

/** 打开输入抽屉。任何组件、任何时候都能调用。 */
export function openInbound(options: OpenInboundOptions = {}): void {
  const files = options.files ?? [];
  setState({
    open: true,
    mode: options.mode ?? (files.length > 0 ? "enhance" : "lite"),
    text: options.text ?? "",
    context: options.context,
    autoFocus: options.autoFocus ?? true,
    files,
    inboundId: options.inboundId,
    source: options.source,
    session: state.session + 1,
  });
}

/** 收起抽屉。关闭不刷新页面：用户原来的位置和滚动都还在。 */
export function closeInbound(): void {
  setState({ open: false });
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

function getSnapshot(): InboundDrawerState {
  return state;
}

/** 抽屉当前状态（组件内用；业务代码一般只需要 `openInbound`）。 */
export function useInboundDrawer(): InboundDrawerState {
  return useSyncExternalStore(subscribe, getSnapshot, getSnapshot);
}

const TITLE: Record<InboundDrawerMode, string> = {
  lite: "对小织说句话",
  enhance: "给小织补点东西",
  review: "看看小织理解得对不对",
};

/**
 * 轻量档：一句话 + 发送。
 *
 * 提交成功后不跳页、不弹新窗口，直接把抽屉切到校对档：
 * 用户马上就能看到「小织理解成什么」，而不是发完就没下文。
 */
function LiteInbound({
  initialText,
  context,
  source,
}: {
  initialText: string;
  context?: Record<string, string>;
  source?: IntentSource;
}) {
  const api = useApi();
  const queryClient = useQueryClient();
  const [text, setText] = useState(initialText);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const send = async () => {
    const value = text.trim();
    if (!value || busy) return;
    setBusy(true);
    setError(null);
    try {
      const result = await submitInbound(api, {
        text: value,
        ...(context ? { context } : {}),
        ...(source ? { source } : {}),
      });
      void queryClient.invalidateQueries({ queryKey: queryKeys.intents });
      openInbound({ mode: "review", inboundId: result.inboundId });
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "没发出去，请稍后再试");
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="grid gap-3">
      <textarea
        id="inbound-drawer-text"
        value={text}
        autoFocus
        onChange={(event) => setText(event.target.value)}
        onKeyDown={(event) => {
          if ((event.metaKey || event.ctrlKey) && event.key === "Enter") {
            event.preventDefault();
            void send();
          }
        }}
        rows={4}
        maxLength={4000}
        placeholder="比如：这款 220g 棉的，要 500 米，什么价"
        className="w-full resize-y rounded-md border border-line bg-paper/40 px-3 py-2 text-sm text-ink-900 outline-none focus:border-indigo-600"
      />
      {error && (
        <p className="rounded-md border border-vermilion-600/30 bg-vermilion-600/10 px-3 py-2 text-sm text-vermilion-600">
          {error}
        </p>
      )}
      <div className="flex items-center justify-between gap-2">
        <span className="text-xs text-ink-400">⌘/Ctrl + Enter 发送</span>
        <Button variant="primary" onClick={() => void send()} disabled={busy || !text.trim()}>
          {busy ? "正在发送…" : "发给小织"}
        </Button>
      </div>
    </div>
  );
}

/**
 * 全局输入抽屉宿主。挂在 DesktopShell 里，全站只留一个实例。
 */
export function InboundDrawer() {
  const drawer = useInboundDrawer();

  useEffect(() => {
    if (!drawer.open) return;
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") closeInbound();
    };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [drawer.open]);

  if (!drawer.open) return null;

  const closeButton = (
    <Button variant="ghost" onClick={closeInbound}>
      关闭
    </Button>
  );

  return (
    <div className="fixed inset-0 z-[60] flex items-start justify-center overflow-y-auto bg-ink-900/40 p-4 md:p-8">
      <div
        role="dialog"
        aria-modal="true"
        aria-label={TITLE[drawer.mode]}
        className="w-full max-w-2xl rounded-xl border border-line bg-surface shadow-xl"
      >
        <header className="flex items-center justify-between gap-3 border-b border-line px-5 py-3">
          <h2 className="text-base font-semibold text-ink-900">{TITLE[drawer.mode]}</h2>
          {closeButton}
        </header>

        <div className="px-5 py-4">
          {drawer.mode === "lite" && (
            <LiteInbound
              key={drawer.session}
              initialText={drawer.text}
              {...(drawer.context ? { context: drawer.context } : {})}
              {...(drawer.source ? { source: drawer.source } : {})}
            />
          )}

          {drawer.mode === "enhance" && (
            <InboundComposer
              key={drawer.session}
              variant="embedded"
              initialText={drawer.text}
              autoFocus={drawer.autoFocus}
              initialFiles={drawer.files}
              {...(drawer.context ? { initialContext: drawer.context } : {})}
            />
          )}

          {drawer.mode === "review" && (
            <div className="space-y-3">
              <InboundComposer
                key={drawer.session}
                variant="review"
                initialInboundId={drawer.inboundId ?? null}
              />
              <div className="flex flex-wrap items-center justify-between gap-2 border-t border-line pt-3">
                <span className="text-xs text-ink-400">确认后小织才会真正去办。</span>
                <button
                  type="button"
                  className="text-sm text-indigo-600 underline underline-offset-2"
                  onClick={() => openInbound({ mode: "lite" })}
                >
                  再发一条
                </button>
              </div>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
