import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import type { Capability } from "@weave-order/schema";

vi.mock("next/link", () => ({
  default: ({ children, ...props }: { children: React.ReactNode; href: string }) => (
    <a {...props}>{children}</a>
  ),
}));

import {
  ATTENTION_GROUPS,
  AttentionCard,
  visibleAttentionGroups,
  type AttentionGroupData,
  type AttentionGroupId,
} from "./attention-card";

type Caps = Capability[];
const ALL: Caps = [
  "quote.approve",
  "sampleShipment.confirm",
  "quote.write",
  "shipment.write",
  "shipment.confirm",
  "receivable.read",
  "payment.record",
];

function groups(overrides: Partial<Record<AttentionGroupId, Partial<AttentionGroupData>>> = {}) {
  const base: Record<AttentionGroupId, AttentionGroupData> = {
    "attention.decide": { count: 1, rows: <span>决定行</span> },
    "attention.issues": { count: 1, rows: <span>异常行</span> },
    "attention.shipping": { count: 1, rows: <span>发货行</span> },
    "attention.receivable": { count: 1, rows: <span>回款行</span> },
  };
  for (const key of Object.keys(overrides) as AttentionGroupId[]) {
    base[key] = { ...base[key], ...overrides[key] };
  }
  return base;
}

function render(capabilities: Caps, data = groups()) {
  return renderToStaticMarkup(<AttentionCard capabilities={capabilities} groups={data} />);
}

describe("待关注分组能力投影（WAN-424）", () => {
  it("四组按 决定→异常→发货→收款 的优先级顺序注册", () => {
    expect(ATTENTION_GROUPS.map((group) => group.id)).toEqual([
      "attention.decide",
      "attention.issues",
      "attention.shipping",
      "attention.receivable",
    ]);
  });

  it("OWNER 四组全见，顺序与效果图一致", () => {
    const html = render(ALL);
    const order = [
      html.indexOf("等你决定"),
      html.indexOf("有异常"),
      html.indexOf("待发货"),
      html.indexOf("待收款"),
    ];
    expect(order.every((position) => position >= 0)).toBe(true);
    expect(order).toEqual([...order].sort((a, b) => a - b));
  });

  it("SALES 只见决定与异常，待发货/待收款整组不渲染", () => {
    const html = render(["quote.approve", "sampleShipment.confirm", "quote.write"]);
    expect(html).toContain("等你决定");
    expect(html).toContain("有异常");
    expect(html).not.toContain("待发货");
    expect(html).not.toContain("待收款");
    expect(html).not.toContain("发货行");
  });

  it("FINANCE 只见异常与待收款，决定/发货整组不渲染", () => {
    const html = render(["receivable.read", "payment.record"]);
    expect(html).toContain("有异常");
    expect(html).toContain("待收款");
    expect(html).not.toContain("等你决定");
    expect(html).not.toContain("待发货");
  });

  it("VIEWER 整区显示空态与引导按钮", () => {
    const html = render(["receivable.read"], {
      ...groups(),
      "attention.issues": { count: 0, rows: null },
    });
    expect(html).toContain("今日无需你处理");
    expect(html).toContain("去建客户");
    expect(html).not.toContain("决定行");
  });

  it("纯函数把无能力组过滤掉，VIEWER 只剩可见组供整区判空", () => {
    const ids = visibleAttentionGroups(["receivable.read"]).map((group) => group.id);
    expect(ids).toEqual(["attention.issues"]);
  });
});

describe("待关注组折叠、错误隔离与计数", () => {
  it("计数为 0 的组折叠为一行摘要，其它组照常渲染", () => {
    const html = render(
      ALL,
      groups({
        "attention.shipping": { count: 0, rows: <span>不该出现</span> },
      }),
    );
    expect(html).toContain("待发货");
    expect(html).not.toContain("不该出现");
    expect(html).toContain("无");
    expect(html).toContain("决定行");
    expect(html).toContain("回款行");
  });

  it("全部可见组为 0 时显示整区空态", () => {
    const html = render(
      ["quote.approve"],
      groups({
        "attention.decide": { count: 0, rows: null },
      }),
    );
    expect(html).toContain("今日无需你处理");
    expect(html).not.toContain("决定行");
  });

  it("单组接口失败只在该组显示错误条与重试，其它组正常", () => {
    const html = render(
      ALL,
      groups({
        "attention.receivable": {
          count: 0,
          rows: null,
          error: "接口超时",
          onRetry: () => {},
        },
      }),
    );
    expect(html).toContain("接口超时");
    expect(html).toContain("重试");
    expect(html).toContain("决定行");
    expect(html).toContain("异常行");
    expect(html).not.toContain("今日无需你处理");
  });

  it("组头带计数、量词与去处理锚链接", () => {
    const html = render(ALL);
    expect(html).toContain("等你决定 1 件");
    expect(html).toContain("有异常 1 项");
    expect(html).toContain("待发货 1 单");
    expect(html).toContain("待收款 1 笔");
    expect(html).toContain('href="/approvals"');
    expect(html).toContain('href="/panorama/receivables"');
  });
});

describe("待关注无障碍语义（WAN-426）", () => {
  it("卡头 h2、组头 h3 内是可折叠按钮，aria-expanded 指向正文", () => {
    const html = render(ALL);
    expect(html).toContain("<h2>待关注</h2>");
    expect(html).toContain("<h3>");
    expect(html).toContain('class="attention-group-toggle"');
    expect(html).toContain('aria-expanded="true"');
    expect(html).toContain('aria-controls="attention-body-attention-decide"');
    expect(html).toContain('id="attention-body-attention-decide"');
    expect(html).toContain('data-expanded="true"');
  });

  it("计数归零的组 aria-expanded=false、正文不渲染行，仍留一行摘要", () => {
    const html = render(
      ALL,
      groups({ "attention.shipping": { count: 0, rows: <span>不该出现</span> } }),
    );
    expect(html).not.toContain("不该出现");
    expect(html).toContain('aria-expanded="false"');
    expect(html).toContain('data-expanded="false"');
    expect(html).toContain("attention-collapsed");
  });

  it("计数为 0 但加载中时不显示「无」，避免与骨架同时出现", () => {
    const html = render(
      ALL,
      groups({
        "attention.shipping": { count: 0, rows: null, loading: true },
      }),
    );
    expect(html).toContain("wx-section-skeleton");
    expect(html).not.toContain("attention-collapsed");
    expect(html).not.toContain(">无<");
    expect(html).toContain('aria-expanded="true"');
  });

  it("计数为 0 但读取失败时不显示「无」，错误条与重试单独可见", () => {
    const html = render(
      ALL,
      groups({
        "attention.shipping": { count: 0, rows: null, error: "接口超时", onRetry: () => {} },
      }),
    );
    expect(html).toContain("接口超时");
    expect(html).toContain("重试");
    expect(html).not.toContain("attention-collapsed");
    expect(html).not.toContain(">无<");
    expect(html).toContain('aria-expanded="true"');
  });
});
