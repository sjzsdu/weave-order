import type { Page } from "@playwright/test";
import { createMockApiClient } from "../../../packages/core/src/mock-client";
import { QuoteShareStatsList } from "../../../packages/schema/src";
import type { QuoteDetail, QuoteShareStats } from "../../../packages/schema/src";

export const q1 = "44444444-4444-4444-8444-444444444444";
export const q2 = "44444444-4444-4444-8444-444444444445";
export const sampleShipmentId = "88888888-8888-4888-8888-888888888888";
export type Scenario =
  | "normal"
  | "empty"
  | "loading"
  | "error"
  | "denied"
  | "session"
  | "missing"
  | "long"
  | "expired"
  | "confirmed";

export async function mockQuotes(page: Page, scenario: Scenario = "normal") {
  const mock = createMockApiClient();
  const initial = await mock.quote(q1);
  const details = new Map<string, QuoteDetail>();
  const shareStats: QuoteShareStats[] = [];
  for (const [index, id] of [q1, q2].entries()) {
    const value = structuredClone(initial);
    value.draft.id = id;
    if (index === 1) value.draft.customerId = "22222222-2222-4222-8222-222222222223";
    value.quoteNumber = `BJ-MOCK-00${index + 1}`;
    value.draft.expiresAt = "2099-12-30T00:00:00.000Z";
    value.draft.items[0]!.description =
      scenario === "long"
        ? "全棉府绸高密精梳面料规格超长".repeat(8)
        : index === 0
          ? "全棉府绸 200g/150cm"
          : "亚麻混纺 180g/140cm";
    if (scenario === "missing") value.draft.items[0]!.description = " ";
    if (scenario === "expired") value.draft.expiresAt = "2020-01-01T00:00:00.000Z";
    if (scenario === "confirmed") value.status = "SENT";
    details.set(id, value);
  }
  const log: { path: string; method: string; body: Record<string, unknown> | null }[] = [];
  const state = {
    confirmStatus: 200,
    loseResponse: false,
    confirmDelay: 0,
    reviseStatus: 200,
    listError: false,
    detailError: false,
    pageTwo: false,
    sample: false,
    detailReads: 0,
    canConfirm: true,
    basisError: false,
    shares: 0,
  };
  const summaries = () =>
    [...details].map(([id, value], i) => ({
      id,
      customerId: value.draft.customerId,
      customerName:
        scenario === "long"
          ? "客户公司名称非常长需要换行".repeat(10)
          : i === 0
            ? "天宝纺织"
            : "青禾服装",
      status: value.status,
      currency: value.draft.currency,
      total: value.draft.total,
      version: value.version,
      itemCount: value.draft.items.length,
      expiresAt: value.draft.expiresAt,
      createdAt: value.draft.createdAt,
      updatedAt: value.draft.createdAt,
      pendingApproval: value.status === "DRAFT",
    }));
  await page.route("**/api/**", async (route) => {
    const req = route.request();
    const url = new URL(req.url());
    const path = url.pathname;
    const body =
      req.method() === "POST" || req.method() === "PUT"
        ? (req.postDataJSON() as Record<string, unknown>)
        : null;
    log.push({ path, method: req.method(), body });
    const json = (value: unknown, status = 200) => route.fulfill({ status, json: value });
    const failure = (status: number) =>
      json(
        { error: { code: status === 403 ? "FORBIDDEN" : "FAILED", message: "Mock 服务端拒绝" } },
        status,
      );
    if (path === "/api/auth/me") {
      const me = await mock.me();
      if ((scenario === "denied" || !state.canConfirm) && !("tenants" in me)) {
        me.capabilities = me.capabilities.filter((c) => c !== "quote.confirm");
        me.membership.role = "SALES";
      }
      return json(me);
    }
    if (path === "/api/auth/tenants") return json(await mock.tenants());
    if (path === "/api/panorama") return json(await mock.panorama());
    if (path === "/api/onboarding/state") return json(await mock.onboardingState());
    if (path === "/api/intents") return json({ items: [] });
    if (path === "/api/shipping/pending") return json({ orders: [] });
    if (path === "/api/customers") return json({ customers: await mock.customerList() });
    if (path.startsWith("/api/customers/")) {
      const customer = structuredClone(await mock.customer360(initial.draft.customerId));
      const id = path.split("/").pop()!;
      customer.customer.id = id;
      customer.customer.name = id === initial.draft.customerId ? "天宝纺织" : "青禾服装";
      return json(customer);
    }
    if (path === "/api/approvals") {
      const queue = await mock.approvals();
      if (state.sample && queue.items[0])
        queue.items = [
          {
            ...queue.items[0],
            id: sampleShipmentId,
            kind: "sample_shipment",
            title: "米样寄送",
            summary: "核对寄样",
          },
        ];
      else queue.items = [];
      return json(queue);
    }
    if (path === "/api/approvals/decide")
      return json({
        ok: true,
        data: {
          id: sampleShipmentId,
          kind: "sample_shipment",
          decision: "APPROVE",
          status: "SENT",
          actorType: "HUMAN",
          decidedAt: new Date().toISOString(),
        },
      });
    if (path.startsWith("/api/approvals/")) {
      const detail = structuredClone(await mock.approvalDetail(q1, "quote"));
      detail.item.id = sampleShipmentId;
      detail.item.kind = "sample_shipment";
      detail.item.title = "米样寄送";
      return json(detail);
    }
    if (path === "/api/quotes") {
      if (scenario === "loading") return new Promise<void>(() => {});
      if (scenario === "error" || state.listError) return failure(503);
      if (scenario === "session") return failure(401);
      if (scenario === "denied") return failure(403);
      let items = scenario === "empty" ? [] : summaries();
      if (url.searchParams.get("status") === "DRAFT")
        items = items.filter((q) => q.status === "DRAFT");
      if (state.pageTwo && !url.searchParams.has("cursor"))
        return json({ items: items.slice(0, 1), nextCursor: "page-2" });
      return json({ items: state.pageTwo ? items.slice(1) : items, nextCursor: null });
    }
    const match = path.match(/^\/api\/quotes\/([^/]+)(?:\/(.+))?$/);
    if (match) {
      const value = details.get(match[1]!);
      if (!value) return failure(404);
      const action = match[2];
      if (!action) {
        state.detailReads++;
        if (scenario === "loading") return new Promise<void>(() => {});
        if (scenario === "error" || state.detailError) return failure(503);
        if (scenario === "denied") return failure(403);
        if (scenario === "session") return failure(401);
        return json(value);
      }
      if (action === "basis" && state.basisError) return failure(503);
      if (action === "basis")
        return json({
          quoteId: value.draft.id,
          itemId: null,
          currency: "CNY",
          generatedAt: new Date().toISOString(),
          lines: value.draft.items.map((line, i) => ({
            lineIndex: i,
            sampleId: line.fabricSampleId,
            sampleCode: "FAB-001",
            sampleName: line.description,
            quantity: line.quantity,
            unitPrice: line.unitPrice,
            lineTotal: line.lineTotal,
            sampleCostFloor: { amount: 1000, currency: "CNY" },
            companyCostFloor: { amount: 1000, currency: "CNY" },
            priceFloor: { amount: 1200, currency: "CNY" },
            minMarginPct: 10,
            marginAmount: { amount: line.unitPrice.amount - 1000, currency: "CNY" },
            marginBps: Math.round(((line.unitPrice.amount - 1000) / line.unitPrice.amount) * 10000),
            floorSource: "samples.cost_floor(FAB-001) + pricing_policies.min_margin_pct (SYSTEM)",
          })),
          history: [],
          lastDealUnitPrice: null,
          lastDealAt: null,
        });
      if (action === "revise") {
        if (state.reviseStatus !== 200) return failure(state.reviseStatus);
        const before = structuredClone(value.draft.items[0]!.unitPrice);
        const beforeTotal = structuredClone(value.draft.total);
        value.version++;
        value.draft.version = value.version;
        value.draft.items[0]!.unitPrice = (
          body!.lines as { unitPrice: typeof before }[]
        )[0]!.unitPrice;
        const line = value.draft.items[0]!;
        line.lineTotal = { amount: line.unitPrice.amount * line.quantity.value, currency: "CNY" };
        value.draft.total = line.lineTotal;
        value.draft.subtotal = line.lineTotal;
        return json({
          quoteId: value.draft.id,
          version: value.version,
          status: "DRAFT",
          total: value.draft.total,
          changes: [
            {
              lineIndex: 0,
              sampleCode: "FAB-001",
              beforeUnitPrice: before,
              afterUnitPrice: value.draft.items[0]!.unitPrice,
              delta: { amount: line.unitPrice.amount - before.amount, currency: "CNY" },
              deltaPctBps: Math.round(
                ((line.unitPrice.amount - before.amount) / before.amount) * 10000,
              ),
              beforeLineTotal: beforeTotal,
              afterLineTotal: value.draft.total,
            },
          ],
        });
      }
      if (action === "confirm") {
        if (state.confirmDelay) await new Promise((r) => setTimeout(r, state.confirmDelay));
        if (state.confirmStatus !== 200) return failure(state.confirmStatus);
        value.status = "SENT";
        if (state.loseResponse) {
          state.loseResponse = false;
          return route.abort("connectionreset");
        }
        return json({
          quoteId: value.draft.id,
          status: "SENT",
          confirmedBy: "mock-owner",
          confirmedByName: "测试负责人",
          confirmedAt: new Date().toISOString(),
          version: value.version,
        });
      }
      if (action === "copy-text")
        return json({
          quoteId: value.draft.id,
          quoteNumber: value.quoteNumber,
          customerName: "天宝纺织",
          sampleNames: [value.draft.items[0]!.description],
          quantityText: `${value.draft.items[0]!.quantity.value} 米`,
          unitPriceText: `¥${(value.draft.items[0]!.unitPrice.amount / 100).toFixed(2)}`,
          totalText: `¥${(value.draft.total.amount / 100).toFixed(2)}`,
          validityDays: 30,
          expiresAt: value.draft.expiresAt,
          text: `报价单 ${value.quoteNumber} ${value.draft.items[0]!.description} ${value.draft.items[0]!.quantity.value} 米 单价 ¥${(value.draft.items[0]!.unitPrice.amount / 100).toFixed(2)} 合计 ¥${(value.draft.total.amount / 100).toFixed(2)}`,
        });
      if (action === "shares")
        return json({
          ok: true,
          data: QuoteShareStatsList.parse({
            quoteId: value.draft.id,
            shares: shareStats.filter((share) => share.quoteId === value.draft.id),
          }),
        });
      if (action === "shipments") return json({ shipments: [] });
    }
    if (path === "/api/quote-shares") {
      const quoteId = String(body!.quoteId);
      const value = details.get(quoteId);
      if (!value) return failure(404);
      const created = await mock.createQuoteShare({
        quoteId,
        requirePhoneTail: true,
        allowPdf: true,
      });
      created.share.quoteId = quoteId;
      created.share.version = value.version;
      created.share.expiresAt = value.draft.expiresAt;
      created.share.requirePhoneTail = true;
      shareStats.push({
        shareId: created.share.id,
        quoteId,
        version: created.share.version,
        url: null,
        createdAt: created.share.createdAt,
        expiresAt: created.share.expiresAt,
        revokedAt: null,
        requirePhoneTail: true,
        allowPdf: true,
        viewCount: 0,
        uniqueVisitors: 0,
        pdfDownloadCount: 0,
        questionCount: 0,
        acceptedAt: null,
        lastViewedAt: null,
        lastActivityAt: null,
        questions: [],
      });
      state.shares++;
      return json(created);
    }
    if (path.startsWith("/api/print/")) return json({ jobs: [], printers: [] });
    return failure(404);
  });
  return { log, state, details };
}
