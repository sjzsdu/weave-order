"use client";

import { newClientRequestId } from "@weave-order/core";
import type { ApiClient } from "@weave-order/core";
import type { IntentSource } from "@weave-order/schema";
import { compressImageFile } from "@/image-compress";

/**
 * 统一输入的提交管线（不依赖 React）。
 *
 * 浮标、面板快速输入、⌘K 抽屉、完整输入页都从这里走：同一段文字 + 同一批附件，
 * 行为必须一致，否则同一个用户在不同入口会得到两种结果。
 *
 * 与 WAN-224 的 `useInboundSubmit` 保持同一组入参（text / files / context），
 * 那边抽出 hook 时直接包住本函数即可，前端调用点不必再改。
 */

/** 附件类型：与 `InboundAttachmentKind` 对齐，`auto` 交给服务端判断。 */
export type InboundAttachmentDraftKind = "bizcard" | "label" | "fabric" | "document" | "auto";

export interface InboundAttachmentDraft {
  objectKey: string;
  mimeType: string;
  byteSize: number;
  kind: InboundAttachmentDraftKind;
}

export interface InboundSubmitInput {
  text?: string;
  files?: File[];
  context?: Record<string, string>;
  /** 提交来源；与服务端 `IntentSource` 同名，⌘K 走 command-bar，其余走 upload。 */
  source?: IntentSource;
}

export interface InboundSubmitResult {
  inboundId: string;
}

/** 服务端只认这几种类型；其余直接拒绝，不做静默降级。 */
const ACCEPTED_MIME = ["image/jpeg", "image/png", "image/webp", "application/pdf"];

export const MAX_INBOUND_FILES = 20;
/** 浮标最多 3 张：再多就不是「一句话带几张图」，而是整页上传。 */
export const MAX_BUBBLE_FILES = 3;

export function mimeOf(file: File): string {
  if (file.type) return file.type;
  const ext = file.name.split(".").pop()?.toLowerCase() ?? "";
  const byExt: Record<string, string> = {
    jpg: "image/jpeg",
    jpeg: "image/jpeg",
    png: "image/png",
    webp: "image/webp",
    pdf: "application/pdf",
  };
  return byExt[ext] ?? "application/octet-stream";
}

export function isAcceptedInboundFile(file: File): boolean {
  return ACCEPTED_MIME.includes(mimeOf(file));
}

function attachmentKindOf(mimeType: string): InboundAttachmentDraftKind {
  if (mimeType === "application/pdf") return "document";
  return "auto";
}

/**
 * 图片先压再传：长边 ≤1600 且 ≤1MB。压缩失败（格式怪、canvas 不可用）就退回原图，
 * 不能因为压不动就把用户的图丢掉。
 */
async function prepareBody(file: File): Promise<{ body: Blob; mimeType: string; byteSize: number }> {
  const mimeType = mimeOf(file);
  if (mimeType.startsWith("image/")) {
    try {
      const compressed = await compressImageFile(file);
      // 压缩器给的预览地址这里用不上：立刻回收，别把 objectURL 挂在内存里。
      URL.revokeObjectURL(compressed.previewUrl);
      return {
        body: compressed.blob,
        mimeType: compressed.mimeType,
        byteSize: compressed.blob.size,
      };
    } catch {
      // 压缩失败：用原图继续，用户要的是「把图送到」，不是「一定要压到多少 KB」。
    }
  }
  return { body: file, mimeType, byteSize: file.size };
}

async function uploadAttachment(
  api: ApiClient,
  file: File,
): Promise<InboundAttachmentDraft> {
  const { body, mimeType, byteSize } = await prepareBody(file);
  const presigned = await api.presignImage({
    mimeType: mimeType as "image/jpeg" | "image/png" | "image/webp" | "application/pdf",
    byteSize,
    purpose: "inbound",
  });
  const response = await fetch(presigned.uploadUrl, {
    method: "PUT",
    headers: presigned.headers,
    body,
  });
  if (!response.ok) throw new Error(`图片上传失败（HTTP ${response.status}）`);
  return {
    objectKey: presigned.objectKey,
    mimeType,
    byteSize,
    kind: attachmentKindOf(mimeType),
  };
}

/**
 * 提交一段话（可带附件）。
 *
 * 同一次提交的所有附件共用一个幂等键：断网重发 / 重复点击只会产生一条 inbound。
 * 返回 `inboundId`，调用方拿它去轮询理解卡（`api.inbound(id)`）。
 */
export async function submitInbound(
  api: ApiClient,
  input: InboundSubmitInput,
): Promise<InboundSubmitResult> {
  const text = input.text?.trim() ?? "";
  const files = (input.files ?? []).slice(0, MAX_INBOUND_FILES);
  if (!text && files.length === 0) {
    throw new Error("写一句话或至少上传一张图片/PDF");
  }
  for (const file of files) {
    if (!isAcceptedInboundFile(file)) {
      throw new Error(`不支持的文件类型：${file.name}`);
    }
  }

  const clientRequestId = newClientRequestId();
  const attachments: InboundAttachmentDraft[] = [];
  for (const file of files) {
    attachments.push(await uploadAttachment(api, file));
  }

  const result = await api.submitInbound({
    ...(text ? { text } : {}),
    source: input.source ?? "upload",
    clientRequestId,
    ...(input.context && Object.keys(input.context).length > 0 ? { context: input.context } : {}),
    ...(attachments.length > 0
      ? {
          attachments: attachments.map((entry) => ({
            objectKey: entry.objectKey,
            mimeType: entry.mimeType,
            byteSize: entry.byteSize,
            kind: entry.kind,
          })),
        }
      : {}),
  });
  return { inboundId: result.inboundId };
}
