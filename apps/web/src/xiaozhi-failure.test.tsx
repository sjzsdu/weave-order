import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import type { AgentMessageView } from "@weave-order/schema";
import { lastUserTurnBefore } from "./agent-turn-retry";

vi.mock("next/navigation", () => ({
  useSearchParams: () => new URLSearchParams(),
}));

import { MessageBubble } from "./xiaozhi-panel";

function message(overrides: Partial<AgentMessageView>): AgentMessageView {
  return {
    id: "m1",
    sessionId: "s1",
    role: "assistant",
    content: "",
    attachmentIds: [],
    intentId: null,
    status: "SENT",
    createdAt: "2026-12-08T02:00:00.000Z",
    ...overrides,
  };
}

describe("小织 · 失败回合的呈现", () => {
  it("失败消息说明「这次没成功」并给出原因", () => {
    const html = renderToStaticMarkup(
      <MessageBubble
        message={message({ status: "FAILED", content: "模型服务暂时不可用" })}
        intent={null}
        busy={false}
        onCancel={() => undefined}
        onRetry={() => undefined}
      />,
    );
    expect(html).toContain("这次没成功");
    expect(html).toContain("模型服务暂时不可用");
  });

  it("有上一条用户原话时给重试入口", () => {
    const html = renderToStaticMarkup(
      <MessageBubble
        message={message({ id: "m2", status: "FAILED", content: "模型服务暂时不可用" })}
        intent={null}
        busy={false}
        onCancel={() => undefined}
        onRetry={() => undefined}
        retrySource={{ text: "当前有多少样品？", attachmentIds: [] }}
        onRetryTurn={() => undefined}
      />,
    );
    expect(html).toContain("原话还在，可以重试这一句。");
    expect(html).toContain("重试");
  });

  it("没有原话时不硬塞重试", () => {
    const html = renderToStaticMarkup(
      <MessageBubble
        message={message({ status: "FAILED", content: "模型服务暂时不可用" })}
        intent={null}
        busy={false}
        onCancel={() => undefined}
        onRetry={() => undefined}
      />,
    );
    expect(html).not.toContain("原话还在，可以重试这一句。");
  });

  it("正常回复不带失败标记", () => {
    const html = renderToStaticMarkup(
      <MessageBubble
        message={message({ content: "现在有 12 个在售样品。" })}
        intent={null}
        busy={false}
        onCancel={() => undefined}
        onRetry={() => undefined}
      />,
    );
    expect(html).not.toContain("这次没成功");
  });
});

describe("小织 · 重试来源", () => {
  it("助手消息拿到它前面那条用户原话", () => {
    const map = lastUserTurnBefore([
      message({ id: "u1", role: "user", content: "当前有多少样品？" }),
      message({ id: "a1", status: "FAILED", content: "模型服务暂时不可用" }),
    ]);
    expect(map.get("a1")?.text).toBe("当前有多少样品？");
  });

  it("用户消息之后的几条助手消息都用同一条原话", () => {
    const map = lastUserTurnBefore([
      message({ id: "u1", role: "user", content: "第一句" }),
      message({ id: "a1" }),
      message({ id: "u2", role: "user", content: "第二句" }),
      message({ id: "a2" }),
    ]);
    expect(map.get("a1")?.text).toBe("第一句");
    expect(map.get("a2")?.text).toBe("第二句");
  });

  it("没有用户原话时拿不到来源", () => {
    const map = lastUserTurnBefore([message({ id: "a1", status: "FAILED" })]);
    expect(map.has("a1")).toBe(false);
  });
});
