"use client";

import { useEffect, useRef } from "react";
import { useQuery } from "@tanstack/react-query";
import { Spinner } from "@weave-order/ui";
import { useApi } from "@/providers";
import type { PrintLabelPreview } from "@weave-order/schema";

/**
 * P0-1：系统 / 任意模板的只读版式预览。
 *
 * - HTML：模板正文（含 Mustache 占位）按不可信内容处理，塞进 `sandbox=""` 的 iframe——
 *   没有 allow-same-origin / allow-scripts，脚本与表单全禁，防 XSS。
 * - ZPL / TSPL：用后端 `labelPreview` 图元画一张真实尺寸的画布，不只是贴指令文本。
 *
 * 只读：没有编辑 / 保存 / 发布入口。
 */
export function TemplatePreviewModal({
  templateId,
  title,
  onClose,
}: {
  templateId: string | null;
  title: string;
  onClose: () => void;
}) {
  const api = useApi();
  const canvasRef = useRef<HTMLCanvasElement | null>(null);

  const preview = useQuery({
    queryKey: ["print-template-static-preview", templateId],
    queryFn: () => api.printTemplateStaticPreview(templateId as string),
    enabled: !!templateId,
  });

  useEffect(() => {
    drawLabel(canvasRef.current, preview.data?.labelPreview ?? null);
  }, [preview.data]);

  // Esc 关闭。
  useEffect(() => {
    if (!templateId) return;
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") onClose();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [templateId, onClose]);

  if (!templateId) return null;

  return (
    <div
      className="fixed inset-0 z-[60] flex items-center justify-center bg-black/40 p-4"
      onClick={onClose}
      role="dialog"
      aria-modal="true"
      aria-label={`${title} 版式预览`}
    >
      <div
        className="flex max-h-[90vh] w-full max-w-3xl flex-col overflow-hidden rounded-lg bg-surface"
        onClick={(event) => event.stopPropagation()}
      >
        <div className="flex items-center justify-between border-b border-line px-4 py-3">
          <h2 className="text-sm font-medium text-ink-900">
            查看版式 · {title}
            {preview.data?.isSystem ? (
              <span className="ml-2 text-xs font-normal text-ink-400">系统内置 · 只读</span>
            ) : null}
          </h2>
          <button
            type="button"
            className="rounded-md px-2 text-sm text-ink-500 hover:bg-paper"
            onClick={onClose}
            aria-label="关闭预览"
          >
            关闭 ✕
          </button>
        </div>

        <div className="overflow-auto p-4">
          {preview.isLoading ? (
            <div className="flex min-h-60 items-center justify-center">
              <Spinner label="正在渲染版式…" />
            </div>
          ) : preview.isError || !preview.data ? (
            <p className="text-sm text-vermilion-600">
              版式读不到：
              {preview.error instanceof Error ? preview.error.message : "请稍后重试"}
            </p>
          ) : preview.data.format === "HTML" ? (
            <div className="grid gap-2">
              {/* body 来自服务端模板但仍是不可信内容：空 sandbox 禁脚本/同源/表单。 */}
              <iframe
                title={`${title} 版式预览`}
                className="h-[70vh] w-full rounded-md border border-line bg-white"
                sandbox=""
                srcDoc={preview.data.html ?? ""}
              />
              <p className="text-xs text-ink-400">
                正文含 <code>{"{{占位}}"}</code>，这里展示的是模板结构；真实数据在打印时填入。
              </p>
            </div>
          ) : (
            <div className="grid gap-2">
              <div className="overflow-auto rounded-md border border-line bg-white p-2">
                <canvas
                  ref={canvasRef}
                  className="mx-auto block max-w-full"
                  style={{ imageRendering: "pixelated" }}
                />
              </div>
              {preview.data.labelPreview ? (
                <p className="text-xs text-ink-400">
                  画布 {preview.data.labelPreview.width}×{preview.data.labelPreview.height} 点（
                  {preview.data.pageSize ?? "默认版面"}，203dpi）
                </p>
              ) : null}
              {preview.data.text ? (
                <details className="text-xs text-ink-400">
                  <summary className="cursor-pointer">查看原始指令（{preview.data.format}）</summary>
                  <pre className="mt-1 max-h-40 overflow-auto rounded bg-paper p-2 text-[10px] leading-tight">
                    {preview.data.text}
                  </pre>
                </details>
              ) : null}
            </div>
          )}
        </div>
      </div>
    </div>
  );
}

/** 把 labelPreview 图元画到 canvas 上；尺寸按返回的 width/height（点数）。 */
function drawLabel(canvas: HTMLCanvasElement | null, lp: PrintLabelPreview | null) {
  if (!canvas || !lp) return;
  canvas.width = lp.width;
  canvas.height = lp.height;
  const ctx = canvas.getContext("2d");
  if (!ctx) return;
  ctx.fillStyle = "#ffffff";
  ctx.fillRect(0, 0, lp.width, lp.height);
  for (const element of lp.elements) {
    if (element.type === "rect") {
      ctx.strokeStyle = "#000000";
      ctx.lineWidth = 2;
      ctx.strokeRect(element.x, element.y, element.width, element.height);
    } else if (element.type === "text") {
      ctx.fillStyle = "#000000";
      ctx.font = `${element.bold ? "bold " : ""}${element.fontSize}px sans-serif`;
      ctx.textBaseline = "top";
      ctx.fillText(element.text, element.x, element.y);
    } else if (element.type === "qr") {
      const image = new Image();
      image.onload = () => ctx.drawImage(image, element.x, element.y, element.size, element.size);
      image.src = element.dataUrl;
    }
  }
}
