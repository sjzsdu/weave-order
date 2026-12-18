import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import type {
  AgentConfirmationView,
  ApprovalItem,
  Capability,
  OrderShippingSummary,
  ReceivableAttentionSummary,
} from "@weave-order/schema";
import { AttentionCard } from "./attention-card";
import { buildAttentionData } from "./attention-groups";

/**
 * 待关注六状态预览的**可复跑生成器**（WAN-424 评审要求）。
 *
 * 数据严格按真实 API 输出形状：报价 title 是「报价单 · id8 · vN」、单号在 code、
 * 驳回原因在 statusNote（审计 note），应收里特意混了一条 daysOverdue=0 的账期内行。
 * 渲染走真实的 buildAttentionData + AttentionCard，不是手写 markup。
 *
 * 生成的 HTML 落在 node_modules/.cache（已被 gitignore），用浏览器打开即可截图：
 *   pnpm --filter @weave-order/web exec vitest run src/attention-preview.test.tsx
 *   # 然后打开 node_modules/.cache/attention-preview/{owner,sales,finance,viewer,error,collapsed}.html
 * 六个文件对应评审要求的六个状态，评审批次可原样复跑。
 */
const OUT = "node_modules/.cache/attention-preview";
const u = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;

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
const VIEWER: Capability[] = ["receivable.read", "print.execute"];

const pending: ApprovalItem[] = [
  {
    id: u(1),
    kind: "quote",
    title: `报价单 · ${u(1).slice(0, 8)} · v2`,
    summary: "5 行 · ¥14,238.00",
    status: "DRAFT",
    pending: true,
    amountCents: 1_423_800,
    currency: "CNY",
    customerId: u(101),
    confirmedBy: null,
    code: "BJ251203-0001",
    statusNote: null,
    createdAt: "2026-12-17T09:10:00.000Z",
  },
  {
    id: u(2),
    kind: "sample_shipment",
    title: `寄样单 · ${u(2).slice(0, 8)}`,
    summary: "3 件样品 · 顺丰 SF3182",
    status: "DRAFT",
    pending: true,
    amountCents: null,
    currency: null,
    customerId: u(102),
    confirmedBy: null,
    code: "YY251217-0002",
    statusNote: null,
    createdAt: "2026-12-17T08:40:00.000Z",
  },
];

const rejected: ApprovalItem[] = [
  {
    id: u(3),
    kind: "quote",
    title: `报价单 · ${u(3).slice(0, 8)} · v3`,
    summary: "4 行 · ¥9,800.00",
    status: "REJECTED",
    pending: false,
    amountCents: 980_000,
    currency: "CNY",
    customerId: u(103),
    confirmedBy: null,
    // 真实单号来自 quotes.code，原因来自审计 note。
    code: "BJ251201-0004",
    statusNote: "报价低于成本底线，已驳回",
    createdAt: "2026-12-16T18:20:00.000Z",
  },
];

const shipments: OrderShippingSummary[] = [
  {
    orderId: u(201),
    orderNo: "SO251128-0003",
    customerName: "苏州云锦服饰有限公司",
    status: "IN_PRODUCTION",
    currency: "CNY",
    totalCents: 1_800_000,
    totalQuantity: 1800,
    shippedQuantity: 1200,
    shipmentCount: 2,
    hasDiscrepancy: false,
    updatedAt: "2026-12-17T08:00:00.000Z",
  },
  {
    orderId: u(202),
    orderNo: "SO251125-0007",
    customerName: "杭州帛悦纺织",
    status: "IN_PRODUCTION",
    currency: "CNY",
    totalCents: 1_030_000,
    totalQuantity: 1000,
    shippedQuantity: 1030,
    shipmentCount: 1,
    hasDiscrepancy: true,
    updatedAt: "2026-12-16T17:00:00.000Z",
  },
];

const receivable: ReceivableAttentionSummary = {
  generatedAt: "2026-12-17T09:42:00.000Z",
  unpaidCount: 3,
  overdueCount: 2,
  items: [
    {
      id: u(301),
      customerName: "绍兴金梭面料",
      amount: { amount: 8_600_000, currency: "CNY" },
      dueDate: "2026-12-05T00:00:00.000Z",
      daysOverdue: 12,
    },
    {
      id: u(302),
      customerName: "广州例外服饰",
      amount: { amount: 3_250_000, currency: "CNY" },
      dueDate: "2026-12-14T00:00:00.000Z",
      daysOverdue: 3,
    },
    // 账期内：只在待收款出现，绝不能进有异常。
    {
      id: u(303),
      customerName: "杭州帛悦纺织",
      amount: { amount: 1_820_000, currency: "CNY" },
      dueDate: "2026-12-31T00:00:00.000Z",
      daysOverdue: 0,
    },
  ],
};
const emptyReceivable: ReceivableAttentionSummary = {
  generatedAt: receivable.generatedAt,
  unpaidCount: 0,
  overdueCount: 0,
  items: [],
};

type Override = Partial<Parameters<typeof buildAttentionData>[0]>;

function render(state: string, capabilities: Capability[], override: Override = {}): string {
  const { groups } = buildAttentionData({
    capabilities,
    pending,
    pendingCount: 3,
    agentCards: [] as AgentConfirmationView[],
    rejected,
    shippingHint: "有差异一眼看清",
    allShipments: shipments,
    discrepantShipments: shipments.filter((s) => s.hasDiscrepancy),
    receivable,
    loading: { approvals: false, panorama: false, shipping: false, receivable: false },
    errors: { approvals: null, panorama: null, shipping: null, receivable: null },
    retry: { approvals: () => {}, panorama: () => {}, shipping: () => {}, receivable: () => {} },
    decideAgentCard: () => {},
    cardBusy: null,
    canApprove: () => true,
    approve: () => {},
    deciding: false,
    ...override,
  });
  const html = renderToStaticMarkup(<AttentionCard capabilities={capabilities} groups={groups} />);
  const css = readFileSync(new URL("../app/weave.css", import.meta.url), "utf8");
  writeFileSync(
    `${OUT}/${state}.html`,
    `<!doctype html><html lang="zh"><head><meta charset="utf-8"><style>${css}</style></head><body style="background:#faf8f4;padding:24px;max-width:920px">${html}</body></html>`,
  );
  return html;
}

describe("待关注六状态预览生成器（真实构建器 + 真实组件）", () => {
  it("写出六状态 HTML 并保证真实数据口径", () => {
    mkdirSync(OUT, { recursive: true });
    const owner = render("owner", OWNER);
    render("sales", SALES);
    const finance = render("finance", FINANCE);
    render("viewer", VIEWER);
    render("error", OWNER, {
      receivable: emptyReceivable,
      errors: { approvals: null, panorama: null, shipping: null, receivable: "接口超时" },
    });
    render("collapsed", OWNER, {
      rejected: [],
      allShipments: [],
      discrepantShipments: [],
      receivable: emptyReceivable,
    });

    // 真实 API 形状：驳回行有单号 + 审计 note；批准按钮与金额列都在。
    expect(owner).toContain("BJ251201-0004");
    expect(owner).toContain("报价低于成本底线，已驳回");
    expect(owner).toContain("批准");
    expect(owner).toContain("¥14,238.00");
    // 财务有异常只列逾期，账期内只在待收款。
    const issues =
      (finance.split('data-attention-group="attention.issues"')[1] ?? "").split(
        "data-attention-group=",
      )[0] ?? "";
    const receivableBlock = finance.split('data-attention-group="attention.receivable"')[1] ?? "";
    expect(issues).toContain("逾期 12 天");
    expect(issues).not.toContain("账期内");
    expect(receivableBlock).toContain("账期内");
  });
});
