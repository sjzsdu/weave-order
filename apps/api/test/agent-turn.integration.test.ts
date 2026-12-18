import { randomUUID } from "node:crypto";
import { agentMessages, agentSessions, agentToolCalls, auditLog, createDb } from "@weave-order/db";
import type { DatabaseHandle } from "../src/platform/database";
import type { AgentTurnPlan } from "@weave-order/schema";
import { and, eq } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createKernel } from "../src/kernel";
import type { Kernel } from "../src/kernel";
import type { LlmProvider } from "../src/platform/llm";
import { isTransientLlmError } from "../src/platform/llm";
import { agentTurnFailureNotice } from "../src/kernel/agent-turn.service";

/**
 * C-004 会话回合调度（集成）：模型选工具 → 工具运行时执行 → 结果回灌 → 助手消息。
 * 没有数据库时跳过；模型用确定性假实现，验证的是调度链路而不是模型质量。
 */
const DATABASE_URL =
  process.env.DATABASE_URL ?? "postgres://weave:weave@localhost:5433/weave_order";

const OWNER = {
  actor: { type: "HUMAN" as const, id: "agent-turn-owner", role: "OWNER" as const },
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

function plannerFrom(plans: AgentTurnPlan[]): LlmProvider {
  let index = 0;
  return {
    name: "fake-turn-planner",
    lastUsage: null,
    planAgentTurn: () => {
      const plan = plans[Math.min(index, plans.length - 1)];
      index += 1;
      if (!plan) throw new Error("测试缺少规划结果");
      return Promise.resolve(plan);
    },
    suggestFollowup: () => Promise.reject(new Error("not used")),
    classifyReply: () => Promise.reject(new Error("not used")),
    extractQuoteIntent: () => Promise.reject(new Error("not used")),
    extractReplyFromImage: () => Promise.reject(new Error("not used")),
    extractOpportunityLeads: () => Promise.reject(new Error("not used")),
  };
}

function failingPlanner(): LlmProvider {
  return {
    ...plannerFrom([{ kind: "reply", text: "unused" }]),
    planAgentTurn: () => Promise.reject(new Error("gateway down")),
  };
}

async function seedSession(title: string) {
  if (!kernel) throw new Error("数据库不可用");
  return kernel.agentSessions.create({ title }, OWNER);
}

async function send(text: string, sessionId: string) {
  if (!kernel) throw new Error("数据库不可用");
  return kernel.agentSessions.sendMessage(
    sessionId,
    { text, clientRequestId: `turn-${suffix()}`, attachmentIds: [] },
    OWNER,
    { createIntent: false },
  );
}

async function runTurn(
  sessionId: string,
  messageId: string,
  text: string,
  llm: LlmProvider,
): Promise<Awaited<ReturnType<Kernel["agentTurns"]["run"]>>> {
  if (!kernel) throw new Error("数据库不可用");
  return kernel.agentTurns.run({ sessionId, messageId, text, ctx: OWNER, llm });
}

describe("C-004 会话回合调度（集成）", () => {
  it("模型选择读工具，结果回灌后收尾回复", async (ctx) => {
    if (!available || !kernel || !handle) return ctx.skip();
    const code = `TURN-C-${suffix()}`;
    await kernel.customers.create({ code, name: "回合测试客户" }, OWNER);
    const session = await seedSession("读工具回合");
    const sent = await send(`找一下客户 ${code}`, session.id);

    const result = await runTurn(
      session.id,
      sent.round.messageId,
      sent.message.content,
      plannerFrom([
        { kind: "tool", toolKey: "customer.search", input: { query: code } },
        { kind: "reply", text: "找到了，结果已经列在上面。" },
      ]),
    );

    expect(result.status).toBe("REPLIED");
    expect(result.toolCalls).toBe(1);
    const calls = await handle.db
      .select()
      .from(agentToolCalls)
      .where(
        and(
          eq(agentToolCalls.sessionId, session.id),
          eq(agentToolCalls.toolKey, "customer.search"),
        ),
      );
    expect(calls).toHaveLength(1);
    expect(calls[0]?.status).toBe("SUCCEEDED");

    const messages = await handle.db
      .select()
      .from(agentMessages)
      .where(eq(agentMessages.sessionId, session.id));
    expect(messages.some((row) => row.role === "assistant" && row.content.includes("找到了"))).toBe(
      true,
    );
  });

  it("ACTION 工具缺少卡面时失败为 INVALID_INPUT，并把错误回灌给模型", async (ctx) => {
    if (!available || !kernel || !handle) return ctx.skip();
    const session = await seedSession("缺卡面回合");
    const sent = await send("把样品归档", session.id);

    const result = await runTurn(
      session.id,
      sent.round.messageId,
      sent.message.content,
      plannerFrom([
        { kind: "tool", toolKey: "sample.archive", input: { sampleId: "sample-1" } },
        { kind: "reply", text: "归档动作需要先生成确认卡。" },
      ]),
    );

    expect(result.status).toBe("REPLIED");
    const calls = await handle.db
      .select()
      .from(agentToolCalls)
      .where(
        and(eq(agentToolCalls.sessionId, session.id), eq(agentToolCalls.toolKey, "sample.archive")),
      );
    expect(calls[0]?.status).toBe("FAILED");
    expect(calls[0]?.errorCode).toBe("INVALID_INPUT");
  });

  it("未挂载的工具不会被调用，观察结果要求先检索", async (ctx) => {
    if (!available || !kernel || !handle) return ctx.skip();
    const session = await seedSession("未挂载回合");
    const sent = await send("你好", session.id);

    const result = await runTurn(
      session.id,
      sent.round.messageId,
      sent.message.content,
      plannerFrom([
        { kind: "tool", toolKey: "print.job.list", input: null },
        { kind: "reply", text: "先帮你看看客户与报价。" },
      ]),
    );

    expect(result.status).toBe("REPLIED");
    const calls = await handle.db
      .select()
      .from(agentToolCalls)
      .where(
        and(eq(agentToolCalls.sessionId, session.id), eq(agentToolCalls.toolKey, "print.job.list")),
      );
    expect(calls).toHaveLength(0);
  });

  it("同一消息重放时跳过，不重复写助手消息或执行工具", async (ctx) => {
    if (!available || !kernel || !handle) return ctx.skip();
    const session = await seedSession("幂等回合");
    const sent = await send("帮我看看工作台", session.id);
    const llm = plannerFrom([{ kind: "reply", text: "工作台今天有 3 个待办。" }]);

    await runTurn(session.id, sent.round.messageId, sent.message.content, llm);
    const replay = await runTurn(session.id, sent.round.messageId, sent.message.content, llm);
    expect(replay.status).toBe("SKIPPED");

    const messages = await handle.db
      .select()
      .from(agentMessages)
      .where(and(eq(agentMessages.sessionId, session.id), eq(agentMessages.role, "assistant")));
    expect(messages).toHaveLength(1);
  });

  it("附件只接受本租户 inbound 目录，并随消息可读", async (ctx) => {
    if (!available || !kernel) return ctx.skip();
    const session = await seedSession("附件回合");
    const objectKey = `tenant/${kernel.tenantId}/inbound/${randomUUID()}.jpg`;
    const registered = await kernel.agentSessions.registerAttachments(
      session.id,
      {
        attachments: [{ objectKey, mimeType: "image/jpeg", byteSize: 1024 }],
      },
      OWNER,
    );
    expect(registered.attachmentIds).toHaveLength(1);

    await kernel.agentSessions.sendMessage(
      session.id,
      {
        text: "看看这张图",
        clientRequestId: `attachment-${suffix()}`,
        attachmentIds: registered.attachmentIds,
      },
      OWNER,
      { createIntent: false },
    );
    const keys = await kernel.agentSessions.listAttachmentKeys(session.id, OWNER);
    expect(keys.map((row) => row.id)).toContain(registered.attachmentIds[0]);

    await expect(
      kernel.agentSessions.registerAttachments(
        session.id,
        {
          attachments: [{ objectKey: "tenant/other/inbound/x.jpg", mimeType: "image/jpeg" }],
        },
        OWNER,
      ),
    ).rejects.toMatchObject({ code: "PERMISSION_DENIED" });
  });

  it("保留期到期后清空消息正文与附件引用，并归档会话", async (ctx) => {
    if (!available || !kernel || !handle) return ctx.skip();
    const session = await seedSession("过期会话");
    const sent = await send("这段正文到期后应当被清空", session.id);
    await handle.db
      .update(agentSessions)
      .set({ retentionUntil: new Date(Date.now() - 60_000) })
      .where(eq(agentSessions.id, session.id));

    const preview = await kernel.agentSessions.purgeExpiredSessions({ dryRun: true });
    expect(preview.clearedMessages).toBeGreaterThanOrEqual(1);
    const untouched = await handle.db
      .select()
      .from(agentMessages)
      .where(eq(agentMessages.id, sent.message.id));
    expect(untouched[0]?.content).toBe("这段正文到期后应当被清空");

    const report = await kernel.agentSessions.purgeExpiredSessions();
    expect(report.clearedMessages).toBeGreaterThanOrEqual(1);
    const cleared = await handle.db
      .select()
      .from(agentMessages)
      .where(eq(agentMessages.id, sent.message.id));
    expect(cleared[0]?.content).toBe("");
    expect(cleared[0]?.attachmentIds).toEqual([]);

    const archived = await handle.db
      .select()
      .from(agentSessions)
      .where(eq(agentSessions.id, session.id));
    expect(archived[0]?.status).toBe("ARCHIVED");
  });

  it("item.timeline 返回事项审计事件", async (ctx) => {
    if (!available || !kernel) return ctx.skip();
    const tag = suffix();
    const customer = await kernel.customers.create(
      { code: `TL-C-${tag}`, name: "时间线客户" },
      OWNER,
    );
    const sample = await kernel.samples.create(
      { code: `TL-S-${tag}`, name: "时间线面料", unit: "meter" },
      OWNER,
    );
    const created = await kernel.items.create(
      {
        customerId: customer.id,
        sampleId: sample.id,
        quantity: { value: 10, unit: "meter" },
      },
      OWNER,
    );
    expect(created.item).not.toBeNull();
    const itemId = created.item!.id;
    await kernel.items.transition(itemId, { status: "WAITING_DECISION" }, OWNER);

    const timeline = await kernel.items.timeline(itemId, OWNER);
    expect(timeline.items.length).toBeGreaterThanOrEqual(2);
    expect(timeline.items.some((event) => event.action === "ITEM_CREATED")).toBe(true);
  });

  it("额度不足时返回 QUOTA_EXCEEDED 并写 AGENT_FORBIDDEN 审计", async (ctx) => {
    if (!available || !kernel || !handle) return ctx.skip();
    const session = await seedSession("额度回合");
    const sent = await send("再帮我做一份报价", session.id);

    const result = await runTurn(session.id, sent.round.messageId, sent.message.content, {
      ...failingPlanner(),
      planAgentTurn: () => Promise.reject(new Error("本月预算已用尽")),
    });

    expect(result.status).toBe("FAILED");
    expect(result.errorCode).toBe("QUOTA_EXCEEDED");
    const audits = await handle.db
      .select()
      .from(auditLog)
      .where(and(eq(auditLog.entityId, session.id), eq(auditLog.action, "AGENT_FORBIDDEN")));
    expect(audits.length).toBe(1);
  });

  it("模型不可用时把原因写成助手消息，不返回空成功", async (ctx) => {
    if (!available || !kernel) return ctx.skip();
    const session = await seedSession("模型失败回合");
    const sent = await send("随便问问", session.id);

    const result = await runTurn(
      session.id,
      sent.round.messageId,
      sent.message.content,
      failingPlanner(),
    );

    expect(result.status).toBe("FAILED");
    expect(result.assistantText).not.toContain("模型服务暂时不可用");
    expect(result.assistantText).toContain("原话已保留");
    expect(result.assistantText).toContain("重试");
  });
});

/**
 * WAN-401：失败回合的文案必须自带状态与重试指引，不依赖数据库。
 * 这组断言无数据库也能跑，守住「不再把固定错误串写进助手消息」的底线。
 */
describe("会话回合失败文案（WAN-401）", () => {
  it("网关 5xx 说清是服务无法响应，并给重试指引", () => {
    const { notice, quotaDenied } = agentTurnFailureNotice(
      new Error("企业模型网关调用失败：HTTP 503 request id abc123"),
    );
    expect(quotaDenied).toBe(false);
    expect(notice).toContain("模型服务当前无法响应");
    expect(notice).not.toContain("request id");
    expect(notice).toContain("原话已保留");
    expect(notice).toContain("重试");
  });

  it("网络超时不再说成「连不上」，而是明确的超时", () => {
    const { notice } = agentTurnFailureNotice(new Error("fetch failed"));
    expect(notice).toContain("响应超时或网络不可达");
    expect(notice).toContain("重试");
  });

  it("鉴权失败指向渠道 Key，不误导成用户网络问题", () => {
    const { notice } = agentTurnFailureNotice(
      new Error("企业模型网关调用失败：HTTP 401 Unauthorized"),
    );
    expect(notice).toContain("鉴权未通过");
    expect(notice).toContain("模型渠道的 Key");
  });

  it("只有超时、限流和 5xx 值得重试", () => {
    expect(isTransientLlmError(new Error("fetch failed"))).toBe(true);
    expect(isTransientLlmError(new Error("企业模型网关调用失败：HTTP 503 x"))).toBe(true);
    expect(isTransientLlmError(new Error("企业模型网关调用失败：HTTP 429 x"))).toBe(true);
    expect(isTransientLlmError(new Error("企业模型网关调用失败：HTTP 401 x"))).toBe(false);
  });

  it("额度不足保留具体原因并标记 quotaDenied", () => {
    const { notice, quotaDenied } = agentTurnFailureNotice(new Error("本月预算已用尽"));
    expect(quotaDenied).toBe(true);
    expect(notice).toContain("预算已用尽");
    expect(notice).toContain("重试");
    expect(notice).not.toContain("模型服务暂时不可用");
  });
});
