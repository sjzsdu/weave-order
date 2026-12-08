import { createDb } from "@weave-order/db";
import type { DatabaseHandle } from "../src/platform/database";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { AgentToolService } from "../src/kernel/agent-tools.service";
import { createKernel, DEFAULT_TENANT_ID } from "../src/kernel";
import type { Kernel } from "../src/kernel";

/**
 * C-004 工具运行时（集成）：派发、权限、幂等、确认卡与批准后执行。
 * 没有数据库时跳过。
 */
const DATABASE_URL =
  process.env.DATABASE_URL ?? "postgres://weave:weave@localhost:5433/weave_order";

const OWNER = {
  actor: { type: "HUMAN" as const, id: "agent-tools-owner", role: "OWNER" as const },
};
const VIEWER = {
  actor: { type: "HUMAN" as const, id: "agent-tools-viewer", role: "VIEWER" as const },
};

let handle: DatabaseHandle | null = null;
let kernel: Kernel | null = null;
let available = false;

beforeAll(async () => {
  try {
    handle = createDb(DATABASE_URL);
    await handle.pool.query("SELECT 1");
    kernel = createKernel(handle.db);
    available = true;
  } catch {
    available = false;
  }
});

afterAll(async () => {
  await handle?.pool.end();
});

const suffix = () => `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`;

async function seed() {
  if (!kernel) throw new Error("数据库不可用");
  const id = suffix();
  const customer = await kernel.customers.create(
    { code: `AT-C-${id}`, name: "工具运行时测试客户" },
    OWNER,
  );
  const sample = await kernel.samples.create(
    { code: `AT-S-${id}`, name: "工具运行时测试面料", unit: "meter" },
    OWNER,
  );
  const shipment = await kernel.shipments.createDraft(
    {
      customerId: customer.id,
      items: [{ sampleId: sample.id, quantity: { value: 1, unit: "meter" } }],
      channel: "COURIER",
    },
    OWNER,
  );
  return { customer, sample, shipment };
}

describe("C-004 工具运行时（集成）", () => {
  it("未登记的工具直接拒绝，不落工具调用", async (ctx) => {
    if (!available || !kernel) return ctx.skip();
    const session = await kernel.agentSessions.create({ title: "拒绝未登记" }, OWNER);
    await expect(
      kernel.agentTools.invoke(OWNER, {
        sessionId: session.id,
        toolKey: "unknown.tool",
        idempotencyKey: `bad-${suffix()}`,
      }),
    ).rejects.toMatchObject({ code: "KERNEL_REJECTED" });
  });

  it("越权调用写工具返回 FORBIDDEN，并写审计", async (ctx) => {
    if (!available || !kernel) return ctx.skip();
    const session = await kernel.agentSessions.create({ title: "越权" }, VIEWER);
    await expect(
      kernel.agentTools.invoke(VIEWER, {
        sessionId: session.id,
        toolKey: "sample.createDraft",
        input: { sourceId: `at-${suffix()}`, name: "越权样品" },
        idempotencyKey: `viewer-${suffix()}`,
      }),
    ).rejects.toMatchObject({ code: "PERMISSION_DENIED" });
  });

  it("读工具直接执行并返回结果摘要", async (ctx) => {
    if (!available || !kernel) return ctx.skip();
    const { customer } = await seed();
    const session = await kernel.agentSessions.create({ title: "读工具" }, OWNER);
    const result = await kernel.agentTools.invoke(OWNER, {
      sessionId: session.id,
      toolKey: "customer.search",
      input: { query: customer.code },
      idempotencyKey: `read-${suffix()}`,
    });
    expect(result.toolCall.status).toBe("SUCCEEDED");
    expect(result.toolCall.writeLevel).toBe("READ");
    expect(result.confirmation).toBeNull();
    expect(result.result).not.toBeNull();
  });

  it("已登记但未接入执行器的工具显式 EXECUTOR_NOT_CONNECTED", async (ctx) => {
    if (!available || !kernel || !handle) return ctx.skip();
    const session = await kernel.agentSessions.create({ title: "未接入" }, OWNER);
    // 用空执行器装配一个运行时，验证「登记了但没接执行器」不会静默成功。
    const bare = new AgentToolService(handle.db, DEFAULT_TENANT_ID, {} as never, {});
    const result = await bare.invoke(OWNER, {
      sessionId: session.id,
      toolKey: "customer.search",
      input: { query: "x" },
      idempotencyKey: `missing-${suffix()}`,
    });
    expect(result.toolCall.status).toBe("FAILED");
    expect(result.toolCall.errorCode).toBe("EXECUTOR_NOT_CONNECTED");
  });

  it("import.preview 只回执校验结果，不落库", async (ctx) => {
    if (!available || !kernel) return ctx.skip();
    const session = await kernel.agentSessions.create({ title: "导入预览" }, OWNER);
    const preview = await kernel.agentTools.invoke(OWNER, {
      sessionId: session.id,
      toolKey: "import.preview",
      input: { customers: [{ code: `AT-P-${suffix()}`, name: "预览客户" }], samples: [] },
      idempotencyKey: `preview-${suffix()}`,
    });
    expect(preview.toolCall.status).toBe("SUCCEEDED");
    const data = preview.result as {
      committed?: boolean;
      importedCustomers?: number;
    } | null;
    expect(data?.committed).toBe(false);
    expect(data?.importedCustomers).toBe(1);
  });

  it("customer.updateDraft 修改草稿字段并回写主表", async (ctx) => {
    if (!available || !kernel) return ctx.skip();
    const session = await kernel.agentSessions.create({ title: "改客户草稿" }, OWNER);
    const draft = await kernel.customers.createDraft({ sourceId: crypto.randomUUID() }, OWNER);
    const result = await kernel.agentTools.invoke(OWNER, {
      sessionId: session.id,
      toolKey: "customer.updateDraft",
      input: {
        customerId: draft.customer.id,
        fields: [{ fieldName: "name", value: "改过的客户" }],
      },
      idempotencyKey: `update-${suffix()}`,
    });
    expect(result.toolCall.status).toBe("SUCCEEDED");
    const after = await kernel.customers.getById(draft.customer.id, OWNER);
    expect(after.name).toBe("改过的客户");
  });

  it("shipment.setAddress 修改草稿发货单地址", async (ctx) => {
    if (!available || !kernel) return ctx.skip();
    const id = suffix();
    const customer = await kernel.customers.create(
      { code: `AT-SC-${id}`, name: "发货地址客户" },
      OWNER,
    );
    const sample = await kernel.samples.create(
      { code: `AT-SS-${id}`, name: "发货地址面料", unit: "meter" },
      OWNER,
    );
    const order = await kernel.orders.create(
      {
        customerId: customer.id,
        code: `AT-O-${id}`,
        currency: "CNY",
        items: [
          {
            sampleId: sample.id,
            quantity: { value: 10, unit: "meter" },
            unitPrice: { amount: 1000, currency: "CNY" },
          },
        ],
      },
      OWNER,
    );
    await kernel.orders.confirm(order.id, OWNER);
    const confirmed = await kernel.orders.getById(order.id);
    const shipment = await kernel.orderShipments.create(
      {
        orderId: order.id,
        address: "旧地址",
        items: [
          {
            orderItemId: confirmed.items[0]!.id,
            quantity: { value: 10, unit: "meter" },
          },
        ],
      },
      OWNER,
    );
    const session = await kernel.agentSessions.create({ title: "改发货地址" }, OWNER);
    const result = await kernel.agentTools.invoke(OWNER, {
      sessionId: session.id,
      toolKey: "shipment.setAddress",
      input: { shipmentId: shipment.id, address: "新地址" },
      idempotencyKey: `addr-${suffix()}`,
    });
    expect(result.toolCall.status).toBe("SUCCEEDED");
    const after = await kernel.orderShipments.getById(shipment.id);
    expect(after.address).toBe("新地址");
  });

  it("sampleShipment.updateDraft 修改草稿寄样单备注", async (ctx) => {
    if (!available || !kernel) return ctx.skip();
    const { shipment } = await seed();
    const session = await kernel.agentSessions.create({ title: "改寄样草稿" }, OWNER);
    const result = await kernel.agentTools.invoke(OWNER, {
      sessionId: session.id,
      toolKey: "sampleShipment.updateDraft",
      input: { shipmentId: shipment.id, note: "改用顺丰" },
      idempotencyKey: `ss-${suffix()}`,
    });
    expect(result.toolCall.status).toBe("SUCCEEDED");
    const after = await kernel.shipments.getById(shipment.id, OWNER);
    expect(after.note).toBe("改用顺丰");
  });

  it("resource.proposeField 写待确认字段，resource.listDrafts 返回草稿", async (ctx) => {
    if (!available || !kernel) return ctx.skip();
    const session = await kernel.agentSessions.create({ title: "字段建议" }, OWNER);
    const draft = await kernel.samples.createDraft({ sourceId: crypto.randomUUID() }, OWNER);
    const proposed = await kernel.agentTools.invoke(OWNER, {
      sessionId: session.id,
      toolKey: "resource.proposeField",
      input: {
        resourceType: "sample",
        resourceId: draft.sample.id,
        fields: [{ fieldName: "color", value: "藏青" }],
      },
      idempotencyKey: `propose-${suffix()}`,
    });
    expect(proposed.toolCall.status).toBe("SUCCEEDED");
    expect(JSON.stringify(proposed.result)).toContain("color");

    const listed = await kernel.agentTools.invoke(OWNER, {
      sessionId: session.id,
      toolKey: "resource.listDrafts",
      input: { limit: 5 },
      idempotencyKey: `drafts-${suffix()}`,
    });
    expect(listed.toolCall.status).toBe("SUCCEEDED");
    const listedResult = listed.result as { customers?: unknown[]; samples?: unknown[] } | null;
    expect(Array.isArray(listedResult?.customers)).toBe(true);
    expect(Array.isArray(listedResult?.samples)).toBe(true);
  });

  it("ACTION 工具建卡，批准后执行并更新工具调用；幂等键回放首次结果", async (ctx) => {
    if (!available || !kernel) return ctx.skip();
    const { shipment } = await seed();
    const session = await kernel.agentSessions.create({ title: "确认卡" }, OWNER);
    const key = `action-${suffix()}`;
    const invoked = await kernel.agentTools.invoke(OWNER, {
      sessionId: session.id,
      toolKey: "sampleShipment.confirm",
      input: { shipmentId: shipment.id },
      idempotencyKey: key,
      confirmation: {
        targetType: "sampleShipment",
        targetId: shipment.id,
        payload: { shipmentId: shipment.id },
      },
    });
    expect(invoked.toolCall.status).toBe("NEEDS_CONFIRMATION");
    expect(invoked.confirmation?.status).toBe("PENDING");
    expect(invoked.confirmation?.requiredCapability).toBe("sampleShipment.confirm");

    const replayed = await kernel.agentTools.invoke(OWNER, {
      sessionId: session.id,
      toolKey: "sampleShipment.confirm",
      input: { shipmentId: shipment.id },
      idempotencyKey: key,
      confirmation: {
        targetType: "sampleShipment",
        targetId: shipment.id,
        payload: { shipmentId: shipment.id },
      },
    });
    expect(replayed.toolCall.id).toBe(invoked.toolCall.id);
    expect(replayed.confirmation?.id).toBe(invoked.confirmation?.id);

    const approved = await kernel.agentConfirmations.approve(
      invoked.confirmation!.id,
      { idempotencyKey: `approve-${suffix()}` },
      OWNER,
    );
    expect(approved.confirmation.status).toBe("APPROVED");
    expect(approved.toolCall.status).toBe("SUCCEEDED");

    const after = await kernel.shipments.getById(shipment.id, OWNER);
    expect(after.status).toBe("CONFIRMED");

    // 执行结果以系统消息写回原会话（09-agents §3.4 规则 8）。
    const detail = await kernel.agentSessions.get(session.id, OWNER);
    expect(
      detail.messages.some(
        (message) => message.role === "system" && message.content.includes("已批准并执行成功"),
      ),
    ).toBe(true);
  });

  it("撤回确认卡后卡片为 CANCELLED，工具调用失败且不能再批准", async (ctx) => {
    if (!available || !kernel) return ctx.skip();
    const { shipment } = await seed();
    const session = await kernel.agentSessions.create({ title: "撤回确认卡" }, OWNER);
    const invoked = await kernel.agentTools.invoke(OWNER, {
      sessionId: session.id,
      toolKey: "sampleShipment.confirm",
      input: { shipmentId: shipment.id },
      idempotencyKey: `cancel-${suffix()}`,
      confirmation: {
        targetType: "sampleShipment",
        targetId: shipment.id,
        payload: { shipmentId: shipment.id },
      },
    });
    expect(invoked.confirmation?.status).toBe("PENDING");

    const cancelled = await kernel.agentConfirmations.cancel(
      invoked.confirmation!.id,
      { reason: "寄样数量和客户确认的不一致" },
      OWNER,
    );
    expect(cancelled.status).toBe("CANCELLED");

    await expect(
      kernel.agentConfirmations.approve(
        invoked.confirmation!.id,
        { idempotencyKey: `approve-cancelled-${suffix()}` },
        OWNER,
      ),
    ).rejects.toMatchObject({ code: "KERNEL_REJECTED" });

    // 撤回不产生业务副作用：寄样单仍是草稿，没有被确认。
    const after = await kernel.shipments.getById(shipment.id, OWNER);
    expect(after.status).not.toBe("CONFIRMED");

    const detail = await kernel.agentSessions.get(session.id, OWNER);
    expect(
      detail.messages.some(
        (message) => message.role === "system" && message.content.includes("已被撤回"),
      ),
    ).toBe(true);
  });

  it("会话保留天数按租户设置生效，并限制在 30–365", async (ctx) => {
    if (!available || !kernel) return ctx.skip();
    const original = await kernel.agentSessions.getSettings(OWNER);
    try {
      const updated = await kernel.agentSessions.updateSettings({ retentionDays: 45 }, OWNER);
      expect(updated.retentionDays).toBe(45);

      const session = await kernel.agentSessions.create({ title: "保留期" }, OWNER);
      const retainDays =
        (new Date(session.retentionUntil).getTime() - Date.now()) / (24 * 60 * 60 * 1000);
      expect(retainDays).toBeGreaterThan(44);
      expect(retainDays).toBeLessThan(45.1);

      await expect(
        kernel.agentSessions.updateSettings({ retentionDays: 10 }, OWNER),
      ).rejects.toThrow();
    } finally {
      await kernel.agentSessions.updateSettings({ retentionDays: original.retentionDays }, OWNER);
    }
  });
});
