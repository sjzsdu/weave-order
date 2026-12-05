import { Input, Text, View } from "@tarojs/components";
import { useRouter } from "@tarojs/taro";
import { useMemo, useState } from "react";
import { ApiError } from "@weave-order/core";
import type { ScanResult, ShipmentStatus } from "@weave-order/schema";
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
import { SHIPMENT_BLOCKER_TEXT, shipmentReadiness } from "../../domain/shipment/readiness";
import { buildOrderProgress, shipmentNo } from "../../domain/shipment/progress";
import type { OrderLineProgress } from "../../domain/shipment/progress";
import { UNIT_LABEL, formatMilli, formatQuantity, parseMilli } from "../../lib/format";
import { useOrderShipping, useShipmentView } from "../../lib/hooks";
import { shipmentWriteFailure } from "../../lib/shipment-failure";
import { api } from "../../lib/runtime";

const SHIPMENT_STATUS_LABEL: Record<ShipmentStatus, string> = {
  DRAFT: "草稿 DRAFT",
  PACKED: "已封箱 PACKED",
  SHIPPED: "已确认 SHIPPED",
  DELIVERED: "已签收 DELIVERED",
  CANCELLED: "已取消 CANCELLED",
};

const BOX_STATUS_LABEL: Record<"OPEN" | "PACKED" | "VOIDED", string> = {
  OPEN: "未封箱",
  PACKED: "已复核",
  VOIDED: "已作废",
};

type Busy = "create" | "boxes" | "pick" | "verify" | "print" | "ship" | null;

interface Notice {
  tone: "ok" | "warn" | "danger";
  text: string;
}

/**
 * S-004 发货准备与确认（`.final-state/ui/mockups/mobile/s-004-shipment-prep`）。
 *
 * 两种入口共用一个页面：
 * - 不带 `shipmentId`：新建发货单 —— 按行填本单数量（就地校验可建量 Q−S−R）+ 收货地址，
 *   提交走 `POST /api/orders/:id/shipments`；
 * - 带 `shipmentId`：打开已有发货单 —— 建箱 / 拣货扫码 / 扫码复核 / 一键打印 / 确认发货，
 *   分别对应 C-002 的四个既有接口，页面不造新动作。
 *
 * 拦截口径按服务端视图：`printBlockedReason` 非空时打印与确认都不可用（差异未核对
 * 前不允许出纸与发货），已确认 / 已取消的发货单只读。写失败按 409 / 403 / 422 分开处理
 * （`lib/shipment-failure.ts`）：409 与 422 重读快照，403 明确「未执行」。
 */
export default function ShipmentPrepPage() {
  const router = useRouter();
  const orderId = router.params.orderId ?? "";
  const [shipmentId, setShipmentId] = useState<string | null>(router.params.shipmentId ?? null);
  const shipping = useOrderShipping(orderId);
  const view = useShipmentView(shipmentId);
  const [lines, setLines] = useState<Record<string, string>>({});
  const [address, setAddress] = useState("");
  const [carrier, setCarrier] = useState("");
  const [tracking, setTracking] = useState("");
  const [boxCount, setBoxCount] = useState("1");
  const [pickCode, setPickCode] = useState("");
  const [pickQty, setPickQty] = useState("");
  const [verifyBoxQr, setVerifyBoxQr] = useState("");
  const [verifyItemCode, setVerifyItemCode] = useState("");
  const [verifyQty, setVerifyQty] = useState("");
  const [busy, setBusy] = useState<Busy>(null);
  const [notice, setNotice] = useState<Notice | null>(null);
  const [lastScan, setLastScan] = useState<ScanResult | null>(null);

  const progress = useMemo(
    () => (shipping.data ? buildOrderProgress(shipping.data.order, shipping.data.shipments) : null),
    [shipping.data],
  );
  const shipment = view.data ?? null;
  const readiness = shipment ? shipmentReadiness(shipment) : null;

  const reload = async () => {
    await Promise.all([shipping.refetch(), shipmentId ? view.refetch() : Promise.resolve()]);
  };

  const fail = async (error: unknown) => {
    const failure = shipmentWriteFailure(error);
    setNotice({ tone: failure.kind === "forbidden" ? "danger" : "warn", text: failure.message });
    if (failure.reload) await reload();
  };

  const createShipment = async () => {
    if (!progress) return;
    const items: Array<{
      orderItemId: string;
      quantity: { value: number; unit: OrderLineProgress["unit"] };
    }> = [];
    for (const line of progress.lines) {
      const text = lines[line.orderItemId]?.trim() ?? "";
      if (text === "") continue;
      const milli = parseMilli(text, { allowZero: true });
      if (milli === null) {
        setNotice({ tone: "danger", text: `「${line.description}」数量最多三位小数` });
        return;
      }
      if (milli === 0) continue;
      if (milli > line.availableMilli) {
        setNotice({
          tone: "danger",
          text: `「${line.description}」超出可建量 ${formatQuantity(line.availableMilli, line.unit)}`,
        });
        return;
      }
      items.push({
        orderItemId: line.orderItemId,
        quantity: { value: milli / 1000, unit: line.unit },
      });
    }
    if (items.length === 0) {
      setNotice({ tone: "warn", text: "至少填一行本单数量" });
      return;
    }
    setBusy("create");
    setNotice(null);
    try {
      const created = await api.createOrderShipment(orderId, {
        items,
        address: address.trim() ? address.trim() : null,
        carrier: carrier.trim() ? carrier.trim() : null,
        trackingNumber: tracking.trim() ? tracking.trim() : null,
      });
      setShipmentId(created.id);
      setNotice({ tone: "ok", text: `已创建发货单 ${shipmentNo(created.id)}，接着建箱与扫码复核` });
      await reload();
    } catch (error) {
      await fail(error);
    } finally {
      setBusy(null);
    }
  };

  const createBoxes = async () => {
    if (!shipmentId) return;
    const count = Number(boxCount);
    if (!Number.isInteger(count) || count < 1 || count > 200) {
      setNotice({ tone: "danger", text: "箱数填 1–200 的整数" });
      return;
    }
    setBusy("boxes");
    setNotice(null);
    try {
      await api.addShipmentBoxes(shipmentId, { count, autoAssign: true });
      setNotice({ tone: "ok", text: `已生成 ${count} 个箱号，明细按行均分` });
      await reload();
    } catch (error) {
      await fail(error);
    } finally {
      setBusy(null);
    }
  };

  const pickScan = async () => {
    if (!shipmentId) return;
    if (!pickCode.trim()) {
      setNotice({ tone: "warn", text: "扫或输入商品码再提交" });
      return;
    }
    const quantity = pickQty.trim() === "" ? undefined : parseMilli(pickQty, { allowZero: true });
    if (quantity === null) {
      setNotice({ tone: "danger", text: "拣货数量格式不对" });
      return;
    }
    setBusy("pick");
    setNotice(null);
    try {
      const result = await api.pickShipmentCode(shipmentId, {
        code: pickCode.trim(),
        ...(quantity ? { quantity: quantity / 1000 } : {}),
      });
      setLastScan(result);
      setNotice({
        tone: result.ok ? "ok" : "warn",
        text: `拣货扫码：${result.message}`,
      });
      setPickCode("");
      await reload();
    } catch (error) {
      await fail(error);
    } finally {
      setBusy(null);
    }
  };

  const verifyScan = async () => {
    if (!shipmentId) return;
    const quantity = parseMilli(verifyQty);
    if (!verifyBoxQr.trim() || !verifyItemCode.trim() || quantity === null) {
      setNotice({ tone: "warn", text: "复核要填箱唛、商品码与数量" });
      return;
    }
    setBusy("verify");
    setNotice(null);
    try {
      const result = await api.verifyShipmentCode(shipmentId, {
        boxQr: verifyBoxQr.trim(),
        itemCode: verifyItemCode.trim(),
        quantity: quantity / 1000,
      });
      setLastScan(result);
      setNotice({ tone: result.ok ? "ok" : "danger", text: `复核：${result.message}` });
      await reload();
    } catch (error) {
      await fail(error);
    } finally {
      setBusy(null);
    }
  };

  const printDocs = async () => {
    if (!shipmentId) return;
    setBusy("print");
    setNotice(null);
    try {
      const batch = await api.printShipmentDocs(shipmentId);
      setNotice({
        tone: "ok",
        text:
          batch.jobs.length > 0
            ? `已入打印队列 ${batch.jobs.length} 个任务（拣货单 / 箱唛 / 发货单）`
            : "同一份单据已在队列中：未重复出纸",
      });
      await reload();
    } catch (error) {
      await fail(error);
    } finally {
      setBusy(null);
    }
  };

  const confirmShipment = async () => {
    if (!shipmentId) return;
    setBusy("ship");
    setNotice(null);
    try {
      const confirmed = await api.confirmShipment(shipmentId);
      setNotice({
        tone: "ok",
        text: `已确认发货：计入实发 ${formatQuantity(
          Math.round(confirmed.totalQuantity * 1000),
          confirmed.items[0]?.unit ?? "meter",
        )}`,
      });
      await reload();
    } catch (error) {
      await fail(error);
    } finally {
      setBusy(null);
    }
  };

  if (!orderId) {
    return (
      <Page>
        <NavBar title="发货准备" />
        <EmptyState title="缺少订单" desc="请从订单发货进度进入。" />
      </Page>
    );
  }

  if (!shipment && (shipping.isLoading || view.isLoading) && !progress) {
    return (
      <Page>
        <NavBar title="发货准备" />
        <Loading />
      </Page>
    );
  }

  const loadError = shipping.isError ? shipping.error : view.isError ? view.error : null;
  if (loadError && !progress) {
    const notFound = loadError instanceof ApiError && loadError.status === 404;
    return (
      <Page>
        <NavBar title="发货准备" />
        <EmptyState
          title={notFound ? "单据不存在" : "发货准备暂时不可用"}
          desc={loadError instanceof Error ? loadError.message : "请稍后重试。"}
          action={
            <Button variant="soft" onClick={() => void reload()}>
              重试
            </Button>
          }
        />
      </Page>
    );
  }

  return (
    <Page>
      <NavBar title="发货准备" subtitle={shipment ? shipmentNo(shipment.id) : undefined} />
      <View className="page-sub">
        {/*
         * 单据为准确认：发货单自带 orderNo / customerName，不拿路由参数里的 orderId 拼标题
         * —— 从别处贴进来的链接可能带着另一张订单的 id，标题不能跟着错。
         */}
        {shipment
          ? `${shipment.customerName} · ${shipment.orderNo}`
          : shipping.data
            ? `${shipping.data.customer.name} · ${shipping.data.order.code}`
            : orderId}
      </View>

      {notice && <View className={`ship-notice ship-notice-${notice.tone}`}>{notice.text}</View>}

      {!shipment ? (
        <CreatePanel
          lines={progress?.lines ?? []}
          values={lines}
          onChange={(orderItemId, value) =>
            setLines((current) => ({ ...current, [orderItemId]: value }))
          }
          address={address}
          carrier={carrier}
          tracking={tracking}
          onAddress={setAddress}
          onCarrier={setCarrier}
          onTracking={setTracking}
          busy={busy === "create"}
          onCreate={() => void createShipment()}
        />
      ) : (
        <>
          <Card>
            <View className="row">
              <View>
                <View className="list-title mono">{shipmentNo(shipment.id)}</View>
                <View className="list-sub">
                  {shipment.items.length} 行 · 合计{" "}
                  {formatQuantity(
                    Math.round(shipment.totalQuantity * 1000),
                    shipment.items[0]?.unit ?? "meter",
                  )}
                </View>
              </View>
              <Badge tone={readiness?.editable ? "warn" : "accent"}>
                {SHIPMENT_STATUS_LABEL[shipment.status]}
              </Badge>
            </View>
            {shipment.trackingNumber && (
              <View className="footnote">
                {shipment.carrier ?? "承运商未填"} · {shipment.trackingNumber}
              </View>
            )}
            <View className="footnote">
              收货地址：
              {shipment.address?.trim() ? shipment.address : "未填（确认发货需地址或客户联系电话）"}
            </View>
          </Card>

          <SectionTitle title="本单行" hint="数量在创建时确定，本页只读" />
          <Card className="card-flat">
            {shipment.items.map((item) => (
              <View key={item.shipmentItemId} className="ship-row">
                <View className="ship-row-main">
                  <View className="list-title">{item.description}</View>
                  <View className="list-sub">
                    样卡 {item.sampleCode || "—"} · 订购{" "}
                    {formatMilli(Math.round(item.orderedQuantity * 1000))} / 累计实发{" "}
                    {formatMilli(Math.round(item.shippedQuantity * 1000))} {UNIT_LABEL[item.unit]}
                  </View>
                </View>
                <Text className="mono">{formatMilli(Math.round(item.quantity * 1000))}</Text>
              </View>
            ))}
          </Card>

          <SectionTitle
            title="箱记录"
            hint="作废箱不参与打印与发货"
            extra={<Badge>{readiness?.liveBoxCount ?? 0} 箱</Badge>}
          />
          <Card className="card-flat">
            {shipment.boxes.length === 0 ? (
              <View className="muted">还没有箱号。</View>
            ) : (
              shipment.boxes.map((box) => (
                <View key={box.id} className="ship-row">
                  <View className="ship-row-main">
                    <View className="list-title mono">{box.boxNo}</View>
                    <View className="list-sub">
                      {box.items.map((item) => item.description).join("、") || "空箱"} ·{" "}
                      {formatMilli(Math.round(box.quantity * 1000))}{" "}
                      {UNIT_LABEL[box.items[0]?.unit ?? "piece"]}
                    </View>
                  </View>
                  <Badge
                    tone={
                      box.hasDiscrepancy ? "danger" : box.status === "PACKED" ? "accent" : "neutral"
                    }
                  >
                    {box.hasDiscrepancy ? "有差异" : BOX_STATUS_LABEL[box.status]}
                  </Badge>
                </View>
              ))
            )}
            {readiness?.editable && shipment.boxes.length === 0 && (
              <View className="row" style={{ marginTop: "16px" }}>
                <Input
                  className="input"
                  type="number"
                  value={boxCount}
                  placeholder="箱数"
                  onInput={(event) => setBoxCount(event.detail.value)}
                />
                <Button small loading={busy === "boxes"} onClick={() => void createBoxes()}>
                  建箱
                </Button>
              </View>
            )}
            <View className="footnote">
              箱内合计 {formatMilli(Math.round(shipment.boxQuantity * 1000))} · 本单{" "}
              {formatMilli(Math.round(shipment.totalQuantity * 1000))}（须相等）
            </View>
          </Card>

          <SectionTitle title="扫码" hint="先拣货，再按箱复核" />
          <Card className="card-flat">
            <View className="field-label">拣货扫码</View>
            <View className="row">
              <Input
                className="input"
                value={pickCode}
                placeholder="商品码或箱唛"
                onInput={(event) => setPickCode(event.detail.value)}
              />
              <Input
                className="input"
                type="digit"
                value={pickQty}
                placeholder="数量（可选）"
                onInput={(event) => setPickQty(event.detail.value)}
              />
            </View>
            <View className="actions">
              <Button
                small
                variant="soft"
                disabled={!readiness?.editable}
                loading={busy === "pick"}
                onClick={() => void pickScan()}
              >
                记录拣货
              </Button>
            </View>

            <View className="field-label" style={{ marginTop: "20px" }}>
              扫码复核
            </View>
            <Input
              className="input"
              value={verifyBoxQr}
              placeholder="箱唛二维码内容"
              onInput={(event) => setVerifyBoxQr(event.detail.value)}
            />
            <View className="row" style={{ marginTop: "12px" }}>
              <Input
                className="input"
                value={verifyItemCode}
                placeholder="商品码"
                onInput={(event) => setVerifyItemCode(event.detail.value)}
              />
              <Input
                className="input"
                type="digit"
                value={verifyQty}
                placeholder="本次数量"
                onInput={(event) => setVerifyQty(event.detail.value)}
              />
            </View>
            <View className="actions">
              <Button
                small
                variant="soft"
                disabled={!readiness?.editable}
                loading={busy === "verify"}
                onClick={() => void verifyScan()}
              >
                提交复核
              </Button>
            </View>
            {lastScan && (
              <View className="footnote">
                最近一次扫码：{lastScan.result} · {lastScan.message}
              </View>
            )}
            {!readiness?.editable && (
              <View className="footnote">已确认 / 已取消的发货单只读，不接受建箱与扫码。</View>
            )}
          </Card>

          <SectionTitle title="打印" hint="拣货单 + 箱唛 + 发货单" />
          <Card className="card-flat">
            <View className="row">
              <Text className="muted">
                {readiness?.printBlocker
                  ? SHIPMENT_BLOCKER_TEXT[readiness.printBlocker]
                  : "差异已核对，可一键打印"}
              </Text>
              <Button
                small
                variant="soft"
                disabled={Boolean(readiness?.printBlocker)}
                loading={busy === "print"}
                onClick={() => void printDocs()}
              >
                打印
              </Button>
            </View>
            <View className="footnote">重复点击按「单据 + 版本 + 份数」去重，不会重复出纸。</View>
          </Card>

          <SectionTitle title="本单校验" hint="实时预检，服务端锁内再校验一次" />
          <Card className="card-flat">
            <CheckRow
              ok={readiness?.quantitiesMatched ?? false}
              label="箱内合计 = 本单数量"
              value={`${formatMilli(Math.round(shipment.boxQuantity * 1000))} / ${formatMilli(
                Math.round(shipment.totalQuantity * 1000),
              )}`}
            />
            <CheckRow
              ok={(readiness?.openBoxCount ?? 0) === 0 && (readiness?.liveBoxCount ?? 0) > 0}
              label="箱已全部复核封箱"
              value={`未封箱 ${readiness?.openBoxCount ?? 0}`}
            />
            <CheckRow
              ok={(readiness?.discrepancyBoxCount ?? 0) === 0}
              label="无未处理差异"
              value={`${readiness?.discrepancyBoxCount ?? 0} 箱`}
            />
            <CheckRow
              ok={readiness?.hasAddress ?? false}
              label="收货地址已填"
              value={readiness?.hasAddress ? "已填" : "使用客户联系电话"}
            />
          </Card>

          <SectionTitle title="确认摘要" hint="确认后计入实发并冻结快照" />
          <Card className="card-flat">
            <View className="row">
              <Text className="muted">订单</Text>
              <Text className="mono">{shipment.orderNo}</Text>
            </View>
            <View className="row">
              <Text className="muted">本单行</Text>
              <Text>
                {shipment.items.length} 行 /{" "}
                {formatMilli(Math.round(shipment.totalQuantity * 1000))}
              </Text>
            </View>
            <View className="row">
              <Text className="muted">箱记录</Text>
              <Text>
                {readiness?.liveBoxCount ?? 0} 箱 /{" "}
                {formatMilli(Math.round(shipment.boxQuantity * 1000))}
              </Text>
            </View>
            <View className="row">
              <Text className="muted">确认后计入实发</Text>
              <Text className="mono">{formatMilli(Math.round(shipment.totalQuantity * 1000))}</Text>
            </View>
          </Card>

          <View className="ship-bottom">
            <View className="ship-bottom-hint">
              {readiness?.shipBlocker
                ? SHIPMENT_BLOCKER_TEXT[readiness.shipBlocker]
                : "确认后计入实发并冻结快照，箱与明细锁定"}
            </View>
            <Button
              block
              disabled={Boolean(readiness?.shipBlocker)}
              loading={busy === "ship"}
              onClick={() => void confirmShipment()}
            >
              确认发货
            </Button>
          </View>
        </>
      )}
    </Page>
  );
}

function CreatePanel({
  lines,
  values,
  onChange,
  address,
  carrier,
  tracking,
  onAddress,
  onCarrier,
  onTracking,
  busy,
  onCreate,
}: {
  lines: OrderLineProgress[];
  values: Record<string, string>;
  onChange: (orderItemId: string, value: string) => void;
  address: string;
  carrier: string;
  tracking: string;
  onAddress: (value: string) => void;
  onCarrier: (value: string) => void;
  onTracking: (value: string) => void;
  busy: boolean;
  onCreate: () => void;
}) {
  const overLimit = lines.filter((line) => {
    const milli = parseMilli(values[line.orderItemId] ?? "", { allowZero: true });
    return milli !== null && milli > line.availableMilli;
  });

  return (
    <>
      <SectionTitle title="本单行" hint="占用未发 · 前端预校验不替代锁" />
      <Card>
        {lines.length === 0 && <View className="muted">没有可发的订单行。</View>}
        {lines.map((line) => {
          const milli = parseMilli(values[line.orderItemId] ?? "", { allowZero: true });
          const over = milli !== null && milli > line.availableMilli;
          return (
            <View key={line.orderItemId} className={`ship-line${over ? " ship-line-danger" : ""}`}>
              <View className="ship-line-head">
                <Text className="ship-line-title">{line.description}</Text>
                <Text className="tiny">
                  可建 {formatQuantity(Math.max(line.availableMilli, 0), line.unit)}
                </Text>
              </View>
              <View className="row" style={{ marginTop: "10px" }}>
                <Input
                  className="input"
                  type="digit"
                  value={values[line.orderItemId] ?? ""}
                  placeholder="本单数量"
                  onInput={(event) => onChange(line.orderItemId, event.detail.value)}
                />
                <Text className="tiny">{UNIT_LABEL[line.unit]}</Text>
              </View>
              {over && <View className="field-error">超出可建量</View>}
            </View>
          );
        })}
        <View className="footnote">
          精度 0.001，数量先换整数毫单位再比对；锁内仍会按最新可建量校验。
        </View>
      </Card>

      <SectionTitle title="收货与承运" hint="确认发货前必须有地址或客户电话" />
      <Card>
        <View className="field-label">收货地址</View>
        <Input
          className="input"
          value={address}
          placeholder="客户收货地址"
          onInput={(event) => onAddress(event.detail.value)}
        />
        <View className="row" style={{ marginTop: "12px" }}>
          <Input
            className="input"
            value={carrier}
            placeholder="承运商（可选）"
            onInput={(event) => onCarrier(event.detail.value)}
          />
          <Input
            className="input"
            value={tracking}
            placeholder="运单号（可选）"
            onInput={(event) => onTracking(event.detail.value)}
          />
        </View>
        <View className="footnote">
          发货单创建后不提供数量与地址编辑接口：确认前请核对，错了重新开单并作废旧单。
        </View>
      </Card>

      <View className="ship-bottom">
        <View className="ship-bottom-hint">
          {overLimit.length > 0 ? "有行超出可建量，先改数量" : "创建后进入建箱与扫码复核"}
        </View>
        <Button block disabled={overLimit.length > 0} loading={busy} onClick={onCreate}>
          创建发货单
        </Button>
      </View>
    </>
  );
}

function CheckRow({ ok, label, value }: { ok: boolean; label: string; value: string }) {
  return (
    <View className="ship-check">
      <Badge tone={ok ? "accent" : "warn"}>{ok ? "✓" : "!"}</Badge>
      <Text>{label}</Text>
      <Text className="ship-check-val">{value}</Text>
    </View>
  );
}
