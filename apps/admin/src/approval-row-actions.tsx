"use client";

import { useRouter } from "next/navigation";
import { useState, useTransition } from "react";
import { mutate } from "./client-api";
import { toErrorMessage } from "./api-error";

/**
 * 复核队列的行内处理：批准 / 驳回。
 *
 * 批准是二次确认的危险动作（批准后立即执行并写入平台审计），
 * 所以点「批准」先弹确认；驳回直接提交。发起人不可自批由控制面校验。
 */
export function ApprovalRowActions({
  id,
  subject,
  actionLabel,
}: {
  id: string;
  subject: string;
  actionLabel: string;
}) {
  const router = useRouter();
  const [pending, startTransition] = useTransition();
  const [error, setError] = useState<string | null>(null);

  const decide = (decision: "approve" | "reject") => {
    if (
      decision === "approve" &&
      !window.confirm(
        `批准「${actionLabel}」后立即执行，并写入平台审计；批准人与发起人不能是同一账号（${subject}）。继续？`,
      )
    ) {
      return;
    }
    setError(null);
    startTransition(async () => {
      try {
        await mutate(`/approvals/${id}/decide`, "POST", { decision });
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
        className="btn tiny primary"
        disabled={pending}
        onClick={() => decide("approve")}
      >
        批准
      </button>
      <button
        type="button"
        className="btn tiny ghost"
        disabled={pending}
        onClick={() => decide("reject")}
      >
        驳回
      </button>
      {error ? (
        <span className="tiny" style={{ color: "var(--danger)", marginLeft: 6 }} role="alert">
          {error}
        </span>
      ) : null}
    </>
  );
}
