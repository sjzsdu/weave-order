import { randomUUID } from "node:crypto";
import type { ReceivableEventAction } from "@weave-order/schema";

/**
 * 幂等作用域：租户 + 动作 + 目标 + 幂等键。
 *
 * 维度顺序与字节协议里的 `receivableEventNamespaceV1`（租户 → 动作 → 目标 → 键）
 * 完全一致；区别只有一处：命名空间协议把「键」限定为 UUID，而本模块的键是
 * 8–128 位任意字符串（与 `INTENT.clientRequestId`、`ConfirmItemQuoteInput`
 * 的幂等键同一口径）。
 */
export interface ReceivableEventScope {
  tenantId: string;
  action: ReceivableEventAction;
  /** 建应收为订单 ID，登记回款为应收 ID。 */
  targetId: string;
  idempotencyKey: string;
}

/** 字节协议算出的指纹：协议版本 + 字节序列 + SHA-256。 */
export interface ReceivableEventFingerprint {
  version: number;
  canonical: string;
  hash: string;
}

/** 落库的指纹（只存比较需要的两项）。 */
export interface StoredFingerprint {
  fingerprintVersion: number;
  fingerprintHash: string;
}

/**
 * 幂等判定：
 * - 没有回执 → `proceed`：首次写入。
 * - 回执指纹一致 → `replay`：返回首次回执，不写任何行。
 * - 回执指纹不同 → `conflict`：409，且不写任何行。
 *
 * 纯函数：不碰数据库、不读时钟，所以「同一次提交重试」在任何时刻都得到同一结论。
 */
export function decideIdempotency(
  existing: StoredFingerprint | null | undefined,
  computed: { version: number; hash: string },
): "proceed" | "replay" | "conflict" {
  if (!existing) return "proceed";
  if (existing.fingerprintVersion !== computed.version) return "conflict";
  return existing.fingerprintHash === computed.hash ? "replay" : "conflict";
}

/** 作用域的稳定编码：同一作用域永远得到同一串。 */
export function receivableEventScopeV1(scope: ReceivableEventScope): string {
  return JSON.stringify([scope.tenantId, scope.action, scope.targetId, scope.idempotencyKey]);
}

/**
 * 服务端生成的幂等键：不参与重放。
 *
 * 客户端没带键时用它落库——事件照样进事件流、回执照样返回，但这个键永远不会
 * 命中别人的回执，两次「各算各的」提交也不会被误判成重放。
 */
export function generatedIdempotencyKey(): string {
  return `auto-${randomUUID()}`;
}
