import { describe, expect, it } from "vitest";
import { agentToolLabel } from "./agent-tool-label";

describe("工具键的业务语言", () => {
  it("已登记工具显示目录里的中文名", () => {
    expect(agentToolLabel("sample.addImage")).toBe("添加样品图片");
  });

  it("未登记工具也不把原始键露给用户", () => {
    expect(agentToolLabel("future.internalTool")).toBe("请确认一项操作");
  });
});
