import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import type {
  ApprovalItem,
  Capability,
  OrderShippingSummary,
  ReceivableAttentionSummary,
} from "@weave-order/schema";

vi.mock("next/link", () => ({
  default: ({ children, ...props }: { children: React.ReactNode; href: string }) => (
    <a {...props}>{children}</a>
  ),
}));

import { attentionBadgeLabel, buildAttentionData } from "./attention-groups";

const OWNER: Capability[] = [
  "quote.approve",
  "sampleShipment.confirm",
  "quote.write",
  "shipment.write",
  "shipment.confirm",
  "receivable.read",
  "payment.record",
];
const SALES: Capability[] = ["quote.approve", "sampleShipment.confirm", "quote.write"];
const FINANCE: Capability[] = ["receivable.read", "payment.record"];

const uuid = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;

/**
 * 与 quotes.service.ts 的真实输出同形状：title 是「报价单 · id8 · vN」，
 * summary 是「N 行 · ¥金额」，单号与驳回原因分别来自 code / statusNote 字段。
 * 绝不再用自造的「BJ251201-0004 · 苏州云锦秋冬报价」当 title。
 */
function item(n: number, status: ApprovalItem["status"]): ApprovalItem {
  return {
    id: uuid(n),
    kind: "quote",
    title: `报价单 · ${uuid(n).slice(0, 8)} · v2`,
    summary: "3 行 · ¥9,800.00",
    status,
    pending: false,
    amountCents: 980_000,
    currency: "CNY",
    customerId: uuid(100 + n),
    confirmedBy: null,
    code: `BJ251201-000${n}`,
    statusNote: "报价低于成本底线，已驳回",
    createdAt: "2026-12-16T09:00:00.000Z",
  };
}

function shipment(n: number, discrepancy: boolean): OrderShippingSummary {
  return {
    orderId: uuid(200 + n),
    orderNo: `SO251125-000${n}`,
    customerName: `客户${n}`,
    status: "IN_PRODUCTION",
    currency: "CNY",
    totalCents: 1_000_000,
    totalQuantity: 1_000,
    shippedQuantity: discrepancy ? 1_030 : 800,
    shipmentCount: 1,
    hasDiscrepancy: discrepancy,
    updatedAt: "2026-12-16T09:00:00.000Z",
  };
}

const receivable: ReceivableAttentionSummary = {
  generatedAt: "2026-12-17T09:42:00.000Z",
  unpaidCount: 3,
  overdueCount: 2,
  items: [
    {
      id: uuid(300),
      customerName: "绍兴金梭面料",
      amount: { amount: 8_600_000, currency: "CNY" },
      dueDate: "2026-12-05T00:00:00.000Z",
      daysOverdue: 12,
    },
    {
      id: uuid(301),
      customerName: "广州例外服饰",
      amount: { amount: 3_250_000, currency: "CNY" },
      dueDate: "2026-12-14T00:00:00.000Z",
      daysOverdue: 3,
    },
    // 账期内：只能出现在「待收款」，不能进「有异常」。
    {
      id: uuid(302),
      customerName: "杭州帛悦纺织",
      amount: { amount: 1_820_000, currency: "CNY" },
      dueDate: "2026-12-31T00:00:00.000Z",
      daysOverdue: 0,
    },
  ],
};

function build(
  capabilities: Capability[],
  overrides: Partial<Parameters<typeof buildAttentionData>[0]> = {},
) {
  return buildAttentionData({
    capabilities,
    pending: [],
    pendingCount: 0,
    agentCards: [],
    rejected: [item(1, "REJECTED"), item(2, "REJECTED")],
    allShipments: [shipment(1, true), shipment(2, false)],
    discrepantShipments: [shipment(1, true)],
    receivable,
    loading: { approvals: false, panorama: false, shipping: false, receivable: false },
    errors: { approvals: null, panorama: null, shipping: null, receivable: null },
    retry: { approvals: vi.fn(), panorama: vi.fn(), shipping: vi.fn(), receivable: vi.fn() },
    decideAgentCard: vi.fn(),
    cardBusy: null,
    canApprove: () => true,
    approve: vi.fn(),
    deciding: false,
    ...overrides,
  });
}

function countClass(html: string, className: string): number {
  return html.split(`class="${className}"`).length - 1;
}

describe("有异常组逐条渲染与同源计数（WAN-424 返工）", () => {
  it("OWNER：组头计数等于真正渲染的逐条行数", () => {
    const { groups } = build(OWNER);
    const rowsHtml = renderToStaticMarkup(<>{groups["attention.issues"].rows}</>);
    // 2 张驳回 + 1 单差异 + 2 笔超期 = 5 行，组头同样是 5 项。
    expect(groups["attention.issues"].count).toBe(5);
    expect(countClass(rowsHtml, "wx-list-row")).toBe(5);
    // 驳回行必须有真实单号 + 审计 note，不是前端自造的 title。
    expect(rowsHtml).toContain("BJ251201-0001");
    expect(rowsHtml).toContain("BJ251201-0002");
    expect(rowsHtml).toContain("报价低于成本底线，已驳回");
    expect(rowsHtml).toContain("SO251125-0001");
    expect(rowsHtml).toContain("超发 30");
    expect(rowsHtml).toContain("绍兴金梭面料");
    expect(rowsHtml).toContain("逾期 12 天");
    expect(rowsHtml).not.toContain("账期内");
  });

  it("SALES：只见驳回逐条，计数等于驳回行数", () => {
    const { groups } = build(SALES);
    const rowsHtml = renderToStaticMarkup(<>{groups["attention.issues"].rows}</>);
    expect(groups["attention.issues"].count).toBe(2);
    expect(countClass(rowsHtml, "wx-list-row")).toBe(2);
    expect(rowsHtml).not.toContain("绍兴金梭面料");
    expect(rowsHtml).not.toContain("SO251125");
  });

  it("FINANCE：有异常只列逾期行，账期内只留在待收款", () => {
    const { groups } = build(FINANCE);
    const issuesHtml = renderToStaticMarkup(<>{groups["attention.issues"].rows}</>);
    const receivableHtml = renderToStaticMarkup(<>{groups["attention.receivable"].rows}</>);
    // 组头计数用摘要的 overdueCount（全量逾期笔数），不是 items 长度。
    expect(groups["attention.issues"].count).toBe(receivable.overdueCount);
    expect(countClass(issuesHtml, "wx-list-row")).toBe(2);
    expect(issuesHtml).toContain("绍兴金梭面料");
    expect(issuesHtml).toContain("逾期 12 天");
    expect(issuesHtml).not.toContain("账期内");
    expect(issuesHtml).not.toContain("BJ251201");
    // 待收款保持全部未结行，账期内在这一组可见。
    expect(groups["attention.receivable"].count).toBe(3);
    expect(countClass(receivableHtml, "wx-list-row")).toBe(3);
    expect(receivableHtml).toContain("账期内");
  });

  it("逾期超过 items 上限时组头计数与卡脚按 overdueCount 算", () => {
    const { groups } = build(FINANCE, {
      receivable: { ...receivable, overdueCount: 10 },
    });
    const issuesHtml = renderToStaticMarkup(<>{groups["attention.issues"].rows}</>);
    expect(groups["attention.issues"].count).toBe(10);
    expect(countClass(issuesHtml, "wx-list-row")).toBe(2);
    expect(renderToStaticMarkup(<>{groups["attention.issues"].footer}</>)).toContain(
      "还有 8 项异常",
    );
  });

  it("历史驳回行没有 note 时只给中性状态说明，不编造原因", () => {
    const legacy = { ...item(1, "REJECTED"), code: null, statusNote: null };
    const { groups } = build(SALES, { rejected: [legacy] });
    const html = renderToStaticMarkup(<>{groups["attention.issues"].rows}</>);
    expect(html).toContain("报价已驳回，需修改后重新提交");
    expect(html).not.toContain("报价低于成本底线，已驳回");
  });

  it("超过行上限时走卡脚「还有 N 项」，组内不再堆行", () => {
    const many = Array.from({ length: 10 }, (_, i) => item(i + 1, "REJECTED"));
    const { groups } = build(SALES, { rejected: many });
    const rowsHtml = renderToStaticMarkup(<>{groups["attention.issues"].rows}</>);
    expect(groups["attention.issues"].count).toBe(10);
    expect(countClass(rowsHtml, "wx-list-row")).toBe(8);
    expect(renderToStaticMarkup(<>{groups["attention.issues"].footer}</>)).toContain(
      "还有 2 项异常",
    );
  });

  it("待发货超过 6 行时卡脚给出「还有 N 单」", () => {
    const many = Array.from({ length: 7 }, (_, i) => shipment(i + 1, false));
    const { groups } = build(OWNER, { allShipments: many });
    expect(renderToStaticMarkup(<>{groups["attention.shipping"].footer}</>)).toContain(
      "还有 1 单待发货",
    );
  });
});

describe("页头徽章按能力投影（WAN-424 返工）", () => {
  it("FINANCE 有待审批单据但徽章为 0，决定组计数也是 0", () => {
    const { badgeCount, groups } = build(FINANCE, { pendingCount: 9 });
    expect(badgeCount).toBe(0);
    expect(groups["attention.decide"].count).toBe(0);
    expect(attentionBadgeLabel(badgeCount, false, false)).toBeNull();
  });

  it("VIEWER 即使 receivable.read 命中也不出徽章", () => {
    const { badgeCount } = build(["receivable.read", "print.execute"], { pendingCount: 3 });
    expect(badgeCount).toBe(0);
    expect(attentionBadgeLabel(badgeCount, false, false)).toBeNull();
  });

  it("OWNER / SALES 有决定能力时徽章照常显示，且与决定组同源", () => {
    for (const caps of [OWNER, SALES]) {
      const { badgeCount, groups } = build(caps, { pendingCount: 3 });
      expect(badgeCount).toBe(3);
      expect(groups["attention.decide"].count).toBe(badgeCount);
      expect(attentionBadgeLabel(badgeCount, false, false)).toBe("3 件等你决定");
    }
  });
});
