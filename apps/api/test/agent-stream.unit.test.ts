import { describe, expect, it } from "vitest";
import type { AgentSessionDetail } from "@weave-order/schema";
import { createAgentStreamCursor, diffSessionDetail } from "../src/http/agent.controllers";

/**
 * 会话 SSE 增量（C-004 §契约）：首帧快照作为基线，之后只推新增或状态变化的行。
 *
 * 这里只测纯函数 diff，不建数据库：流里的每次读取仍由控制器走内核校验。
 */

function detailOf(overrides: Partial<AgentSessionDetail> = {}): AgentSessionDetail {
  const base = {
    session: { id: "session-1", updatedAt: "2026-01-01T00:00:00.000Z" },
    messages: [],
    toolCalls: [],
    confirmations: [],
    intents: [],
    ...overrides,
  };
  return base as unknown as AgentSessionDetail;
}

function message(id: string, content = "你好") {
  return { id, status: "SENT", content, attachmentIds: [] };
}

function toolCall(id: string, updatedAt: string) {
  return { id, updatedAt };
}

describe("C-004 会话流增量", () => {
  it("首帧之后没有变化时不重复推送", () => {
    const cursor = createAgentStreamCursor();
    const detail = detailOf({ messages: [message("m1")] as never });

    diffSessionDetail(detail, cursor);
    expect(diffSessionDetail(detailOf({ messages: [message("m1")] as never }), cursor)).toEqual([]);
  });

  it("新消息只推 message 事件", () => {
    const cursor = createAgentStreamCursor();
    diffSessionDetail(detailOf({ messages: [message("m1")] as never }), cursor);

    const events = diffSessionDetail(
      detailOf({ messages: [message("m1"), message("m2")] as never }),
      cursor,
    );
    expect(events.map((event) => event.type)).toEqual(["message"]);
    expect((events[0]?.data as { id: string }).id).toBe("m2");
  });

  it("工具调用状态变化只推变化行", () => {
    const cursor = createAgentStreamCursor();
    diffSessionDetail(
      detailOf({ toolCalls: [toolCall("c1", "2026-01-01T00:00:00.000Z")] as never }),
      cursor,
    );

    const events = diffSessionDetail(
      detailOf({ toolCalls: [toolCall("c1", "2026-01-01T00:00:05.000Z")] as never }),
      cursor,
    );
    expect(events.map((event) => event.type)).toEqual(["toolCall"]);
  });

  it("保留期清空消息正文后按内容长度变化重新推送", () => {
    const cursor = createAgentStreamCursor();
    diffSessionDetail(detailOf({ messages: [message("m1", "原始正文")] as never }), cursor);

    const events = diffSessionDetail(detailOf({ messages: [message("m1", "")] as never }), cursor);
    expect(events.map((event) => event.type)).toEqual(["message"]);
    expect((events[0]?.data as { content: string }).content).toBe("");
  });

  it("会话与确认卡变化分别推送 session / confirmation", () => {
    const cursor = createAgentStreamCursor();
    diffSessionDetail(detailOf(), cursor);

    const events = diffSessionDetail(
      detailOf({
        session: { id: "session-1", updatedAt: "2026-01-01T00:00:09.000Z" } as never,
        confirmations: [
          { id: "card-1", updatedAt: "2026-01-01T00:00:09.000Z", assigneeId: "u1" },
        ] as never,
      }),
      cursor,
    );
    expect(events.map((event) => event.type)).toEqual(["session", "confirmation"]);
  });
});
