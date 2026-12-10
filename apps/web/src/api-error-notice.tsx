"use client";

import { triageApiError } from "@weave-order/core";
import { cn } from "@weave-order/ui";

/**
 * 接口失败的统一展示。
 *
 * 以前各页面各写各的：有的直接吐 `error.message`（英文原文），
 * 有的把任何失败都说成「登录状态异常」。这里统一按 `triageApiError`
 * 的分流渲染：说清楚发生了什么 + 给能点的下一步（重试 / 重新登录）。
 */
export function ApiErrorNotice({
  error,
  fallbackTitle,
  onRetry,
  retrying,
  className,
}: {
  error: unknown;
  /** 业务场景的兜底标题（例如「样品图墙不可用」）；网络 / 登录 / 权限有自己的固定说法。 */
  fallbackTitle?: string;
  onRetry?: () => void;
  retrying?: boolean;
  className?: string;
}) {
  const failure = triageApiError(error, fallbackTitle ?? "操作没有完成");
  return (
    <div className={cn("wx-notice red", className)} role="alert">
      <span className="min-w-0">
        <b>{failure.title}</b>
        {failure.detail ? ` · ${failure.detail}` : ""}
      </span>
      {failure.canRetry && onRetry ? (
        <button
          type="button"
          className="wx-link-btn shrink-0 disabled:opacity-60"
          onClick={onRetry}
          disabled={retrying}
        >
          {retrying ? "重试中…" : "重试"}
        </button>
      ) : null}
      {failure.needsLogin ? (
        <a href="/auth/logout" className="wx-link-btn shrink-0">
          重新登录
        </a>
      ) : null}
    </div>
  );
}
