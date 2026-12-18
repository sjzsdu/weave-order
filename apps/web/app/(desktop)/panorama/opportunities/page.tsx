"use client";

import Link from "next/link";
import { useCallback, useEffect, useRef, useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import {
  ApiError,
  queryKeys,
  useAuthContext,
  useOpportunities,
  useOpportunityMining,
  useOpportunityMiningConfig,
} from "@weave-order/core";
import type { ApiClient } from "@weave-order/core";
import type { Opportunity } from "@weave-order/schema";
import { Spinner } from "@weave-order/ui";
import { useApi } from "@/providers";
import { useMounted } from "@/use-mounted";
import { ApiErrorNotice } from "@/api-error-notice";
import { MiningKeywordsDialog } from "./mining-keywords-dialog";
import styles from "./opportunities.module.css";

type TabKey = "open" | "mining" | "converted" | "ignored";

const TABS: Array<{ key: TabKey; label: string }> = [
  { key: "open", label: "待筛选" },
  { key: "mining", label: "挖掘中" },
  { key: "converted", label: "已转客户" },
  { key: "ignored", label: "已忽略" },
];

function syncLabel(): string {
  return new Date().toLocaleTimeString("zh-CN", {
    hour: "2-digit",
    minute: "2-digit",
    hour12: false,
  });
}

/** 上次挖掘时间：只显示 HH:MM，日期不在这里重复。 */
function runTimeLabel(iso: string): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return "";
  return date.toLocaleTimeString("zh-CN", {
    hour: "2-digit",
    minute: "2-digit",
    hour12: false,
  });
}

export default function OpportunitiesPage() {
  const mounted = useMounted();
  if (!mounted) return <div className="p-6 text-sm text-ink-400">正在连接织序…</div>;
  return <OpportunitiesPageContent />;
}

function OpportunitiesPageContent() {
  const api = useApi();
  const queryClient = useQueryClient();
  const me = useAuthContext(api);
  const capabilities = me.data && !("tenants" in me.data) ? me.data.capabilities : [];
  const canRead = capabilities.includes("opportunity.read");
  const canConvert = capabilities.includes("opportunity.convert");

  const [tab, setTab] = useState<TabKey>("open");
  const [confirmId, setConfirmId] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [actionError, setActionError] = useState<unknown>(null);
  const [convertedName, setConvertedName] = useState<string | null>(null);

  // 深链：?tab= 直接落到某个页签；转客户回跳 ?converted=<公司名> 弹动作级提示。
  useEffect(() => {
    const params = new URLSearchParams(window.location.search);
    const initial = params.get("tab");
    if (TABS.some((item) => item.key === initial)) setTab(initial as TabKey);
    const converted = params.get("converted");
    if (converted) setConvertedName(converted);
  }, []);

  const dismissConverted = useCallback(() => setConvertedName(null), []);
  useEffect(() => {
    if (!convertedName) return;
    const timer = setTimeout(dismissConverted, 8000);
    return () => clearTimeout(timer);
  }, [convertedName, dismissConverted]);

  // 无能力：整页不可达（403 兜底）。侧栏入口由导航 IA 负责隐藏，这里是路由侧的第二道闸。
  if (me.isSuccess && !canRead) {
    return (
      <div className="wx-content">
        <div className="wx-col">
          <section className="wx-card">
            <div className="wx-empty">
              <b>没有查看商机的权限</b>
              <p>当前席位看不到商机线索。如需查看，请联系负责人调整角色。</p>
              <Link href="/workbench" className="wx-btn secondary small">
                返回工作台
              </Link>
            </div>
          </section>
        </div>
      </div>
    );
  }

  return (
    <OpportunitiesBody
      api={api}
      queryClient={queryClient}
      tab={tab}
      setTab={setTab}
      canConvert={canConvert}
      confirmId={confirmId}
      setConfirmId={setConfirmId}
      busy={busy}
      setBusy={setBusy}
      actionError={actionError}
      setActionError={setActionError}
      convertedName={convertedName}
      dismissConverted={dismissConverted}
    />
  );
}

function OpportunitiesBody({
  api,
  queryClient,
  tab,
  setTab,
  canConvert,
  confirmId,
  setConfirmId,
  busy,
  setBusy,
  actionError,
  setActionError,
  convertedName,
  dismissConverted,
}: {
  api: ApiClient;
  queryClient: ReturnType<typeof useQueryClient>;
  tab: TabKey;
  setTab: (tab: TabKey) => void;
  canConvert: boolean;
  confirmId: string | null;
  setConfirmId: (id: string | null) => void;
  busy: boolean;
  setBusy: (busy: boolean) => void;
  actionError: unknown;
  setActionError: (error: unknown) => void;
  convertedName: string | null;
  dismissConverted: () => void;
}) {
  const list = useOpportunities(api);
  const mining = useOpportunityMining(api);
  const miningConfig = useOpportunityMiningConfig(api);
  const all = list.data?.opportunities ?? [];
  const counts = list.data?.counts;
  const miningState = mining.data ?? { active: false, found: 0, error: null, lastRunAt: null };
  /** 租户已配置的挖掘关键词；空数组 = 还没配过。 */
  const keywords = miningConfig.data?.keywords ?? [];
  const hasKeywords = keywords.length > 0;
  const [configOpen, setConfigOpen] = useState(false);
  /** 一轮挖掘刚结束的结果提示；null 表示没有待提示的结果。 */
  const [miningNotice, setMiningNotice] = useState<{ found: number } | null>(null);
  /** 只在本轮「观察到 active → idle」时提示，避免页面一打开就弹上一轮结果。 */
  const miningRunRef = useRef(false);

  /*
   * 一轮结束（active 由 true 变 false）时刷一次列表，让新线索落到「待筛选」，
   * 并按 found 给出结果提示；失败交给现有红色错误条，不在这里重复报。
   */
  useEffect(() => {
    if (miningState.active) {
      miningRunRef.current = true;
      return;
    }
    if (!miningRunRef.current) return;
    miningRunRef.current = false;
    void queryClient.invalidateQueries({ queryKey: queryKeys.opportunities() });
    if (miningState.error) return;
    setMiningNotice({ found: miningState.found });
  }, [
    miningState.active,
    miningState.error,
    miningState.found,
    miningState.lastRunAt,
    queryClient,
  ]);

  const dismissMiningNotice = useCallback(() => setMiningNotice(null), []);
  useEffect(() => {
    if (!miningNotice) return;
    const timer = setTimeout(dismissMiningNotice, 8000);
    return () => clearTimeout(timer);
  }, [miningNotice, dismissMiningNotice]);

  // 运行期间列表与 mining 状态一起刷新，「挖掘中」页签才会实时增行；idle 后停止。
  useEffect(() => {
    if (!miningState.active) return;
    const timer = setInterval(() => {
      void queryClient.invalidateQueries({ queryKey: queryKeys.opportunities() });
    }, 4000);
    return () => clearInterval(timer);
  }, [miningState.active, queryClient]);

  /*
   * 「挖掘中」页签的条目与徽章必须同源：都取自这份派生数组，
   * 不用 found 去算徽章——found 是管道进度，页签展示的是候选条目行数。
   */
  const miningRows: Opportunity[] = miningState.active
    ? all.filter((row) => row.status === "open")
    : [];
  const visible: Opportunity[] =
    tab === "mining" ? miningRows : all.filter((row) => row.status === tab);

  const emptyDatabase =
    counts !== undefined && counts.open + counts.converted + counts.ignored === 0;

  async function refresh() {
    await Promise.all([
      queryClient.invalidateQueries({ queryKey: ["opportunities"] }),
      queryClient.invalidateQueries({ queryKey: queryKeys.opportunityMiningConfig }),
      queryClient.invalidateQueries({ queryKey: ["panorama"] }),
    ]);
  }

  /** 打开关键词配置面板。读不到配置时不开：否则可能把已有关键词覆盖掉。 */
  function openKeywords() {
    if (miningConfig.isLoading || miningConfig.isError) return;
    setConfigOpen(true);
  }

  /** 发一轮挖掘请求：入队成功后失效 mining 状态，让 active / found 立刻被读到。 */
  async function runMining() {
    setMiningNotice(null);
    await api.startMining();
    // 只有入队成功才算开了一轮；失败（如无配置）不能让后续 idle 误报结果。
    miningRunRef.current = true;
    await refresh();
    await queryClient.invalidateQueries({ queryKey: queryKeys.opportunityMining });
  }

  /**
   * 点「开始挖掘 / 立即挖掘」。
   *
   * 还没配过关键词就先弹配置面板、不发任务请求：
   * 拿着空范围去搜，挖回来的东西没法解释，不如先问清楚去哪找。
   */
  async function startMining() {
    if (busy) return;
    if (!hasKeywords) {
      openKeywords();
      return;
    }
    setBusy(true);
    setActionError(null);
    try {
      await runMining();
    } catch (caught) {
      if (caught instanceof ApiError && caught.code === "MINING_NOT_CONFIGURED") {
        openKeywords();
      } else {
        setActionError(caught);
      }
    } finally {
      setBusy(false);
    }
  }

  /** 面板里保存配置：先落配置，再发这一轮挖掘。 */
  async function saveKeywords(next: string[]) {
    setBusy(true);
    setActionError(null);
    try {
      await api.saveOpportunityMiningConfig({ keywords: next });
      setConfigOpen(false);
      await queryClient.invalidateQueries({ queryKey: queryKeys.opportunityMiningConfig });
      await runMining();
    } catch (caught) {
      setActionError(caught);
    } finally {
      setBusy(false);
    }
  }

  async function confirmIgnore() {
    if (!confirmId || busy) return;
    setBusy(true);
    setActionError(null);
    try {
      await api.ignoreOpportunity(confirmId);
      setConfirmId(null);
      await refresh();
    } catch (caught) {
      setActionError(caught);
    } finally {
      setBusy(false);
    }
  }

  const confirming = all.find((row) => row.id === confirmId) ?? null;

  return (
    <div className={styles.page}>
      <div className="wx-pagehead">
        <div className="wx-ph-left">
          <div className="wx-eyebrow">资源 · 商机</div>
          <div className="wx-title-row">
            <h1>商机</h1>
            <span className={miningState.active ? "wx-badge info" : "wx-badge neutral"}>
              {miningState.active ? "从公开渠道持续挖掘" : "商机池"}
            </span>
          </div>
          <div className="wx-ph-meta">
            <span>挖掘范围</span>
            {/* 原来是一句写死的「全部渠道」；现在是真的可配范围，点它就能改。 */}
            <button
              type="button"
              className={`wx-link-btn ${styles.metaScope} disabled:opacity-60`}
              disabled={miningConfig.isLoading}
              onClick={openKeywords}
            >
              {hasKeywords ? `${keywords.length} 个关键词` : "未配置 · 点击设置"}
            </button>
            {miningState.lastRunAt ? (
              <>
                <span className="sep">·</span>
                <span className="wx-mono">上次挖掘 {runTimeLabel(miningState.lastRunAt)}</span>
              </>
            ) : null}
            <span className="sep">·</span>
            <span className="wx-mono">同步于 {syncLabel()}</span>
          </div>
        </div>
        <div className="wx-ph-actions">
          <Link href="/panorama/customers?new=1" className="wx-btn secondary">
            手动添加客户
          </Link>
          <button
            type="button"
            className="wx-btn primary"
            disabled={!canConvert || busy || miningState.active || miningConfig.isLoading}
            onClick={() => void startMining()}
          >
            {miningState.active ? "挖掘中…" : "开始挖掘"}
          </button>
        </div>
      </div>

      {actionError ? (
        <div className="px-4">
          <ApiErrorNotice error={actionError} fallbackTitle="商机操作失败" />
        </div>
      ) : null}

      {miningConfig.isError ? (
        <div className="px-4">
          <ApiErrorNotice
            error={miningConfig.error}
            fallbackTitle="挖掘配置暂时不可用"
            onRetry={() => void miningConfig.refetch()}
            retrying={miningConfig.isFetching}
          />
        </div>
      ) : null}

      {miningState.error ? (
        <div className="px-4">
          <div className="wx-notice red" role="alert">
            <span className="min-w-0">
              <b>挖掘暂时失败</b> · {miningState.error}（已发现的商机已保留）
            </span>
            <button
              type="button"
              className="wx-link-btn shrink-0"
              disabled={!canConvert || busy}
              onClick={() => void startMining()}
            >
              重试
            </button>
          </div>
        </div>
      ) : miningState.active ? (
        <div className="px-4">
          <div className={styles.progressCard} role="status" aria-live="polite">
            <span className={styles.progressLabel}>正在挖掘</span>
            <span
              className={styles.progressTrack}
              role="progressbar"
              aria-valuenow={Math.min(miningState.found, 20)}
              aria-valuemin={0}
              aria-valuemax={20}
              aria-label="商机挖掘进度"
            >
              <span
                className={styles.progressFill}
                style={{ width: `${Math.min(100, (miningState.found / 20) * 100)}%` }}
              />
            </span>
            <span className={styles.progressCount}>已发现 {miningState.found} 条</span>
          </div>
        </div>
      ) : null}

      <div className={`wx-content ${styles.content}`}>
        <div className="wx-col">
          <section className="wx-card">
            <div className={styles.tabs} role="tablist" aria-label="商机分组">
              {TABS.map((item) => (
                <button
                  key={item.key}
                  type="button"
                  role="tab"
                  aria-selected={tab === item.key}
                  className={`${styles.tab}${tab === item.key ? ` ${styles.tabActive}` : ""}`}
                  onClick={() => setTab(item.key)}
                >
                  {item.label}
                  <span className={styles.tabCount}>
                    {item.key === "mining" ? miningRows.length : (counts?.[item.key] ?? "—")}
                  </span>
                </button>
              ))}
            </div>

            {list.isLoading ? (
              <div className="wx-card-body">
                <Spinner label="正在读取商机…" />
              </div>
            ) : list.isError ? (
              <div className="wx-card-body">
                <ApiErrorNotice
                  error={list.error}
                  fallbackTitle="商机列表暂时不可用"
                  onRetry={() => void list.refetch()}
                  retrying={list.isFetching}
                />
              </div>
            ) : emptyDatabase && tab === "open" ? (
              <div className="wx-empty">
                <b>还没有商机</b>
                <p>点「立即挖掘」从公开渠道找潜在客户，或手动建一个客户。</p>
                <div className="flex flex-wrap justify-center gap-2">
                  <button
                    type="button"
                    className="wx-btn primary small"
                    disabled={!canConvert || busy || miningConfig.isLoading}
                    onClick={() => void startMining()}
                  >
                    立即挖掘
                  </button>
                  <Link href="/panorama/customers?new=1" className="wx-btn secondary small">
                    手动建客户
                  </Link>
                </div>
              </div>
            ) : visible.length === 0 ? (
              <div className="wx-empty">
                <b>{tab === "mining" ? "当前没有进行中的挖掘" : "这个分组还没有商机"}</b>
                <p>
                  {tab === "mining"
                    ? "点页头的「开始挖掘」启动一轮，新发现的线索会实时出现在这里。"
                    : "换个页签看看其它分组。"}
                </p>
              </div>
            ) : (
              <div>
                {tab === "mining" ? (
                  <div className="wx-card-head">
                    <h2>本次挖掘发现</h2>
                    <span className="sub">不阻塞浏览，处理完可在「待筛选」继续</span>
                  </div>
                ) : null}
                {visible.map((row) => (
                  <OpportunityRow
                    key={row.id}
                    row={row}
                    canConvert={canConvert}
                    busy={busy}
                    onConvert={() =>
                      window.location.assign(
                        `/panorama/customers?new=1&opportunityId=${encodeURIComponent(row.id)}&name=${encodeURIComponent(row.companyName)}`,
                      )
                    }
                    onIgnore={() => setConfirmId(row.id)}
                  />
                ))}
              </div>
            )}

            <div className="wx-card-foot">转为客户后商机自动归档；忽略需二次确认。</div>
          </section>
        </div>
      </div>

      {configOpen ? (
        <MiningKeywordsDialog
          initialKeywords={keywords}
          busy={busy}
          canConfigure={canConvert}
          onCancel={() => setConfigOpen(false)}
          onSubmit={(next) => void saveKeywords(next)}
        />
      ) : null}

      {confirming ? (
        <div
          className={styles.confirm}
          role="dialog"
          aria-modal="true"
          aria-label="忽略商机确认"
          onClick={busy ? undefined : () => setConfirmId(null)}
        >
          <div className={styles.confirmCard} onClick={(event) => event.stopPropagation()}>
            <h2 className={styles.confirmTitle}>确认忽略这条商机？</h2>
            <p className={styles.confirmText}>
              「{confirming.companyName}」将被移到「已忽略」，不再出现在待筛选。此操作不可撤销。
            </p>
            <div className={styles.confirmActions}>
              <button
                type="button"
                className="wx-btn secondary small"
                disabled={busy}
                onClick={() => setConfirmId(null)}
              >
                取消
              </button>
              <button
                type="button"
                className="wx-btn primary small"
                disabled={busy}
                onClick={() => void confirmIgnore()}
              >
                {busy ? "处理中…" : "确认忽略"}
              </button>
            </div>
          </div>
        </div>
      ) : null}

      {miningNotice ? (
        <div className={`wx-notice green ${styles.toast}`} role="status">
          <span>
            {miningNotice.found > 0
              ? `本轮发现 ${miningNotice.found} 条，已进入待筛选`
              : "本轮没有找到新线索，试试调整挖掘范围"}
          </span>
          <button
            type="button"
            className="wx-link-btn ml-auto"
            onClick={() => {
              dismissMiningNotice();
              if (miningNotice.found === 0) openKeywords();
            }}
          >
            {miningNotice.found > 0 ? "知道了" : "调整挖掘范围"}
          </button>
        </div>
      ) : null}

      {convertedName ? (
        <div className={`wx-notice green ${styles.toast}`} role="status">
          <span>商机「{convertedName}」已转为客户</span>
          <button type="button" className="wx-link-btn ml-auto" onClick={dismissConverted}>
            知道了
          </button>
        </div>
      ) : null}
    </div>
  );
}

function OpportunityRow({
  row,
  canConvert,
  busy,
  onConvert,
  onIgnore,
}: {
  row: Opportunity;
  canConvert: boolean;
  busy: boolean;
  onConvert: () => void;
  onIgnore: () => void;
}) {
  const handled = row.status !== "open";
  return (
    <div className={`${styles.row}${handled ? ` ${styles.rowMuted}` : ""}`}>
      <div className="min-w-0">
        <span className={styles.company} title={row.companyName}>
          {row.companyName}
        </span>
        <div className={styles.meta}>
          <span className={styles.source}>来源 · {row.source}</span>
          <span className={styles.reason} title={row.reason}>
            {row.reason}
          </span>
        </div>
      </div>
      <div className={styles.actions}>
        {row.status === "converted" && row.customerId ? (
          <Link
            href={`/panorama/customers?id=${encodeURIComponent(row.customerId)}`}
            className={styles.doneLink}
          >
            查看客户 →
          </Link>
        ) : row.status === "ignored" ? (
          <span className="wx-badge neutral">已忽略</span>
        ) : (
          <>
            <button
              type="button"
              className="wx-btn primary small"
              disabled={!canConvert || busy}
              onClick={onConvert}
            >
              转为客户
            </button>
            <button
              type="button"
              className="wx-btn ghost small"
              aria-label={`忽略商机 ${row.companyName}`}
              disabled={!canConvert || busy}
              onClick={onIgnore}
            >
              忽略
            </button>
          </>
        )}
      </div>
    </div>
  );
}
