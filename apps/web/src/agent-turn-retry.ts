import type { AgentMessageView } from "@weave-order/schema";

/**
 * 失败回合的重试来源。
 *
 * 真实模型这一路不会建意图，所以失败回复挂不到意图上，重试只能靠
 * 「它前面那条用户原话」（WAN-383）。纯函数，方便单测。
 */
export interface TurnRetrySource {
  text: string;
  attachmentIds: string[];
}

/**
 * 每条助手消息对应的上一条用户原话。
 * 用户消息自己不会成为重试来源；没有前置用户消息的助手消息拿不到来源。
 */
export function lastUserTurnBefore(
  messages: readonly AgentMessageView[],
): Map<string, TurnRetrySource> {
  const map = new Map<string, TurnRetrySource>();
  let lastUser: TurnRetrySource | null = null;
  for (const message of messages) {
    if (message.role === "user") {
      lastUser = { text: message.content, attachmentIds: message.attachmentIds };
      continue;
    }
    if (lastUser) map.set(message.id, lastUser);
  }
  return map;
}
