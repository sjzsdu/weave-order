"use client";

import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import type { QuoteDraft, SampleShipmentStatus } from "@weave-order/schema";
import { Button } from "@weave-order/ui";
import { useApi } from "@/providers";

const STATUS_LABEL: Record<SampleShipmentStatus, string> = {
  DRAFT: "待确认",
  CONFIRMED: "已确认",
  SHIPPED: "已发货",
  DELIVERED: "已签收",
  CANCELLED: "已取消",
};

/**
 * 报价单上的寄样区块：寄样是报价单的可选环节，不是第二套单据。
 *
 * 建单只落 DRAFT，确认仍由人在工作台「等你决定」里拍板；
 * 这里只负责把「本单这些样品 + 这个客户」带过去，不重复实现寄样内核。
 */
export function QuoteShipments({ draft }: { draft: QuoteDraft }) {
  const api = useApi();
  const queryClient = useQueryClient();
  const shipments = useQuery({
    queryKey: ["quote-shipments", draft.id],
    queryFn: () => api.listQuoteShipments(draft.id),
  });

  const create = useMutation({
    mutationFn: () =>
      api.createSampleShipment({
        customerId: draft.customerId,
        quoteId: draft.id,
        items: draft.items.map((item) => ({
          sampleId: item.fabricSampleId,
          quantity: item.quantity,
        })),
        note: `报价单寄样 · ${draft.items.length} 行`,
      }),
    onSuccess: async () => {
      await queryClient.invalidateQueries({ queryKey: ["quote-shipments", draft.id] });
      await queryClient.invalidateQueries({ queryKey: ["sample-shipments"] });
    },
  });

  const rows = shipments.data ?? [];

  return (
    <section className="grid gap-2 rounded-md border border-line px-3 py-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div>
          <p className="text-sm font-medium text-ink-900">寄样（可选）</p>
          <p className="text-xs text-ink-400">
            按本单的样品与客户建寄样单，确认在工作台「等你决定」里完成。
          </p>
        </div>
        <Button
          variant="secondary"
          className="min-h-9 px-3 text-xs"
          onClick={() => create.mutate()}
          disabled={create.isPending}
        >
          {create.isPending ? "建单中…" : rows.length > 0 ? "再建一张寄样单" : "建寄样单"}
        </Button>
      </div>
      {shipments.isLoading && <p className="text-xs text-ink-400">正在读取寄样记录…</p>}
      {shipments.isError && (
        <p className="text-xs text-rose-700">
          {shipments.error instanceof Error ? shipments.error.message : "读取寄样记录失败"}
        </p>
      )}
      {create.isError && (
        <p className="text-xs text-rose-700">
          {create.error instanceof Error ? create.error.message : "建寄样单失败"}
        </p>
      )}
      {rows.length > 0 && (
        <ul className="grid gap-1">
          {rows.map((shipment) => (
            <li
              key={shipment.id}
              className="flex flex-wrap items-center justify-between gap-2 rounded border border-line bg-paper px-3 py-2 text-xs"
            >
              <span className="text-ink-700">
                {shipment.code ?? shipment.id.slice(0, 8)} · {shipment.items.length} 件
              </span>
              <span className="flex items-center gap-2 text-ink-400">
                {[shipment.carrier, shipment.trackingNumber].filter(Boolean).join(" ") || "未填运单"}
                <span className="rounded bg-surface px-1.5 py-0.5 text-ink-700">
                  {STATUS_LABEL[shipment.status]}
                </span>
              </span>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}
