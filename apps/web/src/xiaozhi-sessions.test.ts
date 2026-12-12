import { describe, expect, it } from "vitest";
import { visibleSessions } from "./xiaozhi-sessions";

/**
 * WAN-404 F03：点「新建会话」会立刻建出一条 0 条消息的会话，
 * 旧的空会话堆在列表里只会让人不知道该点哪条。默认隐藏空会话，
 * 但当前正在用的那条要留住，否则刚建的会话会「立刻消失」。
 */
describe("会话列表默认隐藏空会话", () => {
  const sessions = [
    { id: "empty-old", messageCount: 0 },
    { id: "active-empty", messageCount: 0 },
    { id: "with-messages", messageCount: 3 },
  ];

  it("隐藏没有消息的会话，但保留正在用的那条", () => {
    expect(visibleSessions(sessions, "active-empty").map((session) => session.id)).toEqual([
      "active-empty",
      "with-messages",
    ]);
  });

  it("没有活跃会话时只留下有消息的", () => {
    expect(visibleSessions(sessions, null).map((session) => session.id)).toEqual(["with-messages"]);
  });

  it("全部为空且没有活跃会话时返回空列表", () => {
    expect(visibleSessions([sessions[0]!], null)).toEqual([]);
  });
});
