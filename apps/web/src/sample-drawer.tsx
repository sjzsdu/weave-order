"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import type { FabricSample, Money, SampleImage, Unit } from "@weave-order/schema";
import { isSampleStatusAvailable, weightLabel, widthLabel } from "@weave-order/schema";
import { Badge, MoneyText, Spinner, cn } from "@weave-order/ui";
import { useApi } from "@/providers";
import { useCan } from "@/can";
import { canRetryImage, imageStatusBadges, thumbnailNote } from "@/sample-image-status";
import { SampleShipmentHistory } from "@/sample-shipments";
import { SampleFollowUp } from "@/sample-follow-up";
import { ApiErrorNotice } from "@/api-error-notice";
import styles from "./sample-drawer.module.css";

const UNIT_LABEL: Record<Unit, string> = {
  meter: "米",
  kilogram: "公斤",
  yard: "码",
  piece: "件",
};

/** 与底线差：同一币种才能相减；服务端不给成本底线时整列都不出现。 */
function floorDiff(
  tier: { unitPrice: Money },
  floor: Money | null | undefined,
): { text: string; below: boolean } | null {
  if (!floor || floor.currency !== tier.unitPrice.currency) return null;
  const diff = tier.unitPrice.amount - floor.amount;
  const symbol = tier.unitPrice.currency === "CNY" ? "¥" : `${tier.unitPrice.currency} `;
  const value = (Math.abs(diff) / 100).toFixed(2);
  return { text: `${diff >= 0 ? "+" : "−"}${symbol}${value}`, below: diff < 0 };
}

/**
 * 样品详情抽屉：大图轮播（按 sortOrder）、规格表、分档价、成本底线、建寄样单。
 * 「以图找样」只在样品图墙（列表）页提供，详情里不重复。
 *
 * 成本底线由服务端按角色裁剪，这里不再判断角色 —— 拿到 null 就显示「不可见 / 未设置」。
 */
export function SampleDrawer({
  sampleId,
  onClose,
  onEdit,
  onPrint,
  onCreateQuote,
  onAddToQuote,
  focusSignal,
}: {
  sampleId: string;
  onClose: () => void;
  onEdit: (sample: FabricSample) => void;
  onPrint?: (sampleId: string) => void;
  /** 以这个样品为起点新建报价单。 */
  onCreateQuote?: (sample: FabricSample) => void;
  /** 把这个样品加进客户已有的草稿报价单。 */
  onAddToQuote?: (sample: FabricSample) => void;
  /**
   * 聚焦信号：每次变化就把内容滚回顶部并把焦点移进抽屉。
   * 工具栏「样品详情」在抽屉已经开着时点一下，靠它产生可观测的效果（WAN-388）。
   */
  focusSignal?: number;
}) {
  const api = useApi();
  const queryClient = useQueryClient();
  const canReadAudit = useCan("audit.read.own");
  const [index, setIndex] = useState(0);
  const [shipmentOpen, setShipmentOpen] = useState(false);
  const [retryError, setRetryError] = useState<string | null>(null);
  // 第三态点击后给标题区一瞬描边，1.2s 后移除（WAN-394）。
  const [flash, setFlash] = useState(false);
  const flashTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const titleRef = useRef<HTMLHeadingElement>(null);
  const bodyRef = useRef<HTMLDivElement>(null);
  // 首次挂载不算「聚焦」：抽屉刚打开时不抢焦点，只有显式聚焦才动。
  const focusSeen = useRef(false);

  const detail = useQuery({
    queryKey: ["sample", sampleId],
    queryFn: () => api.getSample(sampleId),
  });
  const sample = detail.data;
  // 这个样品寄给过谁、到哪了。与图墙共用同一个批量接口（这里是单样品）。
  const shipments = useQuery({
    queryKey: ["sample-shipments", "by-samples", [sampleId]],
    queryFn: () => api.listSampleShipments({ sampleIds: [sampleId] }),
    staleTime: 30_000,
  });
  // 跟进：这块面料还挂在哪些事项上（契约里「跟进」落在事项上）。
  const relatedItems = useQuery({
    queryKey: ["items", "by-sample", sampleId],
    queryFn: () => api.listItems({ sampleId, limit: 10 }),
    staleTime: 30_000,
  });

  useEffect(() => {
    setIndex(0);
    setShipmentOpen(false);
    setRetryError(null);
    // 切换样品时不能把上一个样品的描边带过去。
    setFlash(false);
    if (flashTimer.current) clearTimeout(flashTimer.current);
    flashTimer.current = null;
  }, [sampleId]);

  // 聚焦：内容滚回顶部，焦点移进抽屉标题，并给标题区一瞬描边（键盘与读屏都能落到抽屉里）。
  useEffect(() => {
    if (!focusSeen.current) {
      focusSeen.current = true;
      return;
    }
    if (bodyRef.current) bodyRef.current.scrollTop = 0;
    titleRef.current?.focus({ preventScroll: true });
    setFlash(true);
    if (flashTimer.current) clearTimeout(flashTimer.current);
    flashTimer.current = setTimeout(() => {
      setFlash(false);
      flashTimer.current = null;
    }, 1200);
  }, [focusSignal]);

  // 卸载时清掉计时器，别让已关抽屉的 setState 落到旧实例上。
  useEffect(() => {
    return () => {
      if (flashTimer.current) clearTimeout(flashTimer.current);
    };
  }, []);

  // 非模态抽屉不再「点遮罩关闭」，Esc 补上等价的退出路径（WAN-394）。
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") onClose();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose]);

  const archive = useMutation({
    mutationFn: () => api.archiveSample(sampleId),
    onSuccess: async () => {
      await queryClient.invalidateQueries({ queryKey: ["samples"] });
      await queryClient.invalidateQueries({ queryKey: ["sample", sampleId] });
      onClose();
    },
  });

  // 重试是同步动作：服务端跑完缩略图派生 / 向量索引才返回整份样品，
  // 因此这里直接把新读模型写回缓存，徽标立即反映真实结果。
  const retry = useMutation({
    mutationFn: (imageId: string) => api.retrySampleImage(sampleId, imageId),
    onMutate: () => setRetryError(null),
    onSuccess: (updated) => {
      queryClient.setQueryData(["sample", sampleId], updated);
      void queryClient.invalidateQueries({ queryKey: ["samples"] });
    },
    onError: (error) => {
      setRetryError(error instanceof Error ? error.message : "重试失败");
    },
  });

  const images = sample?.images ?? [];
  const current = images[Math.min(index, Math.max(images.length - 1, 0))] ?? null;
  const statusText = !sample
    ? null
    : sample.status === "DRAFT"
      ? "草稿待确认"
      : isSampleStatusAvailable(sample.status)
        ? "在售"
        : "已归档";
  const statusTone = !sample
    ? "neutral"
    : sample.status === "DRAFT"
      ? "draft"
      : isSampleStatusAvailable(sample.status)
        ? "ok"
        : "neutral";

  return (
    <aside className={styles.drawer} aria-label="样品详情">
      <header className={cn(styles.head, flash ? styles.headFlash : "")}>
        <div className={styles.headMain}>
          <h2
            className={styles.headCode}
            ref={titleRef}
            tabIndex={-1}
            data-testid="sample-drawer-title"
          >
            {sample?.code ?? sampleId}
          </h2>
          <div className={styles.headSub}>
            {[sample?.name, sample?.category, sample?.color].filter(Boolean).join(" · ") ||
              "尚未填写品名"}
          </div>
          <div className={styles.headBadges}>
            {statusText ? <span className={`wx-badge ${statusTone}`}>{statusText}</span> : null}
            <span className="wx-tag">编号写入后不变</span>
          </div>
        </div>
        <button type="button" className={styles.closeBtn} aria-label="关闭" onClick={onClose}>
          ×
        </button>
      </header>

      {detail.isLoading && <Spinner label="正在读取样品…" />}
      {detail.isError && (
        <div style={{ padding: "16px" }}>
          <ApiErrorNotice
            error={detail.error}
            fallbackTitle="读取样品失败"
            onRetry={() => void detail.refetch()}
            retrying={detail.isFetching}
          />
        </div>
      )}

      {sample && (
        <>
          <div className={styles.body} ref={bodyRef} data-testid="sample-drawer-body">
            {/* 关键规格速览：点进抽屉首屏就能读到这四项，不必滚过整张主图（WAN-402）。 */}
            <section className={styles.specPeek} data-testid="sample-spec-peek">
              <div className={styles.specPeekHead}>
                <span>规格速览</span>
                <span className={styles.specPeekMore}>下方「规格字段」有全部 12 项</span>
              </div>
              <dl className={styles.specPeekGrid}>
                <div>
                  <dt>成分</dt>
                  <dd>{sample.composition || "—"}</dd>
                </div>
                <div>
                  <dt>克重</dt>
                  <dd>{weightLabel(sample.weight) ?? "未填"}</dd>
                </div>
                <div>
                  <dt>门幅</dt>
                  <dd>{widthLabel(sample.width) ?? "未填"}</dd>
                </div>
                <div>
                  <dt>成本底线</dt>
                  <dd>
                    <MoneyText money={sample.costFloor} size="sm" />
                  </dd>
                </div>
              </dl>
            </section>

            {/* 图片 */}
            <section className={styles.section}>
              <div className={styles.secTitle}>
                <span className={styles.secLabel}>图片 {images.length} / 20</span>
                <span className={styles.secNote}>主图唯一</span>
              </div>
              {current ? (
                <>
                  <img
                    src={current.detailUrl ?? current.url}
                    alt={`${sample.name} 第 ${index + 1} 张`}
                    className={styles.mainImg}
                  />
                  <ImageStatusPanel
                    image={current}
                    retrying={retry.isPending}
                    retryError={retryError}
                    onRetry={() => retry.mutate(current.id)}
                  />
                  {images.length > 1 && (
                    <div className={styles.thumbs}>
                      {images.map((image, position) => {
                        const note = thumbnailNote(image);
                        return (
                          <button
                            key={image.id}
                            type="button"
                            onClick={() => setIndex(position)}
                            className={cn(
                              styles.thumb,
                              position === index ? styles.thumbPrimary : "",
                            )}
                          >
                            <img
                              src={image.thumbUrl ?? image.url}
                              alt={`${sample.name} 缩略图 ${position + 1}`}
                              loading="lazy"
                            />
                            {image.isPrimary ? (
                              <span className={styles.primaryTag}>主图</span>
                            ) : null}
                            {note ? (
                              <span
                                title={
                                  note.tone === "danger"
                                    ? ((image.indexStatus === "failed"
                                        ? image.indexError
                                        : image.thumbError) ?? note.label)
                                    : note.label
                                }
                                className={cn(
                                  styles.thumbNote,
                                  note.tone === "danger"
                                    ? styles.thumbNoteDanger
                                    : styles.thumbNoteWarn,
                                )}
                              >
                                {note.label}
                              </span>
                            ) : null}
                          </button>
                        );
                      })}
                    </div>
                  )}
                </>
              ) : (
                <div className={styles.emptyImg}>
                  <span>待补图</span>
                  <button
                    type="button"
                    className="wx-btn small secondary"
                    onClick={() => onEdit(sample)}
                    title="打开样品编辑，选择图片上传"
                    aria-label="补图（打开样品编辑）"
                  >
                    补图
                  </button>
                </div>
              )}
            </section>

            {/* 规格字段 */}
            <section className={styles.section}>
              <div className={styles.secTitle}>
                <span className={styles.secLabel}>规格字段</span>
              </div>
              <table className={styles.specTable}>
                <tbody>
                  <Row label="编码" value={sample.code} />
                  <Row label="品名" value={sample.name} />
                  <Row label="成分" value={sample.composition ?? "—"} />
                  <Row label="品类" value={sample.category ?? "—"} />
                  <Row label="颜色" value={sample.color ?? "—"} />
                  <Row label="克重" value={weightLabel(sample.weight) ?? "克重未填"} />
                  <Row label="门幅" value={widthLabel(sample.width) ?? "门幅未填"} />
                  <Row label="单位" value={UNIT_LABEL[sample.unit]} />
                  <Row
                    label="状态"
                    value={
                      <Badge tone={isSampleStatusAvailable(sample.status) ? "info" : "neutral"}>
                        {sample.status === "DRAFT"
                          ? "草稿"
                          : isSampleStatusAvailable(sample.status)
                            ? "在售"
                            : "已归档"}
                      </Badge>
                    }
                  />
                  <Row label="成本底线" value={<MoneyText money={sample.costFloor} />} />
                  <Row
                    label="创建时间"
                    value={new Date(sample.createdAt).toLocaleString("zh-CN")}
                  />
                  <Row label="图片" value={`${images.length} 张`} />
                </tbody>
              </table>
            </section>

            {/* 价格阶梯 */}
            {(sample.priceTiers ?? []).length > 0 && (
              <section className={styles.section}>
                <div className={styles.secTitle}>
                  <span className={styles.secLabel}>价格阶梯</span>
                  <span className={styles.secNote}>按起订量升序 · 最多 10 档</span>
                </div>
                <table className={styles.priceTable}>
                  <thead>
                    <tr>
                      <th>起订量</th>
                      <th className={styles.tRight}>单价</th>
                      {sample.costFloor ? <th className={styles.tRight}>与底线差</th> : null}
                    </tr>
                  </thead>
                  <tbody>
                    {(sample.priceTiers ?? []).map((tier) => {
                      const diff = floorDiff(tier, sample.costFloor);
                      return (
                        <tr key={tier.minQuantity}>
                          <td className={styles.mono}>
                            ≥ {tier.minQuantity} {UNIT_LABEL[sample.unit]}
                          </td>
                          <td className={cn(styles.tRight, styles.mono)}>
                            <MoneyText money={tier.unitPrice} />
                            <span>/{UNIT_LABEL[sample.unit]}</span>
                          </td>
                          {sample.costFloor ? (
                            <td
                              className={cn(
                                styles.tRight,
                                styles.mono,
                                diff?.below ? styles.diffBelow : styles.diff,
                              )}
                            >
                              {diff ? diff.text : "—"}
                            </td>
                          ) : null}
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </section>
            )}

            {/* 寄样记录（标题由共享组件自己渲染，避免出现两个同名标题） */}
            <section className={styles.section}>
              <div className={styles.shipmentWrap}>
                <SampleShipmentHistory
                  shipments={shipments.data}
                  loading={shipments.isLoading}
                  error={
                    shipments.isError
                      ? shipments.error instanceof Error
                        ? `寄样记录读取失败：${shipments.error.message}`
                        : "寄样记录读取失败"
                      : null
                  }
                />
              </div>
            </section>

            {/* 跟进：这块面料在办的事项 + 操作记录入口（WAN-383） */}
            <section className={styles.section}>
              <SampleFollowUp
                items={relatedItems.data?.items.map((detailItem) => ({
                  id: detailItem.item.id,
                  status: detailItem.item.status,
                  customerName: detailItem.customer?.name ?? null,
                  quantityMilli: detailItem.item.quantityMilli,
                  unit: detailItem.item.unit,
                  currentStage: detailItem.item.currentStage,
                  nextAction: detailItem.item.nextAction,
                  updatedAt: detailItem.item.updatedAt,
                }))}
                loading={relatedItems.isLoading}
                error={relatedItems.isError ? "关联事项读取失败，可以重试。" : null}
                onRetry={() => void relatedItems.refetch()}
                auditHref={
                  canReadAudit
                    ? // 用样品 ID 过滤：审计里样品的对象名是品名，编号不一定出现；
                      // 对象 ID 才是每条样品审计都带的锚点。
                      `/logs?entityType=sample&keyword=${encodeURIComponent(sample.id)}`
                    : undefined
                }
              />
            </section>

            {shipmentOpen && <ShipmentForm sample={sample} />}

            <p className={styles.facts}>
              <b>规则：</b>每个样品最多 20 张图片，主图唯一；编号创建后不变且 ≤ 32 字节
              （二维码依赖）；归档不提供恢复入口，历史单据仍可引用。
            </p>
          </div>

          {/* 底部动作条 */}
          <div className={styles.foot}>
            {isSampleStatusAvailable(sample.status) ? (
              <button
                type="button"
                className={styles.dangerGhost}
                onClick={() => {
                  if (
                    window.confirm(
                      `归档样品「${sample.name}」？归档后默认不出现在图墙，且界面不提供恢复入口（历史单据仍可引用）。`,
                    )
                  ) {
                    archive.mutate();
                  }
                }}
                disabled={archive.isPending}
              >
                归档
              </button>
            ) : null}
            <button type="button" className="wx-btn small secondary" onClick={() => onEdit(sample)}>
              编辑
            </button>
            <button
              type="button"
              className="wx-btn small secondary"
              onClick={() => setShipmentOpen((open) => !open)}
            >
              建寄样单
            </button>
            <button
              type="button"
              className="wx-btn small secondary"
              onClick={() => onPrint?.(sampleId)}
            >
              打印标签
            </button>
            {onCreateQuote ? (
              <button
                type="button"
                className="wx-btn small primary"
                onClick={() => onCreateQuote(sample)}
              >
                新建报价单
              </button>
            ) : null}
            {onAddToQuote ? (
              <button
                type="button"
                className="wx-btn small secondary"
                onClick={() => onAddToQuote(sample)}
              >
                加入草稿报价单
              </button>
            ) : null}
          </div>
        </>
      )}
    </aside>
  );
}

/**
 * 当前大图的处理状态：只说事实（索引中 / 索引失败 / 缩略图失败），
 * 失败时把服务端落库的原因原样显示，并给一个真正会重跑的「重试」。
 */
function ImageStatusPanel({
  image,
  retrying,
  retryError,
  onRetry,
}: {
  image: SampleImage;
  retrying: boolean;
  retryError: string | null;
  onRetry: () => void;
}) {
  const badges = imageStatusBadges(image);
  return (
    <div data-testid="image-status" className={styles.statusRow}>
      {badges.length === 0 ? (
        <span className={styles.statusText}>索引与缩略图都已就绪</span>
      ) : (
        badges.map((badge) => (
          <Badge key={badge.key} tone={badge.tone}>
            {badge.label}
          </Badge>
        ))
      )}
      {canRetryImage(image) && (
        <button
          type="button"
          data-testid="image-retry"
          className="wx-btn tiny secondary"
          onClick={onRetry}
          disabled={retrying}
        >
          {retrying ? "重试中…" : "重试"}
        </button>
      )}
      {badges
        .filter((badge) => badge.reason)
        .map((badge) => (
          <p key={badge.key} className={styles.statusError}>
            {badge.label}：{badge.reason}
          </p>
        ))}
      {retryError ? <p className={styles.statusError}>{retryError}</p> : null}
    </div>
  );
}

function Row({ label, value }: { label: string; value: React.ReactNode }) {
  return (
    <tr>
      <td>{label}</td>
      <td className={styles.specValue}>{value}</td>
    </tr>
  );
}

/** 建寄样单只产出 DRAFT：确认统一在工作台「等你决定」由人拍板。 */
function ShipmentForm({ sample }: { sample: FabricSample }) {
  const api = useApi();
  const queryClient = useQueryClient();
  const customers = useQuery({ queryKey: ["customers", 50], queryFn: () => api.listCustomers(50) });
  const [customerId, setCustomerId] = useState("");
  const [quantity, setQuantity] = useState("1");
  const [status, setStatus] = useState<{ tone: "ok" | "error"; message: string } | null>(null);
  const create = useMutation({
    mutationFn: async () => {
      const value = Number(quantity);
      if (!Number.isFinite(value) || value <= 0) throw new Error("数量要大于 0");
      if (!customerId) throw new Error("先选客户");
      return api.createSampleShipment({
        customerId,
        items: [{ sampleId: sample.id, quantity: { value, unit: sample.unit } }],
      });
    },
    onSuccess: (result) => {
      if (!result.ok) {
        setStatus({ tone: "error", message: result.error.message });
        return;
      }
      // 抽屉里的寄样记录和图墙徽标都要跟着多出这一张草稿。
      void queryClient.invalidateQueries({ queryKey: ["sample-shipments"] });
      setStatus({
        tone: "ok",
        message: `已建寄样单草稿（${result.data.shipment.id.slice(0, 8)}…）。草稿确认后才算寄出。`,
      });
    },
    onError: (error) => {
      setStatus({ tone: "error", message: error instanceof Error ? error.message : "建单失败" });
    },
  });

  const customerList = useMemo(() => customers.data ?? [], [customers.data]);

  return (
    <section className={styles.shipmentForm}>
      <p className={styles.shipmentTitle}>建寄样单（草稿）</p>
      <div className={styles.shipmentRow}>
        <select
          className={`wx-input ${styles.shipmentSelect}`}
          value={customerId}
          onChange={(event) => setCustomerId(event.target.value)}
          aria-label="客户"
        >
          <option value="">选择客户</option>
          {customerList.map((customer) => (
            <option key={customer.id} value={customer.id}>
              {customer.name}（{customer.code}）
            </option>
          ))}
        </select>
        <input
          className={`wx-input ${styles.shipmentQty}`}
          inputMode="decimal"
          value={quantity}
          onChange={(event) => setQuantity(event.target.value)}
          aria-label="数量"
        />
        <span className={styles.shipmentUnit}>{UNIT_LABEL[sample.unit]}</span>
        <button
          type="button"
          className="wx-btn small primary"
          onClick={() => create.mutate()}
          disabled={create.isPending}
        >
          {create.isPending ? "创建中…" : "创建草稿"}
        </button>
      </div>
      {status ? (
        <p
          className={cn(
            styles.shipmentStatus,
            status.tone === "ok" ? styles.shipmentOk : styles.shipmentError,
          )}
        >
          {status.message}
        </p>
      ) : null}
    </section>
  );
}
