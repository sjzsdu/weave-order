import { ApiError } from "@weave-order/core";
import type { QuoteDetail } from "@weave-order/schema";

export function confirmationBlock(detail: QuoteDetail): string | null {
  if (detail.status !== "DRAFT") return "当前报价不是待确认草稿，请核对状态。";
  if (Date.parse(detail.draft.expiresAt) <= Date.now())
    return "报价已过期，请联系负责人重新生成有效报价。";
  if (
    !detail.draft.customerId ||
    !detail.draft.items.length ||
    detail.draft.items.some(
      (line) => !line.fabricSampleId || line.quantity.value <= 0 || line.unitPrice.amount <= 0,
    )
  )
    return "缺少客户、样品、有效数量或单价，请补齐后再确认。";
  return null;
}

export function quoteRecovery(error: unknown): string {
  if (error instanceof ApiError) {
    if (error.status === 401) return "会话已过期，请重新登录后返回此报价；本次未确认。";
    if (error.status === 403)
      return "无权执行此操作，请使用有权限的人类成员会话，或联系负责人处理；不会提交审批。";
    if (error.status === 404) return "报价不存在或不在可见范围，请返回待办或联系负责人核对入口。";
    if (error.status === 409) return "服务端版本或状态已变化，请刷新报价核对后重试；输入已保留。";
    return `${error.message}；请核对后重试，原报价和输入已保留。`;
  }
  return "请求未完成，请检查网络并重试；原报价和输入已保留。";
}

/** 同一次确认的网络重试复用键；同步锁挡住 React 下一帧前的重复点击。 */
export function createQuoteConfirmation() {
  let busy = false;
  const keys = new Map<string, string>();
  return async <T>(
    id: string,
    version: number,
    confirm: (input: { baseVersion: number; idempotencyKey: string }) => Promise<T>,
  ): Promise<T | undefined> => {
    if (busy) return undefined;
    busy = true;
    const scope = `${id}:${version}`;
    if (!keys.has(scope))
      keys.set(scope, `mobile-confirm-${Date.now()}-${Math.random().toString(36).slice(2)}`);
    try {
      return await confirm({ baseVersion: version, idempotencyKey: keys.get(scope)! });
    } finally {
      busy = false;
    }
  };
}
