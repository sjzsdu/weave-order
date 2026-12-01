import { Input, View } from "@tarojs/components";
import { useEffect, useRef, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { queryKeys } from "@weave-order/core";
import type { Currency, QuoteDetail } from "@weave-order/schema";
import { Amount, Badge, Button, Card, Field, Loading } from "./ui";
import { api, IS_MOCK } from "../lib/runtime";
import { copyText } from "../lib/clipboard";
import { centsToYuanInput, yuanInputToCents } from "../lib/parse-customer-text";
import { formatMoneyShort } from "../lib/format";
import { useCapabilities } from "../lib/hooks";
import {
  confirmationBlock,
  createQuoteConfirmation,
  quoteRecovery,
} from "../domain/quote/confirmation";
import { goTab, ROUTE_PATHS } from "../routes";

function diffValue(value: unknown, currency: Currency) {
  if (value && typeof value === "object" && "amount" in value && typeof value.amount === "number")
    return formatMoneyShort(value.amount, currency);
  return typeof value === "number" || typeof value === "string" ? String(value) : "未填写";
}

const units = { meter: "米", yard: "码", kilogram: "公斤", piece: "件" };

/** key=quoteId 由宿主保证，切换对象时不复用输入或成功回执。 */
export function QuoteReview({ quoteId }: { quoteId: string }) {
  const client = useQueryClient();
  const detail = useQuery({
    queryKey: ["mobile-quote", quoteId],
    queryFn: () => api.quote(quoteId),
    retry: false,
  });
  const basis = useQuery({
    queryKey: ["mobile-quote-basis", quoteId],
    queryFn: () => api.quoteBasis(quoteId),
    retry: false,
  });
  const capabilities = useCapabilities();
  const customerId = detail.data?.draft.customerId;
  const customer = useQuery({
    queryKey: ["mobile-quote-customer", customerId],
    queryFn: () => api.customer360(customerId ?? ""),
    enabled: !!customerId,
    retry: false,
  });
  const [prices, setPrices] = useState<string[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [result, setResult] = useState<string | null>(null);
  const [url, setUrl] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const lock = useRef(false);
  const confirm = useRef(createQuoteConfirmation());
  const data = detail.data;
  useEffect(() => {
    if (data)
      setPrices((current) =>
        data.draft.items.map(
          (line, index) => current[index] ?? centsToYuanInput(line.unitPrice.amount),
        ),
      );
  }, [data]);

  const refreshRelated = () => {
    // 刷新失败不把已成功的业务写入误报为失败。
    for (const key of [
      ["mobile-pending-quotes"],
      queryKeys.approvals,
      queryKeys.panorama,
      ["audit"],
    ])
      void client.invalidateQueries({ queryKey: key }).catch(() => undefined);
  };
  const run = async (action: () => Promise<void>) => {
    if (lock.current) return;
    lock.current = true;
    setBusy(true);
    setError(null);
    setResult(null);
    try {
      await action();
    } catch (caught) {
      setError(quoteRecovery(caught));
    } finally {
      lock.current = false;
      setBusy(false);
    }
  };
  const reload = () =>
    run(async () => {
      const updated = await api.quote(quoteId);
      void customer.refetch();
      client.setQueryData(["mobile-quote", quoteId], updated);
      await basis.refetch();
    });
  if (!data)
    return (
      <Card>
        {detail.isPending ? (
          <Loading label="正在加载报价…" />
        ) : (
          <View className="error-banner">{quoteRecovery(detail.error)}</View>
        )}
        <Button onClick={() => void reload()} disabled={busy}>
          重新读取报价
        </Button>
        <Button variant="ghost" onClick={() => goTab(ROUTE_PATHS.today)}>
          返回待办
        </Button>
      </Card>
    );

  const confirmed = data.status === "SENT" || data.status === "ACCEPTED";
  const blocked = confirmationBlock(data);
  const dirty = data.draft.items.some(
    (line, index) => yuanInputToCents(prices[index] ?? "") !== line.unitPrice.amount,
  );
  return (
    <View className="quote-review">
      {IS_MOCK && <View className="mock-banner">演示数据（Mock），未验证真实授权与审计</View>}
      <Card>
        <Badge tone={confirmed ? "accent" : "warn"}>
          {confirmed
            ? "已确认价格"
            : data.status === "DRAFT"
              ? "待确认"
              : `当前状态 ${data.status}`}
        </Badge>
        <View className="list-title">
          {data.quoteNumber ?? "报价核对"} · v{data.version}
        </View>
        <View className="list-title">
          {customer.data?.customer.name ??
            (customer.error ? "客户信息未读到，请刷新重试" : "客户信息加载中")}
        </View>
        <View className="tiny">报价 ID：{quoteId}</View>
        <Amount size="lg">{formatMoneyShort(data.draft.total.amount, data.draft.currency)}</Amount>
        {data.draft.items.map((line, index) => (
          <View key={`${line.fabricSampleId}-${index}`}>
            <Field label="样品 / 规格" value={line.description} />
            <Field label="数量" value={`${line.quantity.value} ${units[line.quantity.unit]}`} />
            <Field
              label="单价"
              value={formatMoneyShort(line.unitPrice.amount, data.draft.currency)}
            />
            {data.status === "DRAFT" && (
              <Input
                className="input"
                ariaLabel={`第${index + 1}行单价`}
                type="digit"
                value={prices[index] ?? ""}
                disabled={busy}
                onInput={(event) =>
                  setPrices((current) =>
                    current.map((price, i) => (i === index ? event.detail.value : price)),
                  )
                }
              />
            )}
          </View>
        ))}
        <Field
          label="有效期至"
          value={new Date(data.draft.expiresAt).toLocaleDateString("zh-CN")}
        />
        {data.baselineTotal && (
          <Field
            label="原稿金额"
            value={formatMoneyShort(data.baselineTotal.amount, data.draft.currency)}
          />
        )}
        {data.pendingDiff.map((diff, index) => (
          <View className="footnote" key={index}>
            {diff.label ?? "价格调整"}：{diffValue(diff.before, data.draft.currency)} →{" "}
            {diffValue(diff.after, data.draft.currency)}
          </View>
        ))}
        {confirmed && (
          <View className="footnote">
            {data.confirmedByName ?? "同事"} ·{" "}
            {data.confirmedAt ? new Date(data.confirmedAt).toLocaleString("zh-CN") : "历史确认"}
            。尚未代表客户收到。
          </View>
        )}
      </Card>
      <Card>
        <View className="list-title">报价依据</View>
        {basis.isPending ? (
          <Loading />
        ) : basis.error ? (
          <View className="error-banner">{quoteRecovery(basis.error)}</View>
        ) : (
          basis.data?.lines.map((line) => (
            <View key={line.lineIndex}>
              <Field
                label={line.sampleName}
                value={`成本底线 ${formatMoneyShort(line.sampleCostFloor.amount, basis.data.currency)} · 价格下限 ${formatMoneyShort(line.priceFloor.amount, basis.data.currency)}`}
              />
              <View className="footnote">
                毛利余量 {(line.marginBps / 100).toFixed(2)}% · 来源：{line.floorSource}
              </View>
            </View>
          ))
        )}
        {basis.data && (
          <Field
            label="最近成交"
            value={
              basis.data.lastDealUnitPrice
                ? formatMoneyShort(basis.data.lastDealUnitPrice.amount, basis.data.currency)
                : "暂无历史成交"
            }
          />
        )}
        {basis.data?.history.map((entry) => (
          <View className="footnote" key={entry.quoteId}>
            {entry.quoteNumber} · {entry.customerName} ·{" "}
            {formatMoneyShort(entry.unitPrice.amount, entry.unitPrice.currency)}
          </View>
        ))}
        <Button small variant="ghost" disabled={busy} onClick={() => void basis.refetch()}>
          刷新依据
        </Button>
      </Card>
      {customer.error && <View className="error-banner">{quoteRecovery(customer.error)}</View>}
      {error && <View className="error-banner">{error}</View>}
      {result && <View className="offline-banner">{result}</View>}
      {data.status === "DRAFT" && (
        <Card>
          {blocked && <View className="field-error">{blocked}</View>}
          {!capabilities.includes("quote.confirm") && (
            <View className="field-error">
              当前会话没有报价确认能力，请联系有权限的负责人核对此报价。
            </View>
          )}
          <View className="actions quote-confirm-actions">
            <Button
              variant="soft"
              disabled={busy || !dirty}
              onClick={() =>
                void run(async () => {
                  const lines = prices.map((price, lineIndex) => ({
                    lineIndex,
                    unitPrice: {
                      amount: yuanInputToCents(price) ?? 0,
                      currency: data.draft.currency,
                    },
                  }));
                  if (lines.some((line) => line.unitPrice.amount <= 0)) {
                    setError("单价须为大于 0 的金额，最多两位小数，请修改后保存。");
                    return;
                  }
                  await api.reviseItemQuote(quoteId, { baseVersion: data.version, lines });
                  const updated = await api.quote(quoteId);
                  client.setQueryData(["mobile-quote", quoteId], updated);
                  setPrices(
                    updated.draft.items.map((line) => centsToYuanInput(line.unitPrice.amount)),
                  );
                  void basis.refetch();
                  refreshRelated();
                  setResult("改价已保存，请核对新金额后确认价格。");
                })
              }
            >
              保存改价
            </Button>
            <Button
              loading={busy}
              disabled={
                busy ||
                !!blocked ||
                dirty ||
                !customer.data ||
                !capabilities.includes("quote.confirm")
              }
              onClick={() =>
                void run(async () => {
                  const receipt = await confirm.current(quoteId, data.version, (input) =>
                    api.confirmQuote(quoteId, input),
                  );
                  if (!receipt) return;
                  client.setQueryData<QuoteDetail>(["mobile-quote", quoteId], {
                    ...data,
                    status: receipt.status,
                    version: receipt.version ?? data.version,
                    confirmedByName: receipt.confirmedByName,
                    confirmedAt: receipt.confirmedAt,
                  });
                  refreshRelated();
                  setResult("价格已确认。可主动复制或生成分享链接，尚未发送给客户。");
                })
              }
            >
              确认价格
            </Button>
          </View>
          {dirty && <View className="footnote">先保存改价，再确认新价格。</View>}
        </Card>
      )}
      {confirmed && (
        <Card>
          <View className="actions">
            <Button
              disabled={busy}
              onClick={() =>
                void run(async () => {
                  const text = await api.quoteCopyText(quoteId);
                  if (!(await copyText(text.text))) {
                    setError("复制失败，请重试并允许剪贴板访问。");
                    return;
                  }
                  setResult("报价文本已复制，请自行粘贴给客户；尚未确认客户收到。");
                })
              }
            >
              复制报价文本
            </Button>
            <Button
              variant="soft"
              disabled={busy}
              onClick={() =>
                void run(async () => {
                  const share = await api.createQuoteShare({
                    quoteId,
                    expiresInDays: 14,
                    requirePhoneTail: true,
                    allowPdf: true,
                  });
                  setUrl(share.url);
                  setResult("分享链接已生成，请主动复制并转发；尚未发送。");
                })
              }
            >
              生成分享链接
            </Button>
          </View>
          {url && (
            <View>
              <View className="share-box">{url}</View>
              <Button
                disabled={busy}
                onClick={() =>
                  void run(async () => {
                    setResult(
                      (await copyText(url))
                        ? "链接已复制，请自行转发；不代表客户收到。"
                        : "复制失败，请重试。",
                    );
                  })
                }
              >
                复制链接
              </Button>
            </View>
          )}
        </Card>
      )}
      <View className="actions">
        <Button variant="ghost" disabled={busy} onClick={() => void reload()}>
          刷新报价（保留输入）
        </Button>
        <Button variant="ghost" onClick={() => goTab(ROUTE_PATHS.today)}>
          返回待办
        </Button>
      </View>
    </View>
  );
}
