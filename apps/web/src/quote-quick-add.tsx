"use client";

import { useEffect, useMemo, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import type { FabricSample, Unit } from "@weave-order/schema";
import { sampleTierPrice } from "@weave-order/schema";
import { Button, Spinner } from "@weave-order/ui";
import { useApi } from "@/providers";

const UNIT_LABEL: Record<Unit, string> = {
  meter: "米",
  kilogram: "公斤",
  yard: "码",
  piece: "件",
};

const FIELD_CLASS =
  "h-10 rounded-md border border-line bg-surface px-3 text-sm text-ink-900 outline-none transition-colors hover:border-line-strong focus:border-indigo-600";

/**
 * 把一个样品加进客户已有的草稿报价单。
 *
 * 只允许加入 DRAFT：已确认的报价是账本，不能再悄悄改行；
 * 金额仍由内核按成本底线重算，这里只把默认单价带过去。
 */
export function AddToDraftQuoteDialog({
  sample,
  onClose,
  onAdded,
}: {
  sample: FabricSample;
  onClose: () => void;
  onAdded: (quoteId: string) => void;
}) {
  const api = useApi();
  const queryClient = useQueryClient();
  const [customerId, setCustomerId] = useState("");
  const [quoteId, setQuoteId] = useState("");
  const [quantity, setQuantity] = useState("500");
  const [unitPrice, setUnitPrice] = useState(() => {
    const tier = sampleTierPrice(sample.priceTiers, 500);
    return tier ? (tier.amount / 100).toFixed(2) : "";
  });
  const [error, setError] = useState<string | null>(null);

  const customers = useQuery({
    queryKey: ["customers", 100],
    queryFn: () => api.listCustomers(100),
  });
  const drafts = useQuery({
    queryKey: ["quotes", "draft-picker", customerId],
    queryFn: () => api.quotes({ customerId, status: "DRAFT", limit: 50 }),
    enabled: customerId !== "",
  });

  // 选客户后默认停在第一张草稿单，少一次点击。
  useEffect(() => {
    if (!customerId) {
      setQuoteId("");
      return;
    }
    const items = drafts.data?.items ?? [];
    setQuoteId((current) =>
      items.some((item) => item.id === current) ? current : (items[0]?.id ?? ""),
    );
  }, [customerId, drafts.data]);

  // 数量变了按分档价回填默认单价（手改后仍以手改为准）。
  useEffect(() => {
    const value = Number(quantity);
    if (!Number.isFinite(value) || value <= 0) return;
    const tier = sampleTierPrice(sample.priceTiers, value);
    if (tier) setUnitPrice((tier.amount / 100).toFixed(2));
  }, [sample, quantity]);

  const selectedQuote = useMemo(
    () => (drafts.data?.items ?? []).find((item) => item.id === quoteId) ?? null,
    [drafts.data, quoteId],
  );

  const add = useMutation({
    mutationFn: async () => {
      const value = Number(quantity);
      const price = Number(unitPrice);
      if (!selectedQuote) throw new Error("先选一张草稿报价单");
      if (!Number.isFinite(value) || value <= 0) throw new Error("数量要大于 0");
      if (!Number.isFinite(price) || price < 0) throw new Error("单价格式不对");
      const result = await api.reviseQuote({
        quoteId: selectedQuote.id,
        baseVersion: selectedQuote.version,
        source: "FORM",
        instruction: `从样品库加入样品「${sample.name}」${value}${UNIT_LABEL[sample.unit]}`,
        addItems: [
          {
            fabricSampleId: sample.id,
            quantity: { value, unit: sample.unit },
            unitPrice: { amount: Math.round(price * 100), currency: "CNY" },
          },
        ],
      });
      if (!result.ok) {
        throw new Error(result.error.message);
      }
      return result.data.draft;
    },
    onMutate: () => setError(null),
    onSuccess: async (draft) => {
      await queryClient.invalidateQueries({ queryKey: ["quotes"] });
      onAdded(draft.id);
    },
    onError: (failure) => setError(failure instanceof Error ? failure.message : "加入失败"),
  });

  return (
    <div className="fixed inset-0 z-[60] flex items-center justify-center bg-ink-900/40 p-4">
      <div className="w-full max-w-lg overflow-hidden rounded-xl border border-line bg-surface shadow-2xl">
        <header className="flex items-start justify-between border-b border-line px-4 py-3">
          <div className="min-w-0">
            <p className="text-sm font-semibold text-ink-900">加入草稿报价单</p>
            <p className="truncate text-xs text-ink-400">
              {sample.name} · {sample.code}
            </p>
          </div>
          <Button variant="ghost" className="min-h-9 px-3 text-xs" onClick={onClose}>
            关闭
          </Button>
        </header>

        <div className="grid gap-3 px-4 py-4">
          <label className="grid gap-1 text-xs text-ink-400">
            客户
            <select
              className={FIELD_CLASS}
              value={customerId}
              onChange={(event) => setCustomerId(event.target.value)}
            >
              <option value="">选择客户…</option>
              {(customers.data ?? []).map((customer) => (
                <option key={customer.id} value={customer.id}>
                  {customer.name}
                </option>
              ))}
            </select>
          </label>

          {customerId && drafts.isLoading && <Spinner label="正在读取草稿报价单…" />}
          {customerId && drafts.isError && (
            <p className="text-xs text-rose-700">
              {drafts.error instanceof Error ? drafts.error.message : "读取草稿失败"}
            </p>
          )}
          {customerId && drafts.data && drafts.data.items.length === 0 && (
            <p className="rounded-md border border-dashed border-line bg-paper px-3 py-2 text-xs text-ink-400">
              这个客户还没有草稿报价单。回到样品详情用「新建报价单」起一张。
            </p>
          )}
          {drafts.data && drafts.data.items.length > 0 && (
            <label className="grid gap-1 text-xs text-ink-400">
              草稿报价单
              <select
                className={FIELD_CLASS}
                value={quoteId}
                onChange={(event) => setQuoteId(event.target.value)}
              >
                {drafts.data.items.map((item) => (
                  <option key={item.id} value={item.id}>
                    {item.customerName} · {item.itemCount} 行 · v{item.version} · 更新于{" "}
                    {new Date(item.updatedAt).toLocaleDateString("zh-CN")}
                  </option>
                ))}
              </select>
            </label>
          )}

          <div className="grid grid-cols-2 gap-3">
            <label className="grid gap-1 text-xs text-ink-400">
              数量（{UNIT_LABEL[sample.unit]}）
              <input
                className={FIELD_CLASS}
                inputMode="decimal"
                value={quantity}
                onChange={(event) => setQuantity(event.target.value)}
              />
            </label>
            <label className="grid gap-1 text-xs text-ink-400">
              单价（元/{UNIT_LABEL[sample.unit]}）
              <input
                className={FIELD_CLASS}
                inputMode="decimal"
                value={unitPrice}
                placeholder="未设分档价"
                onChange={(event) => setUnitPrice(event.target.value)}
              />
            </label>
          </div>

          {error && <p className="text-xs text-rose-700">{error}</p>}

          <div className="flex justify-end gap-2">
            <Button variant="secondary" onClick={onClose}>
              取消
            </Button>
            <Button
              onClick={() => add.mutate()}
              disabled={add.isPending || !selectedQuote}
            >
              {add.isPending ? "加入中…" : "加入报价单"}
            </Button>
          </div>
        </div>
      </div>
    </div>
  );
}
