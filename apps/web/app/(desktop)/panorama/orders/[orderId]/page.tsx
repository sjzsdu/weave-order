"use client";

import Link from "next/link";
import { useParams } from "next/navigation";
import type { Shipment, Unit } from "@weave-order/schema";
import { useOrderWorkbench } from "@weave-order/core";
import { EmptyState, MoneyText, Spinner } from "@weave-order/ui";
import { useApi } from "@/providers";
import { useCan } from "@/can";
import { STATUS_LABEL, relativeTime } from "@/format";
import styles from "./order-progress.module.css";

/**
 * S-003 订单分批发货进度。
 *
 * 视觉基线冻结在 .final-state/ui/mockups/web/s-003-order-progress：
 * 订单头 → 数量概览 → 行级进度 / 数量口径 / 订单摘要 → 发货单 / 数量语义 / 异常。
 * 本屏只读：数量来自 useOrderWorkbench 的服务端一致快照，写操作全部回到 /shipping。
 */

const SHIPMENT_STATUS_LABEL: Record<Shipment["status"], string> = {
  DRAFT: "草稿",
  PACKED: "已装箱",
  SHIPPED: "已发货",
  DELIVERED: "已签收",
  CANCELLED: "已取消",
};

const quantityFormat = new Intl.NumberFormat("zh-CN", { maximumFractionDigits: 3 });

/** 与其它业务组件一致的单位中文名；未知单位原样回显。 */
const UNIT_LABEL: Record<Unit, string> = {
  meter: "米",
  kilogram: "公斤",
  yard: "码",
  piece: "件",
};

function unitLabel(unit: Unit | null | undefined): string {
  if (!unit) return "—";
  return UNIT_LABEL[unit] ?? unit;
}

function roundMilli(value: number): number {
  return Math.round(value * 1000) / 1000;
}

function pad2(value: number): string {
  return String(value).padStart(2, "0");
}

/** 效果图里的快照时间：MM-DD HH:mm。 */
function stamp(iso: string | null | undefined): string {
  if (!iso) return "—";
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return "—";
  return `${pad2(date.getMonth() + 1)}-${pad2(date.getDate())} ${pad2(date.getHours())}:${pad2(date.getMinutes())}`;
}

function dateOnly(iso: string | null | undefined): string {
  if (!iso) return "未定";
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return "未定";
  return `${date.getFullYear()}-${pad2(date.getMonth() + 1)}-${pad2(date.getDate())}`;
}

function num(value: number): string {
  return quantityFormat.format(roundMilli(value));
}

/** 一张发货单的按单位合计：不跨单位相加。 */
function shipmentQuantity(shipment: Shipment): string {
  const byUnit = new Map<Unit, number>();
  for (const item of shipment.items) {
    byUnit.set(
      item.quantity.unit,
      roundMilli((byUnit.get(item.quantity.unit) ?? 0) + item.quantity.value),
    );
  }
  return [...byUnit]
    .map(([unit, value]) => `${num(value)} ${unitLabel(unit)}`)
    .join(" + ");
}

export default function OrderDetailPage() {
  const params = useParams<{ orderId: string }>();
  const orderId = params?.orderId ?? null;
  const api = useApi();
  const canWrite = useCan("shipment.write");
  const workbench = useOrderWorkbench(api, orderId);

  if (workbench.isLoading) return <Spinner label="正在读取订单…" />;
  if (workbench.isError || !workbench.data) {
    return (
      <EmptyState
        title="找不到这张订单"
        description={workbench.error instanceof Error ? workbench.error.message : "请从订单列表重新进入"}
        actions={
          <Link href="/panorama/orders" className="wx-link-btn">
            回订单列表
          </Link>
        }
      />
    );
  }

  const { order, customer, quote, shipments, sampleShipments } = workbench.data;
  const shippingHref = `/shipping/${order.id}`;

  // 按订单行的单位归集：不跨单位合计。内核建单时强制发货行单位与订单行一致，
  // 这里再挡一层历史脏数据，避免把 kilogram 累加进 meter。
  const unitByItem = new Map(order.items.map((item) => [item.id, item.quantity.unit]));
  const shipmentTotals = new Map<string, { shipped: number; occupied: number }>();
  for (const shipment of shipments) {
    if (shipment.status === "CANCELLED") continue;
    const bucket =
      shipment.status === "SHIPPED" || shipment.status === "DELIVERED" ? "shipped" : "occupied";
    for (const item of shipment.items) {
      if (unitByItem.get(item.orderItemId) !== item.quantity.unit) continue;
      const current = shipmentTotals.get(item.orderItemId) ?? { shipped: 0, occupied: 0 };
      current[bucket] = roundMilli(current[bucket] + item.quantity.value);
      shipmentTotals.set(item.orderItemId, current);
    }
  }

  const lines = order.items.map((item, index) => {
    const totals = shipmentTotals.get(item.id) ?? { shipped: 0, occupied: 0 };
    const ordered = roundMilli(item.quantity.value);
    const shipped = roundMilli(totals.shipped);
    const occupied = roundMilli(totals.occupied);
    const unshipped = roundMilli(ordered - shipped);
    const canCreate = roundMilli(ordered - shipped - occupied);
    const exact = shipped === ordered;
    const pct = exact ? 100 : Math.max(0, Math.min(99, Math.floor((shipped / ordered) * 100) || 0));
    return { item, index, ordered, shipped, occupied, unshipped, canCreate, pct };
  });

  const units = [...new Set(order.items.map((item) => item.quantity.unit))];
  const singleUnit = units.length === 1 ? units[0] : null;
  const orderedTotal = roundMilli(lines.reduce((sum, line) => sum + line.ordered, 0));
  const shippedTotal = roundMilli(lines.reduce((sum, line) => sum + line.shipped, 0));
  const occupiedTotal = roundMilli(lines.reduce((sum, line) => sum + line.occupied, 0));
  const unshippedTotal = roundMilli(lines.reduce((sum, line) => sum + line.unshipped, 0));
  const full = lines.every((line) => line.shipped === line.ordered && line.occupied === 0);
  const anyCanCreate = lines.some((line) => line.canCreate > 0);
  const overLines = lines.filter((line) => line.unshipped < 0);
  const stage = full ? "全部实发" : shippedTotal > 0 ? "部分发货" : "待发货";
  const orderCancelled = order.status === "CANCELLED";

  return (
    <div>
      <div className={`wx-pagehead ${styles.pagehead}`}>
        <div className="wx-ph-left">
          <div className={`wx-eyebrow ${styles.eyebrow}`}>订单 · 分批发货进度</div>
          <div className="wx-title-row">
            <h1>{customer.name}</h1>
            {orderCancelled ? (
              <span className={`${styles.pageBadge} ${styles.badgeCancel}`}>订单已取消</span>
            ) : full ? (
              <span className={`${styles.pageBadge} ${styles.badgeFull}`}>全部实发</span>
            ) : (
              <span className={`${styles.pageBadge} ${styles.badgePartial}`}>{stage}</span>
            )}
            {!canWrite && <span className={`${styles.pageBadge} ${styles.badgeReadonly}`}>只读</span>}
          </div>
          <div className={`wx-ph-meta ${styles.meta}`}>
            <span>
              订单 <span className="wx-mono">{order.code}</span>
            </span>
            <span className="sep">·</span>
            <span>客户 {customer.name}</span>
            <span className="sep">·</span>
            <span>
              阶段 <span>{stage}</span>
            </span>
            <span className="sep">·</span>
            <span>{STATUS_LABEL[order.status] ?? order.status}</span>
          </div>
        </div>

        <div className="wx-ph-actions">
          <button
            type="button"
            className="wx-btn ghost"
            onClick={() => void workbench.refetch()}
            disabled={workbench.isFetching}
          >
            <svg width="14" height="14" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.5">
              <path d="M13.2 8a5.2 5.2 0 1 1-1.5-3.7" />
              <path d="M13.4 2.6v2.8h-2.8" />
            </svg>
            {workbench.isFetching ? "刷新中…" : "刷新快照"}
          </button>
          {canWrite && anyCanCreate ? (
            <Link href={shippingHref} className="wx-btn primary">
              安排发货
            </Link>
          ) : (
            <button
              type="button"
              className="wx-btn primary"
              disabled
              title={
                !canWrite
                  ? "当前角色没有发货写权限"
                  : "每行已无可建量，先去发货页核对或作废草稿"
              }
            >
              安排发货
            </button>
          )}
        </div>
      </div>

      {!canWrite && (
        <div className={`wx-notice amber ${styles.noticeBar}`}>
          <svg width="14" height="14" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.5">
            <rect x="3.4" y="7" width="9.2" height="6.4" rx="1.4" />
            <path d="M5.6 7V5.4a2.4 2.4 0 0 1 4.8 0V7" />
          </svg>
          <span>
            当前角色只读 · 无发货写权限
            <span className={styles.noticeMono}>可查看进度与发货单</span>
          </span>
        </div>
      )}

      <section className={styles.stats} aria-label="数量概览">
        <div className={styles.stat}>
          <div className={styles.k}>订购</div>
          <div className={styles.v}>
            <b>{singleUnit ? num(orderedTotal) : "—"}</b>
            <span className={styles.u}>{singleUnit ? unitLabel(singleUnit) : "多单位"}</span>
          </div>
          <div className={styles.sub}>{singleUnit ? "订单行合计 · 单一单位" : "多单位不合计 · 按行查看"}</div>
        </div>
        <div className={`${styles.stat} ${styles.statFill}`}>
          <div className={styles.k}>实发</div>
          <div className={styles.v}>
            <b>{singleUnit ? num(shippedTotal) : "—"}</b>
            <span className={styles.u}>{singleUnit ? unitLabel(singleUnit) : "多单位"}</span>
          </div>
          <div className={styles.sub}>SHIPPED / DELIVERED</div>
        </div>
        <div className={`${styles.stat} ${styles.statHold}`}>
          <div className={styles.k}>占用</div>
          <div className={styles.v}>
            <b>{singleUnit ? num(occupiedTotal) : "—"}</b>
            <span className={styles.u}>{singleUnit ? unitLabel(singleUnit) : "多单位"}</span>
          </div>
          <div className={styles.sub}>DRAFT / PACKED 占用未发</div>
        </div>
        <div className={styles.stat}>
          <div className={styles.k}>未发</div>
          <div className={styles.v}>
            <b>{singleUnit ? num(unshippedTotal) : "—"}</b>
            <span className={styles.u}>{singleUnit ? unitLabel(singleUnit) : "多单位"}</span>
          </div>
          <div className={styles.sub}>订购 Q − 实发 S</div>
        </div>
      </section>

      <p className={styles.snapshotNote}>
        <svg width="12" height="12" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.4">
          <circle cx="8" cy="8" r="6.2" />
          <path d="M8 7.2v3.6M8 5.2v.2" />
        </svg>
        数量来自服务端一致快照，UI 不自算权威值
      </p>

      <div className={styles.content}>
        <div className={styles.col}>
          <section className="wx-card">
            <div className={`wx-card-head ${styles.cardHead}`}>
              <h2>订单行进度</h2>
              <span className="sub">{order.code}</span>
              <span className="right">
                <span>
                  按行按单位 · 快照 <span className={styles.mono}>{stamp(order.updatedAt)}</span>
                </span>
              </span>
            </div>

            <div className={styles.linesScroll}>
              <div className={styles.lines}>
                <div className={styles.linesHead}>
                  <span>订单行</span>
                  <span>订购 Q</span>
                  <span>实发 S</span>
                  <span>占用 R</span>
                  <span>未发 Q−S</span>
                  <span>可新建 Q−S−R</span>
                  <span className={styles.lhProg}>进度</span>
                  <span>操作</span>
                </div>

                {lines.map((line) => {
                  const over = line.unshipped < 0;
                  return (
                    <div key={line.item.id} className={styles.trow}>
                      <div className={styles.lineName}>
                        <b>{line.item.description}</b>
                        <span>
                          行 <span className={styles.mono}>{line.index + 1}</span> · 单位{" "}
                          {unitLabel(line.item.quantity.unit)}
                        </span>
                      </div>
                      <div className={styles.num}>
                        {num(line.ordered)}
                        <span className={styles.u}>{unitLabel(line.item.quantity.unit)}</span>
                      </div>
                      <div className={styles.num}>
                        {num(line.shipped)}
                        <span className={styles.u}>{unitLabel(line.item.quantity.unit)}</span>
                      </div>
                      <div className={`${styles.num} ${line.occupied === 0 ? styles.numZero : ""}`}>
                        {num(line.occupied)}
                        <span className={styles.u}>{unitLabel(line.item.quantity.unit)}</span>
                      </div>
                      <div className={`${styles.num} ${over ? styles.numNeg : line.unshipped === 0 ? styles.numZero : ""}`}>
                        {num(line.unshipped)}
                        <span className={styles.u}>{unitLabel(line.item.quantity.unit)}</span>
                      </div>
                      <div className={`${styles.num} ${over ? styles.numNeg : line.canCreate === 0 ? styles.numZero : ""}`}>
                        {num(line.canCreate)}
                        <span className={styles.u}>{unitLabel(line.item.quantity.unit)}</span>
                      </div>
                      <div className={styles.progCell}>
                        <div className={styles.prog}>
                          <i
                            className={over ? styles.progDanger : line.pct === 0 ? styles.progZero : ""}
                            style={{ width: `${line.pct}%` }}
                          />
                        </div>
                        <div className={styles.progMeta}>
                          <span className={styles.pct}>{line.pct}%</span>
                          {over ? (
                            <span className={styles.flag}>
                              超发 {num(-line.unshipped)} {unitLabel(line.item.quantity.unit)}
                            </span>
                          ) : null}
                        </div>
                      </div>
                      <div className={styles.rowAct}>
                        {over ? (
                          <Link href={shippingHref} className={`wx-btn tiny ${styles.miniDanger}`}>
                            核对
                          </Link>
                        ) : line.canCreate > 0 ? (
                          canWrite ? (
                            <Link href={shippingHref} className="wx-btn tiny primary">
                              安排发货
                            </Link>
                          ) : (
                            <button
                              type="button"
                              className="wx-btn tiny primary"
                              disabled
                              title="当前角色没有发货写权限"
                            >
                              安排发货
                            </button>
                          )
                        ) : (
                          <Link href={shippingHref} className="wx-btn tiny secondary">
                            查看
                          </Link>
                        )}
                      </div>
                    </div>
                  );
                })}
              </div>
            </div>

            <div className={styles.tableFoot}>
              <span className={styles.legend}>
                <span>
                  <i className={styles.dotMoss} />
                  正常
                </span>
                <span>
                  <i className={styles.dotDanger} />
                  超发 / 负值
                </span>
              </span>
              <span>
                进度按行按单位 · 异常不截零、不伪装 <span className={styles.mono}>100%</span>
              </span>
            </div>
          </section>

          <section className="wx-card">
            <div className={`wx-card-head ${styles.sideHead}`}>
              <h2>数量口径</h2>
              <span className="right">按行按单位</span>
            </div>
            <div className={`wx-card-body ${styles.sideBody}`}>
              <div className={styles.calc}>
                <div className={styles.calcRow}>
                  <span className={styles.calcK}>未发</span>
                  <span className={styles.calcF}>= 订购 Q − 实发 S</span>
                </div>
                <div className={styles.calcRow}>
                  <span className={styles.calcK}>可新建</span>
                  <span className={styles.calcF}>= 订购 Q − 实发 S − 占用 R</span>
                </div>
                {lines[0] ? (
                  <div className={styles.calcEx}>
                    行 <span className={styles.mono}>{lines[0].index + 1}</span> ·{" "}
                    <span className={styles.mono}>
                      {num(lines[0].ordered)} − {num(lines[0].shipped)} = {num(lines[0].unshipped)}
                    </span>{" "}
                    未发；
                    <span className={styles.mono}>
                      {num(lines[0].ordered)} − {num(lines[0].shipped)} − {num(lines[0].occupied)} ={" "}
                      {num(lines[0].canCreate)}
                    </span>{" "}
                    可建
                  </div>
                ) : null}
                <div className={styles.calcNote}>
                  千分之一单位，不跨单位合计；
                  <span className={styles.mono}>S + R</span> 不算实发。
                </div>
              </div>
            </div>
          </section>

          <section className="wx-card">
            <div className={`wx-card-head ${styles.sideHead}`}>
              <h2>订单摘要</h2>
              <span className="right">
                <Link href="/panorama/receivables" className="wx-link-btn">
                  查看应收
                </Link>
              </span>
            </div>
            <div className={`wx-card-body ${styles.sideBody}`}>
              <div className={styles.summaryGrid}>
                <div>
                  <div className={styles.summaryK}>客户</div>
                  <div className={styles.summaryV}>{customer.name}</div>
                </div>
                <div>
                  <div className={styles.summaryK}>交期</div>
                  <div className={`${styles.summaryV} ${styles.summaryMono}`}>{dateOnly(order.dueDate)}</div>
                </div>
                <div>
                  <div className={styles.summaryK}>联系人</div>
                  <div className={styles.summaryV}>{customer.contactName ?? "未填"}</div>
                </div>
                <div>
                  <div className={styles.summaryK}>币种</div>
                  <div className={`${styles.summaryV} ${styles.summaryMono}`}>{order.currency}</div>
                </div>
              </div>
              <div className={styles.moneyLine}>
                <span>订单金额</span>
                <MoneyText money={order.total} size="sm" />
              </div>
              <div className={styles.summaryNote}>
                订单只读；阶段由内核推进，不在本屏推导 <span className={styles.mono}>COMPLETED</span> 或送达。
              </div>
            </div>
          </section>

          <section className="wx-card">
            <div className={`wx-card-head ${styles.sideHead}`}>
              <h2>关联单据</h2>
              <span className="right">报价 / 寄样</span>
            </div>
            <div className={`wx-card-body ${styles.sideBody}`}>
              <div className={styles.relatedGrid}>
                <div className={styles.relatedBlock}>
                  <div className={styles.relatedTitle}>关联报价</div>
                  {quote ? (
                    <>
                      <div className={styles.relatedRow}>
                        <span className={styles.mono}>{quote.id.slice(0, 8)}</span>
                        <span>{STATUS_LABEL[quote.status] ?? quote.status}</span>
                      </div>
                      <div className={styles.relatedRow}>
                        <MoneyText money={quote.total} size="sm" />
                        <span className={styles.relatedMuted}>
                          {relativeTime(quote.createdAt)}生成
                        </span>
                      </div>
                      <Link href="/panorama/quotes" className="wx-link-btn">
                        去报价列表查看来源
                      </Link>
                    </>
                  ) : (
                    <p className={styles.relatedEmpty}>直接下单，没有关联报价。</p>
                  )}
                </div>

                <div className={styles.relatedBlock}>
                  <div className={styles.relatedTitle}>寄样记录（该客户最近 5 次）</div>
                  {sampleShipments.length === 0 ? (
                    <p className={styles.relatedEmpty}>还没有寄样记录。</p>
                  ) : (
                    <div className={styles.relatedList}>
                      {sampleShipments.map((shipment) => (
                        <div key={shipment.id} className={styles.relatedRow}>
                          <span className={styles.mono}>{shipment.id.slice(0, 8)}</span>
                          <span className={styles.relatedMuted}>
                            {STATUS_LABEL[shipment.status] ?? shipment.status} ·{" "}
                            {shipment.carrier ?? "未填承运"} · {relativeTime(shipment.createdAt)}
                          </span>
                        </div>
                      ))}
                    </div>
                  )}
                </div>
              </div>
            </div>
          </section>
        </div>

        <div className={styles.col}>
          <section className="wx-card">
            <div className={`wx-card-head ${styles.sideHead}`}>
              <h2>发货单</h2>
              <span className="right">
                <span className={styles.mono}>{shipments.length}</span> 张 · 原始记录
              </span>
            </div>
            <div className={`wx-card-body ${styles.sideBody}`}>
              {shipments.length === 0 ? (
                <div className="wx-empty">
                  <b>还没有发货单</b>
                  <p>从「安排发货」创建第一张发货单；草稿只占用量，确认后才计入实发。</p>
                </div>
              ) : (
                <div className={styles.shipList}>
                  {shipments.map((shipment) => {
                    const variant =
                      shipment.status === "DRAFT"
                        ? styles.badgeDraft
                        : shipment.status === "PACKED"
                          ? styles.badgePacked
                          : shipment.status === "CANCELLED"
                            ? styles.badgeCancel
                            : styles.badgeShipped;
                    const tag =
                      shipment.status === "CANCELLED"
                        ? { className: styles.tagVoid, text: "不计" }
                        : shipment.status === "SHIPPED" || shipment.status === "DELIVERED"
                          ? { className: styles.tagCount, text: "计入实发" }
                          : { className: styles.tagHold, text: "占用未发" };
                    return (
                      <div key={shipment.id} className={styles.shipRow}>
                        <div className={styles.shipTop}>
                          <span className={styles.shipId}>SH-{shipment.id.slice(0, 8).toUpperCase()}</span>
                          <span className={`${styles.sbadge} ${variant}`}>
                            {SHIPMENT_STATUS_LABEL[shipment.status]}
                          </span>
                          <Link href={shippingHref} className={`wx-link-btn ${styles.shipLink}`}>
                            查看
                          </Link>
                        </div>
                        <div className={styles.shipBot}>
                          <span className={styles.shipQty}>{shipmentQuantity(shipment)}</span>
                          <span className={`${styles.tag} ${tag.className}`}>{tag.text}</span>
                          <span className={styles.shipNote}>
                            {shipment.status === "CANCELLED"
                              ? `释放 ${shipmentQuantity(shipment)}`
                              : shipment.shippedAt
                                ? stamp(shipment.shippedAt)
                                : relativeTime(shipment.createdAt)}
                          </span>
                        </div>
                      </div>
                    );
                  })}
                </div>
              )}
            </div>
          </section>

          <section className="wx-card">
            <div className={`wx-card-head ${styles.sideHead}`}>
              <h2>数量语义</h2>
              <span className="right">服务端快照</span>
            </div>
            <div className={`wx-card-body ${styles.sideBody}`}>
              <div className={styles.semRow}>
                <span className={`${styles.semMark} ${styles.semHold}`}>占</span>
                <div>
                  <div className={styles.semLabel}>
                    <span className={styles.mono}>DRAFT</span> / <span className={styles.mono}>PACKED</span> →
                    占用 R
                  </div>
                  <div className={styles.semDesc}>占用未发，不计入实发</div>
                </div>
              </div>
              <div className={styles.semRow}>
                <span className={`${styles.semMark} ${styles.semCount}`}>实</span>
                <div>
                  <div className={styles.semLabel}>
                    <span className={styles.mono}>SHIPPED</span> /{" "}
                    <span className={styles.mono}>DELIVERED</span> → 实发 S
                  </div>
                  <div className={styles.semDesc}>已确认发出，按行按单位累计</div>
                </div>
              </div>
              <div className={styles.semRow}>
                <span className={`${styles.semMark} ${styles.semVoid}`}>废</span>
                <div>
                  <div className={styles.semLabel}>
                    <span className={styles.mono}>CANCELLED</span> → 不计
                  </div>
                  <div className={styles.semDesc}>不计实发或占用，保留记录</div>
                </div>
              </div>
            </div>
          </section>

          <section
            className={`wx-card ${overLines.length > 0 ? styles.anomalyDanger : full ? styles.anomalyOk : ""}`}
            id="anomalyCard"
          >
            <div className={`wx-card-head ${styles.sideHead}`}>
              <h2>异常</h2>
              <span className="right">
                {overLines.length > 0 ? `${overLines.length} 项` : "无"}
              </span>
            </div>
            <div className={`wx-card-body ${styles.sideBody}`}>
              {overLines.length > 0 ? (
                <>
                  <div className={styles.anomalyText}>
                    {overLines.map((line, index) => (
                      <span key={line.item.id}>
                        {index > 0 ? " " : ""}
                        行 <b>{line.index + 1}</b> {line.item.description} 超发{" "}
                        <b>{num(-line.unshipped)}</b> {unitLabel(line.item.quantity.unit)}（实发{" "}
                        {num(line.shipped)} / 订购 {num(line.ordered)}）。
                      </span>
                    ))}
                    <span>暂停新建，请人工核对；不删除历史记录修平。</span>
                  </div>
                  <div className={styles.anomalyActions}>
                    <Link href={shippingHref} className={`wx-btn tiny ${styles.miniDanger}`}>
                      核对行 {overLines[0]!.index + 1}
                    </Link>
                  </div>
                </>
              ) : (
                <div className={styles.anomalyText}>
                  {full
                    ? "每行恰好齐量且无异常。阶段由内核推进，不在本屏推导 COMPLETED 或送达。"
                    : "未发现超发或负值。未齐量行继续安排发货，进度最高 99%。"}
                </div>
              )}
            </div>
          </section>
        </div>
      </div>
    </div>
  );
}