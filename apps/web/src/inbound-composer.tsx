"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import Link from "next/link";
import { useQuery } from "@tanstack/react-query";
import { useCustomers } from "@weave-order/core";
import type {
  InboundDetail,
  InboundFieldCard,
  InboundTask,
  IntentKind,
  JsonValue,
} from "@weave-order/schema";
import { Badge, Button, Spinner, cn } from "@weave-order/ui";
import { useApi } from "@/providers";
import { isAcceptedInboundFile, MAX_INBOUND_FILES, mimeOf } from "@/inbound-submit";
import { useInboundSubmit } from "@/use-inbound-submit";
import styles from "./inbound-composer.module.css";

const KIND_LABEL: Record<string, string> = {
  quote: "报价",
  sample: "建样品",
  customer: "建客户",
  unknown: "待确认",
};

const TASK_LINK: Record<string, (id: string) => string> = {
  customer: (id) => `/panorama/customers/${id}/review`,
  sample: (id) => `/panorama/samples/${id}/review`,
  // 事项详情页已下线（WAN-421）：报价落到报价列表，事项落到待关注所在的工作台。
  quote: () => "/panorama/quotes",
  item: () => "/workbench",
};

interface PendingFile {
  file: File;
  kind: "auto" | "bizcard" | "label" | "document";
}

/** 来源入口 → 人话。服务端只给枚举，展示名在前端统一。 */
const SOURCE_LABEL: Record<string, string> = {
  today: "工作台",
  "command-bar": "⌘K 快捷输入",
  "customer-360": "客户 360",
  "mobile-camera": "手机拍照",
  upload: "网页上传",
};

const TASK_STATUS_LABEL: Record<string, string> = {
  READY: "待开始",
  PENDING: "排队中",
  RUNNING: "办理中",
  SUCCEEDED: "已完成",
  NEEDS_INPUT: "待补充",
  FAILED: "失败",
};

const UNIT_LABEL: Record<string, string> = {
  meter: "米",
  kilogram: "公斤",
  yard: "码",
  piece: "件",
};

/** 统一的时间标签：理解态头部的来源时间与原件时间共用。 */
function timeLabel(iso?: string | null): string {
  const date = iso ? new Date(iso) : new Date();
  if (Number.isNaN(date.getTime())) return "—";
  const pad = (value: number) => String(value).padStart(2, "0");
  return `${pad(date.getMonth() + 1)}-${pad(date.getDate())} ${pad(date.getHours())}:${pad(
    date.getMinutes(),
  )}`;
}

function sourceLabelOf(source?: string | null): string {
  return source ? (SOURCE_LABEL[source] ?? source) : "网页输入";
}

/** 客户名归一：去掉空白与「有限公司 / 公司」后缀，才能把简称对上档案全称。 */
function normalizeCustomerName(value: string): string {
  return value
    .replace(/\s+/g, "")
    .replace(/(股份)?有限(责任)?公司$/g, "")
    .replace(/公司$/g, "");
}

/** 客户候选：只用真实客户档案，按识别到的名字互相包含匹配；匹配不到就不编候选。 */
function matchCustomerCandidates(
  list: Array<{
    id: string;
    name: string;
    code: string;
    pendingQuoteCount: number;
    lastContactAt: string | null;
  }>,
  needle: string,
  pickedId: string,
) {
  const target = normalizeCustomerName(needle);
  const picked = list.find((entry) => entry.id === pickedId) ?? null;
  if (!target) return picked ? [picked] : [];
  const hits = list.filter((entry) => {
    const name = normalizeCustomerName(entry.name);
    return name.length > 0 && (name.includes(target) || target.includes(name));
  });
  if (picked && !hits.some((entry) => entry.id === picked.id)) return [picked, ...hits];
  return hits;
}

/** 最近联系用「月-日」，与客户列表一致。 */
function shortDate(iso?: string | null): string {
  if (!iso) return "—";
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return "—";
  const pad = (value: number) => String(value).padStart(2, "0");
  return `${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
}

/** 附件用途 → 人话。 */
function attachmentKindLabel(kind: string): string {
  if (kind === "bizcard") return "名片";
  if (kind === "label" || kind === "fabric") return "面料标签";
  if (kind === "document") return "文档";
  return "原件";
}

function sourceLabel(card: InboundFieldCard): string {
  if (card.sourceKind === "manual") return "已填入";
  if (card.sourceKind === "bizcard") return "从名片提取";
  if (card.sourceKind === "label") return "从标签提取";
  if (card.sourceKind === "history") return "从历史补上";
  return "智能识别";
}

function valueText(value: JsonValue): string {
  if (typeof value === "string") return value;
  if (typeof value === "number" || typeof value === "boolean") return String(value);
  return value === null ? "" : JSON.stringify(value);
}

/**
 * 统一输入框（P0a-3）。
 *
 * 一次提交 = 一段话 + 多附件；服务端先出理解卡，用户确认或纠正后才真正去办。
 * 所有「识别」都以出处标注；未识别字段留空高亮，不预填猜测值。
 *
 * 三种形态（WAN-223）：
 * - `full`    —— 整页输入（`/inbound`），带标题与说明。
 * - `embedded`—— 抽屉里嵌入（增强档），同一套表单，但不再套一层整页卡片。
 * - `review`  —— 只校对已有理解卡，不再显示输入区。
 */
export function InboundComposer({
  initialText = "",
  initialContext,
  initialInboundId,
  initialFiles,
  autoFocus = false,
  variant = "full",
  submitter = "我",
  onSubmitted,
}: {
  initialText?: string;
  initialContext?: Record<string, string>;
  initialInboundId?: string | null;
  /** 随话带上的附件（浮标拖进来的图）：先落在待传列表里，用户仍可移除。 */
  initialFiles?: File[];
  /** 空状态「新建事项」跳进来：输入框为空，但光标要已就位。 */
  autoFocus?: boolean;
  variant?: "full" | "embedded" | "review";
  /** 页头「提交 xxx」：由页面注入当前登录人显示名，避免组件自己再取一次会话。 */
  submitter?: string;
  /** 提交成功后回调：抽屉据此切到「校对理解卡」那一档。 */
  onSubmitted?: (inboundId: string) => void;
}) {
  const api = useApi();
  const customers = useCustomers(api, 100);
  // 候选客户要带聚合数字（未决报价、最近联系），所以再取一次列表读模型。
  // 走 web 侧自己的 useQuery：core 的 hook 用的是另一份 react-query 实例。
  const customerListQuery = useQuery({
    queryKey: ["customers", "list", { owner: "all", limit: 100 }],
    queryFn: () => api.customerList({ owner: "all", limit: 100 }),
  });
  const samples = useQuery({
    queryKey: ["inbound", "samples"],
    queryFn: () => api.listSamples(50),
  });
  const [text, setText] = useState(initialText);
  const [files, setFiles] = useState<PendingFile[]>(() =>
    (initialFiles ?? []).map((file) => ({
      file,
      kind: mimeOf(file) === "application/pdf" ? "document" : "auto",
    })),
  );
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [inboundId, setInboundId] = useState<string | null>(initialInboundId ?? null);
  const [kind, setKind] = useState<IntentKind>("unknown");
  const [edits, setEdits] = useState<Record<string, string>>({});
  const [quantity, setQuantity] = useState("");
  const [unit, setUnit] = useState("meter");
  const [customerId, setCustomerId] = useState("");
  const [sampleId, setSampleId] = useState("");
  const [dragging, setDragging] = useState(false);
  /** 可移除的上下文：初始来自深链，提交时随原话一起交给服务端。 */
  const [contextChips, setContextChips] = useState<Record<string, string>>(() => ({
    ...(initialContext ?? {}),
  }));
  const [notice, setNotice] = useState<string | null>(null);
  /** 哪些槽位是用户亲手改过的：改过的来源标签要变成「人工」。 */
  const [touched, setTouched] = useState<Record<string, boolean>>({});
  const inputRef = useRef<HTMLInputElement>(null);
  const pasteRef = useRef<HTMLTextAreaElement>(null);

  // ── 单一提交管线（WAN-224） ──────────────────────────────
  // 四入口共用同一条管线：文件校验 → 图片压缩 → presign → PUT → POST /api/inbound
  // 不再有各入口各自的上传逻辑。
  const { submitting, submit } = useInboundSubmit(api, {
    onSuccess: (result) => {
      setInboundId(result.inboundId);
      setFiles([]);
      onSubmitted?.(result.inboundId);
    },
    onError: (msg) => setError(msg),
  });

  const detail = useQuery({
    queryKey: ["inbound", inboundId],
    queryFn: () => api.inbound(inboundId!),
    enabled: Boolean(inboundId),
    refetchInterval: (query) => {
      const data = query.state.data;
      if (!data) return 1500;
      const working = data.intent.status === "QUEUED" || data.intent.status === "RUNNING";
      return working ? 1500 : false;
    },
  });

  useEffect(() => {
    const data = detail.data;
    if (!data?.understanding) return;
    setKind(data.understanding.kind);
    setEdits((current) => {
      const next = { ...current };
      for (const card of data.understanding!.fields) {
        if (!(card.fieldName in next)) next[card.fieldName] = valueText(card.value);
      }
      return next;
    });
    const q = data.understanding.slots.quantity;
    if (typeof q === "number") setQuantity(String(q));
    const u = data.understanding.slots.unit;
    if (typeof u === "string") setUnit(u);
    const c = data.understanding.slots.customerId;
    if (typeof c === "string") setCustomerId(c);
    const s = data.understanding.slots.sampleId;
    if (typeof s === "string") setSampleId(s);
  }, [detail.data]);

  const understanding = detail.data?.understanding ?? null;
  const selectedCustomer = useMemo(
    () => (customers.data ?? []).find((customer) => customer.id === customerId) ?? null,
    [customers.data, customerId],
  );
  const selectedSample = useMemo(
    () => (samples.data ?? []).find((sample) => sample.id === sampleId) ?? null,
    [samples.data, sampleId],
  );
  const slotCustomerName =
    understanding && typeof understanding.slots.customerName === "string"
      ? understanding.slots.customerName
      : "";
  const slotSampleCode =
    understanding && typeof understanding.slots.sampleCode === "string"
      ? understanding.slots.sampleCode
      : "";
  // 只展示真实存在的上下文：选中的客户/样品优先，其次才是深链带来的名字。
  const customerDisplay =
    selectedCustomer?.name ||
    slotCustomerName ||
    contextChips.customerName ||
    contextChips.customerCode ||
    "";
  const sampleDisplay =
    (selectedSample ? `${selectedSample.code} · ${selectedSample.name}` : "") ||
    slotSampleCode ||
    contextChips.sampleCode ||
    (contextChips.sampleId ? "已带样品（未载入名称）" : "");
  const quantityLabel = quantity.trim() ? `${quantity.trim()} ${UNIT_LABEL[unit] ?? unit}` : "";

  /**
   * 客户候选：只用真实客户档案，按识别到的名字互相包含匹配。
   * 一个都没有时右列给诚实的空态（「暂未匹配到客户，可手动选择」），
   * 不拿「看起来像」的名字凑数。
   */
  const customerCandidates = useMemo(() => {
    const rich = customerListQuery.data ?? [];
    const list =
      rich.length > 0
        ? rich
        : (customers.data ?? []).map((customer) => ({
            id: customer.id,
            name: customer.name,
            code: customer.code,
            pendingQuoteCount: 0,
            lastContactAt: null,
          }));
    return matchCustomerCandidates(
      list,
      slotCustomerName || contextChips.customerName || contextChips.customerCode || "",
      customerId,
    );
  }, [
    customerListQuery.data,
    customers.data,
    slotCustomerName,
    contextChips.customerName,
    contextChips.customerCode,
    customerId,
  ]);
  /** 候选多于一个且还没选：真的存在歧义，必须人工挑一个。 */
  const customerAmbiguous = customerCandidates.length > 1 && !customerId;

  /** 提交时把右列的选择也带进上下文，保持和服务端同一份事实。 */
  const mergedContext = useMemo<Record<string, string> | undefined>(() => {
    const merged: Record<string, string> = { ...contextChips };
    if (customerId) {
      merged.customerId = customerId;
      if (selectedCustomer) merged.customerName = selectedCustomer.name;
    }
    if (sampleId) {
      merged.sampleId = sampleId;
      if (selectedSample) merged.sampleCode = selectedSample.code;
    }
    return Object.keys(merged).length > 0 ? merged : undefined;
  }, [contextChips, customerId, sampleId, selectedCustomer, selectedSample]);

  const addFiles = useCallback((list: FileList | File[]) => {
    const accepted: PendingFile[] = [];
    for (const file of Array.from(list)) {
      if (!isAcceptedInboundFile(file)) {
        setError(`不支持的文件类型：${file.name}`);
        continue;
      }
      accepted.push({ file, kind: mimeOf(file) === "application/pdf" ? "document" : "auto" });
    }
    if (accepted.length > 0) {
      setFiles((current) => [...current, ...accepted].slice(0, MAX_INBOUND_FILES));
      setError(null);
    }
  }, []);

  // 统一的触发函数：hook.submit 内部处理了压缩/presign/幂等键；
  // 这里只负责组装参数并处理业务回调。
  const handleSubmit = async () => {
    if (busy || submitting) return;
    if (text.trim().length === 0 && files.length === 0) {
      setError("写一句话或至少上传一张图片/PDF");
      return;
    }
    setBusy(true);
    setError(null);
    setNotice(null);
    try {
      await submit(
        text,
        files.map((f) => f.file),
        mergedContext,
      );
    } catch {
      // Hook already sets error; just let it show.
    } finally {
      setBusy(false);
    }
  };

  const changedFields = useMemo(() => {
    if (!understanding) return [];
    return understanding.fields
      .filter((card) => (edits[card.fieldName] ?? "") !== valueText(card.value))
      .map((card) => ({ fieldName: card.fieldName, value: edits[card.fieldName] ?? "" }));
  }, [edits, understanding]);

  const revise = async () => {
    if (!inboundId) return;
    setBusy(true);
    setError(null);
    try {
      await api.reviseInbound(inboundId, {
        kind,
        ...(kind === "quote"
          ? {
              slots: {
                customerId: customerId || null,
                sampleId: sampleId || null,
                quantity: quantity ? Number(quantity) : null,
                unit,
              },
            }
          : {}),
        ...(changedFields.length > 0 ? { fields: changedFields } : {}),
      });
      await detail.refetch();
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "纠正失败");
    } finally {
      setBusy(false);
    }
  };

  const start = async () => {
    if (!inboundId) return;
    setBusy(true);
    setError(null);
    try {
      await api.startInbound(inboundId, {
        kind,
        ...(kind === "quote"
          ? {
              slots: {
                customerId: customerId || null,
                sampleId: sampleId || null,
                quantity: quantity ? Number(quantity) : null,
                unit,
              },
            }
          : {}),
        ...(changedFields.length > 0 ? { fields: changedFields } : {}),
      });
      await detail.refetch();
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "没办成，请稍后重试");
    } finally {
      setBusy(false);
    }
  };

  const reset = () => {
    setInboundId(null);
    setText("");
    setFiles([]);
    setEdits({});
    setError(null);
    setNotice(null);
    setQuantity("");
    setCustomerId("");
    setSampleId("");
    setContextChips({ ...(initialContext ?? {}) });
  };

  /** 补充入口：未提交时补原件；已提交时定位到第一个缺项。 */
  const supplement = () => {
    if (!inboundId) {
      inputRef.current?.click();
      return;
    }
    setError(null);
    setNotice(null);
    const missing = document.querySelector<HTMLElement>('[data-missing="true"]');
    if (missing) {
      missing.scrollIntoView({ block: "center", behavior: "smooth" });
      missing.focus();
      return;
    }
    setNotice("这条已经识别完整，可以直接继续。");
  };

  const removeContext = (key: string) => {
    if (inboundId) return;
    setContextChips((current) => {
      const next = { ...current };
      if (key === "customer") {
        delete next.customerId;
        delete next.customerName;
        delete next.customerCode;
      } else if (key === "sample") {
        delete next.sampleId;
        delete next.sampleCode;
      }
      return next;
    });
    if (key === "customer") setCustomerId("");
    if (key === "sample") setSampleId("");
  };

  const inputSection = (
    // 抽屉里已经有外框（embedded）：再套一层卡片只会多一道框。
    <section
      className={cn(
        variant === "embedded" ? "p-0" : "rounded-lg border border-line bg-surface p-5",
      )}
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div>
          <h2 className="text-base font-medium text-ink-900">一段话 + 几张图，小织来帮您处理</h2>
          <p className="mt-1 text-sm text-ink-400">
            支持名片、面料标签、PDF。识别不准的地方会留空，等您确认后再提交。
          </p>
        </div>
      </div>

      <textarea
        ref={pasteRef}
        autoFocus={autoFocus}
        value={text}
        onChange={(event) => setText(event.target.value)}
        onPaste={(event) => {
          if (event.clipboardData.files.length > 0) addFiles(event.clipboardData.files);
        }}
        rows={4}
        maxLength={4000}
        placeholder="例如：给青禾服饰报 32S 精梳棉 500 米的价格；附图是名片和标签"
        className="mt-3 w-full resize-y rounded-md border border-line bg-paper/40 px-3 py-2 text-sm text-ink-900 outline-none focus:border-indigo-600"
      />

      <div
        onDragOver={(event) => {
          event.preventDefault();
          setDragging(true);
        }}
        onDragLeave={() => setDragging(false)}
        onDrop={(event) => {
          event.preventDefault();
          setDragging(false);
          addFiles(event.dataTransfer.files);
        }}
        className={cn(
          "mt-3 rounded-md border border-dashed px-3 py-4 text-center text-sm",
          dragging ? "border-indigo-600 bg-indigo-600/5" : "border-line text-ink-400",
        )}
      >
        拖入图片 / PDF，或{" "}
        <button
          type="button"
          className="text-indigo-600 underline"
          onClick={() => inputRef.current?.click()}
        >
          选择文件
        </button>
        <input
          ref={inputRef}
          type="file"
          accept="image/jpeg,image/png,image/webp,application/pdf"
          multiple
          className="hidden"
          onChange={(event) => {
            if (event.target.files) addFiles(event.target.files);
            event.target.value = "";
          }}
        />
      </div>

      {files.length > 0 && (
        <ul className="mt-3 space-y-2">
          {files.map((pending, index) => (
            <li
              key={`${pending.file.name}-${index}`}
              className="flex flex-wrap items-center gap-2 rounded-md border border-line px-3 py-2 text-sm"
            >
              <span className="min-w-0 flex-1 truncate text-ink-900">{pending.file.name}</span>
              <select
                value={pending.kind}
                onChange={(event) => {
                  const value = event.target.value as PendingFile["kind"];
                  setFiles((current) =>
                    current.map((entry, i) => (i === index ? { ...entry, kind: value } : entry)),
                  );
                }}
                className="rounded border border-line bg-paper/40 px-2 py-1 text-xs"
              >
                <option value="auto">让系统自己认</option>
                <option value="bizcard">名片</option>
                <option value="label">面料标签</option>
                <option value="document">文档</option>
              </select>
              <button
                type="button"
                className="text-xs text-ink-400 hover:text-vermilion-600"
                onClick={() => setFiles((current) => current.filter((_, i) => i !== index))}
              >
                移除
              </button>
            </li>
          ))}
        </ul>
      )}

      <div className="mt-3 flex flex-wrap items-center justify-between gap-2">
        <p className="text-xs text-ink-400">
          ⌘/Ctrl + Enter 提交；大图片会单独上传，不影响提交速度。
        </p>
        <Button variant="primary" onClick={() => void handleSubmit()} disabled={busy || submitting}>
          {busy || submitting ? "提交中…" : "发给小织"}
        </Button>
      </div>
      {error && (
        <p className="mt-3 rounded-md border border-vermilion-600/30 bg-vermilion-600/10 px-3 py-2 text-sm text-vermilion-600">
          {error}
        </p>
      )}
    </section>
  );

  const currentSource = sourceLabelOf(detail.data?.intent.source ?? "upload");
  const createdLabel = timeLabel(detail.data?.createdAt);
  const intent = detail.data?.intent;
  const draft = intent?.draft ?? null;
  const stateBadge = ((): { label: string; tone: string } => {
    if (!inboundId) return { label: "待输入", tone: "neutral" };
    if (!intent) return { label: "识别中", tone: "info" };
    if (intent.status === "QUEUED" || intent.status === "RUNNING") {
      return { label: "识别中", tone: "info" };
    }
    if (intent.status === "NEEDS_INPUT") return { label: "待补充", tone: "need" };
    if (intent.status === "FAILED" || intent.status === "TIMEOUT") {
      return { label: "未成功", tone: "danger" };
    }
    if (intent.status === "CANCELLED") return { label: "已取消", tone: "neutral" };
    if (intent.status === "SUCCEEDED") {
      return draft ? { label: "已产出", tone: "done" } : { label: "待决定", tone: "wait" };
    }
    return { label: intent.statusLabel, tone: "neutral" };
  })();

  // 缺项只从真实状态推导：报价看三个槽位，其它看 required 字段。
  const missingItems: Array<{
    key: string;
    label: string;
    value: string;
    /** ok = 已确认；warn = 有值但待核对；bad = 缺。 */
    state: "ok" | "warn" | "bad";
    ok: boolean;
    tail: string;
  }> = (() => {
    if (!understanding) return [];
    if (kind === "quote") {
      return [
        {
          key: "customer",
          label: "客户",
          value: customerId
            ? customerDisplay
            : customerDisplay
              ? "歧义 · 未选定"
              : "未填写",
          state: customerId ? "ok" : "bad",
          ok: Boolean(customerId),
          tail: customerId ? "已确认" : "需选择",
        },
        {
          key: "sample",
          label: "样品",
          value: sampleId ? sampleDisplay : sampleDisplay ? "待核对" : "未识别",
          state: sampleId ? "ok" : sampleDisplay ? "warn" : "bad",
          ok: Boolean(sampleId),
          tail: sampleId ? "已确认" : sampleDisplay ? "待核对" : "缺样品",
        },
        {
          key: "quantity",
          label: "数量",
          value: quantityLabel || "未填写",
          state: quantityLabel ? "ok" : "bad",
          ok: Boolean(quantity.trim()) && Number(quantity) > 0,
          tail: quantityLabel ? "已填写" : "缺数量",
        },
      ];
    }
    return understanding.fields
      .filter((card) => card.required)
      .map((card) => {
        const value = (edits[card.fieldName] ?? "").trim();
        return {
          key: card.fieldName,
          label: card.label,
          value: value || "未填写",
          state: value.length > 0 ? "ok" : "bad",
          ok: value.length > 0,
          tail: value ? "已填写" : "需补充",
        };
      });
  })();
  const missingCount = missingItems.filter((item) => !item.ok).length;
  const readyCount = missingItems.length - missingCount;
  const canContinue =
    Boolean(understanding) && missingCount === 0 && detail.data?.canStart !== false;
  const continueLabel =
    kind === "quote"
      ? "继续到报价"
      : kind === "sample"
        ? "继续建样品"
        : kind === "customer"
          ? "继续建客户"
          : "继续";
  const targetVerb = kind === "quote" ? "报价" : kind === "sample" ? "样品" : "客户";
  const gateHint = missingItems
    .filter((item) => !item.ok)
    .map((item) => {
      if (item.key === "customer") return "先选定客户";
      if (item.key === "sample") return "选择样品";
      if (item.key === "quantity") return "填写数量";
      return `补齐${item.label}`;
    })
    .join("、");
  const fieldRowCount = understanding
    ? (kind === "quote" ? 3 : 0) + understanding.fields.length
    : 0;

  const contextEntries: Array<{ key: string; label: string; value: string }> = [];
  if (customerDisplay)
    contextEntries.push({ key: "customer", label: "客户", value: customerDisplay });
  if (sampleDisplay) contextEntries.push({ key: "sample", label: "样品", value: sampleDisplay });
  if (contextChips.itemTitle) {
    contextEntries.push({ key: "item", label: "事项", value: contextChips.itemTitle });
  }

  const failed = detail.data && !understanding && detail.data.intent.status === "FAILED";
  const canSubmit = (text.trim().length > 0 || files.length > 0) && !busy && !submitting;

  const fullView = (
    <div>
      <div className="wx-pagehead">
        <div className="wx-ph-left">
          <div className="wx-eyebrow">输入 · 客户原话</div>
          <div className="wx-title-row">
            <h1>{customerDisplay ? `${customerDisplay} · 客户原话` : "客户原话"}</h1>
            <span
              className={cn(
                "wx-badge",
                stateBadge.tone === "wait"
                  ? styles.badgeWait
                  : stateBadge.tone === "need"
                    ? styles.badgeNeed
                    : stateBadge.tone === "done"
                      ? styles.badgeDone
                      : stateBadge.tone,
              )}
              title={intent?.statusLabel}
            >
              {stateBadge.label}
            </span>
          </div>
          <div className="wx-ph-meta">
            <span>来源 {currentSource}</span>
            <span className="sep">·</span>
            <span>提交 {submitter}</span>
            <span className="sep">·</span>
            <span className="wx-mono">{createdLabel}</span>
            <span className="sep">·</span>
            <span>事项 {contextChips.itemTitle || "未关联"}</span>
          </div>
        </div>
        <div className="wx-ph-actions">
          <span className={styles.headNote}>输入不会自动创建资源</span>
          {inboundId && (
            <button type="button" className="wx-btn ghost" onClick={reset}>
              新输入
            </button>
          )}
        </div>
      </div>

      {(error || notice || failed) && (
        <div className="mb-2 grid gap-2">
          {error && <div className="wx-notice red">{error}</div>}
          {notice && <div className="wx-notice green">{notice}</div>}
          {failed && (
            <div className="wx-notice red">
              {detail.data?.intent.failureReason ?? "这次没整理出来，原话和附件都还在。"}
            </div>
          )}
        </div>
      )}

      <div className={styles.content}>
        <div className={styles.col}>
          <section className="wx-card">
            <div className="wx-card-head">
              <h2>原文与原件</h2>
              <span className="sub">
                {inboundId ? `${currentSource} · ${createdLabel}` : "本页输入"}
              </span>
              <span className="right">{inboundId ? "原文只读" : "可编辑"}</span>
            </div>
            <div className={cn(styles.sourceBody, !inboundId && styles.sourceBodyDraft)}>
              {inboundId ? (
                <div className={styles.quoteLine}>
                  {detail.data?.intent.text ?? text}
                  <div className={styles.quoteMeta}>
                    <span>{currentSource} · 客户原话</span>
                    <span className="wx-mono">{createdLabel}</span>
                  </div>
                </div>
              ) : (
                <div className={styles.draftSource}>
                  <p className={styles.sourceIntro}>
                    小织来帮您处理。识别不准的地方会留空，等您确认后再提交。
                  </p>
                  <textarea
                    ref={pasteRef}
                    autoFocus={autoFocus}
                    value={text}
                    onChange={(event) => setText(event.target.value)}
                    onPaste={(event) => {
                      if (event.clipboardData.files.length > 0) addFiles(event.clipboardData.files);
                    }}
                    onKeyDown={(event) => {
                      if ((event.metaKey || event.ctrlKey) && event.key === "Enter") {
                        event.preventDefault();
                        void handleSubmit();
                      }
                    }}
                    rows={4}
                    maxLength={4000}
                    placeholder="例如：给青禾服饰报 32S 精梳棉 500 米的价格；附图是名片和标签"
                    className={styles.quoteInput}
                  />
                  <div className={styles.quoteMeta}>
                    <span>支持名片、面料标签、PDF</span>
                    <span className="wx-mono">现在</span>
                  </div>
                </div>
              )}

              <div className={styles.attList}>
                {inboundId ? (
                  <>
                    {detail.isLoading && !detail.data && (
                      <div className={styles.attLoading}>
                        <Spinner /> 正在识别附件…
                      </div>
                    )}
                    {detail.data?.attachments.map((attachment) => (
                      <figure
                        className={styles.att}
                        key={attachment.sourceId}
                        aria-label={`原件 ${attachment.sourceId.slice(0, 8)}`}
                      >
                        <div className={styles.attHead}>
                          <span className={styles.attDot} />
                          {attachmentKindLabel(attachment.kind)}
                          <time>{createdLabel}</time>
                        </div>
                        <div className={styles.attPreview}>
                          {attachment.textPreview ||
                            (attachment.ocrStatus === "FAILED"
                              ? `没识别出来（${attachment.failureCode ?? "未知原因"}），已保留原件`
                              : attachment.ocrStatus === "PENDING"
                                ? "正在识别…"
                                : "已识别，未提取到文字")}
                        </div>
                        <div className={styles.attFoot}>
                          <svg
                            width="11"
                            height="11"
                            viewBox="0 0 16 16"
                            fill="none"
                            stroke="currentColor"
                            strokeWidth="1.4"
                          >
                            <path d="M9.6 6.4l-3.7 3.7a2.1 2.1 0 0 0 3 3l4.2-4.2a3.4 3.4 0 0 0-4.8-4.8L3.6 8.8a1.4 1.4 0 0 0 2 2l3.5-3.5" />
                          </svg>
                          原件 · {attachmentKindLabel(attachment.kind)}
                        </div>
                      </figure>
                    ))}
                    {detail.data && detail.data.attachments.length === 0 && (
                      <figure className={styles.att}>
                        <div className={styles.attEmpty}>没有上传原件</div>
                      </figure>
                    )}
                  </>
                ) : (
                  <>
                    <div
                      onDragOver={(event) => {
                        event.preventDefault();
                        setDragging(true);
                      }}
                      onDragLeave={() => setDragging(false)}
                      onDrop={(event) => {
                        event.preventDefault();
                        setDragging(false);
                        addFiles(event.dataTransfer.files);
                      }}
                      className={cn(styles.drop, dragging && styles.dropActive)}
                    >
                      拖入图片 / PDF，或{" "}
                      <button
                        type="button"
                        className={styles.chooseFile}
                        onClick={() => inputRef.current?.click()}
                      >
                        选择文件
                      </button>
                      <input
                        ref={inputRef}
                        type="file"
                        accept="image/jpeg,image/png,image/webp,application/pdf"
                        multiple
                        className={styles.fileInput}
                        onChange={(event) => {
                          if (event.target.files) addFiles(event.target.files);
                          event.target.value = "";
                        }}
                      />
                    </div>
                    {files.map((pending, index) => (
                      <div className={styles.fileItem} key={`${pending.file.name}-${index}`}>
                        <span className={styles.fileName}>{pending.file.name}</span>
                        <select
                          value={pending.kind}
                          aria-label={`${pending.file.name} 的用途`}
                          onChange={(event) => {
                            const value = event.target.value as PendingFile["kind"];
                            setFiles((current) =>
                              current.map((entry, i) =>
                                i === index ? { ...entry, kind: value } : entry,
                              ),
                            );
                          }}
                          className={styles.fileKind}
                        >
                          <option value="auto">让系统自己认</option>
                          <option value="bizcard">名片</option>
                          <option value="label">面料标签</option>
                          <option value="document">文档</option>
                        </select>
                        <button
                          type="button"
                          className={styles.fileRemove}
                          onClick={() =>
                            setFiles((current) => current.filter((_, i) => i !== index))
                          }
                        >
                          移除
                        </button>
                      </div>
                    ))}
                  </>
                )}
              </div>
            </div>
          </section>

          <section className="wx-card">
            <div className="wx-card-head">
              <h2>识别字段</h2>
              <span className="sub">{understanding ? `${fieldRowCount} 项` : "待识别"}</span>
              <span className="right">
                {understanding ? (
                  <label className={styles.kindPick}>
                    我理解的是
                    <select
                      value={kind}
                      onChange={(event) => setKind(event.target.value as IntentKind)}
                    >
                      <option value="quote">报价</option>
                      <option value="sample">建样品</option>
                      <option value="customer">建客户</option>
                      <option value="unknown">还不确定</option>
                    </select>
                  </label>
                ) : (
                  "发给小织后逐字段确认"
                )}
              </span>
            </div>

            {understanding ? (
              <div className={styles.fields}>
                {kind === "quote" && (
                  <>
                    <div className={styles.frow}>
                      <span className={styles.fk}>客户</span>
                      <div className={styles.fv}>
                        <select
                          value={customerId}
                          data-missing={!customerId || undefined}
                          onChange={(event) => {
                            setCustomerId(event.target.value);
                            setTouched((current) => ({ ...current, customer: true }));
                          }}
                          className={cn(styles.finput, styles.select)}
                          aria-label="客户"
                        >
                          <option value="">
                            {customers.isPending
                              ? "客户加载中…"
                              : customerDisplay
                                ? `${customerDisplay}（未匹配）`
                                : "暂未匹配到客户，可手动选择"}
                          </option>
                          {(customers.data ?? []).map((customer) => (
                            <option key={customer.id} value={customer.id}>
                              {customer.name}
                            </option>
                          ))}
                        </select>
                      </div>
                      <span
                        className={cn(
                          styles.src,
                          customerId
                            ? touched.customer
                              ? styles.srcHuman
                              : styles.srcOriginal
                            : customerDisplay
                              ? styles.srcOriginal
                              : styles.srcMissing,
                        )}
                      >
                        {customerId
                          ? touched.customer
                            ? "人工"
                            : "原文"
                          : customerDisplay
                            ? "原文"
                            : "待补充"}
                      </span>
                      <span
                        className={cn(
                          styles.fstat,
                          customerId ? styles.fstatOk : styles.fstatAmber,
                        )}
                      >
                        {customerId ? "已选定" : customerDisplay ? "歧义 · 未选定" : "未识别"}
                      </span>
                    </div>

                    <div className={styles.frow}>
                      <span className={styles.fk}>样品</span>
                      <div className={styles.fv}>
                        <select
                          value={sampleId}
                          data-missing={!sampleId || undefined}
                          onChange={(event) => {
                            setSampleId(event.target.value);
                            setTouched((current) => ({ ...current, sample: true }));
                          }}
                          disabled={samples.isPending}
                          className={cn(styles.finput, styles.select)}
                          aria-label="样品"
                        >
                          <option value="">
                            {samples.isPending
                              ? "加载中…"
                              : sampleDisplay
                                ? `${sampleDisplay}（未匹配）`
                                : "暂未选择样品"}
                          </option>
                          {(samples.data ?? []).map((sample) => (
                            <option key={sample.id} value={sample.id}>
                              {sample.code} · {sample.name}
                            </option>
                          ))}
                        </select>
                        {samples.isError && (
                          <span className={styles.fieldHelp}>
                            样品列表加载失败
                            {samples.error instanceof Error ? `：${samples.error.message}` : ""}。
                            <button
                              type="button"
                              onClick={() => void samples.refetch()}
                              className={styles.inlineLink}
                            >
                              重试
                            </button>
                          </span>
                        )}
                        {!samples.isPending &&
                          !samples.isError &&
                          (samples.data?.length ?? 0) === 0 && (
                            <span className={styles.fieldHelp}>
                              还没有样品，
                              <Link href="/panorama/samples?new=1" className={styles.inlineLink}>
                                先建一个 →
                              </Link>
                            </span>
                          )}
                      </div>
                      <span
                        className={cn(
                          styles.src,
                          sampleId
                            ? touched.sample
                              ? styles.srcHuman
                              : styles.srcOriginal
                            : sampleDisplay
                              ? styles.srcGuess
                              : styles.srcMissing,
                        )}
                      >
                        {sampleId
                          ? touched.sample
                            ? "人工"
                            : "原文"
                          : sampleDisplay
                            ? "推测"
                            : "待补充"}
                      </span>
                      <span
                        className={cn(styles.fstat, sampleId ? styles.fstatOk : styles.fstatAmber)}
                      >
                        {sampleId ? "已选定" : sampleDisplay ? "待核对" : "未识别"}
                      </span>
                    </div>

                    <div className={styles.frow}>
                      <span className={styles.fk}>数量</span>
                      <div className={cn(styles.fv, styles.qtyWrap)}>
                        <input
                          inputMode="decimal"
                          value={quantity}
                          data-missing={!quantity.trim() || undefined}
                          onChange={(event) => {
                            setQuantity(event.target.value);
                            setTouched((current) => ({ ...current, quantity: true }));
                          }}
                          placeholder="待填写"
                          aria-label="数量"
                          className={cn(styles.finput, styles.mono)}
                        />
                        <select
                          value={unit}
                          onChange={(event) => {
                            setUnit(event.target.value);
                            setTouched((current) => ({ ...current, quantity: true }));
                          }}
                          className={styles.unitSelect}
                          aria-label="数量单位"
                        >
                          <option value="meter">米</option>
                          <option value="kilogram">公斤</option>
                          <option value="yard">码</option>
                          <option value="piece">件</option>
                        </select>
                      </div>
                      <span
                        className={cn(
                          styles.src,
                          quantityLabel
                            ? touched.quantity
                              ? styles.srcHuman
                              : styles.srcOriginal
                            : styles.srcMissing,
                        )}
                      >
                        {quantityLabel ? (touched.quantity ? "人工" : "原文") : "待补充"}
                      </span>
                      <span
                        className={cn(
                          styles.fstat,
                          quantityLabel ? styles.fstatOk : styles.fstatAmber,
                        )}
                      >
                        {quantityLabel ? "已识别" : "未填写"}
                      </span>
                    </div>
                  </>
                )}

                {understanding.fields.map((card) => {
                  const value = edits[card.fieldName] ?? "";
                  const missing = value.trim().length === 0;
                  const tag = missing
                    ? "待补充"
                    : card.sourceKind === "bizcard"
                      ? "名片"
                      : card.sourceKind === "label"
                        ? "标签"
                        : card.sourceKind === "history"
                          ? "历史"
                          : card.sourceKind === "manual"
                            ? "人工"
                            : "推测";
                  const tagClass = missing
                    ? styles.srcMissing
                    : card.sourceKind === "manual"
                      ? styles.srcHuman
                      : card.sourceKind === "llm"
                        ? styles.srcGuess
                        : styles.srcOcr;
                  const stat =
                    card.status === "CONFLICT"
                      ? "冲突"
                      : missing
                        ? "待补充"
                        : card.status === "EDITED"
                          ? "已更正"
                          : card.status === "CONFIRMED"
                            ? "已确认"
                            : "待核对";
                  return (
                    <div className={styles.frow} key={card.fieldName}>
                      <span className={styles.fk}>
                        {card.label}
                        {card.required && <span className={styles.req}>*</span>}
                      </span>
                      <div className={styles.fv}>
                        <input
                          value={value}
                          data-missing={card.required && missing ? true : undefined}
                          onChange={(event) =>
                            setEdits((current) => ({
                              ...current,
                              [card.fieldName]: event.target.value,
                            }))
                          }
                          placeholder={card.pending ? "待补（不预填猜测值）" : ""}
                          aria-label={card.label}
                          className={cn(
                            styles.finput,
                            card.pending && missing && styles.finputPending,
                          )}
                        />
                        {card.help && <span className={styles.fieldHelp}>{card.help}</span>}
                      </div>
                      <span className={cn(styles.src, tagClass)}>{tag}</span>
                      <span
                        className={cn(
                          styles.fstat,
                          card.status === "CONFLICT"
                            ? styles.fstatDanger
                            : missing
                              ? styles.fstatAmber
                              : styles.fstatOk,
                        )}
                      >
                        {stat}
                      </span>
                    </div>
                  );
                })}

                {fieldRowCount === 0 && (
                  <p className={styles.fieldsEmpty}>
                    还没有识别到字段。可以补充原件，或在原话里写清楚公司名、品名、数量。
                  </p>
                )}
              </div>
            ) : (
              <div className={styles.fieldsEmpty}>
                还没有识别结果。先把原话发给小织，识别结果会逐字段出现在这里。
              </div>
            )}
          </section>

          <section className="wx-card">
            <div className="wx-card-head">
              <h2>出处与置信</h2>
              <span className="sub">4 类来源</span>
              <span className="right">人工可覆盖</span>
            </div>
            <div className={styles.cardBody}>
              <div className={styles.legendGrid}>
                <div className={styles.legendItem}>
                  <span className={cn(styles.src, styles.srcOriginal)}>原文</span>
                  <span className={styles.legendText}>客户原话直接提取</span>
                </div>
                <div className={styles.legendItem}>
                  <span className={cn(styles.src, styles.srcOcr)}>OCR</span>
                  <span className={styles.legendText}>图片文字识别，需复核</span>
                </div>
                <div className={styles.legendItem}>
                  <span className={cn(styles.src, styles.srcGuess)}>推测</span>
                  <span className={styles.legendText}>模型给出，需核对</span>
                </div>
                <div className={styles.legendItem}>
                  <span className={cn(styles.src, styles.srcHuman)}>人工</span>
                  <span className={styles.legendText}>人工修改或选定</span>
                </div>
              </div>
              <p className={styles.legendNote}>低置信逐字段复核；识别失败不伪造结果。</p>
            </div>
          </section>

          <section className={cn("wx-card", styles.actionCard)}>
            <span className={styles.gateNote}>
              {inboundId && understanding ? (
                missingItems.length > 0 ? (
                  <>
                    最小集{" "}
                    <b>
                      {readyCount}/{missingItems.length}
                    </b>
                    {missingCount > 0 ? ` · ${gateHint}` : " · 已齐备"}
                  </>
                ) : (
                  "没有阻断项"
                )
              ) : inboundId ? (
                "正在识别，先别急着继续"
              ) : (
                "⌘/Ctrl + Enter 提交；大图片会单独上传，不影响提交速度。"
              )}
            </span>
            <div className={styles.actionBtns}>
              <button type="button" className="wx-btn ghost" onClick={supplement}>
                补充当前事项
              </button>
              {inboundId ? (
                <>
                  <button
                    type="button"
                    className="wx-btn secondary"
                    onClick={() => void revise()}
                    disabled={busy || detail.data?.canRevise === false}
                  >
                    保存草稿
                  </button>
                  <button
                    type="button"
                    className="wx-btn primary"
                    onClick={() => void start()}
                    disabled={busy || !canContinue}
                  >
                    {busy ? "办理中…" : continueLabel}
                  </button>
                </>
              ) : (
                <>
                  <button
                    type="button"
                    className="wx-btn secondary"
                    title="发给小织后才能保存理解卡草稿"
                    disabled
                  >
                    保存草稿
                  </button>
                  <button
                    type="button"
                    className="wx-btn primary"
                    onClick={() => void handleSubmit()}
                    disabled={!canSubmit}
                  >
                    {busy || submitting ? "提交中…" : "发给小织"}
                  </button>
                </>
              )}
            </div>
          </section>
        </div>

        <div className={styles.col}>
          <section className="wx-card">
            <div className={cn("wx-card-head", styles.sideHead)}>
              <h2>匹配客户</h2>
              <span className={cn("right", styles.sideRight)}>
                {customerCandidates.length > 0 ? `${customerCandidates.length} 个候选` : "手动选择"}
              </span>
            </div>
            <div className={cn(styles.cardBody, styles.sideBody)}>
              {customerCandidates.length > 0 ? (
                <div role="radiogroup" aria-label="匹配客户">
                  {customerCandidates.map((candidate) => (
                    <button
                      key={candidate.id}
                      type="button"
                      role="radio"
                      aria-checked={candidate.id === customerId}
                      className={cn(
                        styles.cand,
                        candidate.id === customerId && styles.candChecked,
                      )}
                      onClick={() => {
                        setCustomerId(candidate.id);
                        setTouched((current) => ({ ...current, customer: true }));
                      }}
                    >
                      <span className={styles.radio} aria-hidden />
                      <span>
                        <b>{candidate.name}</b>
                        <span className={styles.candMeta}>
                          {candidate.pendingQuoteCount} 张未决报价 · 最近{" "}
                          {shortDate(candidate.lastContactAt)}
                        </span>
                      </span>
                      <span className={styles.candRef}>{candidate.code}</span>
                    </button>
                  ))}
                </div>
              ) : (
                <p className={styles.ctxEmpty}>暂未匹配到客户，可手动选择</p>
              )}

              {customers.isError && (
                <p className={styles.fieldHelp}>
                  客户列表加载失败
                  {customers.error instanceof Error ? `：${customers.error.message}` : ""}。
                  <button
                    type="button"
                    onClick={() => void customers.refetch()}
                    className={styles.inlineLink}
                  >
                    重试
                  </button>
                </p>
              )}
              {!customers.isPending &&
                !customers.isError &&
                (customers.data?.length ?? 0) === 0 &&
                kind !== "customer" && (
                  <p className={styles.fieldHelp}>
                    还没有客户，
                    <Link href="/panorama/customers?new=1" className={styles.inlineLink}>
                      先建一个 →
                    </Link>
                  </p>
                )}

              {!customerId && kind === "quote" && (
                <div className={styles.ambiguity}>
                  <svg
                    width="13"
                    height="13"
                    viewBox="0 0 16 16"
                    fill="none"
                    stroke="currentColor"
                    strokeWidth="1.5"
                  >
                    <path d="M8 2.4l5.6 10.2H2.4z" />
                    <path d="M8 6.4v3" />
                    <circle cx="8" cy="11.2" r=".6" fill="currentColor" stroke="none" />
                  </svg>
                  <span>
                    {customerAmbiguous
                      ? "存在歧义，需人工选择，不默认第一项。"
                      : "未选定客户前不会继续；不默认第一项。"}
                  </span>
                </div>
              )}
              {kind === "customer" && (
                <p className={styles.sideNote}>这次要建新客户，不需要匹配已有客户。</p>
              )}
            </div>
          </section>

          <section className="wx-card">
            <div className={cn("wx-card-head", styles.sideHead)}>
              <h2>上下文</h2>
              <span className={cn("right", styles.sideRight)}>
                {inboundId ? "随原话固定" : "可移除"}
              </span>
            </div>
            <div className={cn(styles.cardBody, styles.sideBody)}>
              {contextEntries.length > 0 ? (
                <div className={styles.ctxChips}>
                  {contextEntries.map((entry) => (
                    <span className={styles.ctx} key={entry.key}>
                      {entry.label} <b>{entry.value}</b>
                      {!inboundId && (
                        <button
                          type="button"
                          className={styles.ctxX}
                          aria-label={`移除${entry.label} ${entry.value}`}
                          onClick={() => removeContext(entry.key)}
                        >
                          ×
                        </button>
                      )}
                    </span>
                  ))}
                </div>
              ) : (
                <p className={styles.ctxEmpty}>暂无关联上下文，可在原话里补充客户或样品。</p>
              )}
              <p className={styles.sideNote}>
                {inboundId
                  ? "上下文已随这条原话提交，不能在这里单独移除。"
                  : "移除只解除关联，不删除原资源。"}
              </p>
            </div>
          </section>

          <section className="wx-card">
            <div className={cn("wx-card-head", styles.sideHead)}>
              <h2>缺项</h2>
              <span className={cn("right", styles.sideRight)}>
                {kind === "quote" ? "最小集 客户 + 样品 + 数量" : "必填字段"}
              </span>
            </div>
            <div className={cn(styles.cardBody, styles.sideBodyTight)}>
              {missingItems.length > 0 ? (
                missingItems.map((item) => (
                  <div key={item.key} className={cn(styles.missRow, item.state === "bad" && styles.missRowBad)}>
                    <span
                      className={cn(
                        styles.missIc,
                        item.state === "ok"
                          ? styles.missIcOk
                          : item.state === "warn"
                            ? styles.missIcWarn
                            : styles.missIcBad,
                      )}
                    >
                      {item.state === "ok" ? "✓" : item.state === "warn" ? "!" : "×"}
                    </span>
                    <span className={styles.missMain}>
                      <span className={styles.missLabel}>{item.label}</span>
                      <span className={styles.missVal}>{item.value}</span>
                    </span>
                    <span
                      className={cn(
                        styles.missTail,
                        item.state === "ok" ? styles.missTailOk : styles.missTailAmber,
                      )}
                    >
                      {item.tail}
                    </span>
                  </div>
                ))
              ) : (
                <p className={styles.ctxEmpty}>
                  {understanding ? "没有阻断项。" : "发给小织后，这里列出还缺什么。"}
                </p>
              )}
              {understanding &&
                missingCount === 0 &&
                understanding.pendingQuestions.some((question) =>
                  question.includes("识别出来"),
                ) && (
                  <p className={styles.sideNote}>
                    {understanding.pendingQuestions
                      .filter((question) => question.includes("识别出来"))
                      .join("；")}
                  </p>
                )}
              <p className={styles.sideNote}>缺项可回上下文补齐，或直接在识别字段里填写。</p>
            </div>
          </section>

          <section className="wx-card">
            <div className={cn("wx-card-head", styles.sideHead)}>
              <h2>接续目标</h2>
              <span
                className={cn(
                  styles.targetState,
                  draft || canContinue ? styles.targetStateMoss : styles.targetStateFaint,
                )}
              >
                {draft ? "已产出" : canContinue ? "可接续" : "待最小集"}
              </span>
            </div>
            <div className={cn(styles.cardBody, styles.sideBodyTight)}>
              <div className={styles.targetList}>
                <div className={styles.targetRow}>
                  <span className={styles.targetK}>事项</span>
                  <span className={cn(styles.targetV, !draft && styles.targetVDim)}>
                    {draft?.title ?? "尚未创建"}
                    {draft && <span className={styles.targetTail}>当前</span>}
                  </span>
                </div>
                <div className={styles.targetRow}>
                  <span className={styles.targetK}>客户</span>
                  <span className={cn(styles.targetV, !customerDisplay && styles.targetVDim)}>
                    {customerDisplay || "未关联"}
                  </span>
                </div>
                {understanding?.tasks.map((task: InboundTask, index: number) => (
                  <div className={styles.targetRow} key={`${task.kind}-${index}`}>
                    <span className={styles.targetK}>{KIND_LABEL[task.kind] ?? task.kind}</span>
                    <span className={styles.targetV}>
                      {task.label}
                      {task.message && <span className={styles.targetTail}>{task.message}</span>}
                    </span>
                    {task.resourceId && task.resourceType ? (
                      <Link
                        href={TASK_LINK[task.resourceType]?.(task.resourceId) ?? "#"}
                        className={styles.inlineLink}
                      >
                        去确认
                      </Link>
                    ) : (
                      <span className={styles.targetTail}>
                        {TASK_STATUS_LABEL[task.status] ?? task.status}
                      </span>
                    )}
                  </div>
                ))}
                {!understanding && (
                  <div className={styles.targetRow}>
                    <span className={styles.targetK}>目标</span>
                    <span className={cn(styles.targetV, styles.targetVDim)}>
                      还没有判断出要做什么
                    </span>
                  </div>
                )}
              </div>
              <p className={styles.sideNote}>
                继续后在同一事项创建{targetVerb}草稿；不自动合并客户或样品。
              </p>
            </div>
          </section>
        </div>
      </div>
    </div>
  );

  if (variant === "full") return fullView;

  return (
    <div className="space-y-5">
      {variant !== "review" && inputSection}

      {inboundId && (
        // 抽屉里不再套卡片：外面已经有框了。
        <section className="p-0">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-2">
              <h3 className="text-base font-medium text-ink-900">理解卡</h3>
              {detail.data && <Badge tone="info">{detail.data.intent.statusLabel}</Badge>}
              {understanding && (
                <Badge tone={understanding.kind === "unknown" ? "warning" : "success"}>
                  {KIND_LABEL[understanding.kind] ?? understanding.kind}
                </Badge>
              )}
            </div>
            {variant !== "review" && (
              <button type="button" className="text-xs text-ink-400 underline" onClick={reset}>
                新输入
              </button>
            )}
          </div>

          {detail.isLoading && (
            <div className="mt-4 flex items-center gap-2 text-sm text-ink-400">
              <Spinner /> 正在识别附件并整理理解卡…
            </div>
          )}

          {detail.data && !understanding && detail.data.intent.status === "FAILED" && (
            <p className="mt-3 rounded-md border border-vermilion-600/30 bg-vermilion-600/10 px-3 py-2 text-sm text-vermilion-600">
              {detail.data.intent.failureReason ?? "这次没整理出来，原话和附件都还在。"}
            </p>
          )}

          {understanding && (
            <div className="mt-4 space-y-4">
              <p className="text-sm text-ink-900">{understanding.summary}</p>

              <label className="block text-xs text-ink-400">
                我理解的是
                <select
                  value={kind}
                  onChange={(event) => setKind(event.target.value as IntentKind)}
                  className="ml-2 rounded border border-line bg-paper/40 px-2 py-1 text-sm text-ink-900"
                >
                  <option value="quote">报价</option>
                  <option value="sample">建样品</option>
                  <option value="customer">建客户</option>
                  <option value="unknown">还不确定</option>
                </select>
              </label>

              {understanding.pendingQuestions.length > 0 && (
                <div className="rounded-md border border-amber-600/30 bg-amber-600/10 px-3 py-2">
                  <p className="text-xs font-medium text-amber-700">还要确认</p>
                  <ul className="mt-1 list-disc pl-5 text-sm text-amber-700">
                    {understanding.pendingQuestions.map((question) => (
                      <li key={question}>{question}</li>
                    ))}
                  </ul>
                </div>
              )}

              {understanding.kind === "quote" && (
                <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
                  <label className="text-xs text-ink-400">
                    客户
                    <select
                      value={customerId}
                      onChange={(event) => setCustomerId(event.target.value)}
                      className="mt-1 w-full rounded border border-line bg-paper/40 px-2 py-1 text-sm text-ink-900"
                    >
                      <option value="">未选择</option>
                      {(customers.data ?? []).map((customer) => (
                        <option key={customer.id} value={customer.id}>
                          {customer.name}
                        </option>
                      ))}
                    </select>
                  </label>
                  <label className="text-xs text-ink-400">
                    样品
                    <select
                      value={sampleId}
                      onChange={(event) => setSampleId(event.target.value)}
                      disabled={samples.isPending}
                      className="mt-1 w-full rounded border border-line bg-paper/40 px-2 py-1 text-sm text-ink-900 disabled:opacity-60"
                    >
                      <option value="">{samples.isPending ? "加载中…" : "未选择"}</option>
                      {(samples.data ?? []).map((sample) => (
                        <option key={sample.id} value={sample.id}>
                          {sample.code} · {sample.name}
                        </option>
                      ))}
                    </select>
                    {samples.isError && (
                      <span className="mt-1 block text-xs text-vermilion-600">
                        样品列表加载失败
                        {samples.error instanceof Error ? `：${samples.error.message}` : ""}。
                        <button
                          type="button"
                          onClick={() => void samples.refetch()}
                          className="ml-1 underline underline-offset-2"
                        >
                          重试
                        </button>
                      </span>
                    )}
                    {!samples.isPending &&
                      !samples.isError &&
                      (samples.data?.length ?? 0) === 0 && (
                        <span className="mt-1 block text-xs text-ink-400">
                          还没有样品，
                          <Link
                            href="/panorama/samples?new=1"
                            className="underline underline-offset-2"
                          >
                            先建一个 →
                          </Link>
                        </span>
                      )}
                  </label>
                  <label className="text-xs text-ink-400">
                    数量
                    <div className="mt-1 flex gap-1">
                      <input
                        inputMode="decimal"
                        value={quantity}
                        onChange={(event) => setQuantity(event.target.value)}
                        className="w-full rounded border border-line bg-paper/40 px-2 py-1 text-sm text-ink-900"
                      />
                      <select
                        value={unit}
                        onChange={(event) => setUnit(event.target.value)}
                        className="rounded border border-line bg-paper/40 px-1 py-1 text-sm"
                      >
                        <option value="meter">米</option>
                        <option value="kilogram">公斤</option>
                        <option value="yard">码</option>
                        <option value="piece">件</option>
                      </select>
                    </div>
                  </label>
                </div>
              )}

              {understanding.fields.length > 0 && (
                <div className="overflow-hidden rounded-md border border-line">
                  <table className="w-full text-sm">
                    <thead className="bg-paper/60 text-xs text-ink-400">
                      <tr>
                        <th className="px-3 py-2 text-left font-medium">字段</th>
                        <th className="px-3 py-2 text-left font-medium">值</th>
                        <th className="px-3 py-2 text-left font-medium">出处</th>
                      </tr>
                    </thead>
                    <tbody>
                      {understanding.fields.map((card) => (
                        <tr key={card.fieldName} className="border-t border-line">
                          <td className="px-3 py-2 align-top text-ink-700">
                            {card.label}
                            {card.required && <span className="ml-1 text-vermilion-600">*</span>}
                          </td>
                          <td className="px-3 py-2">
                            <input
                              value={edits[card.fieldName] ?? ""}
                              onChange={(event) =>
                                setEdits((current) => ({
                                  ...current,
                                  [card.fieldName]: event.target.value,
                                }))
                              }
                              placeholder={card.pending ? "待补（不预填猜测值）" : ""}
                              className={cn(
                                "w-full rounded border bg-transparent px-2 py-1 text-sm text-ink-900 outline-none transition-colors focus:border-indigo-600",
                                card.pending
                                  ? "border-amber-600/50 bg-amber-600/5 placeholder:text-amber-700"
                                  : "border-line",
                              )}
                            />
                            {card.help && (
                              <p className="mt-1 text-xs text-amber-700">{card.help}</p>
                            )}
                          </td>
                          <td className="px-3 py-2 align-top text-xs text-ink-400">
                            {sourceLabel(card)}
                            {card.status === "CONFLICT" && (
                              <span className="ml-1 text-vermilion-600">冲突</span>
                            )}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}

              {detail.data && detail.data.attachments.length > 0 && (
                <ul className="space-y-1 text-xs text-ink-400">
                  {detail.data.attachments.map((attachment) => (
                    <li key={attachment.sourceId}>
                      附件 {attachment.sourceId.slice(0, 8)} ·{" "}
                      {attachment.ocrStatus === "FAILED"
                        ? `没识别出来（${attachment.failureCode ?? "未知原因"}），已保留原件`
                        : `识别${attachment.ocrStatus === "SUCCEEDED" ? "完成" : "处理中"}`}
                    </li>
                  ))}
                </ul>
              )}

              {understanding.tasks.length > 0 && (
                <div>
                  <p className="text-xs font-medium text-ink-400">要办的事</p>
                  <ul className="mt-1 space-y-1">
                    {understanding.tasks.map((task: InboundTask, index) => (
                      <li
                        key={`${task.kind}-${index}`}
                        className="flex flex-wrap items-center gap-2 text-sm"
                      >
                        <Badge
                          tone={
                            task.status === "SUCCEEDED"
                              ? "success"
                              : task.status === "FAILED"
                                ? "danger"
                                : task.status === "NEEDS_INPUT"
                                  ? "warning"
                                  : "neutral"
                          }
                        >
                          {task.status}
                        </Badge>
                        <span className="text-ink-700">{task.label}</span>
                        {task.resourceId && task.resourceType && (
                          <Link
                            href={TASK_LINK[task.resourceType]?.(task.resourceId) ?? "#"}
                            className="text-indigo-600 underline"
                          >
                            去确认
                          </Link>
                        )}
                        {task.message && (
                          <span className="text-xs text-ink-400">{task.message}</span>
                        )}
                      </li>
                    ))}
                  </ul>
                </div>
              )}

              <div className="flex flex-wrap gap-2">
                {detail.data?.canRevise !== false && (
                  <Button variant="secondary" onClick={() => void revise()} disabled={busy}>
                    修正后重新识别
                  </Button>
                )}
                {detail.data?.canStart !== false && (
                  <Button variant="primary" onClick={() => void start()} disabled={busy}>
                    {busy ? "开始办理中…" : "确认并开始办理"}
                  </Button>
                )}
                {detail.data?.intent.draft && (
                  <span className="text-sm text-moss-600">
                    已产出「{detail.data.intent.draft.title}」，去上面的任务里确认。
                  </span>
                )}
              </div>
            </div>
          )}
        </section>
      )}
    </div>
  );
}

export type { InboundDetail };
