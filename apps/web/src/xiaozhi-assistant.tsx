"use client";

import Link from "next/link";
import { useEffect, useRef, useState } from "react";
import { useIntentChannel } from "@weave-order/core";
import { Badge } from "@weave-order/ui";
import { useApi } from "@/providers";
import { openInbound } from "@/inbound-drawer";
import { submitInbound, MAX_BUBBLE_FILES, isAcceptedInboundFile } from "@/inbound-submit";
import { intentTitle, intentTone, pickRecentIntents } from "@/xiaozhi-recent";

/**
 * 全局「小织」浮标（WAN-211 UX-002 / WAN-223）。
 *
 * 浮标是小织的「嘴」：一句话 + 最多三张图，发出去就地就办，
 * 不再把用户踢到另一个整页表单。理解卡在小抽屉里浮出来，确认后才真正去办。
 */

/** 拖进来的图的缩略图：objectURL 用完就回收，别把内存挂着。 */
function FileThumb({ file, onRemove }: { file: File; onRemove: () => void }) {
  const [url, setUrl] = useState<string | null>(null);

  useEffect(() => {
    const objectUrl = URL.createObjectURL(file);
    setUrl(objectUrl);
    return () => URL.revokeObjectURL(objectUrl);
  }, [file]);

  return (
    <li className="relative">
      {url ? (
        <img
          src={url}
          alt={file.name}
          className="h-16 w-16 rounded-md border border-line object-cover"
        />
      ) : (
        <span className="flex h-16 w-16 items-center justify-center rounded-md border border-line text-[10px] text-ink-400">
          图片
        </span>
      )}
      <button
        type="button"
        aria-label={`移除 ${file.name}`}
        onClick={onRemove}
        className="absolute -right-1.5 -top-1.5 inline-flex h-5 w-5 items-center justify-center rounded-full border border-line bg-surface text-xs leading-none text-ink-500 hover:text-vermilion-600"
      >
        ×
      </button>
    </li>
  );
}

export function XiaozhiAssistant({
  pendingCount,
  defaultOpen = false,
}: {
  pendingCount: number;
  /** 初始就展开：走查与视觉回归用，线上永远是收起状态。 */
  defaultOpen?: boolean;
}) {
  const api = useApi();
  const channel = useIntentChannel(api);
  const [open, setOpen] = useState(defaultOpen);
  const [text, setText] = useState("");
  const [files, setFiles] = useState<File[]>([]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [dragging, setDragging] = useState(false);
  const inputRef = useRef<HTMLTextAreaElement | null>(null);

  useEffect(() => {
    if (!open) return;
    inputRef.current?.focus();
    const onDown = (event: MouseEvent) => {
      // 点对话框外面才收起；点浮标本体（要靠它关掉）不算。
      const target = event.target;
      if (target instanceof HTMLElement && target.closest("[data-xiaozhi-panel]")) return;
      setOpen(false);
    };
    const onKey = (event: KeyboardEvent) => {
      if (event.key !== "Escape") return;
      setOpen(false);
    };
    document.addEventListener("mousedown", onDown);
    document.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("mousedown", onDown);
      document.removeEventListener("keydown", onKey);
    };
  }, [open]);

  const addFiles = (list: FileList | File[]) => {
    const accepted: File[] = [];
    for (const file of Array.from(list)) {
      if (!isAcceptedInboundFile(file)) {
        setError(`这张 ${file.name} 发不了，只支持图片和 PDF`);
        continue;
      }
      accepted.push(file);
    }
    if (accepted.length === 0) return;
    setFiles((current) => [...current, ...accepted].slice(0, MAX_BUBBLE_FILES));
    setError(null);
  };

  const submit = async () => {
    const value = text.trim();
    if ((!value && files.length === 0) || busy) return;
    setBusy(true);
    setError(null);
    try {
      const result = await submitInbound(api, { text: value, files });
      setText("");
      setFiles([]);
      setOpen(false);
      // 发完就地给理解卡：用户不用离开当前页面就知道小织理解成什么。
      openInbound({ mode: "review", inboundId: result.inboundId });
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "没发出去，请稍后再试");
    } finally {
      setBusy(false);
    }
  };

  const status =
    pendingCount > 0 ? `有 ${pendingCount} 件等你决定，小织在值守` : "小织在值守，随时可以派活";
  const recent = pickRecentIntents(channel.items, 3);

  return (
    <div
      // data-xiaozhi-panel 标出「浮标这一坨」：点它不算点到外面。
      data-xiaozhi-panel
      // 桌面端不再悬浮：侧栏已有常驻「小织」入口，浮标在 1512×749 下会压住
      // 小织页的「发给小织」以及多页右下角的操作列 / 卡片按钮 / 底部说明（WAN-402）。
      // 移动端仍保留浮标（侧栏收起，快捷入口在拇指可及处），并给底部导航留出 bottom-24。
      // z-30：抽屉/弹窗遮罩是 z-[60]，浮层优先，浮标让位（WAN-218）。
      className="fixed bottom-24 right-4 z-30 md:hidden"
    >
      {open && (
        <div
          role="dialog"
          aria-label="小织助手"
          onDragOver={(event) => {
            event.preventDefault();
            setDragging(true);
          }}
          onDragLeave={() => setDragging(false)}
          onDrop={(event) => {
            event.preventDefault();
            setDragging(false);
            addFiles(event.dataTransfer.files);
          }}
          className={`absolute bottom-full right-0 mb-3 w-[min(92vw,360px)] rounded-xl border bg-surface p-4 shadow-card ${
            dragging ? "border-indigo-600" : "border-line"
          }`}
        >
          <div className="flex items-start gap-3">
            <span
              aria-hidden
              className="flex h-10 w-10 shrink-0 items-center justify-center rounded-full bg-indigo-600 text-sm font-semibold text-white"
            >
              织
            </span>
            <div className="min-w-0 flex-1">
              <p className="text-sm font-semibold text-ink-900">小织来帮您处理</p>
              <p className="mt-0.5 text-xs text-ink-500">{status}</p>
            </div>
            <button
              type="button"
              aria-label="关闭小织助手"
              onClick={() => setOpen(false)}
              className="inline-flex h-7 w-7 items-center justify-center rounded text-base leading-none text-ink-400 hover:bg-paper hover:text-ink-700"
            >
              ×
            </button>
          </div>

          {recent.length > 0 && (
            <div className="mt-3 rounded-md border border-line bg-paper/40 p-2">
              <p className="text-[11px] font-medium text-ink-500">最近在办</p>
              <ul className="mt-1 space-y-1">
                {recent.map((intent) => (
                  <li key={intent.id} className="flex items-center justify-between gap-2">
                    <span className="min-w-0 flex-1 truncate text-xs text-ink-700">
                      {intentTitle(intent)}
                    </span>
                    <Badge tone={intentTone(intent)}>{intent.statusLabel}</Badge>
                  </li>
                ))}
              </ul>
            </div>
          )}

          <label htmlFor="xiaozhi-input" className="mt-3 block text-xs font-medium text-ink-700">
            一句话 + 几张图，说给小织听
          </label>
          <textarea
            id="xiaozhi-input"
            ref={inputRef}
            value={text}
            onChange={(event) => setText(event.target.value)}
            onPaste={(event) => {
              if (event.clipboardData.files.length > 0) {
                event.preventDefault();
                addFiles(event.clipboardData.files);
              }
            }}
            onKeyDown={(event) => {
              if ((event.metaKey || event.ctrlKey) && event.key === "Enter") {
                event.preventDefault();
                void submit();
              }
            }}
            rows={3}
            maxLength={4000}
            placeholder="比如：这款 220g 棉的，要 500 米，什么价"
            className="mt-2 w-full resize-y rounded-md border border-line bg-paper/40 px-3 py-2 text-sm text-ink-900 outline-none focus:border-indigo-600"
          />

          {files.length > 0 && (
            <ul className="mt-2 flex flex-wrap gap-2">
              {files.map((file, index) => (
                <FileThumb
                  key={`${file.name}-${index}`}
                  file={file}
                  onRemove={() => setFiles((current) => current.filter((_, i) => i !== index))}
                />
              ))}
            </ul>
          )}

          <p className="mt-2 text-[11px] text-ink-400">
            识别不准的地方会留空，等您确认后再提交。大图片会单独上传，不影响提交速度。
          </p>
          {error && (
            <p className="mt-2 rounded-md border border-vermilion-600/30 bg-vermilion-600/10 px-3 py-2 text-xs text-vermilion-600">
              {error}
            </p>
          )}

          <div className="mt-2 flex items-center justify-between gap-2">
            <span className="text-[11px] text-ink-400">⌘/Ctrl + Enter 发送</span>
            <button
              type="button"
              disabled={busy || (!text.trim() && files.length === 0)}
              onClick={() => void submit()}
              className="inline-flex min-h-9 shrink-0 items-center rounded-md bg-ink-900 px-4 text-sm text-white hover:bg-ink-700 disabled:opacity-50"
            >
              {busy ? "正在发送…" : "发给小织"}
            </button>
          </div>

          <div className="mt-3 grid gap-1 border-t border-line pt-3">
            <Link
              href="/xiaozhi"
              onClick={() => setOpen(false)}
              className="rounded-md px-2 py-1.5 text-sm text-ink-700 hover:bg-paper"
            >
              更多选项：打开小织面板
            </Link>
            <Link
              href="/workbench"
              onClick={() => setOpen(false)}
              className="rounded-md px-2 py-1.5 text-sm text-ink-700 hover:bg-paper"
            >
              看工作台：今天小织做了什么
            </Link>
            <Link
              href="/items"
              onClick={() => setOpen(false)}
              className="rounded-md px-2 py-1.5 text-sm text-ink-700 hover:bg-paper"
            >
              看事项：所有在办的事
            </Link>
          </div>
        </div>
      )}

      <button
        type="button"
        aria-haspopup="dialog"
        aria-expanded={open}
        aria-label="小织助手"
        onClick={() => setOpen((value) => !value)}
        className="group flex items-center gap-2 rounded-full border border-line bg-surface py-1.5 pl-1.5 pr-3 shadow-card hover:border-indigo-600"
      >
        <span
          aria-hidden
          className="relative flex h-8 w-8 items-center justify-center rounded-full bg-indigo-600 text-sm font-semibold text-white"
        >
          织
          <span
            className="absolute -right-0.5 -top-0.5 h-2.5 w-2.5 rounded-full border-2 border-surface bg-moss-600 animate-pulse"
            aria-hidden
          />
        </span>
        <span className="text-sm text-ink-700">小织</span>
      </button>
    </div>
  );
}
