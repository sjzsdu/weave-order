"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { ApiError } from "@weave-order/core";
import type { QuoteDetail } from "@weave-order/schema";
import { Button, Card } from "@weave-order/ui";

export const quoteHref = (id: string) => `/quotes/${encodeURIComponent(id)}`;

export function quoteRecovery(error: unknown): string {
  if (error instanceof ApiError) {
    if (error.status === 401) return "会话已失效，请重新登录后返回这份报价。";
    if (error.status === 403)
      return "无权操作这份报价，请联系负责人核对角色和客户范围；服务端拒绝为准。";
    if (error.status === 404) return "报价不存在或不在可见范围，请回到工作台选择可见报价。";
    if (error.status === 409) return "报价版本或状态已变化，请刷新核对后再操作。";
    return `${error.message}；请核对报价或稍后重试。`;
  }
  return "网络或服务暂时不可用，请重试；原报价和输入已保留。";
}

export function quoteMissing(quote: QuoteDetail, now = Date.now()): string | null {
  if (!quote.draft.customerId || quote.draft.items.length === 0)
    return "缺少客户或报价明细，请补齐后重新生成报价。";
  if (
    quote.draft.items.some(
      (line) => !line.description.trim() || line.quantity.value <= 0 || line.unitPrice.amount <= 0,
    )
  )
    return "数量、规格或价格不完整，请补齐后重新生成报价。";
  if (Date.parse(quote.draft.expiresAt) <= now)
    return "报价已过有效期，请从原事项或报价列表重新生成有效报价。";
  return null;
}

export function QuoteRecovery({ error, retry }: { error: unknown; retry: () => void }) {
  const pathname = usePathname();
  return (
    <div role="alert">
      <Card className="grid gap-3 p-4 text-sm text-ink-700">
        <p>{quoteRecovery(error)}</p>
        <div className="flex flex-wrap gap-2">
          <Button variant="secondary" onClick={retry}>
            重试读取报价
          </Button>
          {error instanceof ApiError && error.status === 401 ? (
            <Link
              href={`/auth/login?next=${encodeURIComponent(pathname ?? "/today")}`}
              className="underline"
            >
              重新登录
            </Link>
          ) : null}
          <Link href="/today" className="underline">
            回到工作台
          </Link>
        </div>
      </Card>
    </div>
  );
}
