"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import type { CSSProperties } from "react";
import { useInfiniteQuery, useQueries, useQueryClient } from "@tanstack/react-query";
import type { FabricSample, FieldKey } from "@weave-order/schema";
import {
  MEMBER_ROLE_LABEL,
  isSampleStatusAvailable,
  weightLabel,
  widthLabel,
} from "@weave-order/schema";
import { useAuthContext } from "@weave-order/core";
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
import { ApiErrorNotice } from "@/api-error-notice";
import styles from "./samples.module.css";

type StatusFilter = "ACTIVE" | "ARCHIVED" | "ALL";

/** 每页 24 个：与效果图图墙头部「每页 24 个」一致。 */
const PAGE_SIZE = 24;

/** 克重上限（g/m²）：与服务端 `parseGsmBound` 同口径，超过即录入事故。 */
const GSM_MAX = 20_000;

/**
 * 克重输入只保留数字与一个小数点。
 *
 * 旧实现 `replace(/[^0-9]/g, "")` 会把 `120.5` 静默变成 `1205`（放大 10 倍），
 * 用户完全看不出自己填错了；这里保留小数点，由校验明确提示「只支持整数」。
 */
function sanitizeGsmInput(raw: string): string {
  const cleaned = raw.replace(/[^\d.]/g, "");
  const [head = "", ...rest] = cleaned.split(".");
  return rest.length > 0 ? `${head}.${rest.join("")}` : head;
}

/**
 * 样品图墙（s-008）。
 *
 * 版式：页头（eyebrow / 标题 / 在售徽章 / meta / 三个动作）→ 筛选条卡 → 图墙卡。
 * 图墙是 4 列卡片，卡片点开右侧样品抽屉（SampleDrawer）。
 *
 * 「选中」（selectedId）与「抽屉已开」（drawerSampleId）是两个状态：
 * 关掉抽屉只关抽屉，选中留在图墙上，工具栏「样品详情」继续指认那一件。
 *
 * 缩略图走服务端派生的 `thumbUrl`（`_320.webp`，本地 MinIO 同样成立）；
 * 派生失败时接口回退原图并带 `thumbStatus=failed`，卡片必须显式标注。
 * 无图卡片显示「待补图」，点开抽屉后可以补图。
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
  const me = useAuthContext(api);
  const membership = me.data && !("tenants" in me.data) ? me.data.membership : null;
  const meLabel = me.data && !("tenants" in me.data) ? me.data.name?.trim() || "我" : "我";
  const [search, setSearch] = useState("");
  const [query, setQuery] = useState("");
  const [category, setCategory] = useState("");
  const [color, setColor] = useState("");
  const [gsmMin, setGsmMin] = useState("");
  const [gsmMax, setGsmMax] = useState("");
  // 区间只在校验通过后进入查询：min>max 的瞬态会被服务端当 400 拒掉。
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
  // 「选中」与「抽屉已开」是两个状态（WAN-388）：关掉抽屉不再把选中一起清掉，
  // 工具栏「样品详情」也才有一个真实的动作可做。
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [drawerSampleId, setDrawerSampleId] = useState<string | null>(null);
  // 抽屉已经开着时，工具栏再点一下靠它产生可观测的效果（滚回顶部 + 焦点进抽屉）。
  const [drawerFocusSignal, setDrawerFocusSignal] = useState(0);
  // 从样品详情起报价：新建一整张，或加进客户已有的草稿报价单。
  const [quoteSample, setQuoteSample] = useState<FabricSample | null>(null);
  const [addQuoteSample, setAddQuoteSample] = useState<FabricSample | null>(null);
  const [printSampleId, setPrintSampleId] = useState<string | null>(null);
  const [imageSearchOpen, setImageSearchOpen] = useState(false);
  // 工具栏「样品详情」没选中样品时按提示，而不是默默打开第一件（WAN-383）。
  const [needSelectionHint, setNeedSelectionHint] = useState(false);
  // 品类/成分治理弹层：既能从设置页深链打开，也能直接在图墙管理。
  const [manageField, setManageField] = useState<FieldKey | null>(null);
  // 保存成功后的动作级反馈：带下一步，而不是让图墙悄悄多一格。
  const [saved, setSaved] = useState<SampleSaveFeedback | null>(null);
  const wallRef = useRef<HTMLDivElement>(null);
  // WAN-394：抽屉上沿 = 页头 + 可见提示区底部。实测写进 CSS 变量，抽屉读取；
  // 未测到时抽屉回退到 140px。ResizeObserver 跟随提示显隐，resize 兜底。
  const headerRegionRef = useRef<HTMLDivElement>(null);
  const [headBottom, setHeadBottom] = useState<number | null>(null);

  // 搜索防抖：输入停下来再打后端，避免每个按键一次 ILIKE。
  useEffect(() => {
    const timer = setTimeout(() => setQuery(search.trim()), 300);
    return () => clearTimeout(timer);
  }, [search]);

  // 克重区间同样防抖；非法值不发请求，只在筛选条下方说清楚。
  useEffect(() => {
    const timer = setTimeout(() => {
      const minText = gsmMin.trim();
      const maxText = gsmMax.trim();
      // 只接受整数 g/m²：小数留在输入框里给明确提示，绝不静默换算成另一个值。
      const nonInteger = [minText, maxText].find((text) => text !== "" && !/^\d+$/.test(text));
      if (nonInteger !== undefined) {
        setGsmError("克重筛选只支持整数（g/m²）");
        return;
      }
      const min = minText === "" ? null : Number(minText);
      const max = maxText === "" ? null : Number(maxText);
      if ((min !== null && min > GSM_MAX) || (max !== null && max > GSM_MAX)) {
        setGsmError(`克重需在 0–${GSM_MAX} g/m² 之间`);
        return;
      }
      if (min !== null && max !== null && min > max) {
        setGsmError("克重下限不能大于上限");
        return;
      }
      setGsmError(null);
      setAppliedGsm({ min, max });
    }, 400);
    return () => clearTimeout(timer);
  }, [gsmMin, gsmMax]);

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
        limit: PAGE_SIZE,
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
    // 审计日志里的样品行点回来看详情（`/panorama/samples?sample=<id>`）：
    // 深链必须真的打开那一个，否则点了等于没点（WAN-383）。
    const sampleParam = params.get("sample");
    if (sampleParam) {
      setSelectedId(sampleParam);
      setDrawerSampleId(sampleParam);
    }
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

  /** 图墙滚到底就续下一页；不滚就没有「加载更多」按钮挡路。 */
  const onWallScroll = () => {
    const node = wallRef.current;
    if (!node || !list.hasNextPage || list.isFetchingNextPage) return;
    if (node.scrollHeight - node.scrollTop - node.clientHeight < 160) {
      void list.fetchNextPage();
    }
  };

  // 徽章口径跟着状态筛选走，不能一直写「在售」却显示归档数量。
  const statusBadge = (() => {
    if (status === "ARCHIVED") {
      return { tone: "neutral", text: `已归档 ${total} 个` };
    }
    if (status === "ALL") {
      return { tone: "info", text: `全部 ${total} 个` };
    }
    return { tone: "ok", text: `在售 ${total} 个` };
  })();

  const shipmentSummaryText = shipmentsLoading
    ? "正在读取寄样进度…"
    : shipmentsFailed
      ? "寄样进度读取失败，刷新可重试。"
      : sampleShipmentSummaryText(shipmentSummary);

  // 页头区（页头 + 可见提示）高度会因提示显隐、徽章出现而变化，跟随测量抽屉上沿。
  useEffect(() => {
    const measure = () => {
      const node = headerRegionRef.current;
      if (node) setHeadBottom(node.getBoundingClientRect().bottom);
    };
    measure();
    window.addEventListener("resize", measure);
    const observer =
      typeof ResizeObserver !== "undefined" && headerRegionRef.current
        ? new ResizeObserver(measure)
        : null;
    if (observer && headerRegionRef.current) observer.observe(headerRegionRef.current);
    return () => {
      window.removeEventListener("resize", measure);
      observer?.disconnect();
    };
  }, [needSelectionHint, importedCount, list.data]);

  // 工具栏的「样品详情」只对当前选中项生效：没有选中就不猜是哪一件（WAN-383）。
  const selectedSample = samples.find((sample) => sample.id === selectedId) ?? null;
  const openSelectedDetail = () => {
    if (!selectedSample) {
      setNeedSelectionHint(true);
      return;
    }
    // 抽屉已经开着：聚焦它。再写一遍同一个 id 界面不会有任何反应（WAN-388）。
    if (drawerSampleId === selectedSample.id) {
      setDrawerFocusSignal((signal) => signal + 1);
      return;
    }
    setDrawerSampleId(selectedSample.id);
  };

  // 测量值落在页根节点上，抽屉作为后代继承同一个变量。
  const pageStyle =
    headBottom === null
      ? undefined
      : ({ "--wx-samples-head-bottom": `${headBottom}px` } as CSSProperties);

  return (
    <div className={styles.page} style={pageStyle}>
      {/* ---------- 页头 + 提示区：抽屉上沿的测量基准 ---------- */}
      <div className={styles.headRegion} ref={headerRegionRef}>
        <div className="wx-pagehead">
          <div className="wx-ph-left">
            <div className="wx-eyebrow">样品 · 图墙与抽屉</div>
            <div className="wx-title-row">
              <h1>样品</h1>
              {list.data ? (
                <span className={`wx-badge ${statusBadge.tone}`}>{statusBadge.text}</span>
              ) : null}
            </div>
            <div className="wx-ph-meta">
              <span>
                {meLabel}
                {membership ? ` · ${MEMBER_ROLE_LABEL[membership.role]}` : ""}
              </span>
              <span className="sep">·</span>
              <span>按创建时间倒序</span>
              <span className="sep">·</span>
              <span className="wx-mono">编号 ≤ 32 字节</span>
            </div>
          </div>
          <div className="wx-ph-actions">
            <button
              type="button"
              className="wx-btn secondary"
              onClick={() => setImportOpen(true)}
            >
              导入样品
            </button>
            <button
              type="button"
              className="wx-btn ghost"
              disabled={samples.length === 0}
              aria-pressed={selectedSample ? drawerSampleId === selectedSample.id : undefined}
              onClick={openSelectedDetail}
            >
              {selectedSample ? `样品详情 · ${selectedSample.code}` : "样品详情"}
            </button>
            <button type="button" className="wx-btn primary" onClick={openCreate}>
              新建样品
            </button>
          </div>
        </div>

        {needSelectionHint && !selectedSample ? (
          <div role="status" className={`wx-notice amber ${styles.importNotice}`}>
            <span className={styles.importNoticeText}>
              还没选样品：先在下面图墙里点一个卡片，这里就会打开那一个的详情。
            </span>
            <button
              type="button"
              onClick={() => setNeedSelectionHint(false)}
              aria-label="关闭提示"
              className="wx-link-btn"
            >
              知道了
            </button>
          </div>
        ) : null}

        {importedCount !== null && (
          <div role="status" className={`wx-notice green ${styles.importNotice}`}>
            <span className={styles.importNoticeText}>已导入 {importedCount} 个样品，全部落库。</span>
            <span className={styles.importNoticeText}>导入不带图，点开卡片可以补图。</span>
            <button
              type="button"
              onClick={() => setImportedCount(null)}
              aria-label="关闭提示"
              className="wx-link-btn"
            >
              知道了
            </button>
          </div>
        )}
      </div>

      {/* ---------- 单列内容：筛选条 + 图墙 ---------- */}
      <div className={styles.content}>
        <div className={styles.samplesCol}>
          {/* 筛选条 */}
          <section className={`wx-card ${styles.filterCard}`} aria-label="样品筛选">
            <div className={styles.filterBar}>
              <input
                className={`wx-input ${styles.search}`}
                value={search}
                onChange={(event) => setSearch(event.target.value)}
                placeholder="编号 / 品名 / 成分"
                aria-label="搜索样品"
              />
              <select
                className={styles.select}
                value={category}
                onChange={(event) => setCategory(event.target.value)}
                aria-label="品类筛选"
              >
                <option value="">品类：全部</option>
                {categories.map((entry) => (
                  <option key={entry} value={entry}>
                    {entry}
                  </option>
                ))}
              </select>
              <select
                className={styles.select}
                value={color}
                onChange={(event) => setColor(event.target.value)}
                aria-label="颜色筛选"
              >
                <option value="">颜色：全部</option>
                {colors.map((entry) => (
                  <option key={entry} value={entry}>
                    {entry}
                  </option>
                ))}
              </select>
              <span className={styles.range}>
                <span>克重</span>
                <input
                  className={`wx-input ${styles.rangeInput}`}
                  inputMode="decimal"
                  value={gsmMin}
                  onChange={(event) => setGsmMin(sanitizeGsmInput(event.target.value))}
                  placeholder="下限"
                  aria-label="克重下限"
                  aria-invalid={gsmError ? true : undefined}
                />
                <span>–</span>
                <input
                  className={`wx-input ${styles.rangeInput}`}
                  inputMode="decimal"
                  value={gsmMax}
                  onChange={(event) => setGsmMax(sanitizeGsmInput(event.target.value))}
                  placeholder="上限"
                  aria-label="克重上限"
                  aria-invalid={gsmError ? true : undefined}
                />
                <span>g/m²</span>
                {weightGsmRange ? (
                  <span
                    className={styles.rangeHint}
                    title="当前筛选结果里的克重范围，不是已填的筛选值"
                  >
                    {weightGsmRange.min}–{weightGsmRange.max}
                  </span>
                ) : null}
              </span>
              <select
                className={styles.select}
                value={status}
                onChange={(event) => setStatus(event.target.value as StatusFilter)}
                aria-label="状态筛选"
              >
                <option value="ACTIVE">状态：在售</option>
                <option value="ARCHIVED">状态：已归档</option>
                <option value="ALL">状态：全部</option>
              </select>
              <button
                type="button"
                className="wx-btn small secondary"
                data-testid="open-image-search"
                onClick={() => setImageSearchOpen((open) => !open)}
              >
                以图找样
              </button>
              <div className={styles.filterTail}>
                <span className={styles.shipSummary} data-testid="sample-shipment-summary">
                  {shipmentSummaryText}
                </span>
                <details className={styles.fieldOptions}>
                  <summary className="wx-link-btn">字段选项</summary>
                  <div className={styles.fieldMenu}>
                    <button
                      type="button"
                      onClick={() => setManageField("sample.category")}
                    >
                      品类选项
                    </button>
                    <button
                      type="button"
                      onClick={() => setManageField("sample.composition")}
                    >
                      成分选项
                    </button>
                  </div>
                </details>
              </div>
            </div>
            {gsmError ? <p className={styles.filterError}>{gsmError}</p> : null}
          </section>

          {/* 图墙 */}
          <section className={`wx-card ${styles.wallCard}`}>
            <div className="wx-card-head">
              <h2>样品图墙</h2>
              <span className="sub">
                {list.data
                  ? `共 ${total} 个 · 已显示 ${samples.length} · 剩余 ${remaining}`
                  : "—"}
              </span>
              <div className="right">每页 {PAGE_SIZE} 个 · 滚动加载</div>
            </div>

            <div className={styles.wallWrap} ref={wallRef} onScroll={onWallScroll}>
              {list.isLoading ? (
                <div className={styles.wallEmpty}>
                  <b>正在加载样品图墙…</b>
                  <p>图墙读的是样品库当前筛选结果。</p>
                </div>
              ) : list.isError ? (
                <div className={styles.wallEmpty}>
                  <b>样品图墙不可用</b>
                  <ApiErrorNotice
                    error={list.error}
                    fallbackTitle="样品图墙不可用"
                    onRetry={() => void list.refetch()}
                    retrying={list.isFetching}
                    className="mt-2"
                  />
                </div>
              ) : samples.length === 0 ? (
                <div className={styles.wallEmpty}>
                  <b>{narrowed ? "没有匹配的样品" : "还没有样品"}</b>
                  <p>
                    {narrowed
                      ? "换个关键词，或把筛选清掉。"
                      : "手动建一个，或导入 CSV（可先下载模板）。导入后回来补图。"}
                  </p>
                  <div className={styles.wallEmptyActions}>
                    {narrowed ? (
                      <button
                        type="button"
                        className="wx-btn secondary small"
                        onClick={resetFilters}
                      >
                        清空筛选
                      </button>
                    ) : (
                      <>
                        <button type="button" className="wx-btn primary small" onClick={openCreate}>
                          新建样品
                        </button>
                        <button
                          type="button"
                          className="wx-btn secondary small"
                          onClick={() => setImportOpen(true)}
                        >
                          导入 CSV
                        </button>
                      </>
                    )}
                  </div>
                </div>
              ) : (
                <>
                  <ul className={`grid grid-cols-2 ${styles.wall}`}>
                    {samples.map((sample) => (
                      <SampleCard
                        key={sample.id}
                        sample={sample}
                        selected={selectedId === sample.id}
                        shipmentBadge={pickSampleShipmentBadge(shipmentRows, sample.id)}
                        onOpen={() => {
                          setSelectedId(sample.id);
                          setDrawerSampleId(sample.id);
                        }}
                      />
                    ))}
                  </ul>
                  {remaining > 0 ? (
                    <div className={styles.wallFoot}>
                      <button
                        type="button"
                        className="wx-btn small secondary"
                        onClick={() => void list.fetchNextPage()}
                        disabled={list.isFetchingNextPage}
                      >
                        {list.isFetchingNextPage
                          ? "加载中…"
                          : `还有 ${remaining} 个，加载更多`}
                      </button>
                    </div>
                  ) : (
                    <p className={styles.wallFoot}>已经到底了</p>
                  )}
                </>
              )}
            </div>
          </section>
        </div>
      </div>

      {imageSearchOpen && <SampleImageSearch onClose={() => setImageSearchOpen(false)} />}

      {manageField && (
        <FieldOptionsManager
          fieldKey={manageField}
          onClose={() => setManageField(null)}
          onChanged={() => void list.refetch()}
        />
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
            setSelectedId(saved.id);
            setDrawerSampleId(saved.id);
          }}
        />
      )}
      {drawerSampleId && (
        <SampleDrawer
          sampleId={drawerSampleId}
          focusSignal={drawerFocusSignal}
          onClose={() => setDrawerSampleId(null)}
          onEdit={(sample) => {
            setDrawerSampleId(null);
            openEdit(sample);
          }}
          onPrint={(id) => setPrintSampleId(id)}
          onCreateQuote={(sample) => {
            setDrawerSampleId(null);
            setQuoteSample(sample);
          }}
          onAddToQuote={(sample) => {
            setDrawerSampleId(null);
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

/**
 * 图墙卡片：图片区（状态徽章 + 张数角标）+ 底部三行（编号 / 品名 / 规格）。
 * 寄样进度徽标只在确实有未结寄样单时出现。
 */
function SampleCard({
  sample,
  selected,
  shipmentBadge,
  onOpen,
}: {
  sample: FabricSample;
  selected: boolean;
  shipmentBadge: SampleShipmentBadgeView | null;
  onOpen: () => void;
}) {
  const primary = sample.images?.find((image) => image.isPrimary) ?? sample.images?.[0] ?? null;
  const thumb = primary?.thumbUrl ?? primary?.url ?? sample.primaryImageUrl ?? null;
  const badge = thumbBadge(primary?.thumbStatus, primary?.thumbError);
  const imageCount = sample.images?.length ?? 0;
  const statusText = sample.status === "DRAFT"
    ? "草稿"
    : isSampleStatusAvailable(sample.status)
      ? "在售"
      : "已归档";
  const statusTone = sample.status === "DRAFT"
    ? "draft"
    : isSampleStatusAvailable(sample.status)
      ? "ok"
      : "neutral";
  const spec =
    [sample.composition, weightLabel(sample.weight), widthLabel(sample.width)]
      .filter(Boolean)
      .join(" · ") || "规格未填";

  return (
    <li className={styles.swLi}>
      <button
        type="button"
        className={`${styles.swCard}${selected ? ` ${styles.swCardSel}` : ""}`}
        onClick={onOpen}
        aria-label={`${sample.code} ${sample.name}`}
      >
        <span className={styles.swImg}>
          {thumb ? (
            <img
              className={styles.swImgEl}
              src={thumb}
              alt={`${sample.name} 主图`}
              loading="lazy"
              decoding="async"
            />
          ) : (
            <span className={styles.swPlaceholder}>
              <span className={styles.swPlaceholderText}>待补图</span>
              <span className={styles.swPlaceholderHint}>点开可补图</span>
            </span>
          )}
          <span className={styles.swFlag}>
            <span className={`wx-badge ${statusTone}`}>{statusText}</span>
          </span>
          {badge ? (
            // 只有主图缩略图没就绪时才加角标：失败时接口回退的是原图，
            // 不能让用户以为「这张大图就是图墙用的缩略图」。
            <span
              data-testid="sample-thumb-badge"
              title={badge.reason ?? (badge.tone === "danger" ? "当前显示原图" : "缩略图派生中")}
              className={`${styles.swThumbBadge}${badge.tone === "danger" ? "" : ` ${styles.swThumbPending}`}`}
            >
              {badge.label}
            </span>
          ) : null}
          {imageCount > 0 ? <span className={styles.swCount}>{imageCount} 张图</span> : null}
        </span>
        <span className={styles.swMeta}>
          <span className={styles.swCode}>{sample.code}</span>
          <b className={styles.swName}>{sample.name}</b>
          <span className={styles.swSpec}>{spec}</span>
          {shipmentBadge ? <SampleShipmentBadge view={shipmentBadge} /> : null}
        </span>
      </button>
    </li>
  );
}
