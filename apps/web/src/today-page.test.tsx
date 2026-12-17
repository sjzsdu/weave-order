import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import {
  AgentTimeline,
  IntentEntry,
  RecentIntentCount,
  type TimelineEventRow,
  type TimelineIntentRow,
} from "./today-page";

/**
 * WAN-403 B08 / WAN-404：「小织在做」只列 4 行，标题就必须只数 4 条，
 * 不能拿接口取数上限（20）或合并前的原始条数来充数。
 */
describe("工作台「小织在做」条数口径", () => {
  it("总数超过 4 条时只报列出来的 4 条", () => {
    expect(renderToStaticMarkup(<RecentIntentCount total={20} />)).toContain("最近 4 条");
  });

  it("不足 4 条时照实报，合并重复后的组数也算在内", () => {
    expect(renderToStaticMarkup(<RecentIntentCount total={2} />)).toContain("最近 2 条");
  });
});

/**
 * 第三处矛盾：工作台是对小织说话的默认落地页，却找不到一个理所当然的开口处。
 * 入口必须是一个真链接（可聚焦、可新标签打开），且落到有完整 composer 的面板。
 */
describe("工作台意图入口", () => {
  it("整宽入口指向小织面板并自动聚焦", () => {
    const html = renderToStaticMarkup(<IntentEntry />);

    expect(html).toContain('href="/xiaozhi?compose=1"');
    expect(html).toContain("<a");
    expect(html).toContain("说句话，小织就开工");
  });

  it("不把内部术语暴露给用户", () => {
    const html = [
      renderToStaticMarkup(<IntentEntry />),
      renderToStaticMarkup(
        <AgentTimeline
          running={[]}
          intentGroups={[]}
          dayGroups={[]}
          agentDone={0}
          onRetry={() => {}}
          onCancel={() => {}}
        />,
      ),
    ].join("");

    expect(html).not.toMatch(/pending|stats|IN_PROGRESS|inbound/i);
  });
});

/**
 * WAN-425：三张动态卡（小织在做 / 正在进行 / 最近动态）合并为一张 agent.timeline。
 * 进行中在上、历史按日分组；失败可重试、可撤销可撤销；条数只数列出来的行。
 */
describe("小织合并时间线分区（WAN-425）", () => {
  const event = (over: Partial<TimelineEventRow> = {}): TimelineEventRow => ({
    id: "e1",
    actorLabel: "小织",
    summary: "核对价格阶梯 · 杭州帛悦 300 米",
    createdAt: "2026-12-17T09:38:00.000Z",
    actorType: "AGENT",
    eventKind: "AGENT_RUNNING",
    ...over,
  });
  const intent = (over: Partial<TimelineIntentRow> = {}): TimelineIntentRow => ({
    id: "i1",
    status: "RUNNING",
    statusLabel: "执行中",
    text: "给杭州帛悦报价，300 米",
    count: 1,
    cancellableUntil: null,
    ...over,
  });
  const base = {
    running: [] as TimelineEventRow[],
    intentGroups: [] as TimelineIntentRow[],
    dayGroups: [] as Array<{ day: string; events: TimelineEventRow[] }>,
    agentDone: 0,
    onRetry: vi.fn(),
    onCancel: vi.fn(),
  };

  it("进行中在上、历史按自然日分组，中间有分隔线", () => {
    const html = renderToStaticMarkup(
      <AgentTimeline
        {...base}
        running={[event()]}
        intentGroups={[intent()]}
        dayGroups={[
          {
            day: "今天",
            events: [
              event({
                id: "e2",
                actorLabel: "小织",
                summary: "生成了报价草稿",
                eventKind: "AGENT_DONE",
              }),
            ],
          },
        ]}
        agentDone={12}
      />,
    );

    expect(html).toContain("进行中 2 · 今日完成 12");
    expect(html).toContain("核对价格阶梯");
    expect(html).toContain("wx-run-sep");
    expect(html).toContain('class="wx-time-day"');
    // 进行中行在历史日期标题之前。
    expect(html.indexOf("核对价格阶梯")).toBeLessThan(html.indexOf("wx-time-day"));
  });

  it("失败条目可重试、可撤销条目可撤销、重复请求显示 ×N", () => {
    const html = renderToStaticMarkup(
      <AgentTimeline
        {...base}
        intentGroups={[
          intent({ status: "FAILED", statusLabel: "失败", count: 3 }),
          intent({
            id: "i2",
            status: "QUEUED",
            statusLabel: "排队中",
            text: "生成样品缩略图",
            cancellableUntil: "2026-12-17T09:48:00.000Z",
          }),
        ]}
      />,
    );

    expect(html).toContain("×3");
    expect(html).toContain("重试");
    expect(html).toContain("撤销");
  });

  it("头数和条数同源：传 20 组也只报列出来的 4 条，卡头不再出现第二个计数", () => {
    const many = Array.from({ length: 20 }, (_, index) =>
      intent({ id: `i${index}`, text: `第 ${index} 句话` }),
    );
    const html = renderToStaticMarkup(<AgentTimeline {...base} intentGroups={many} />);

    expect(html).toContain("进行中 4 ·");
    expect(html).not.toContain("最近 20 条");
    expect(html).not.toContain("最近 4 条");
  });

  it("进行中只数非终态意图：成功 / 失败 / 撤销 / 超时都不计入（review 1 P2）", () => {
    const html = renderToStaticMarkup(
      <AgentTimeline
        {...base}
        running={[event({ id: "r1" })]}
        intentGroups={[
          intent({ id: "queued", status: "QUEUED", statusLabel: "排队中" }),
          intent({ id: "running", status: "RUNNING", statusLabel: "执行中" }),
          intent({ id: "failed", status: "FAILED", statusLabel: "失败" }),
          intent({ id: "done", status: "SUCCEEDED", statusLabel: "已完成" }),
          // 超出 4 行窗口的终态条目：既不显示也不计数。
          intent({ id: "cancelled", status: "CANCELLED", statusLabel: "已撤销" }),
          intent({ id: "timeout", status: "TIMEOUT", statusLabel: "超时" }),
        ]}
      />,
    );

    // 1 条运行事件 + 2 条非终态意图；两条终态意图在可见窗口里也不计入。
    expect(html).toContain("进行中 3 · 今日完成 0");
    expect(html).not.toContain("进行中 5");
    // 终态条目仍可见，失败的可重试，不因为不计数就被吞掉。
    expect(html).toContain("已完成");
    expect(html).toContain("失败");
    expect(html).toContain("重试");
  });

  it("历史标签沿用里程碑 / 自主完成 / 人工完成", () => {
    const html = renderToStaticMarkup(
      <AgentTimeline
        {...base}
        dayGroups={[
          {
            day: "今天",
            events: [
              event({ id: "m", eventKind: "MILESTONE", actorType: "HUMAN", summary: "里程碑事件" }),
              event({ id: "a", eventKind: "AGENT_DONE", actorType: "AGENT", summary: "自主事件" }),
              event({ id: "h", eventKind: "HUMAN_DONE", actorType: "HUMAN", summary: "人工事件" }),
            ],
          },
        ]}
      />,
    );

    expect(html).toContain("里程碑");
    expect(html).toContain("自主完成");
    expect(html).toContain("人工完成");
  });

  it("全空时给出开工引导，不再出现 Waiting 旧锚点", () => {
    const html = renderToStaticMarkup(<AgentTimeline {...base} />);

    expect(html).toContain("小织还没接到活");
    expect(html).toContain("说一句话，或从客户 360 派一单");
    expect(html).toContain('href="/panorama/customers"');
    expect(html).not.toContain('href="#decisions"');
  });
});
