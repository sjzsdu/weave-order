import {
  CredentialContext,
  DataScope,
  EntityId,
  hasCapability,
  MemberRole,
} from "@weave-order/schema";
import type { Capability } from "@weave-order/schema";
import type { KernelContext } from "./audit";
import { KernelError } from "./errors";
import { isProductionLike } from "../platform/runtime-mode";

// A delegation is an in-process authority, never a JSON flag supplied by a caller.
const quoteDelegations = new WeakMap<KernelContext, string>();
export function delegateLegacyQuoteApproval(ctx: KernelContext, quoteId: string): KernelContext {
  const delegated: KernelContext = { ...ctx, actor: { ...ctx.actor, type: "AGENT" } };
  if (
    ctx.actor.type === "HUMAN" &&
    ctx.credential?.source === "PAT" &&
    ctx.credential.scopes.includes("approve")
  ) {
    quoteDelegations.set(delegated, quoteId);
  }
  return delegated;
}

/** Every protected write checks this before reads, replay, or side effects. */
export function assertLedgerWrite(
  ctx: KernelContext,
  tenantId: string,
  capability: Capability,
  entityId?: string,
): void {
  const credential = CredentialContext.safeParse(ctx.credential);
  const dev = credential.success && credential.data.source === "DEV" && !isProductionLike();
  const delegated =
    capability === "quote.confirm" &&
    entityId !== undefined &&
    quoteDelegations.get(ctx) === entityId &&
    ctx.credential?.source === "PAT" &&
    ctx.credential.scopes.includes("approve");
  if (
    !credential.success ||
    !MemberRole.safeParse(ctx.actor.role).success ||
    !ctx.actor.role ||
    !hasCapability(ctx.actor.role, capability) ||
    !DataScope.safeParse(ctx.dataScope).success ||
    (!dev &&
      (ctx.tenantId !== tenantId ||
        !EntityId.safeParse(ctx.ownerId).success ||
        ctx.membershipStatus !== "ACTIVE")) ||
    (ctx.teamId != null && !EntityId.safeParse(ctx.teamId).success) ||
    (dev && ctx.tenantId !== undefined && ctx.tenantId !== tenantId) ||
    (!delegated &&
      (ctx.actor.type !== "HUMAN" ||
        !["OIDC", "SESSION", ...(dev ? ["DEV"] : [])].includes(credential.data.source)))
  ) {
    throw new KernelError(
      "PERMISSION_DENIED",
      `操作需要有效成员、数据范围与人工凭据（${capability}）`,
    );
  }
}
