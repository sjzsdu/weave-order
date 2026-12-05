import { Text, View } from "@tarojs/components";
import { useRouter } from "@tarojs/taro";
import { useMemo } from "react";
import { ApiError } from "@weave-order/core";
import type { Shipment, ShipmentStatus } from "@weave-order/schema";
import {
  Badge,
  Button,
  Card,
  EmptyState,
  Loading,
  NavBar,
  Page,
  SectionTitle,
} from "../../components/ui";
import {
  buildOrderProgress,
  formatQuantityByUnit,
  shipmentNo,
} from "../../domain/shipment/progress";
import { UNIT_LABEL, formatQuantity } from "../../lib/format";
import { useOrderShipping } from "../../lib/hooks";
import { openShipmentPrep } from "../../routes";

/**
 * S-003 订单分批发货进度（`.final-state/ui/mockups/mobile/s-003-order-progress`）。
 *
 * 分区与 mockup 一一对应：数量概览 → 订单行进度 → 异常 → 发货单 → 数量口径。
 *
 * 数据只有两个来源：`GET /api/orders/:id/workbench`（行与客户）与
 * `GET /api/orders/:id/shipments`（发货单）。实数 S / 占用 R 与「未发 Q−S」
 * 「可新建 Q−S−R」按 C-002 读模型换算（`domain/shipment/progress.ts`），
 * 页面自己不算业务字段：行、单位、数量都来自快照。
 */

const SHIPMENT_STATUS_LABEL: Record<ShipmentStatus, string> = {
  DRAFT: "草稿",
  PACKED: "已封箱",
  SHIPPED: "已发货",
  DELIVERED: "已签收",
  CANCELLED: "已取消",
};

const SHIPMENT_STATUS_TONE: Record<
  ShipmentStatus,
  "neutral" | "accent" | "warn" | "danger" | "info"
> = {
  DRAFT: "warn",
  PACKED: "info",
  SHIPPED: "accent",
  DELIVERED: "accent",
  CANCELLED: "neutral",
};

export default function OrderShippingPage() {
  const router = useRouter();
  const orderId = router.params.orderId ?? "";
  const shipping = useOrderShipping(orderId);
  const data = shipping.data;
  const progress = useMemo(
    () => (data ? buildOrderProgress(data.order, data.shipments) : null),
    [data],
  );

  if (shipping.isLoading && !data) {
    return (
      <Page>
        <NavBar title="发货进度" />
        <Loading />
      </Page>
    );
  }

  if (shipping.isError || !data || !progress) {
    const notFound = shipping.error instanceof ApiError && shipping.error.status === 404;
    return (
      <Page>
        <NavBar title="发货进度" />
        <EmptyState
          title={notFound ? "订单不存在" : "发货进度暂时不可用"}
          desc={
            notFound
              ? "可能已交接给其他同事，或链接已过期。"
              : shipping.error instanceof Error
                ? shipping.error.message
                : "请稍后重试。"
          }
          action={
            <Button variant="soft" onClick={() => void shipping.refetch()}>
              重试
            </Button>
          }
        />
      </Page>
    );
  }

  const { order, customer, shipments } = data;
  const canShipMore = progress.lines.some((line) => line.availableMilli > 0);

  return (
    <Page>
      <NavBar title="发货进度" subtitle={order.code} />
      <View className="page-sub">
        {customer.name} · {order.code}
      </View>

      <Card>
        <View className="row">
          <View>
            <View className="list-title">分批发货进度</View>
            <View className="list-sub">
              {progress.fullyShipped ? "每行已齐量" : "部分发货"} · 综合 {progress.progressPct}%
            </View>
          </View>
          <Badge tone={progress.fullyShipped ? "accent" : "warn"}>
            {progress.fullyShipped ? "全部实发" : "部分发货"}
          </Badge>
        </View>
        <View className="footnote">服务端一致快照：行与发货单各读一次，端上不自算权威值。</View>
      </Card>

      {progress.units.map((unit) => (
        <Card key={unit.unit}>
          <View className="row">
            <View className="list-title">数量概览</View>
            <Text className="tiny">
              {unit.lineCount} 行 · 按{UNIT_LABEL[unit.unit]}计
            </Text>
          </View>
          <View className="stats" style={{ marginTop: "16px" }}>
            <View className="stat">
              <View className="stat-value">{formatQuantity(unit.orderedMilli, unit.unit)}</View>
              <View className="stat-label">订购 Q</View>
            </View>
            <View className="stat">
              <View className="stat-value stat-accent">
                {formatQuantity(unit.shippedMilli, unit.unit)}
              </View>
              <View className="stat-label">实发 S</View>
            </View>
            <View className="stat">
              <View className="stat-value stat-warn">
                {formatQuantity(unit.occupiedMilli, unit.unit)}
              </View>
              <View className="stat-label">占用 R</View>
            </View>
            <View className="stat">
              <View className={`stat-value${unit.unshippedMilli < 0 ? " stat-danger" : ""}`}>
                {formatQuantity(unit.unshippedMilli, unit.unit)}
              </View>
              <View className="stat-label">未发 Q−S</View>
            </View>
          </View>
        </Card>
      ))}

      <SectionTitle title="订单行进度" hint="按行按单位，不跨单位合计" />
      <Card>
        {progress.lines.map((line) => {
          const anomalous = line.unshippedMilli < 0 || line.availableMilli < 0;
          return (
            <View
              key={line.orderItemId}
              className={`ship-line${anomalous ? " ship-line-danger" : ""}`}
            >
              <View className="ship-line-head">
                <Text className="ship-line-title">{line.description}</Text>
                <Text className="tiny">行 {line.position}</Text>
                <Text className="mono">{line.progressPct}%</Text>
              </View>
              <View className="ship-line-nums">
                <View>
                  <View className="k">订购</View>
                  <View className="v">{formatQuantity(line.orderedMilli, line.unit)}</View>
                </View>
                <View>
                  <View className="k">实发</View>
                  <View className="v">{formatQuantity(line.shippedMilli, line.unit)}</View>
                </View>
                <View>
                  <View className="k">占用</View>
                  <View className="v">{formatQuantity(line.occupiedMilli, line.unit)}</View>
                </View>
                <View>
                  <View className="k">未发</View>
                  <View className={`v${line.unshippedMilli < 0 ? " v-danger" : ""}`}>
                    {formatQuantity(line.unshippedMilli, line.unit)}
                  </View>
                </View>
              </View>
              <View className="ship-progress">
                <View
                  className={`ship-progress-fill${anomalous ? " ship-progress-danger" : ""}`}
                  style={{ width: `${line.progressPct}%` }}
                />
              </View>
              <View className="row" style={{ marginTop: "12px" }}>
                <Text className={`tiny${anomalous ? " warn-text" : ""}`}>
                  {anomalous
                    ? `超发 ${formatQuantity(-line.unshippedMilli, line.unit)}`
                    : `可新建 ${formatQuantity(Math.max(line.availableMilli, 0), line.unit)}`}
                </Text>
                {line.availableMilli > 0 && (
                  <Button small onClick={() => openShipmentPrep({ orderId })}>
                    安排发货
                  </Button>
                )}
              </View>
              <View className="footnote">
                本行单位：{UNIT_LABEL[line.unit]} · 数字随发货单状态变化，不做本地推算
              </View>
            </View>
          );
        })}
      </Card>

      {progress.anomalies.length > 0 && (
        <>
          <SectionTitle
            title="异常"
            hint="不截零、不删除历史记录"
            extra={<Badge tone="danger">{progress.anomalies.length} 项</Badge>}
          />
          <Card className="card-draft">
            {progress.anomalies.map((anomaly) => (
              <View key={`${anomaly.orderItemId}-${anomaly.kind}`} className="row">
                <View>
                  <View className="list-title">
                    行 {anomaly.position} {anomaly.description}
                  </View>
                  <View className="list-sub">
                    {anomaly.kind === "OVER_SHIPPED"
                      ? `超发 ${formatQuantity(anomaly.exceedMilli, anomaly.unit)}（实发 ${formatQuantity(
                          anomaly.shippedMilli,
                          anomaly.unit,
                        )} / 订购 ${formatQuantity(anomaly.orderedMilli, anomaly.unit)}）`
                      : `占用超出未发 ${formatQuantity(anomaly.exceedMilli, anomaly.unit)}`}
                  </View>
                </View>
                <Badge tone="danger">人工核对</Badge>
              </View>
            ))}
            <View className="footnote">
              暂停新建发货，由人核对来源；不删除历史记录修平，也不把负值截成 0。
            </View>
          </Card>
        </>
      )}

      <SectionTitle
        title="发货单"
        hint="原始记录，点开看箱与扫码"
        extra={<Badge>{shipments.length} 张</Badge>}
      />
      <Card className="card-flat">
        {shipments.length === 0 ? (
          <View className="muted">还没有发货单。</View>
        ) : (
          shipments.map((shipment) => (
            <ShipmentRow key={shipment.id} orderId={orderId} shipment={shipment} />
          ))
        )}
      </Card>

      <SectionTitle title="数量口径" hint="C-002 读模型" />
      <Card className="card-flat">
        <View className="row">
          <Text className="muted">未发</Text>
          <Text className="mono">Q − S</Text>
        </View>
        <View className="row">
          <Text className="muted">可新建</Text>
          <Text className="mono">Q − S − R</Text>
        </View>
        <View className="row">
          <Text className="muted">占用 R</Text>
          <Text>DRAFT / PACKED 计占用，不计入实发</Text>
        </View>
        <View className="row">
          <Text className="muted">进度</Text>
          <Text>非「每行齐量且无异常」最高 99%</Text>
        </View>
      </Card>

      <View className="ship-bottom">
        <View className="ship-bottom-hint">
          {progress.anomalies.length > 0
            ? "存在超发行：暂停新建，请人工核对"
            : canShipMore
              ? "按行填写本单数量，超出可建量就地提示"
              : "每行已齐量 · 无可建量"}
        </View>
        <Button
          block
          disabled={!canShipMore || progress.anomalies.length > 0}
          onClick={() => openShipmentPrep({ orderId })}
        >
          安排发货
        </Button>
      </View>
    </Page>
  );
}

function ShipmentRow({ orderId, shipment }: { orderId: string; shipment: Shipment }) {
  return (
    <View
      className="ship-row"
      onClick={() => openShipmentPrep({ orderId, shipmentId: shipment.id })}
    >
      <View className="ship-row-main">
        <View className="list-title mono">{shipmentNo(shipment.id)}</View>
        <View className="list-sub">{formatQuantityByUnit(shipment.items)}</View>
      </View>
      <Badge tone={SHIPMENT_STATUS_TONE[shipment.status]}>
        {SHIPMENT_STATUS_LABEL[shipment.status]}
      </Badge>
    </View>
  );
}
