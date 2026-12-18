import { describe, expect, it } from "vitest";
import { titleForPath } from "./document-title";

describe("页面标题映射", () => {
  it("登录页有自己的标题", () => {
    expect(titleForPath("/login")).toBe("登录 · 织序 WeaveOrder");
    expect(titleForPath("/login?next=%2F")).toBe("登录 · 织序 WeaveOrder");
  });

  it("工作台有独立标题，已下线的事项路由不再产出事项标题", () => {
    expect(titleForPath("/workbench")).toBe("工作台 · 织序 WeaveOrder");
    // /items 已 307 到工作台，这里不会渲染；标题映射也不再保留事项概念。
    expect(titleForPath("/items")).not.toContain("事项");
    expect(titleForPath("/items/01a2")).not.toContain("事项");
  });

  it("资源深链归到资源标题，设置、输入页与小织各自独立", () => {
    expect(titleForPath("/resources")).toBe("资源 · 织序 WeaveOrder");
    expect(titleForPath("/panorama/customers")).toBe("资源 · 织序 WeaveOrder");
    expect(titleForPath("/settings")).toBe("设置 · 织序 WeaveOrder");
    expect(titleForPath("/inbound")).toBe("对小织说句话 · 织序 WeaveOrder");
    // 小织面板与统一输入页是两个页面，标题必须能分清（WAN-223）。
    expect(titleForPath("/xiaozhi")).toBe("小织面板 · 织序 WeaveOrder");
    expect(titleForPath("/xiaozhi?text=你好")).toBe("小织面板 · 织序 WeaveOrder");
    expect(titleForPath("/xiaozhi")).not.toBe(titleForPath("/inbound"));
  });

  it("未知路径回落到完整产品标题", () => {
    expect(titleForPath("/somewhere-else")).toBe("织序 WeaveOrder · 智能体原生纺织业务系统");
  });
});
