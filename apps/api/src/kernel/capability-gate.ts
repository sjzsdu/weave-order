import { hasCapability } from "@weave-order/schema";
import type { Capability } from "@weave-order/schema";
import type { KernelContext } from "./audit";
import { KernelError } from "./errors";

/**
 * 「人 + 能力」写闸的唯一实现（C-001「操作矩阵」的写入方口径）。
 *
 * 两层都必须判，且不能只判其中一层：
 * - **只判 role**：任何一条带上 role 的智能体路径都会悄悄拿到人类写权限；
 * - **只判 `actor.type`**：角色被降级成只读的成员仍能写。
 *
 * 判定必须发生在任何写入之前：越权写进去的事实与审计都无法靠重试抹掉。
 *
 * 不放 `packages/schema/src/capabilities.ts`：那里是纯数据 + 纯函数的能力事实源，
 * 不该反向依赖内核的 `KernelContext` 与 `KernelError`。
 *
 * 文案由调用方给（各入口有自己的动作名），且不区分「不是人」与「角色不够」：
 * 越权方不需要知道差在哪一层。
 */
export function requireHumanWithCapability(
  ctx: KernelContext,
  capability: Capability,
  message: string,
): void {
  if (ctx.actor.type !== "HUMAN" || !ctx.actor.role || !hasCapability(ctx.actor.role, capability)) {
    throw new KernelError("PERMISSION_DENIED", message);
  }
}
