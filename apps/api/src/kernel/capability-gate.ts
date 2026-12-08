import { hasCapability } from "@weave-order/schema";
import type { Capability, MemberRole } from "@weave-order/schema";
import type { KernelContext } from "./audit";
import { KernelError } from "./errors";
import type { KernelErrorDetails } from "./errors";

/**
 * 「人 + 能力」写闸的唯一实现（C-001「操作矩阵」的写入方口径）。
 *
 * 两层都必须判，且不能只判其中一层：
 * - **只判 role**：任何一条带上 role 的智能体路径都会悄悄拿到人类写权限；
 * - **只判 `actor.type`**：角色被降级成只读的成员仍能写。
 *
 * 只用于**不可逆或改变权限边界**的人工动作（客户合并、成员角色/数据范围/审批额度
 * 调整、标记已处理等）：这类动作的写入方契约是「人」，带 role 的智能体同样拒绝。
 * 「Agent 可写 + 能力」类入口（例如样品写）请用 `requireCapabilityOfActor`。
 *
 * 判定必须发生在任何写入之前：越权写进去的事实与审计都无法靠重试抹掉。
 *
 * 不放 `packages/schema/src/capabilities.ts`：那里是纯数据 + 纯函数的能力事实源，
 * 不该反向依赖内核的 `KernelContext` 与 `KernelError`。
 *
 * 文案由调用方给（各入口有自己的动作名），且不区分「不是人」与「角色不够」：
 * 越权方不需要知道差在哪一层。
 *
 * `details.reason` 只为保留调用点原有的内部细节（例如 `PRINT_TEMPLATE_FORBIDDEN`）：
 * `PERMISSION_DENIED` 对外不带 reason，`toToolError` 会丢掉它，所以 HTTP/工具契约不变。
 */
export function requireHumanWithCapability(
  ctx: KernelContext,
  capability: Capability,
  message: string,
  details: KernelErrorDetails = {},
): void {
  if (ctx.actor.type !== "HUMAN" || !ctx.actor.role || !hasCapability(ctx.actor.role, capability)) {
    throw new KernelError("PERMISSION_DENIED", message, details);
  }
}

/**
 * 只允许已登录人类成员进入的入口（例如智能体会话工具通道）。
 *
 * 与 `requireHumanWithCapability` 的区别：不判具体能力，只判身份；
 * 需要能力时再叠加 `actorHasCapability`。
 */
export function requireHumanActor(ctx: KernelContext, message: string): void {
  if (ctx.actor.type !== "HUMAN" || !ctx.actor.role) {
    throw new KernelError("PERMISSION_DENIED", message);
  }
}

/**
 * 只读投影：当前 actor 是否具备某项能力（非 HUMAN / 缺 role 一律 false）。
 *
 * 用于工具目录过滤这类「不写、只过滤」的场景；写闸请用上面两个 require 函数。
 */
export function actorHasCapability(ctx: KernelContext, capability: Capability): boolean {
  return (
    ctx.actor.type === "HUMAN" &&
    Boolean(ctx.actor.role) &&
    hasCapability(ctx.actor.role!, capability)
  );
}

/** 只读投影：给定角色是否具备能力；缺角色一律 false。 */
export function roleHasCapability(role: MemberRole | undefined, capability: Capability): boolean {
  return role !== undefined && hasCapability(role, capability);
}

/**
 * 「Agent 可写 + 能力」写闸的唯一实现：智能体内核路径合法写入的入口。
 *
 * 与 `requireHumanWithCapability` 的区别只有一条，但**不能互换**：
 * 缺 role 的 `HUMAN` 是鉴权异常（没拿到 membership 就走到写路径），必须拒；
 * 缺 role 的非 HUMAN（`AGENT` / `SYSTEM`）是智能体内核的正式身份，
 * 例如寄样跟进智能体的 `FOLLOWUP_AGENT_CONTEXT`、生成报价草稿的 `AGENT_CONTEXT`，
 * 它们按产品口径**必须能写**——把这里改成「缺 role 一律拒」会直接打挂自动流水线。
 *
 * 有 role 的 actor（人，或显式带角色的智能体）一律回到 `hasCapability`：
 * 角色裁剪在这条路径上同样生效，智能体不能靠 type=AGENT 绕过能力表。
 *
 * 只用于「Agent 可写」类入口（样品写、样品图挂载）。人工审批/权限边界类入口
 * 用 `requireHumanWithCapability`，别拿这个函数放松它们。
 */
export function requireCapabilityOfActor(
  ctx: KernelContext,
  capability: Capability,
  message: string,
): void {
  const { type, role } = ctx.actor;
  if (!role) {
    if (type === "HUMAN") throw new KernelError("PERMISSION_DENIED", message);
    return;
  }
  if (!hasCapability(role, capability)) throw new KernelError("PERMISSION_DENIED", message);
}
