"use client";

import Link from "next/link";
import { useParams } from "next/navigation";
import { useState } from "react";
import type {
  OrderBox,
  PrintLogEntry,
  PrintJob,
  ReprintReason,
  Shipment,
  ShipmentView,
  Unit,
} from "@weave-order/schema";
import { PrintDocumentKindLabel } from "@weave-order/schema";
import { EmptyState, Spinner } from "@weave-order/ui";
import {
  queryKeys,
  useCreateShipment,
  useOrderWorkbench,
  usePrintCenter,
  usePrintShipmentBundle,
  useShipment,
  useShipShipment,
} from "@weave-order/core";
import { useQueryClient } from "@tanstack/react-query";
import { useApi } from "@/providers";
import { useCan } from "@/can";
import { relativeTime } from "@/format";
import styles from "./shipment-prep.module.css";

/**
 * S-004 发货准备。
 *
 * 视觉基线冻结在 .final-state/ui/mockups/web/s-004-shipment-prep：
 * 本单行 → 箱记录 → 打印记录 → 本单校验，右侧确认摘要 / 审计 / 状态流转。
 * 业务流水线保持不变：建单 → 拣货 → 建箱 → 打印 → 复核 → 确认发货。
 */

const REPRINT_REASONS: Array<{ value: ReprintReason; label: string }> = [
  { value: "DAMAGED", label: "损坏" },
  { value: "LOST", label: "丢失" },
  { value: "CUSTOMER_REQUEST", label: "客户要求" },
  { value: "WRONG_PRINT", label: "打错" },
  { value: "OTHER", label: "其它" },
];

const SHIPMENT_STATUS_LABEL: Record<ShipmentView["status"], string> = {
  DRAFT: "草稿 DRAFT",
  PACKED: "已装箱 PACKED",
  SHIPPED: "已确认 SHIPPED",
  DELIVERED: "已签收 DELIVERED",
  CANCELLED: "已取消 CANCELLED",
};

const BLOCKED_LABEL: Record<NonNullable<ShipmentView["printBlockedReason"]>, string> = {
  NO_BOXES: "未建箱",
  DISCREPANCY: "箱内有差异",
  QUANTITY_MISMATCH: "箱内合计不一致",
};

const PRINT_JOB_STATUS_LABEL: Record<PrintJob["status"], string> = {
  QUEUED: "排队中",
  SENT: "已下发",
  PRINTING: "打印中",
  DONE: "已完成",
  FAILED: "失败",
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

function unitLabel(unit: Unit): string {
  return UNIT_LABEL[unit] ?? unit;
}

function roundMilli(value: number): number {
  return Math.round(value * 1000) / 1000;
}

function pad2(value: number): string {
  return String(value).padStart(2, "0");
}

/** 效果图里的时间：MM-DD HH:mm。 */
function stamp(iso: string | null | undefined): string {
  if (!iso) return "—";
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return "—";
  return `${pad2(date.getMonth() + 1)}-${pad2(date.getDate())} ${pad2(date.getHours())}:${pad2(date.getMinutes())}`;
}

function num(value: number): string {
  return quantityFormat.format(roundMilli(value));
}

function unitsOf(items: Array<{ unit: Unit }>): Unit[] {
  return [...new Set(items.map((item) => item.unit))];
}

function unitText(units: Unit[]): string {
  return units.length === 1 ? (units[0] ? unitLabel(units[0]) : "多单位") : "多单位";
}

/** 一张发货单的行摘要：行少时展开，行多时只给总量。 */
function lineSummary(view: ShipmentView): string {
  const units = unitsOf(view.items);
  if (view.items.length === 1) {
    const item = view.items[0]!;
    return `${item.description} · ${num(item.quantity)} ${unitLabel(item.unit)}`;
  }
  return `${view.items.length} 行 · ${
    units.length === 1 && units[0]
      ? `${num(view.totalQuantity)} ${unitLabel(units[0])}`
      : "多单位"
  }`;
}

interface ShipmentDraftLine {
  orderItemId: string;
  description: string;
  unit: Unit;
  ordered: number;
  shipped: number;
  available: number;
}

/**
 * 一单发货的真实流水线：建发货单 → 扫码拣货 → 建箱 → 一键打印 → 扫码复核 → 确认发货。
 * 页面入口来自工作台/打印中心的「待发货」，不新增一级导航。
 */
export default function ShippingPage() {
  const params = useParams<{ orderId: string }>();
  const orderId = params?.orderId ?? null;
  const api = useApi();
  const queryClient = useQueryClient();
  const canWrite = useCan("shipment.write");
  const canConfirm = useCan("shipment.confirm");
  const canPrint = useCan("print.execute");

  const workbench = useOrderWorkbench(api, orderId);
  const createShipment = useCreateShipment(api);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const shipmentId = selectedId ?? workbench.data?.shipments[0]?.id ?? null;
  const shipment = useShipment(api, shipmentId);
  const printCenter = usePrintCenter(api);
  const ship = useShipShipment(api, shipmentId);

  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [showCreate, setShowCreate] = useState(false);
  const [confirmOpen, setConfirmOpen] = useState(false);

  const data = shipment.data;

  async function report(action: () => Promise<unknown>, success: string) {
    setError(null);
    setNotice(null);
    try {
      await action();
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: ["order"] }),
        queryClient.invalidateQueries({ queryKey: queryKeys.shipment(shipmentId ?? "none") }),
        queryClient.invalidateQueries({ queryKey: queryKeys.printCenter }),
        queryClient.invalidateQueries({ queryKey: queryKeys.shippingPending }),
      ]);
      setNotice(success);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "操作失败");
    }
  }

  if (workbench.isLoading) return <Spinner label="正在读取订单…" />;
  if (workbench.isError || !workbench.data) {
    return (
      <EmptyState
        title="找不到这张订单"
        description={workbench.error instanceof Error ? workbench.error.message : "请从工作台重新进入"}
        actions={
          <Link href="/today" className="wx-link-btn">
            回工作台
          </Link>
        }
      />
    );
  }

  const currentOrder = workbench.data.order;
  const allShipments: Shipment[] = workbench.data.shipments;
  const customerName = workbench.data.customer.name;

  // 可发数量 = 订购数量 − 已建发货单（含草稿/已发，作废除外）占用量。
  // 与内核 createLocked 的校验口径一致：作废单不占量，且只归集同单位行。
  const unitByItem = new Map(currentOrder.items.map((item) => [item.id, item.quantity.unit]));
  const shippedByItem = new Map<string, number>();
  for (const item of allShipments) {
    if (item.status === "CANCELLED") continue;
    for (const line of item.items) {
      if (unitByItem.get(line.orderItemId) !== line.quantity.unit) continue;
      shippedByItem.set(
        line.orderItemId,
        roundMilli((shippedByItem.get(line.orderItemId) ?? 0) + line.quantity.value),
      );
    }
  }
  const draftLines: ShipmentDraftLine[] = currentOrder.items.map((item) => {
    const shipped = roundMilli(shippedByItem.get(item.id) ?? 0);
    return {
      orderItemId: item.id,
      description: item.description,
      unit: item.quantity.unit,
      ordered: roundMilli(item.quantity.value),
      shipped,
      available: Math.max(0, roundMilli(item.quantity.value - shipped)),
    };
  });
  const hasRemaining = draftLines.some((line) => line.available > 0);
  const createVisible = hasRemaining && (showCreate || allShipments.length === 0);
  const remainingUnits = unitsOf(draftLines);
  const remainingLabel =
    remainingUnits.length === 1 && remainingUnits[0]
      ? `${num(draftLines.reduce((sum, line) => sum + line.available, 0))} ${unitLabel(remainingUnits[0])}`
      : "多单位";

  const status = data?.status ?? null;
  const locked = status === "SHIPPED" || status === "DELIVERED" || status === "CANCELLED";
  const blocked = data?.printBlockedReason ?? null;

  const boxIds = new Set((data?.boxes ?? []).map((box) => box.id));
  const shipmentLogs: PrintLogEntry[] = (printCenter.data?.logs ?? [])
    .filter((log) => (data ? log.documentId === data.id || boxIds.has(log.documentId) : false))
    .sort((left, right) => right.createdAt.localeCompare(left.createdAt));
  const latestLog = shipmentLogs[0] ?? null;
  const pendingJobs: PrintJob[] = (printCenter.data?.queue.jobs ?? []).filter(
    (job) =>
      job.shipmentId === data?.id &&
      (job.status === "QUEUED" || job.status === "SENT" || job.status === "PRINTING"),
  );

  const headBadgeClass = !data
    ? styles.badgeNeutral
    : status === "CANCELLED"
      ? styles.badgeCancelled
      : status === "SHIPPED" || status === "DELIVERED"
        ? styles.badgeShipped
        : styles.badgeDraft;

  return (
    <div>
      <div className="wx-pagehead">
        <div className="wx-ph-left">
          <div className="wx-eyebrow">订单 · 发货准备</div>
          <div className="wx-title-row">
            <h1>
              发货准备 ·{" "}
              <span className={styles.titleId}>
                {data ? `SH-${data.id.slice(0, 8).toUpperCase()}` : currentOrder.code}
              </span>
            </h1>
            <span className={`${styles.pageBadge} ${headBadgeClass}`}>
              {data ? SHIPMENT_STATUS_LABEL[data.status] : "未建单"}
            </span>
          </div>
          <div className="wx-ph-meta">
            <span>
              订单 <span className="wx-mono">{currentOrder.code}</span>
            </span>
            <span className="sep">·</span>
            <span>客户 {customerName}</span>
            <span className="sep">·</span>
            <span>
              创建{" "}
              <span className="wx-mono">{stamp(data?.createdAt ?? currentOrder.createdAt)}</span>
            </span>
            {allShipments.length > 1 && (
              <>
                <span className="sep">·</span>
                <label className={styles.headSelect}>
                  发货单
                  <select
                    value={shipmentId ?? ""}
                    onChange={(event) => setSelectedId(event.target.value)}
                    className={styles.inlineSelect}
                    aria-label="切换发货单"
                  >
                    {allShipments.map((item) => (
                      <option key={item.id} value={item.id}>
                        SH-{item.id.slice(0, 8).toUpperCase()}
                      </option>
                    ))}
                  </select>
                </label>
              </>
            )}
          </div>
        </div>

        <div className="wx-ph-actions">
          {data && !locked && (
            <button
              type="button"
              className="wx-btn primary"
              disabled={!canConfirm || blocked !== null}
              title={
                !canConfirm
                  ? "当前角色没有确认发货权限"
                  : blocked
                    ? `先处理：${BLOCKED_LABEL[blocked]}`
                    : "确认后计入实发"
              }
              onClick={() => setConfirmOpen(true)}
            >
              确认发货
            </button>
          )}
          {data && (status === "SHIPPED" || status === "DELIVERED") && (
            <button
              type="button"
              className="wx-btn secondary"
              onClick={() =>
                document.getElementById("printCard")?.scrollIntoView({ behavior: "smooth" })
              }
            >
              <svg width="14" height="14" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.5">
                <path d="M4.4 6V3.2h7.2V6" />
                <rect x="2.2" y="6" width="11.6" height="5.2" rx="1.2" />
                <path d="M4.6 9.6h6.8v3.2H4.6z" />
              </svg>
              补打
            </button>
          )}
          <Link
            href={`/panorama/orders/${currentOrder.id}`}
            className={status === "CANCELLED" ? "wx-btn primary" : "wx-btn ghost"}
          >
            返回订单
          </Link>
        </div>
      </div>

      {(error || notice) && (
        <div className={`wx-notice ${error ? "red" : "green"} ${styles.noticeBar}`}>
          <span>{error ?? notice}</span>
        </div>
      )}

      {allShipments.length > 0 && hasRemaining && !showCreate && (
        <div className={styles.remainingBar}>
          <span>
            订单还有可建量 · <b className={styles.mono}>{remainingLabel}</b>
          </span>
          <button
            type="button"
            className="wx-btn secondary small"
            disabled={!canWrite}
            title={canWrite ? undefined : "当前角色没有发货写权限"}
            onClick={() => setShowCreate(true)}
          >
            新建下一张发货单
          </button>
        </div>
      )}

      {createVisible ? (
        <CreateShipmentCard
          key={draftLines.map((line) => `${line.orderItemId}:${line.available}`).join("|")}
          lines={draftLines}
          existingCount={allShipments.length}
          busy={createShipment.isPending}
          disabled={!canWrite}
          onCreate={async (input) => {
            setError(null);
            try {
              const result = await createShipment.mutateAsync({
                orderId: currentOrder.id,
                carrier: input.carrier,
                trackingNumber: input.trackingNumber,
                address: input.address,
                items: input.items,
              });
              setSelectedId(result.view.id);
              setShowCreate(false);
              setNotice("发货单已建好：接着扫码拣货、建箱、一键打印。");
            } catch (cause) {
              setError(cause instanceof Error ? cause.message : "建发货单失败");
            }
          }}
        />
      ) : allShipments.length === 0 ? (
        <p className={styles.remainingBar}>
          <span>订单行已全部发完，没有可再建的发货数量。</span>
        </p>
      ) : null}

      {allShipments.length > 0 &&
        (shipment.isLoading ? (
          <Spinner label="正在读取发货单…" />
        ) : data ? (
          <div className={styles.content}>
            <div className={styles.col}>
              <LinesCard view={data} locked={locked} />

              <BoxesCard
                view={data}
                canWrite={canWrite}
                locked={locked}
                onCreateBoxes={(count) =>
                  report(
                    () => api.createBoxes(data.id, { count, autoAssign: true }),
                    `已生成 ${count} 个箱号`,
                  )
                }
                onReprint={(box, reason) =>
                  report(
                    () => api.reprintBox(box.id, reason),
                    `箱 ${box.boxNo} 已补打，旧标签作废`,
                  )
                }
                onVoid={(box) => report(() => api.voidBox(box.id, "人工作废"), `箱 ${box.boxNo} 已作废`)}
                onResolve={(box, note) =>
                  report(
                    () => api.resolveDiscrepancy(box.id, note),
                    `箱 ${box.boxNo} 差异已核对，可以继续打印`,
                  )
                }
              />

              <PrintCard
                view={data}
                canPrint={canPrint}
                latestLog={latestLog}
                pendingCount={pendingJobs.length}
              />

              <CheckCard view={data} canConfirm={canConfirm} />

              <ScanCard
                view={data}
                canWrite={canWrite}
                onPick={(code, quantity) =>
                  report(() => api.pickScan(data.id, { code, quantity }), "拣货扫描已记录")
                }
                onVerify={(boxQr, itemCode, quantity) =>
                  report(
                    () => api.verifyScan(data.id, { boxQr, itemCode, quantity }),
                    "复核扫描已记录",
                  )
                }
              />
            </div>

            <div className={styles.col}>
              <SummaryCard
                view={data}
                latestLog={latestLog}
                pendingCount={pendingJobs.length}
              />
              <AuditCard view={data} logs={shipmentLogs} />
              <FlowCard view={data} />
            </div>
          </div>
        ) : (
          <EmptyState
            title="发货单读取失败"
            description={shipment.error instanceof Error ? shipment.error.message : "请稍后重试"}
          />
        ))}

      {confirmOpen && data && (
        <ConfirmDialog
          view={data}
          busy={ship.isPending}
          onClose={() => setConfirmOpen(false)}
          onConfirm={async () => {
            setError(null);
            try {
              await ship.mutateAsync();
              setConfirmOpen(false);
              setNotice(`已确认发货：计入实发 ${num(data.totalQuantity)} ${unitText(unitsOf(data.items))}。`);
            } catch (cause) {
              setError(cause instanceof Error ? cause.message : "确认发货失败");
            }
          }}
        />
      )}
    </div>
  );
}

/* ------------------------------------------------------------------ */
/* 新建发货单                                                          */
/* ------------------------------------------------------------------ */

function CreateShipmentCard({
  lines,
  existingCount,
  busy,
  disabled,
  onCreate,
}: {
  lines: ShipmentDraftLine[];
  existingCount: number;
  busy: boolean;
  disabled: boolean;
  onCreate: (input: {
    carrier: string;
    trackingNumber: string;
    address: string;
    items: Array<{ orderItemId: string; quantity: { value: number; unit: Unit } }>;
  }) => Promise<void>;
}) {
  const [carrier, setCarrier] = useState("顺丰");
  const [trackingNumber, setTrackingNumber] = useState("");
  const [address, setAddress] = useState("");
  const [quantities, setQuantities] = useState<Record<string, string>>(() =>
    Object.fromEntries(lines.map((line) => [line.orderItemId, String(line.available)])),
  );

  const invalid = lines.some((line) => {
    const raw = (quantities[line.orderItemId] ?? "").trim();
    if (raw === "") return false;
    const value = Number(raw);
    return !Number.isFinite(value) || value < 0 || value > line.available;
  });
  const items = lines.flatMap((line) => {
    const raw = (quantities[line.orderItemId] ?? "").trim();
    const value = Number(raw);
    if (raw === "" || !Number.isFinite(value) || value <= 0) return [];
    return [{ orderItemId: line.orderItemId, quantity: { value, unit: line.unit } }];
  });
  const total = roundMilli(items.reduce((sum, item) => sum + item.quantity.value, 0));
  const units = unitsOf(lines);
  const canSubmit = !busy && !disabled && !invalid && items.length > 0 && address.trim().length > 0;

  return (
    <section className={`wx-card ${styles.createCard}`}>
      <div className={`wx-card-head ${styles.cardHead}`}>
        <h2>新建发货单</h2>
        <span className="sub">{lines.length} 行</span>
        <span className="right">
          {existingCount > 0 ? `已有 ${existingCount} 张 · ` : ""}每行可发 = 订购 − 已建（作废除外）
        </span>
      </div>

      <div className={styles.lines}>
        <div className={styles.linesHead}>
          <span>订单行</span>
          <span>可发</span>
          <span>本单数量</span>
          <span>单位</span>
        </div>
        {lines.map((line) => {
          const raw = (quantities[line.orderItemId] ?? "").trim();
          const value = Number(raw);
          const over = raw !== "" && Number.isFinite(value) && value > line.available;
          return (
            <div key={line.orderItemId} className={`${styles.lineRow} ${over ? styles.lineOver : ""}`}>
              <div className={styles.lineName}>
                <b>{line.description}</b>
                <span>
                  已建 {num(line.shipped)} / 订购 {num(line.ordered)} {unitLabel(line.unit)}
                </span>
              </div>
              <div className={styles.num}>
                {num(line.available)} {unitLabel(line.unit)}
              </div>
              <div className={styles.qtyWrap}>
                <input
                  type="text"
                  inputMode="decimal"
                  aria-label={`${line.description} 本单数量`}
                  value={quantities[line.orderItemId] ?? ""}
                  disabled={line.available <= 0 || disabled}
                  onChange={(event) =>
                    setQuantities((prev) => ({ ...prev, [line.orderItemId]: event.target.value }))
                  }
                  className={styles.qtyInput}
                />
              </div>
              <div className={styles.unit}>{unitLabel(line.unit)}</div>
              <div className={styles.lineError}>超出可建量</div>
            </div>
          );
        })}
      </div>

      <div className={styles.tableFoot}>
        <span>
          精度 <b>0.001</b>，前端预校验不替代锁。
        </span>
        <span className={styles.lineTotal}>
          本单 <b>{num(total)}</b> <span className={styles.unit}>{unitText(units)}</span>
        </span>
      </div>

      <div className={styles.createFields}>
        <label className={styles.field}>
          <span>承运商</span>
          <input value={carrier} onChange={(event) => setCarrier(event.target.value)} />
        </label>
        <label className={styles.field}>
          <span>运单号（可后补）</span>
          <input value={trackingNumber} onChange={(event) => setTrackingNumber(event.target.value)} />
        </label>
        <label className={`${styles.field} ${styles.fieldWide}`}>
          <span>收货地址（发货单 / 箱唛必须）</span>
          <input value={address} onChange={(event) => setAddress(event.target.value)} />
        </label>
      </div>

      {invalid && <p className={styles.createError}>本次发货数量不能超过可发数量，也不能为负。</p>}

      <div className={styles.createActions}>
        <button
          type="button"
          className="wx-btn primary"
          disabled={!canSubmit}
          title={disabled ? "当前角色没有发货写权限" : undefined}
          onClick={() =>
            void onCreate({
              carrier: carrier.trim(),
              trackingNumber: trackingNumber.trim(),
              address: address.trim(),
              items,
            })
          }
        >
          {busy ? "创建中…" : "创建发货单"}
        </button>
      </div>
    </section>
  );
}

/* ------------------------------------------------------------------ */
/* 本单行                                                              */
/* ------------------------------------------------------------------ */

function LinesCard({ view, locked }: { view: ShipmentView; locked: boolean }) {
  const units = unitsOf(view.items);
  return (
    <section className="wx-card">
      <div className={`wx-card-head ${styles.cardHead}`}>
        <h2>本单行</h2>
        <span className="sub">{view.items.length} 行</span>
        <span className="right">
          {view.status === "CANCELLED" ? "已取消只读" : locked ? "已冻结只读" : "占用未发 · 锁内校验可建量"}
        </span>
      </div>

      <div className={styles.lines}>
        <div className={styles.linesHead}>
          <span>订单行</span>
          <span>可建量</span>
          <span>本单数量</span>
          <span>单位</span>
        </div>
        {view.items.map((item) => {
          const available = roundMilli(item.orderedQuantity - item.shippedQuantity + item.quantity);
          const over = item.quantity > available;
          return (
            <div key={item.shipmentItemId} className={`${styles.lineRow} ${over ? styles.lineOver : ""}`}>
              <div className={styles.lineName}>
                <b>{item.description}</b>
                <span>
                  样卡 <span className={styles.mono}>{item.sampleCode || "—"}</span>
                </span>
              </div>
              <div className={styles.num}>
                {num(available)} {unitLabel(item.unit)}
              </div>
              <div className={styles.qtyWrap}>
                <input
                  type="text"
                  readOnly
                  value={num(item.quantity)}
                  aria-label={`${item.description} 本单数量`}
                  title="本单数量在建单时锁定；如需改量请新建发货单"
                  className={styles.qtyInput}
                  disabled
                />
              </div>
              <div className={styles.unit}>{unitLabel(item.unit)}</div>
              <div className={styles.lineError}>超出可建量</div>
            </div>
          );
        })}
      </div>

      <div className={styles.tableFoot}>
        <span>
          精度 <b>0.001</b>，本单数量在建单时锁定。
        </span>
        <span className={styles.lineTotal}>
          本单 <b>{units.length === 1 ? num(view.totalQuantity) : "按行"}</b>{" "}
          <span className={styles.unit}>{unitText(units)}</span>
        </span>
      </div>
    </section>
  );
}

/* ------------------------------------------------------------------ */
/* 箱记录                                                              */
/* ------------------------------------------------------------------ */

function BoxesCard({
  view,
  canWrite,
  locked,
  onCreateBoxes,
  onReprint,
  onVoid,
  onResolve,
}: {
  view: ShipmentView;
  canWrite: boolean;
  locked: boolean;
  onCreateBoxes: (count: number) => Promise<void>;
  onReprint: (box: OrderBox, reason: ReprintReason) => Promise<void>;
  onVoid: (box: OrderBox) => Promise<void>;
  onResolve: (box: OrderBox, note: string) => Promise<void>;
}) {
  const [count, setCount] = useState("2");
  const [selectedBoxId, setSelectedBoxId] = useState<string>("");
  const [reason, setReason] = useState<ReprintReason>("DAMAGED");
  const [note, setNote] = useState("");

  const liveBoxes = view.boxes.filter((box) => box.status !== "VOIDED");
  const selected = view.boxes.find((box) => box.id === selectedBoxId) ?? liveBoxes[0] ?? view.boxes[0] ?? null;
  const units = unitsOf(view.items);

  // 复核累计量：与箱唛二维码匹配的 VERIFY / OK 扫码事件。
  const verifiedByQr = new Map<string, number>();
  for (const scan of view.scans) {
    if (scan.type !== "VERIFY" || scan.result !== "OK" || !scan.qrPayload) continue;
    verifiedByQr.set(
      scan.qrPayload,
      roundMilli((verifiedByQr.get(scan.qrPayload) ?? 0) + (scan.quantity ?? 0)),
    );
  }

  const lastLiveBoxId = liveBoxes[liveBoxes.length - 1]?.id ?? null;

  return (
    <section className="wx-card">
      <div className={`wx-card-head ${styles.cardHead}`}>
        <h2>箱记录</h2>
        <span className="sub">{liveBoxes.length} 箱</span>
        <span className="right">
          {view.boxes.length === 0 ? (
            <span className={styles.boxCreate}>
              <input
                value={count}
                onChange={(event) => setCount(event.target.value)}
                inputMode="numeric"
                aria-label="箱数"
                className={styles.countInput}
                disabled={!canWrite}
              />
              <button
                type="button"
                className="wx-btn ghost small"
                disabled={!canWrite || Number(count) < 1}
                title={canWrite ? undefined : "当前角色没有发货写权限"}
                onClick={() => void onCreateBoxes(Math.max(1, Math.floor(Number(count) || 1)))}
              >
                <svg width="12" height="12" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.6">
                  <path d="M8 3.2v9.6M3.2 8h9.6" />
                </svg>
                新建箱
              </button>
            </span>
          ) : (
            <button
              type="button"
              className="wx-btn ghost small"
              disabled
              title="已有箱号；先作废全部箱才能重建"
            >
              <svg width="12" height="12" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.6">
                <path d="M8 3.2v9.6M3.2 8h9.6" />
              </svg>
              新建箱
            </button>
          )}
        </span>
      </div>

      <div className={styles.boxBody}>
        {view.boxes.length === 0 ? (
          <p className={styles.boxEmpty}>
            还没有箱号。输入箱数，系统会把实发明细平均分配到各箱，并生成二维码。
          </p>
        ) : (
          <div className={styles.boxList}>
            {view.boxes.map((box) => {
              const verified = verifiedByQr.get(box.qr) ?? 0;
              const pct = box.quantity > 0 ? Math.min(100, (verified / box.quantity) * 100) : 0;
              const open = box.status !== "PACKED";
              const voided = box.status === "VOIDED";
              return (
                <div
                  key={box.id}
                  className={`${styles.boxRow} ${open ? styles.boxRowOpen : ""} ${voided ? styles.boxRowVoid : ""}`}
                >
                  <i className={styles.boxDot} />
                  <div className={styles.boxName}>
                    <b>
                      箱 <span className={styles.mono}>{box.boxNo}</span>
                      {box.id === lastLiveBoxId && liveBoxes.length > 1 && (
                        <span className={styles.boxTag}>尾箱</span>
                      )}
                      {box.hasDiscrepancy && <span className={styles.boxTagDanger}>差异</span>}
                    </b>
                    <span>
                      {box.items.map((item) => `${item.description} ${num(item.quantity)} ${unitLabel(item.unit)}`).join(" · ")}
                    </span>
                  </div>
                  <div className={styles.boxBar}>
                    <i style={{ width: `${voided ? 0 : pct}%` }} />
                  </div>
                  <div className={styles.boxScan}>
                    {voided ? "已作废" : `${num(verified)}/${num(box.quantity)}`}
                  </div>
                </div>
              );
            })}
          </div>
        )}

        {view.boxes.length > 0 && (
          <div className={styles.opsRow}>
            <label className={styles.opsLabel}>
              箱
              <select
                value={selected?.id ?? ""}
                onChange={(event) => setSelectedBoxId(event.target.value)}
                className={styles.opsSelect}
                aria-label="选择箱"
              >
                {view.boxes.map((box) => (
                  <option key={box.id} value={box.id}>
                    {box.boxNo}
                    {box.status === "VOIDED" ? "（已作废）" : ""}
                  </option>
                ))}
              </select>
            </label>
            <label className={styles.opsLabel}>
              补打原因
              <select
                value={reason}
                onChange={(event) => setReason(event.target.value as ReprintReason)}
                className={styles.opsSelect}
                aria-label="补打原因"
              >
                {REPRINT_REASONS.map((item) => (
                  <option key={item.value} value={item.value}>
                    {item.label}
                  </option>
                ))}
              </select>
            </label>
            <button
              type="button"
              className="wx-btn tiny secondary"
              disabled={!canWrite || !selected || selected.status === "VOIDED"}
              title={canWrite ? undefined : "当前角色没有发货写权限"}
              onClick={() => selected && void onReprint(selected, reason)}
            >
              补打箱唛
            </button>
            {selected?.hasDiscrepancy && !locked && (
              <>
                <input
                  value={note}
                  onChange={(event) => setNote(event.target.value)}
                  placeholder="差异核对说明"
                  className={styles.noteInput}
                  disabled={!canWrite}
                />
                <button
                  type="button"
                  className={`wx-btn tiny ${styles.miniDanger}`}
                  disabled={!canWrite}
                  onClick={() => void onResolve(selected, note || "已人工核对差异")}
                >
                  标记已核对
                </button>
              </>
            )}
            <button
              type="button"
              className={`wx-btn tiny ${styles.miniGhost}`}
              disabled={!canWrite || !selected || selected.status === "VOIDED" || locked}
              title={locked ? "已冻结，不能作废" : undefined}
              onClick={() =>
                selected &&
                window.confirm(`确认作废箱 ${selected.boxNo}？作废后不计入打印与数量。`) &&
                void onVoid(selected)
              }
            >
              作废
            </button>
          </div>
        )}

        <div className={styles.boxFoot}>
          <span>扫描复核按箱累计，须等于箱内应有量。</span>
          <span className={styles.boxTotal}>
            合计 <b>{units.length === 1 ? num(view.boxQuantity) : "按行"}</b>{" "}
            <span className={styles.unit}>{unitText(units)}</span>
          </span>
        </div>
      </div>
    </section>
  );
}

/* ------------------------------------------------------------------ */
/* 打印记录                                                            */
/* ------------------------------------------------------------------ */

function PrintCard({
  view,
  canPrint,
  latestLog,
  pendingCount,
}: {
  view: ShipmentView;
  canPrint: boolean;
  latestLog: PrintLogEntry | null;
  pendingCount: number;
}) {
  const api = useApi();
  const [picking, setPicking] = useState("1");
  const [delivery, setDelivery] = useState("1");
  const [labels, setLabels] = useState("1");
  const [message, setMessage] = useState<string | null>(null);
  const print = usePrintShipmentBundle(api, view.id);
  const blocked = view.printBlockedReason;
  const frozen = view.status === "CANCELLED";
  const label =
    blocked === "NO_BOXES"
      ? "先生成箱号"
      : blocked === "DISCREPANCY" || blocked === "QUANTITY_MISMATCH"
        ? "先核对差异"
        : `一键打印（拣货单 + 箱唛×${view.boxes.filter((box) => box.status !== "VOIDED").length} + 发货单）`;

  return (
    <section className="wx-card" id="printCard">
      <div className={`wx-card-head ${styles.cardHead}`}>
        <h2>打印记录</h2>
        <span className="sub">拣货单 + 箱唛 + 发货单</span>
        <span className="right">
          {frozen ? "已结束 · 可释放" : `已入队 · 未决 ${pendingCount}`}
        </span>
      </div>

      <div className={styles.printBody}>
        {latestLog ? (
          <div className={styles.printRow}>
            <div className={styles.printId}>
              <span className={styles.monoStrong}>PRT-{latestLog.id.slice(0, 8).toUpperCase()}</span>
              <span className={styles.printSub}>
                {PrintDocumentKindLabel[latestLog.kind]} · {latestLog.boxNo ? `箱 ${latestLog.boxNo}` : "整单"} ·
                领取人 {latestLog.requestedBy}
              </span>
            </div>
            <div className={styles.printMeta}>
              领取 <span className={styles.mono}>{stamp(latestLog.createdAt)}</span>
            </div>
            <div className={styles.printState}>
              <i className={styles.dotMoss} />
              回执 {PRINT_JOB_STATUS_LABEL[latestLog.status]}
            </div>
          </div>
        ) : (
          <p className={styles.printEmpty}>还没有打印记录。入队后可在顶栏「打印」查看队列与回执。</p>
        )}

        <div className={styles.printControls}>
          <label className={styles.printField}>
            <span>拣货单</span>
            <input value={picking} onChange={(event) => setPicking(event.target.value)} inputMode="numeric" />
          </label>
          <label className={styles.printField}>
            <span>箱唛 / 箱</span>
            <input value={labels} onChange={(event) => setLabels(event.target.value)} inputMode="numeric" />
          </label>
          <label className={styles.printField}>
            <span>发货单</span>
            <input value={delivery} onChange={(event) => setDelivery(event.target.value)} inputMode="numeric" />
          </label>
          <button
            type="button"
            className="wx-btn primary"
            disabled={blocked !== null || frozen || print.isPending || !canPrint}
            title={!canPrint ? "当前角色没有打印权限" : undefined}
            onClick={() =>
              void (async () => {
                setMessage(null);
                try {
                  const result = await print.mutateAsync({
                    pickingListCopies: Number(picking) || 0,
                    deliveryNoteCopies: Number(delivery) || 0,
                    boxLabelCopies: Number(labels) || 0,
                  });
                  setMessage(
                    result.deduplicated.length > 0
                      ? `已在队列：${result.jobs.length} 个任务（${result.deduplicated.length} 个重复点击已去重）`
                      : `已入队 ${result.jobs.length} 个任务，代理在线会自动打印。`,
                  );
                } catch (cause) {
                  setMessage(cause instanceof Error ? cause.message : "打印失败");
                }
              })()
            }
          >
            {print.isPending ? "正在入队…" : label}
          </button>
          <button
            type="button"
            className="wx-btn ghost"
            onClick={() => window.dispatchEvent(new Event("weave:open-print"))}
          >
            打开打印队列
          </button>
        </div>

        {blocked === "DISCREPANCY" && (
          <p className={styles.printWarn}>箱唛与明细不一致：先在箱记录里「标记已核对」。</p>
        )}
        {message && <p className={styles.printMessage}>{message}</p>}
        <p className={styles.printNote}>
          重复点击不会重复出纸：同一张单、同一版本、同一份数只会打印一次。补打沿原快照与原因，不新建发货单。
        </p>
      </div>
    </section>
  );
}

/* ------------------------------------------------------------------ */
/* 本单校验                                                            */
/* ------------------------------------------------------------------ */

function CheckCard({ view, canConfirm }: { view: ShipmentView; canConfirm: boolean }) {
  const liveBoxes = view.boxes.filter((box) => box.status !== "VOIDED");
  const units = unitsOf(view.items);
  const unit = unitText(units);
  const single = units.length === 1;

  const availableTotal = roundMilli(
    view.items.reduce(
      (sum, item) => sum + (item.orderedQuantity - item.shippedQuantity + item.quantity),
      0,
    ),
  );
  const overAvailable = view.items.some(
    (item) => item.quantity > roundMilli(item.orderedQuantity - item.shippedQuantity + item.quantity),
  );
  const boxesBad = liveBoxes.length === 0 || roundMilli(view.boxQuantity) !== roundMilli(view.totalQuantity);
  const blocked = view.printBlockedReason;
  const frozen = view.status !== "DRAFT" && view.status !== "PACKED";

  const checks = [
    {
      label: "本单数量 ≤ 可建量",
      value: single
        ? `${num(view.totalQuantity)} / ${num(availableTotal)} ${unit}`
        : "多单位 · 按行校验",
      bad: overAvailable,
    },
    {
      label: "箱内合计 = 本单数量",
      value: single
        ? `${num(view.boxQuantity)} / ${num(view.totalQuantity)} ${unit}`
        : "多单位 · 按行校验",
      bad: boxesBad,
    },
    {
      label: "差异已核对 · 可领取打印",
      value: blocked ? BLOCKED_LABEL[blocked] : frozen ? "已冻结" : "无差异 · 可打印",
      bad: blocked !== null,
    },
  ];

  return (
    <section className="wx-card">
      <div className={`wx-card-head ${styles.cardHead}`}>
        <h2>本单校验</h2>
        <span className="sub">3 项</span>
        <span className="right">
          {frozen ? "随确认冻结" : canConfirm ? "实时预检" : "只读角色"}
        </span>
      </div>
      <div className={styles.checkBody}>
        <div className={styles.checkList}>
          {checks.map((check) => (
            <div key={check.label} className={`${styles.checkRow} ${check.bad ? styles.checkBad : ""}`}>
              <span className={styles.checkIcon}>
                <svg width="13" height="13" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.8">
                  <path d="M3.2 8.4l3 3 6.2-6.4" />
                </svg>
                <svg
                  className={styles.alertIcon}
                  width="13"
                  height="13"
                  viewBox="0 0 16 16"
                  fill="none"
                  stroke="currentColor"
                  strokeWidth="1.5"
                >
                  <path d="M8 2.2l6 10.6H2z" />
                  <path d="M8 6v3.1" />
                  <circle cx="8" cy="10.9" r=".7" fill="currentColor" stroke="none" />
                </svg>
              </span>
              <span className={styles.checkLabel}>{check.label}</span>
              <span className={styles.checkValue}>{check.value}</span>
            </div>
          ))}
        </div>
        <p className={styles.checkNote}>
          确认后冻结快照；补打沿原快照与原因，不新建发货单。作废箱不计入箱内合计与数量闸。
        </p>
      </div>
    </section>
  );
}

/* ------------------------------------------------------------------ */
/* 扫码（拣货 / 复核 / 流水）                                          */
/* ------------------------------------------------------------------ */

function ScanCard({
  view,
  canWrite,
  onPick,
  onVerify,
}: {
  view: ShipmentView;
  canWrite: boolean;
  onPick: (code: string, quantity: number) => Promise<void>;
  onVerify: (boxQr: string, itemCode: string, quantity: number) => Promise<void>;
}) {
  const [pickCode, setPickCode] = useState("");
  const [pickQuantity, setPickQuantity] = useState("1");
  const [boxId, setBoxId] = useState("");
  const [itemCode, setItemCode] = useState("");
  const [verifyQuantity, setVerifyQuantity] = useState("1");

  const verifyBoxes = view.boxes.filter((box) => box.status !== "VOIDED");
  const activeBox = verifyBoxes.find((box) => box.id === boxId) ?? verifyBoxes[0];
  const sampleCodes = view.items.map((item) => item.sampleCode).filter(Boolean);

  return (
    <section className="wx-card">
      <div className={`wx-card-head ${styles.cardHead}`}>
        <h2>扫码</h2>
        <span className="sub">{view.scans.length} 条</span>
        <span className="right">拣货 + 复核</span>
      </div>
      <div className={styles.scanBody}>
        <div className={styles.scanForm}>
          <span className={styles.scanLabel}>拣货</span>
          <input
            value={pickCode}
            onChange={(event) => setPickCode(event.target.value)}
            placeholder={`样品码，如 ${sampleCodes[0] ?? "FM-220"}`}
            className={styles.scanInput}
            disabled={!canWrite}
          />
          <input
            value={pickQuantity}
            onChange={(event) => setPickQuantity(event.target.value)}
            inputMode="decimal"
            aria-label="拣货数量"
            className={styles.scanQty}
            disabled={!canWrite}
          />
          <button
            type="button"
            className="wx-btn tiny secondary"
            disabled={!canWrite || pickCode.trim().length === 0}
            onClick={() => void onPick(pickCode.trim(), Number(pickQuantity) || 1)}
          >
            记录拣货
          </button>
        </div>

        <div className={styles.scanForm}>
          <span className={styles.scanLabel}>复核</span>
          <select
            value={activeBox?.id ?? ""}
            onChange={(event) => setBoxId(event.target.value)}
            className={styles.scanSelect}
            aria-label="复核箱"
            disabled={!canWrite || verifyBoxes.length === 0}
          >
            {verifyBoxes.length === 0 ? (
              <option value="">先建箱</option>
            ) : (
              verifyBoxes.map((box) => (
                <option key={box.id} value={box.id}>
                  {box.boxNo} · {num(box.quantity)} 件
                </option>
              ))
            )}
          </select>
          <input
            value={itemCode}
            onChange={(event) => setItemCode(event.target.value)}
            placeholder="商品 / 样品码"
            className={styles.scanInput}
            disabled={!canWrite}
          />
          <input
            value={verifyQuantity}
            onChange={(event) => setVerifyQuantity(event.target.value)}
            inputMode="decimal"
            aria-label="复核数量"
            className={styles.scanQty}
            disabled={!canWrite}
          />
          <button
            type="button"
            className="wx-btn tiny secondary"
            disabled={!canWrite || !activeBox || itemCode.trim().length === 0}
            onClick={() =>
              activeBox && void onVerify(activeBox.qr, itemCode.trim(), Number(verifyQuantity) || 1)
            }
          >
            复核
          </button>
        </div>

        {view.scans.length > 0 && (
          <div className={styles.scanList}>
            {view.scans.slice(0, 6).map((scan) => (
              <div key={scan.id} className={styles.scanRow}>
                <span className={`${styles.scanResult} ${scan.result === "OK" ? styles.scanOk : styles.scanBad}`}>
                  {scan.type === "PICK" ? "拣货" : "复核"}
                </span>
                <span className={styles.scanMessage}>{scan.message ?? scan.result}</span>
                <span className={styles.scanMeta}>
                  {scan.scannedBy} · {relativeTime(scan.createdAt)}
                </span>
              </div>
            ))}
          </div>
        )}
      </div>
    </section>
  );
}

/* ------------------------------------------------------------------ */
/* 确认摘要                                                            */
/* ------------------------------------------------------------------ */

function SummaryCard({
  view,
  latestLog,
  pendingCount,
}: {
  view: ShipmentView;
  latestLog: PrintLogEntry | null;
  pendingCount: number;
}) {
  const units = unitsOf(view.items);
  const unit = unitText(units);
  const single = units.length === 1;
  const confirmed = view.status === "SHIPPED" || view.status === "DELIVERED";
  const cancelled = view.status === "CANCELLED";

  return (
    <section className="wx-card">
      <div className={`wx-card-head ${styles.sideHead}`}>
        <h2>确认摘要</h2>
        <span className={`right ${confirmed ? styles.rightMoss : cancelled ? styles.rightDanger : ""}`}>
          {cancelled ? "已取消" : confirmed ? "已确认" : "未确认"}
        </span>
      </div>
      <div className={`wx-card-body ${styles.sideBody}`}>
        <div className={styles.sum}>
          <div className={styles.sumRow}>
            <span className={styles.sumK}>订单</span>
            <span className={styles.sumV}>
              <span className={styles.mono}>{view.orderNo}</span>
            </span>
          </div>
          <div className={styles.sumRow}>
            <span className={styles.sumK}>客户</span>
            <span className={styles.sumV}>{view.customerName}</span>
          </div>
          <div className={styles.sumRow}>
            <span className={styles.sumK}>本单行</span>
            <span className={styles.sumV}>{lineSummary(view)}</span>
          </div>
          <div className={styles.sumRow}>
            <span className={styles.sumK}>箱记录</span>
            <span className={styles.sumV}>
              <b>
                {view.boxes.filter((box) => box.status !== "VOIDED").length} 箱 /{" "}
                {single ? `${num(view.boxQuantity)} ${unit}` : "按行"}
              </b>
            </span>
          </div>
          <div className={styles.sumRow}>
            <span className={styles.sumK}>打印</span>
            <span className={styles.sumV}>
              {latestLog ? (
                <span className={styles.moss}>已记录</span>
              ) : (
                <span className={styles.faint}>未打印</span>
              )}{" "}
              · 未决 {pendingCount}
            </span>
          </div>
        </div>

        {!cancelled && (
          <div className={`${styles.sumCommit} ${confirmed ? styles.sumCommitMoss : ""}`}>
            {confirmed ? "已计入实发" : "确认后计入实发"}{" "}
            <b>{single ? num(view.totalQuantity) : "按行"}</b> {unit}
          </div>
        )}

        {confirmed && (
          <div className={styles.confirmBlock}>
            <div className={styles.sumRow}>
              <span className={styles.sumK}>确认时间</span>
              <span className={styles.sumV}>
                <span className={styles.mono}>{stamp(view.shippedAt)}</span>
              </span>
            </div>
            <div className={styles.sumRow}>
              <span className={styles.sumK}>状态</span>
              <span className={styles.sumV}>
                <b>{view.status}</b>
              </span>
            </div>
          </div>
        )}

        {cancelled && (
          <div className={styles.confirmBlock}>
            <div className={styles.sumRow}>
              <span className={styles.sumK}>状态</span>
              <span className={styles.sumV}>
                <b>CANCELLED</b> · 保留历史记录
              </span>
            </div>
            <div className={styles.sumRow}>
              <span className={styles.sumK}>释放</span>
              <span className={styles.sumV}>
                <b className={styles.mono}>{single ? num(view.totalQuantity) : "按行"}</b> {unit} · 回订单重读
              </span>
            </div>
          </div>
        )}
      </div>
    </section>
  );
}

/* ------------------------------------------------------------------ */
/* 审计（由真实建单 / 扫码 / 打印 / 确认事件拼装）                      */
/* ------------------------------------------------------------------ */

function AuditCard({ view, logs }: { view: ShipmentView; logs: PrintLogEntry[] }) {
  interface AuditEvent {
    at: string;
    node: string;
    tail: string;
    tone?: "danger" | "moss";
  }

  const events: AuditEvent[] = [{ at: view.createdAt, node: "创建发货单", tail: "DRAFT" }];
  for (const box of view.boxes) {
    events.push({
      at: box.createdAt,
      node: `建箱 ${box.boxNo}${box.hasDiscrepancy ? "，标记差异" : ""}`,
      tail: "BOX",
    });
    if (box.printedAt) {
      events.push({
        at: box.printedAt,
        node: `打印箱唛 ${box.boxNo}${box.printCount > 1 ? `，累计 ${box.printCount} 次` : ""}`,
        tail: "PRT",
      });
    }
  }
  for (const scan of view.scans) {
    events.push({
      at: scan.createdAt,
      node: `${scan.scannedBy} ${scan.type === "PICK" ? "拣货扫描" : "复核扫描"}${
        scan.message ? ` · ${scan.message}` : ""
      }`,
      tail: scan.result,
      tone: scan.result === "OK" ? undefined : "danger",
    });
  }
  for (const log of logs) {
    events.push({
      at: log.createdAt,
      node: `${log.requestedBy} ${log.reprintReason ? "补打" : "打印"}${PrintDocumentKindLabel[log.kind]}`,
      tail: `PRT-${log.id.slice(0, 4).toUpperCase()}`,
      tone: log.reprintReason ? "danger" : "moss",
    });
  }
  if (view.shippedAt) {
    events.push({ at: view.shippedAt, node: "确认发货，计入实发", tail: "SHIPPED", tone: "moss" });
  }

  const sorted = events.sort((left, right) => right.at.localeCompare(left.at));
  const shown = sorted.slice(0, 5);

  return (
    <section className="wx-card">
      <div className={`wx-card-head ${styles.sideHead}`}>
        <h2>审计</h2>
        <span className="right">
          {sorted.length} 条{" "}
          <Link href="/logs" className="wx-link-btn">
            查看全部
          </Link>
        </span>
      </div>
      <div className={`wx-card-body ${styles.sideBody}`}>
        <div className={styles.audit}>
          {shown.map((event, index) => (
            <div key={`${event.at}-${index}`} className={styles.auditRow}>
              <time className={styles.auditTime}>{stamp(event.at)}</time>
              <span className={styles.auditText}>{event.node}</span>
              <span
                className={`${styles.auditTail} ${
                  event.tone === "danger" ? styles.auditDanger : event.tone === "moss" ? styles.auditMoss : ""
                }`}
              >
                {event.tail}
              </span>
            </div>
          ))}
        </div>
      </div>
    </section>
  );
}

/* ------------------------------------------------------------------ */
/* 状态流转                                                            */
/* ------------------------------------------------------------------ */

function FlowCard({ view }: { view: ShipmentView }) {
  const steps = ["DRAFT", "PACKED", "SHIPPED", "DELIVERED"] as const;
  const current = view.status;
  const cancelled = current === "CANCELLED";
  const shippedStage = current === "SHIPPED" || current === "DELIVERED";

  return (
    <section className="wx-card">
      <div className={`wx-card-head ${styles.sideHead}`}>
        <h2>状态流转</h2>
        <span
          className={`right ${shippedStage ? styles.rightMoss : cancelled ? styles.rightDanger : ""}`}
        >
          当前 {current}
        </span>
      </div>
      <div className={`wx-card-body ${styles.sideBody}`}>
        <div className={styles.stateFlow}>
          <div className={styles.flowRow}>
            {steps.map((step, index) => (
              <span key={step} className={styles.flowItem}>
                <span
                  className={`${styles.flowPill} ${
                    step === current
                      ? shippedStage
                        ? styles.flowOnMoss
                        : styles.flowOnAccent
                      : shippedStage && (step === "DRAFT" || step === "PACKED")
                        ? styles.flowDone
                        : ""
                  }`}
                >
                  {step}
                </span>
                {index < steps.length - 1 && <span className={styles.flowArrow}>→</span>}
              </span>
            ))}
          </div>
          <div className={styles.flowBranch}>
            <span className={styles.flowBranchMark}>↳</span>
            <span
              className={`${styles.flowPill} ${cancelled ? styles.flowOnDanger : ""}`}
            >
              CANCELLED
            </span>
            <span className={styles.flowBranchNote}>仅保留历史记录</span>
          </div>
        </div>
        <p className={styles.checkNote}>
          取消发货单不在本屏提供写入路径；CANCELLED 仅作为历史枚举值保留。
        </p>
      </div>
    </section>
  );
}

/* ------------------------------------------------------------------ */
/* 确认发货对话框                                                      */
/* ------------------------------------------------------------------ */

function ConfirmDialog({
  view,
  busy,
  onClose,
  onConfirm,
}: {
  view: ShipmentView;
  busy: boolean;
  onClose: () => void;
  onConfirm: () => Promise<void>;
}) {
  const units = unitsOf(view.items);
  const unit = unitText(units);
  const single = units.length === 1;
  const blocked = view.printBlockedReason;
  const liveBoxes = view.boxes.filter((box) => box.status !== "VOIDED").length;

  return (
    <div
      className={styles.overlay}
      role="dialog"
      aria-modal="true"
      aria-label="确认发货"
      onClick={(event) => {
        if (event.target === event.currentTarget) onClose();
      }}
    >
      <div className={styles.modal}>
        <h2>确认发货</h2>
        <p>
          确认后本单计入实发，订单推进到 <span className={styles.mono}>SHIPPED</span>；数量已按服务端快照校验。
        </p>

        <div className={styles.modalSummary}>
          <div className={styles.modalRow}>
            <span>订单</span>
            <b>{view.orderNo}</b>
          </div>
          <div className={styles.modalRow}>
            <span>本单行</span>
            <b>{lineSummary(view)}</b>
          </div>
          <div className={styles.modalRow}>
            <span>箱记录</span>
            <b>
              {liveBoxes} 箱 / {single ? `${num(view.boxQuantity)} ${unit}` : "按行"}
            </b>
          </div>
          <div className={styles.modalRow}>
            <span>打印</span>
            <b>{blocked ? BLOCKED_LABEL[blocked] : "可领取"}</b>
          </div>
          <div className={`${styles.modalRow} ${styles.modalRowBig}`}>
            <span>计入实发</span>
            <b>
              {single ? num(view.totalQuantity) : "按行"}{" "}
              <span className={styles.modalUnit}>{unit}</span>
            </b>
          </div>
        </div>

        <div className={styles.modalWarn}>
          <svg width="14" height="14" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.5">
            <path d="M8 2.2l6 10.6H2z" />
            <path d="M8 6v3.1" />
            <circle cx="8" cy="10.9" r=".7" fill="currentColor" stroke="none" />
          </svg>
          <span>确认后按当前快照冻结；补打沿原快照，不新建发货单，也不可撤销。</span>
        </div>

        <div className={styles.modalActions}>
          <button type="button" className="wx-btn secondary" onClick={onClose} disabled={busy}>
            取消
          </button>
          <button type="button" className="wx-btn primary" onClick={() => void onConfirm()} disabled={busy}>
            {busy ? "确认中…" : "确认发货"}
          </button>
        </div>
      </div>
    </div>
  );
}