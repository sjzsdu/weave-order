"use client";

import { useCallback, useRef, useState } from "react";
import type { ApiClient } from "@weave-order/core";
import { submitInbound, type InboundSubmitInput, type InboundSubmitResult } from "@/inbound-submit";
import { useApi } from "@/providers";

/** Hook 回调接口 —— 提交完成或失败时的通知点。 */
export interface UseInboundSubmitOptions {
  /** 成功时收到 inboundId，调用方可用它来 polling 理解卡（api.inbound(id)）。 */
  onSuccess?: (result: { inboundId: string }) => void;
  /** 失败时收到错误消息。 */
  onError?: (error: string) => void;
}

/** Hook 返回值：受控的提交管线。 */
export interface UseInboundSubmitReturn {
  submitting: boolean;
  error: string | null;
  submit(text: string, files?: File[], context?: Record<string, string>): Promise<void>;
}

/**
 * 单一提交管线 Hook —— 浮标、面板快速输入、⌘K 抽屉、完整输入页四个入口共用。
 *
 * 包一层在 `submitInbound`（inbound-submit.ts）之上：
 * - 内部持有 `submitting / error` UI 状态
 * - 通过 ref 透传 `onSuccess / onError` 回调，避免 re-render
 * - 调用方只需关注提交结果，不需要知道 presign/压缩/幂等键细节
 *
 * 同一份 `submitInbound` 函数被四处调用，行为天然一致：
 *   1. 文件校验 → 图片压缩（长边 ≤1600 ≤1MB）→ 预签名直传
 *   2. newClientRequestId() 幂等键
 *   3. POST /api/inbound，回传 inboundId
 *   4. 调用方用 ["inbound", inboundId] 轮询理解卡
 */
export function useInboundSubmit(
  api: ApiClient,
  options?: UseInboundSubmitOptions,
): UseInboundSubmitReturn {
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const onSuccessRef = useRef(options?.onSuccess);
  const onErrorRef = useRef(options?.onError);

  // Keep refs fresh without triggering re-render
  onSuccessRef.current = options?.onSuccess;
  onErrorRef.current = options?.onError;

  const submit = useCallback(
    async (text: string, files?: File[], context?: Record<string, string>) => {
      if (submitting) return;

      try {
        setSubmitting(true);
        setError(null);

        const result: InboundSubmitResult = await submitInbound(api, {
          text,
          files,
          context,
          source: "upload",
        });

        onSuccessRef.current?.(result);
      } catch (cause) {
        const message = cause instanceof Error ? cause.message : "提交失败，请稍后重试";
        setError(message);
        onErrorRef.current?.(message);
      } finally {
        setSubmitting(false);
      }
    },
    [api, submitting],
  );

  return { submitting, error, submit };
}
