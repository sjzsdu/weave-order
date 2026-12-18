import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { SampleFollowUp } from "./sample-follow-up";

const ITEM = {
  id: "item-1",
  status: "IN_PROGRESS" as const,
  customerName: "青禾服饰",
  quantityMilli: 1500,
  unit: "meter",
  currentStage: "正在核对价格",
  nextAction: "确认最终价格",
  updatedAt: "2026-11-20T02:00:00.000Z",
};

describe("样品详情 · 跟进与关联事项", () => {
  it("有关联事项时给出客户、数量、下一步与入口", () => {
    const html = renderToStaticMarkup(<SampleFollowUp items={[ITEM]} />);
    expect(html).toContain("跟进与关联事项");
    expect(html).toContain("青禾服饰");
    expect(html).toContain("1.5 米");
    expect(html).toContain("下一步：确认最终价格");
    expect(html).toContain('href="/workbench"');
    expect(html).not.toContain("/items/item-1");
  });

  it("空态是一句事实，不编内容", () => {
    const html = renderToStaticMarkup(<SampleFollowUp items={[]} />);
    expect(html).toContain("跟进与关联事项");
    expect(html).toContain("还没有在办的事项");
  });

  it("读失败说清楚并给重试", () => {
    const html = renderToStaticMarkup(
      <SampleFollowUp items={[]} error="关联事项读取失败，可以重试。" onRetry={() => undefined} />,
    );
    expect(html).toContain("关联事项读取失败，可以重试。");
    expect(html).toContain("重试");
  });

  it("有审计权限时才给操作记录入口", () => {
    const withAudit = renderToStaticMarkup(
      <SampleFollowUp items={[]} auditHref="/logs?entityType=sample&keyword=SP-1" />,
    );
    expect(withAudit).toContain("查看这块面料的操作记录");
    const withoutAudit = renderToStaticMarkup(<SampleFollowUp items={[]} />);
    expect(withoutAudit).not.toContain("查看这块面料的操作记录");
  });
});
