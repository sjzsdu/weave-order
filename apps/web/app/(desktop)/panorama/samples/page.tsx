"use client";

import Link from "next/link";
import { useEffect, useMemo, useState } from "react";
import { useInfiniteQuery, useQueries, useQueryClient } from "@tanstack/react-query";
import type { FabricSample, FieldKey } from "@weave-order/schema";
import { isSampleStatusAvailable, weightLabel } from "@weave-order/schema";
import { Badge, Button, EmptyState, Spinner, cn } from "@weave-order/ui";
import { useApi } from "@/providers";
import { useMounted } from "@/use-mounted";
import { SampleEditor } from "@/sample-editor";
import { SampleImport } from "@/sample-import";
import { SampleDrawer } from "@/sample-drawer";
import { SampleImageSearch } from "@/sample-image-search";
import { QuoteComposer } from "@/quote-composer";
import { AddToDraftQuoteDialog } from "@/quote-quick-add";
import { SampleLabelPrintDrawer } from "@/sample-label-print";
import { SampleSavedToast, toSampleSaveFeedback } from "@/sample-saved-toast";
import type { SampleSaveFeedback } from "@/sample-saved-toast";
import { thumbBadge } from "@/sample-image-status";
import {
  SampleShipmentBadge,
  fetchSampleShipments,
  pickSampleShipmentBadge,
  sampleShipmentSummaryText,
  summarizeSampleShipments,
} from "@/sample-shipments";
import type { SampleShipmentBadgeView } from "@/sample-shipments";
import { FieldOptionsManager } from "@/field-options-manager";

type StatusFilter = "ACTIVE" | "ARCHIVED" | "ALL";

const FILTER_CONTROL_CLASS =
  "h-10 rounded-md border border-line bg-surface px-3 text-sm text-ink-900 outline-none transition-colors hover:border-line-strong focus:border-indigo-600";

/**
 * 样品图墙：桌面 4~5 列、移动 2 列。
 * 缩略图走服务端派生的 `thumbUrl`（`_320.webp`，本地 MinIO 同样成立）；
 * 派生失败时接口回退原图并带 `thumbStatus=failed`，卡片必须显式标注。
 * 无图卡片显示「待补图」并提供补图入口。
 */
export default function SamplesPage() {
  const mounted = useMounted();
  if (!mounted) {
    return <div className="p-6 text-sm text-ink-400">正在连接织序…</div>;
  }
  return <SamplesWall />;
}

function SamplesWall() {
  const api = useApi();
  const queryClient = useQueryClient();
  const [search, setSearch] = useState("");
  const [query, setQuery] = useState("");
  const [category, setCategory] = useState("");
  const [color, setColor] = useState("");
  const [gsmMin, setGsmMin] = useState("");
  const [gsmMax, setGsmMax] = useState("");
  // 区间只在点「应用」后进入查询：边输入边请求会出现 min>max 的瞬态 400。
  const [appliedGsm, setAppliedGsm] = useState<{ min: number | null; max: number | null }>({
    min: null,
    max: null,
  });
  const [gsmError, setGsmError] = useState<string | null>(null);
  const [status, setStatus] = useState<StatusFilter>("ACTIVE");
  const [editorOpen, setEditorOpen] = useState(false);
  const [editorSample, setEditorSample] = useState<FabricSample | null>(null);
  const [importOpen, setImportOpen] = useState(false);
  const [importedCount, setImportedCount] = useState<number | null>(null);
  const [openSampleId, setOpenSampleId] = useState<string | null>(null);
  // 从样品详情起报价：新建一整张，或加进客户已有的草稿报价单。
  const [quoteSample, setQuoteSample] = useState<FabricSample | null>(null);
  const [addQuoteSample, setAddQuoteSample] = useState<FabricSample | null>(null);
  const [printSampleId, setPrintSampleId] = useState<string | null>(null);
  const [imageSearchOpen, setImageSearchOpen] = useState(false);
  // 品类/成分治理弹层：既能从设置页深链打开，也能直接在图墙管理。
  const [manageField, setManageField] = useState<FieldKey | null>(null);
  // 保存成功后的动作级反馈：带下一步，而不是让图墙悄悄多一格。
  const [saved, setSaved] = useState<SampleSaveFeedback | null>(null);

  // 搜索防抖：输入停下来再打后端，避免每个按键一次 ILIKE。
  useEffect(() => {
    const timer = setTimeout(() => setQuery(search.trim()), 300);
    return () => clearTimeout(timer);
  }, [search]);

  const list = useInfiniteQuery({
    queryKey: ["samples", "wall", { query, category, color, appliedGsm, status }],
    queryFn: ({ pageParam }) =>
      api.listSamplesPage({
        query: query || null,
        category: category || null,
        colors: color ? [color] : null,
        weightGsmMin: appliedGsm.min,
        weightGsmMax: appliedGsm.max,
        status,
        cursor: pageParam,
        limit: 24,
      }),
    initialPageParam: null as string | null,
    getNextPageParam: (lastPage) => (lastPage.hasMore ? lastPage.nextCursor : undefined),
  });

  const pages = list.data?.pages ?? [];
  const samples = useMemo(() => pages.flatMap((page) => page.samples), [pages]);
  // 寄样进度按「每一页样品」批量取：滚到下一页只新增一个请求，
  // 不会把已加载的几百个样品重查一遍。图墙也不按卡片各发一次请求。
  const pageSampleIds = useMemo(
    () => pages.map((page) => page.samples.map((sample) => sample.id)),
    [pages],
  );
  const shipmentQueries = useQueries({
    queries: pageSampleIds.map((ids) => ({
      queryKey: ["sample-shipments", "by-samples", ids],
      queryFn: () => fetchSampleShipments(api, ids),
      enabled: ids.length > 0,
      staleTime: 30_000,
    })),
  });
  const shipmentRows = shipmentQueries.flatMap((query) => query.data ?? []);
  const shipmentsLoading = shipmentQueries.some((query) => query.isLoading);
  const shipmentsFailed = shipmentQueries.some((query) => query.isError);
  const shipmentSummary = summarizeSampleShipments(shipmentRows);
  const lastPage = pages[pages.length - 1];
  const categories = lastPage?.categories ?? [];
  const colors = lastPage?.colors ?? [];
  const weightGsmRange = lastPage?.weightGsmRange ?? null;
  const remaining = lastPage?.remaining ?? 0;
  const total = lastPage?.total ?? 0;

  const openCreate = () => {
    setEditorSample(null);
    setEditorOpen(true);
  };
  // 深链入口：开张清单、⌘K 命令与全景空状态直接打开新建或导入。
  useEffect(() => {
    const params = new URLSearchParams(window.location.search);
    if (params.get("new") === "1") {
      setEditorSample(null);
      setEditorOpen(true);
    }
    if (params.get("import") === "1") setImportOpen(true);
    if (params.get("manageOptions") === "1") setManageField("sample.category");
  }, []);
  const openEdit = (sample: FabricSample) => {
    setEditorSample(sample);
    setEditorOpen(true);
  };
  // 样品数变了，全景的统计也要跟着变，否则切回去还是旧数字。
  const refreshAll = () => {
    void list.refetch();
    void queryClient.invalidateQueries({ queryKey: ["panorama"] });
  };

  /** 校验后再提交区间；非法值不发请求，页面也不会闪「图墙不可用」。 */
  const applyGsmRange = () => {
    const min = gsmMin.trim() === "" ? null : Number(gsmMin);
    const max = gsmMax.trim() === "" ? null : Number(gsmMax);
    if (min !== null && max !== null && min > max) {
      setGsmError("克重下限不能大于上限");
      return;
    }
    setGsmError(null);
    setAppliedGsm({ min, max });
  };

  const narrowed =
    query !== "" ||
    category !== "" ||
    color !== "" ||
    appliedGsm.min !== null ||
    appliedGsm.max !== null ||
    status !== "ACTIVE";

  const resetFilters = () => {
    setSearch("");
    setQuery("");
    setCategory("");
    setColor("");
    setGsmMin("");
    setGsmMax("");
    setAppliedGsm({ min: null, max: null });
    setGsmError(null);
    setStatus("ACTIVE");
  };

  return (
    <div className="grid gap-4">
      <header className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <nav className="flex items-center gap-1 text-xs text-ink-400">
            <Link href="/panorama" className="hover:text-ink-900">
              业务全景
            </Link>
            <span>/</span>
            <span className="text-ink-700">样品</span>
          </nav>
          <h1 className="mt-1 text-2xl font-semibold text-ink-900">样品库</h1>
          <p className="mt-1 text-sm text-ink-400">
            一面图墙：点开看大图与规格；没有图的样品会明确标「待补图」。
          </p>
        </div>
        <div className="flex items-center gap-2">
          <details className="relative">
            <summary className="cursor-pointer list-none rounded-md border border-line bg-surface px-3 py-2 text-sm text-ink-700 hover:text-ink-900">
              字段选项
            </summary>
            <div className="absolute right-0 z-20 mt-1 grid min-w-36 gap-1 rounded-lg border border-line bg-surface p-1 shadow-lg">
              <button
                type="button"
                className="rounded px-2 py-1 text-left text-sm hover:bg-ink-900/5"
                onClick={() => setManageField("sample.category")}
              >
                品类选项
              </button>
              <button
                type="button"
                className="rounded px-2 py-1 text-left text-sm hover:bg-ink-900/5"
                onClick={() => setManageField("sample.composition")}
              >
                成分选项
              </button>
            </div>
          </details>
          <Button
            variant="secondary"
            data-testid="open-image-search"
            onClick={() => setImageSearchOpen((open) => !open)}
          >
            以图找样
          </Button>
          <Button variant="secondary" onClick={() => setImportOpen(true)}>
            导入 CSV
          </Button>
          <Button onClick={openCreate}>新建样品</Button>
        </div>
      </header>

      {imageSearchOpen && <SampleImageSearch onClose={() => setImageSearchOpen(false)} />}

      {manageField && (
        <FieldOptionsManager
          fieldKey={manageField}
          onClose={() => setManageField(null)}
          onChanged={() => void list.refetch()}
        />
      )}

      {importedCount !== null && (
        <div
          role="status"
          className="flex flex-wrap items-center gap-3 rounded-lg border border-moss-600/30 bg-moss-600/10 px-3 py-2 text-sm text-moss-600"
        >
          <span>已导入 {importedCount} 个样品，全部落库。</span>
          <span className="text-xs text-ink-400">导入不带图，点开卡片可以补图。</span>
          <button
            type="button"
            onClick={() => setImportedCount(null)}
            aria-label="关闭提示"
            className="ml-auto text-ink-400 hover:text-ink-900"
          >
            ✕
          </button>
        </div>
      )}

      <section aria-label="样品筛选" className="rounded-lg border border-line bg-surface p-3">
        <div className="grid gap-3 xl:grid-cols-[minmax(260px,1fr)_auto] xl:items-center">
          <div className="relative min-w-0">
            <svg
              aria-hidden="true"
              viewBox="0 0 20 20"
              fill="none"
              className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-ink-400"
            >
              <circle cx="8.5" cy="8.5" r="5.25" stroke="currentColor" strokeWidth="1.5" />
              <path
                d="m12.5 12.5 4 4"
                stroke="currentColor"
                strokeWidth="1.5"
                strokeLinecap="round"
              />
            </svg>
            <input
              className={cn(FILTER_CONTROL_CLASS, "w-full pl-9")}
              value={search}
              onChange={(event) => setSearch(event.target.value)}
              placeholder="搜索编码、品名或成分"
              aria-label="搜索样品"
            />
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <select
              className={cn(FILTER_CONTROL_CLASS, "w-full sm:w-40")}
              value={category}
              onChange={(event) => setCategory(event.target.value)}
              aria-label="品类筛选"
            >
              <option value="">全部品类</option>
              {categories.map((entry) => (
                <option key={entry} value={entry}>
                  {entry}
                </option>
              ))}
            </select>
            <select
              className={cn(FILTER_CONTROL_CLASS, "w-full sm:w-36")}
              value={color}
              onChange={(event) => setColor(event.target.value)}
              aria-label="颜色筛选"
            >
              <option value="">全部颜色</option>
              {colors.map((entry) => (
                <option key={entry} value={entry}>
                  {entry}
                </option>
              ))}
            </select>

            <div
              className="flex h-10 items-center rounded-md border border-line bg-surface text-sm transition-colors focus-within:border-indigo-600 hover:border-line-strong"
              aria-label="克重区间筛选"
            >
              <span className="pl-3 text-xs text-ink-400">克重</span>
              <input
                className="h-full w-14 bg-transparent px-1 text-center text-sm text-ink-900 outline-none placeholder:text-ink-400"
                inputMode="numeric"
                value={gsmMin}
                onChange={(event) => setGsmMin(event.target.value.replace(/[^0-9]/g, ""))}
                placeholder={weightGsmRange ? String(weightGsmRange.min) : "下限"}
                aria-label="克重下限"
              />
              <span className="text-xs text-ink-400">–</span>
              <input
                className="h-full w-14 bg-transparent px-1 text-center text-sm text-ink-900 outline-none placeholder:text-ink-400"
                inputMode="numeric"
                value={gsmMax}
                onChange={(event) => setGsmMax(event.target.value.replace(/[^0-9]/g, ""))}
                placeholder={weightGsmRange ? String(weightGsmRange.max) : "上限"}
                aria-label="克重上限"
              />
              <span className="pr-3 text-[10px] text-ink-400">g/m²</span>
            </div>
            <button
              type="button"
              className="h-10 rounded-md border border-line px-3 text-xs text-ink-700 transition-colors hover:border-ink-400 hover:text-ink-900"
              onClick={applyGsmRange}
            >
              应用
            </button>
            <select
              className={cn(FILTER_CONTROL_CLASS, "w-full sm:w-32")}
              value={status}
              onChange={(event) => setStatus(event.target.value as StatusFilter)}
              aria-label="状态筛选"
            >
              <option value="ACTIVE">在售</option>
              <option value="ARCHIVED">已归档</option>
              <option value="ALL">全部状态</option>
            </select>
            {/* 始终占位：筛选变化时按钮显隐不能挤动整行宽度（移动端仍按需出现）。 */}
            <button
              type="button"
              className={cn(
                "h-10 shrink-0 items-center px-2 text-xs text-ink-500 hover:text-indigo-600",
                narrowed ? "inline-flex" : "hidden sm:inline-flex sm:invisible",
              )}
              onClick={resetFilters}
              aria-hidden={!narrowed}
              tabIndex={narrowed ? 0 : -1}
            >
              清除筛选
            </button>
          </div>
        </div>
        {gsmError && <p className="mt-2 text-xs text-vermilion-600">{gsmError}</p>}
      </section>

      <div className="flex items-center justify-between text-xs text-ink-400">
        <span>共 {total} 个样品</span>
        {query && <span>筛选：{query}</span>}
      </div>

      {samples.length > 0 && (
        <p data-testid="sample-shipment-summary" className="text-xs text-ink-500">
          {shipmentsLoading
            ? "正在读取寄样进度…"
            : shipmentsFailed
              ? "寄样进度读取失败，刷新可重试。"
              : sampleShipmentSummaryText(shipmentSummary)}
        </p>
      )}

      {list.isLoading && <Spinner label="正在加载样品图墙…" />}
      {list.isError && (
        <EmptyState
          title="样品图墙不可用"
          description={list.error instanceof Error ? list.error.message : "请稍后重试"}
        />
      )}
      {!list.isLoading &&
        samples.length === 0 &&
        (narrowed ? (
          <EmptyState
            title="没有匹配的样品"
            description="换个关键词，或把筛选清掉。"
            actions={
              <Button variant="secondary" onClick={resetFilters}>
                清空筛选
              </Button>
            }
          />
        ) : (
          <EmptyState
            title="还没有样品"
            description="手动建一个，或导入 CSV（可先下载模板）。导入后回来补图。"
            actions={
              <>
                <Button onClick={openCreate}>新建样品</Button>
                <Button variant="secondary" onClick={() => setImportOpen(true)}>
                  导入 CSV
                </Button>
              </>
            }
          />
        ))}

      <ul className="grid grid-cols-2 gap-3 md:grid-cols-4 xl:grid-cols-5">
        {samples.map((sample) => (
          <SampleCard
            key={sample.id}
            sample={sample}
            shipmentBadge={pickSampleShipmentBadge(shipmentRows, sample.id)}
            onOpen={() => setOpenSampleId(sample.id)}
            onFillImage={() => openEdit(sample)}
            onPrint={() => setPrintSampleId(sample.id)}
          />
        ))}
      </ul>

      {remaining > 0 && (
        <div className="flex justify-center">
          <Button
            variant="secondary"
            onClick={() => void list.fetchNextPage()}
            disabled={list.isFetchingNextPage}
          >
            {list.isFetchingNextPage ? "加载中…" : `还有 ${remaining} 个，加载更多`}
          </Button>
        </div>
      )}
      {remaining === 0 && samples.length > 0 && (
        <p className="text-center text-xs text-ink-400">已经到底了</p>
      )}

      <SampleEditor
        open={editorOpen}
        sample={editorSample}
        onClose={() => setEditorOpen(false)}
        onSaved={(sample, meta) => {
          refreshAll();
          setSaved(toSampleSaveFeedback(sample, meta.created));
        }}
      />
      {importOpen && (
        <SampleImport
          onClose={() => setImportOpen(false)}
          onImported={(count) => {
            setImportedCount(count);
            refreshAll();
          }}
        />
      )}
      {saved && (
        <SampleSavedToast
          feedback={saved}
          onDismiss={() => setSaved(null)}
          onOpen={() => {
            setSaved(null);
            setOpenSampleId(saved.id);
          }}
        />
      )}
      {openSampleId && (
        <SampleDrawer
          sampleId={openSampleId}
          onClose={() => setOpenSampleId(null)}
          onEdit={(sample) => {
            setOpenSampleId(null);
            openEdit(sample);
          }}
          onPrint={(id) => setPrintSampleId(id)}
          onCreateQuote={(sample) => {
            setOpenSampleId(null);
            setQuoteSample(sample);
          }}
          onAddToQuote={(sample) => {
            setOpenSampleId(null);
            setAddQuoteSample(sample);
          }}
        />
      )}
      {quoteSample && (
        <QuoteComposer
          initialSample={quoteSample}
          onClose={() => setQuoteSample(null)}
          onSaved={() => {
            setQuoteSample(null);
            void queryClient.invalidateQueries({ queryKey: ["quotes"] });
          }}
        />
      )}
      {addQuoteSample && (
        <AddToDraftQuoteDialog
          sample={addQuoteSample}
          onClose={() => setAddQuoteSample(null)}
          onAdded={() => {
            setAddQuoteSample(null);
            void queryClient.invalidateQueries({ queryKey: ["quotes"] });
          }}
        />
      )}
      {printSampleId && (
        <SampleLabelPrintDrawer
          sampleId={printSampleId}
          sampleName={samples.find((sample) => sample.id === printSampleId)?.name}
          onClose={() => setPrintSampleId(null)}
        />
      )}
    </div>
  );
}

function SampleCard({
  sample,
  shipmentBadge,
  onOpen,
  onFillImage,
  onPrint,
}: {
  sample: FabricSample;
  shipmentBadge: SampleShipmentBadgeView | null;
  onOpen: () => void;
  onFillImage: () => void;
  onPrint: () => void;
}) {
  const primary = sample.images?.find((image) => image.isPrimary) ?? sample.images?.[0] ?? null;
  const thumb = primary?.thumbUrl ?? primary?.url ?? sample.primaryImageUrl ?? null;
  const badge = thumbBadge(primary?.thumbStatus, primary?.thumbError);

  return (
    <li className="overflow-hidden rounded-lg border border-line bg-surface">
      <button type="button" onClick={onOpen} className="block w-full text-left">
        {thumb ? (
          <span className="relative block">
            <img
              src={thumb}
              alt={`${sample.name} 主图`}
              loading="lazy"
              decoding="async"
              className="aspect-square w-full bg-paper object-cover"
            />
            {badge && (
              // 只有主图缩略图没就绪时才加角标：失败时接口回退的是原图，
              // 不能让用户以为「这张大图就是图墙用的缩略图」。
              <span
                data-testid="sample-thumb-badge"
                title={badge.reason ?? (badge.tone === "danger" ? "当前显示原图" : "缩略图派生中")}
                className={cn(
                  "absolute bottom-1 left-1 rounded px-1.5 py-0.5 text-[10px] text-white",
                  badge.tone === "danger" ? "bg-rose-700/85" : "bg-amber-600/90",
                )}
              >
                {badge.label}
              </span>
            )}
          </span>
        ) : (
          <span className="flex aspect-square w-full flex-col items-center justify-center gap-1 bg-paper text-xs text-ink-400">
            <span>待补图</span>
            <span className="text-[10px] text-ink-400/70">点卡片补图</span>
          </span>
        )}
        <span className="block px-3 py-2">
          <span className="flex items-center justify-between gap-2">
            <span className="truncate text-sm font-medium text-ink-900">{sample.name}</span>
            <Badge tone="neutral">
              {sample.status === "DRAFT"
                ? "草稿"
                : isSampleStatusAvailable(sample.status)
                  ? sample.code
                  : "已归档"}
            </Badge>
          </span>
          <span className="mt-0.5 block truncate text-xs text-ink-400">
            {[sample.color, sample.composition, weightLabel(sample.weight)]
              .filter(Boolean)
              .join(" · ") || "规格未填"}
          </span>
          {shipmentBadge && <SampleShipmentBadge view={shipmentBadge} />}
        </span>
      </button>
      <div className="flex items-center gap-2 px-3 pb-2">
        <button
          type="button"
          onClick={onPrint}
          className="w-full rounded-md border border-line py-1 text-xs text-ink-700 hover:border-ink-400"
        >
          打印标签
        </button>
        {!thumb && (
          <button
            type="button"
            onClick={onFillImage}
            className={cn(
              "w-full rounded-md border border-dashed border-line py-1 text-xs text-indigo-600",
              "hover:border-indigo-600",
            )}
          >
            一键补图
          </button>
        )}
      </div>
    </li>
  );
}
