"use client";

import Link from "next/link";
import { useInfiniteQuery, useQueries } from "@tanstack/react-query";
import type { UseQueryResult } from "@tanstack/react-query";
import type { QuoteDetail, QuoteListItem } from "@weave-order/schema";
import { Badge, Button, Spinner, formatMoney } from "@weave-order/ui";
import { useApi } from "@/providers";
import { ITEM_UNIT_LABEL } from "@/item-format";
import { QuoteRecovery, quoteHref, quoteMissing } from "@/quote-recovery";

export function usePendingQuotes() {
  const api = useApi();
  const query = useInfiniteQuery({
    queryKey: ["quotes", "pending"],
    initialPageParam: null as string | null,
    queryFn: ({ pageParam }) => api.quotes({ status: "DRAFT", limit: 20, cursor: pageParam }),
    getNextPageParam: (page) => page.nextCursor ?? undefined,
  });
  const summaries = [
    ...new Map(
      query.data?.pages
        .flatMap((page) => page.items)
        .filter((quote) => quote.status === "DRAFT")
        .map((quote) => [quote.id, quote]),
    ).values(),
  ];
  const details = useQueries({
    queries: summaries.map((summary) => ({
      queryKey: ["quote", summary.id],
      queryFn: () => api.quote(summary.id),
    })),
  });
  // 详情比列表快照更新；卡片、计数和空态必须消费同一组有效对象。
  const items = summaries
    .map((summary, index) => ({ summary, detail: details[index]! }))
    .filter(({ summary, detail }) => (detail.data?.status ?? summary.status) === "DRAFT");
  return {
    ...query,
    items,
    isLoading: query.isLoading || details.some((detail) => detail.isPending),
  };
}

export function PendingQuoteCard({
  summary,
  detail,
}: {
  summary: QuoteListItem;
  detail: UseQueryResult<QuoteDetail, Error>;
}) {
  return (
    <article
      className="min-w-0 rounded-lg border border-line bg-surface p-4"
      data-quote-id={summary.id}
    >
      <div className="flex flex-wrap justify-between gap-2">
        <h3 className="min-w-0 break-words text-sm font-medium text-ink-900">
          {summary.customerName}
        </h3>
        <Badge tone="warning">待确认价格</Badge>
      </div>
      {detail.isLoading ? <Spinner label="正在读取报价明细…" /> : null}
      {detail.isError ? (
        <QuoteRecovery error={detail.error} retry={() => void detail.refetch()} />
      ) : null}
      {detail.data ? (
        <>
          <ul className="mt-2 grid gap-1 text-sm text-ink-700">
            {detail.data.draft.items.map((line, index) => (
              <li key={index} className="break-words">
                {line.description} · {line.quantity.value}{" "}
                {ITEM_UNIT_LABEL[line.quantity.unit] ?? line.quantity.unit} · 单价{" "}
                {formatMoney(line.unitPrice)}
              </li>
            ))}
          </ul>
          <p className="mt-2 text-sm text-ink-900">合计 {formatMoney(detail.data.draft.total)}</p>
          {quoteMissing(detail.data) ? (
            <p className="mt-2 text-sm text-vermilion-600">{quoteMissing(detail.data)}</p>
          ) : null}
        </>
      ) : null}
      <Link
        href={quoteHref(summary.id)}
        className="mt-3 inline-flex min-h-11 items-center rounded-md border border-line px-3 text-sm text-indigo-600 hover:border-indigo-600"
      >
        核对价格与依据
      </Link>
    </article>
  );
}

export function PendingQuotes({ query }: { query: ReturnType<typeof usePendingQuotes> }) {
  return (
    <>
      {query.isLoading ? <Spinner label="正在读取待确认报价…" /> : null}
      {query.isError ? (
        <QuoteRecovery error={query.error} retry={() => void query.refetch()} />
      ) : null}
      {query.items.map(({ summary, detail }) => (
        <PendingQuoteCard key={summary.id} summary={summary} detail={detail} />
      ))}
      {query.hasNextPage ? (
        <Button
          variant="secondary"
          disabled={query.isFetchingNextPage}
          onClick={() => void query.fetchNextPage()}
        >
          加载更多待确认报价
        </Button>
      ) : null}
    </>
  );
}
