import { View } from "@tarojs/components";
import { useDidShow } from "@tarojs/taro";
import { useInfiniteQuery, useQuery } from "@tanstack/react-query";
import type { QuoteListItem } from "@weave-order/schema";
import { api } from "../lib/runtime";
import { quoteRecovery } from "../domain/quote/confirmation";
import { formatMoneyShort } from "../lib/format";
import { enterQuote } from "../routes";
import { Amount, Badge, Button, Card, EmptyState, Loading, SectionTitle } from "./ui";

export function PendingQuotes() {
  const quotes = useInfiniteQuery({
    queryKey: ["mobile-pending-quotes"],
    queryFn: ({ pageParam }) => api.quotes({ status: "DRAFT", cursor: pageParam, limit: 20 }),
    initialPageParam: null as string | null,
    getNextPageParam: (page) => page.nextCursor ?? undefined,
    retry: false,
  });
  useDidShow(() => {
    void quotes.refetch();
  });
  const items = quotes.data?.pages.flatMap((page) => page.items) ?? [];
  return (
    <View>
      <SectionTitle
        title="待确认报价"
        hint="查看依据与价格，再由有权限的人确认；确认后自行复制或分享"
      />
      {quotes.isPending ? (
        <Loading />
      ) : quotes.error ? (
        <Card>
          <View className="error-banner">{quoteRecovery(quotes.error)}</View>
          <Button onClick={() => void quotes.refetch()}>重试读取报价</Button>
        </Card>
      ) : items.length === 0 ? (
        <EmptyState title="暂无待确认报价" desc="新报价草稿会出现在这里。" />
      ) : (
        items.map((item) => <PendingQuote key={item.id} item={item} />)
      )}
      {quotes.hasNextPage && (
        <Button loading={quotes.isFetchingNextPage} onClick={() => void quotes.fetchNextPage()}>
          加载更多报价
        </Button>
      )}
    </View>
  );
}
function PendingQuote({ item }: { item: QuoteListItem }) {
  const detail = useQuery({
    queryKey: ["mobile-quote", item.id],
    queryFn: () => api.quote(item.id),
    retry: false,
  });
  return (
    <Card className="card-draft">
      <Badge tone="warn">待确认 · v{item.version}</Badge>
      <View className="list-title">{item.customerName}</View>
      <Amount>{formatMoneyShort(item.total.amount, item.currency)}</Amount>
      {detail.isPending ? (
        <Loading label="读取样品和数量…" />
      ) : detail.error ? (
        <View className="field-error">明细未读到，请进入报价重试。</View>
      ) : (
        detail.data?.draft.items.map((line, index) => (
          <View key={index} className="list-sub">
            {line.description} · {line.quantity.value}{" "}
            {{ meter: "米", yard: "码", kilogram: "公斤", piece: "件" }[line.quantity.unit]}
          </View>
        ))
      )}
      <Button onClick={() => enterQuote({ mode: "edit", quoteId: item.id })}>
        查看依据并确认价格
      </Button>
    </Card>
  );
}
