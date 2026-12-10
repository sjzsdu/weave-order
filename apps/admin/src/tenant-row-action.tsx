"use client";

import { useRouter } from "next/navigation";
import { useState, useTransition } from "react";
import { mutate } from "./client-api";
import { toErrorMessage } from "./api-error";

/**
 * 租户列表的行内状态操作（暂停 / 恢复 / 转正）。
 *
 * 与详情页的「暂停 / 恢复 / 注销」走同一个控制面接口：POST /tenants/:id/status。
 * 注销不在这里出现——它必须走双人复核（purge-request），只在详情页的危险操作区。
 * 失败时把控制面返回的中文错误就地显示，不吞异常。
 */
export function TenantRowAction({
  tenantId,
  status,
  label,
  reason,
  danger = false,
}: {
  tenantId: string;
  status: "ACTIVE" | "SUSPENDED";
  label: string;
  reason: string;
  danger?: boolean;
}) {
  const router = useRouter();
  const [pending, startTransition] = useTransition();
  const [error, setError] = useState<string | null>(null);

  const run = () => {
    setError(null);
    startTransition(async () => {
      try {
        await mutate(`/tenants/${tenantId}/status`, "POST", { status, reason });
        router.refresh();
      } catch (cause) {
        setError(toErrorMessage(cause));
      }
    });
  };

  return (
    <>
      <button
        type="button"
        className={`mini${danger ? " danger" : ""}`}
        disabled={pending}
        onClick={run}
        title={error ?? undefined}
      >
        {pending ? "…" : label}
      </button>
      {error ? (
        <span className="tiny" style={{ color: "var(--danger)", marginLeft: 6 }} role="alert">
          {error}
        </span>
      ) : null}
    </>
  );
}
