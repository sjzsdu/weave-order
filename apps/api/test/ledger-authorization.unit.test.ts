import { describe, expect, it } from "vitest";
import type { Db } from "@weave-order/db";
import { createKernel } from "../src/kernel";
import type { KernelContext } from "../src/kernel";

// No database methods exist: authorization must reject before any business I/O.
const kernel = createKernel({} as Db);
const id = "00000000-0000-4000-8000-000000000001";
const actions = [
  ["receivable.create", (ctx: KernelContext) => kernel.receivables.create({}, ctx)],
  ["payment.record", (ctx: KernelContext) => kernel.receivables.recordPayment({}, ctx)],
  ["shipment.create", (ctx: KernelContext) => kernel.orderShipments.create({}, ctx)],
  ["shipment.confirm", (ctx: KernelContext) => kernel.orderShipments.markShipped(id, ctx)],
  ["order.confirm", (ctx: KernelContext) => kernel.orders.confirm(id, ctx)],
  ["quote.confirm", (ctx: KernelContext) => kernel.quotes.confirmDraft(id, ctx)],
  ["box.create", (ctx: KernelContext) => kernel.print.jobs.createBoxes({}, ctx)],
  ["box.pick", (ctx: KernelContext) => kernel.print.jobs.pickScan({}, ctx)],
  ["box.verify", (ctx: KernelContext) => kernel.print.jobs.verifyScan({}, ctx)],
  ["box.void", (ctx: KernelContext) => kernel.print.jobs.voidBox(id, "test", ctx)],
  ["box.resolve", (ctx: KernelContext) => kernel.print.jobs.resolveDiscrepancy(id, "test", ctx)],
] as const;

const valid: KernelContext = {
  actor: { type: "HUMAN", id, role: "OWNER" },
  tenantId: "00000000-0000-0000-0000-000000000001",
  ownerId: id,
  membershipStatus: "ACTIVE",
  dataScope: "ALL",
  credential: { source: "OIDC" },
};
const contexts: Record<string, KernelContext> = {
  viewer: { ...valid, actor: { type: "HUMAN", id, role: "VIEWER" } },
  missingRole: { ...valid, actor: { type: "HUMAN", id } },
  missingScope: { ...valid, dataScope: undefined },
  missingCredential: { ...valid, credential: undefined },
  disabled: { ...valid, membershipStatus: "DISABLED" },
  wrongTenant: { ...valid, tenantId: id },
  agent: { ...valid, actor: { type: "AGENT", id, role: "OWNER" } },
  writePat: {
    ...valid,
    actor: { type: "HUMAN", id, role: "OWNER" },
    dataScope: "ALL",
    ...{ credential: { source: "PAT", scopes: ["read", "write"], tokenId: id } },
  },
  approvePat: { ...valid, credential: { source: "PAT", tokenId: id, scopes: ["approve"] } },
};

describe.each(actions)("%s rejects unauthorized direct kernel calls", (_name, action) => {
  it.each(Object.entries(contexts))("%s cannot write or emit success audit", async (_key, ctx) => {
    await expect(action(ctx)).rejects.toMatchObject({ code: "PERMISSION_DENIED" });
  });
});
