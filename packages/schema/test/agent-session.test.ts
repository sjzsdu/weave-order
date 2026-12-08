import { describe, expect, it } from "vitest";
import {
  AgentSessionContext,
  SendAgentMessageInput,
  TOOL_CATALOG,
  TOOL_INDEX,
  TOOL_IO_SCHEMAS,
  requiresConfirmation,
} from "../src";

describe("C-004 工具目录", () => {
  it("工具键唯一，且都能从索引取回", () => {
    expect(new Set(TOOL_CATALOG.map((tool) => tool.toolKey)).size).toBe(TOOL_CATALOG.length);
    for (const tool of TOOL_CATALOG) {
      expect(TOOL_INDEX.get(tool.toolKey)).toEqual(tool);
    }
  });

  it("写级别与能力一致：DRAFT / ACTION / TERMINAL 必须声明能力", () => {
    for (const tool of TOOL_CATALOG) {
      if (tool.writeLevel === "READ") continue;
      expect(tool.requiredCapability, `${tool.toolKey} 缺能力`).not.toBeNull();
    }
  });

  it("执行与终态动作必须走确认卡，读取与草稿不强制", () => {
    for (const tool of TOOL_CATALOG) {
      expect(requiresConfirmation(tool)).toBe(
        tool.writeLevel === "ACTION" || tool.writeLevel === "TERMINAL",
      );
    }
  });

  it("每个工具都声明可序列化的入参/出参 JSON Schema", () => {
    for (const tool of TOOL_CATALOG) {
      const contract = TOOL_IO_SCHEMAS[tool.toolKey];
      expect(contract, `${tool.toolKey} 缺少契约`).toBeTruthy();
      if (!contract) continue;
      expect(tool.inputSchema, `${tool.toolKey} 入参 schema 缺失`).toEqual(contract.input);
      expect(tool.outputSchema, `${tool.toolKey} 出参 schema 缺失`).toEqual(contract.output);
      expect((tool.inputSchema as { type?: unknown }).type).toBe("object");
      expect(() => JSON.stringify(tool.inputSchema)).not.toThrow();
      expect(() => JSON.stringify(tool.outputSchema)).not.toThrow();
    }
  });

  it("工具契约表与目录键一一对应，不允许孤儿契约", () => {
    expect(Object.keys(TOOL_IO_SCHEMAS).sort()).toEqual(
      TOOL_CATALOG.map((tool) => tool.toolKey).sort(),
    );
  });

  it("会话上下文拒绝未知字段，避免悄悄放大数据范围", () => {
    expect(AgentSessionContext.parse({ customerId: crypto.randomUUID() })).toBeTruthy();
    expect(() => AgentSessionContext.parse({ customerId: "x", tenantId: "y" })).toThrow();
  });

  it("消息上限与前端一致：文本 4000 字、附件 20 个", () => {
    const base = { clientRequestId: "req-123456" };
    expect(SendAgentMessageInput.parse({ ...base, text: "你好" })).toMatchObject({
      attachmentIds: [],
    });
    expect(() => SendAgentMessageInput.parse({ ...base, text: "x".repeat(4001) })).toThrow();
    expect(() =>
      SendAgentMessageInput.parse({
        ...base,
        text: "你好",
        attachmentIds: Array.from({ length: 21 }, () => crypto.randomUUID()),
      }),
    ).toThrow();
  });

  it("允许纯附件消息，但不允许文本与附件同时为空", () => {
    const base = { clientRequestId: "req-123456" };
    const attachmentId = crypto.randomUUID();
    const parsed = SendAgentMessageInput.parse({ ...base, attachmentIds: [attachmentId] });
    expect(parsed.text).toBe("");
    expect(parsed.attachmentIds).toEqual([attachmentId]);
    expect(() => SendAgentMessageInput.parse(base)).toThrow();
  });
});
