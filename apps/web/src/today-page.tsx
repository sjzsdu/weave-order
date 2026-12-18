"use client";

import Link from "next/link";
import { Fragment, useCallback, useEffect, useMemo, useState } from "react";
import type { AgentConfirmationView, IntentView, PanoramaEvent } from "@weave-order/schema";
import { approvalActionCapabilities } from "@weave-order/schema";
import { useRouter, useSearchParams } from "next/navigation";
import {
  useApprovals,
  useAuthContext,
  useDecideApproval,
  useDemoScene,
  useIntentChannel,
  useOnboardingState,
  usePanorama,
  useShippingPending,
} from "@weave-order/core";
import { IntentComposer, MoneyText, Spinner, cn } from "@weave-order/ui";
import { useApi } from "@/providers";
import { openPrintDrawer } from "@/print-drawer";
import { InboxPanel } from "@/inbox-panel";
import { useMounted } from "@/use-mounted";
import { KIND_LABEL, clockTime, relativeDayLabel, relativeTime } from "@/format";
import { capabilityLabel } from "@/capability-label";
import { agentToolLabel } from "@/agent-tool-label";
import { groupRecentIntents } from "@/xiaozhi-recent";
import { todayHeadline } from "@/today-copy";
import { OnboardingChecklist } from "@/onboarding-checklist";
import {
  onboardingDoneSummary,
  onboardingIntentContext,
  onboardingQuoteContextFrom,
  onboardingProgress,
  onboardingSteps,
  stepsToRecord,
} from "@/onboarding";
import { useProductionLike } from "@/runtime-mode.client";
import { WorkbenchHost } from "@/workbench-host";
import { defineSection, resolved, type WorkbenchSection } from "@/workbench-section";

export default function TodayPage() {
  const mounted = useMounted();
  if (!mounted) {
    return <div className="p-6 text-sm text-ink-400">正在连接织序…</div>;
  }
  return <TodayPageContent />;
}

function TodayPageContent() {
  const api = useApi();
  const panorama = usePanorama(api);
  const approvals = useApprovals(api);
  const shipping = useShippingPending(api);
  const decide = useDecideApproval(api);
  const me = useAuthContext(api);
  const capabilities = me.data && !("tenants" in me.data) ? me.data.capabilities : [];
  /** 这里只有「批准」按钮，定稿权按共享口径判；驳回 / 改价入口在深链页。 */
  const canApprove = (kind: "quote" | "sample_shipment") =>
    approvalActionCapabilities(capabilities, kind).canApprove;
  const [notice, setNotice] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [agentCards, setAgentCards] = useState<AgentConfirmationView[]>([]);
  const [cardBusy, setCardBusy] = useState<string | null>(null);
  const refreshAgentCards = useCallback(async () => {
    try {
      setAgentCards(await api.agentConfirmations());
    } catch {
      // 确认卡读失败不阻塞工作台其它区块；小织面板里仍可逐张处理。
    }
  }, [api]);
  useEffect(() => {
    void refreshAgentCards();
  }, [refreshAgentCards]);
  const decideAgentCard = async (card: AgentConfirmationView, approve: boolean) => {
    setCardBusy(card.id);
    try {
      if (approve) {
        await api.approveAgentConfirmation(card.id, {
          idempotencyKey: crypto.randomUUID(),
        });
      } else {
        await api.rejectAgentConfirmation(card.id, { reason: "不批准，请修改后再提交" });
      }
      setNotice(approve ? "已批准并执行" : "已拒绝这张确认卡");
      await refreshAgentCards();
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "处理确认卡失败");
    } finally {
      setCardBusy(null);
    }
  };
  // 页内 composer 与顶栏 ⌘K 共用同一个 hook；这里只负责选择 source 与展示位置。
  const intentChannel = useIntentChannel(api);
  // 连点几次的同一句话合并成一条，避免「小织在做」里堆满一模一样的任务。
  const intentGroups = groupRecentIntents(intentChannel.items);
  // 演示剧本深链只属于演示环境：生产态连请求都不发，避免每条访问打一次 404。
  const productionLike = useProductionLike();
  /*
   * 用 `useSearchParams()` 而不是在 `useState` 初始化器里读 `window.location`：
   * 开张清单第③步、客户 360 的快捷动作都是**同路由软导航**（只改 query），
   * App Router 不会重新挂载页面，初始化器不会再跑 —— 于是 `intent` 取到空值、
   * 提交也不带 context（WAN-142 R1）。`(desktop)` 布局是 force-dynamic，
   * 这里用 searchParams 不会触发静态预渲染的 Suspense 限制。
   */
  const searchParams = useSearchParams();
  const router = useRouter();
  // 演示剧本深链：`/today?scene=approval-pending`。
  const sceneKey = searchParams.get("scene");
  const scene = useDemoScene(api, productionLike ? null : sceneKey);
  // 客户 360 的「新建报价 / 建寄样单」把它带到意图栏，客户名不用重打。
  const initialIntent = searchParams.get("intent") ?? undefined;
  // 空状态「新建事项」只打开输入位置：不预填指导语，但要把光标放进去。
  const autoFocusComposer = searchParams.get("compose") === "1";
  // 开张清单第③步：这次输入带着刚建的客户 + 样品，提交时随意图一起落库。
  const onboardingQuote = searchParams.get("onboard") === "quote";
  /*
   * 页内输入框只在它比首页那个开口处多带东西时才值得出现：客户名/样品/原话。
   * 普通访问只留一个入口，避免「说句话」出现两次、用户不知道点哪个。
   */
  const showInlineComposer = Boolean(initialIntent) || onboardingQuote || autoFocusComposer;
  const pending = approvals.data?.items ?? [];
  const stats = panorama.data?.stats;
  /*
   * 全页只认一个待办件数：徽章、标题、「正在进行」空态共用它。
   * 以前标题取 `pending.length`（队列当前页）、徽章取 `stats.pendingCount`
   * （服务端全量计数），两个数各说各话——这正是「同一屏自相矛盾」的来源。
   * 队列分页时以服务端计数为准；还没拿到统计就退回本页列表长度。
   */
  const pendingCount = stats?.pendingCount ?? pending.length;
  const loading = panorama.isLoading || approvals.isLoading;
  // 动态流是后端投影好的业务事件：actorLabel / summary / eventKind 都由 API 给定。
  const events = panorama.data?.events ?? [];
  const running = events.filter((event) => event.eventKind === "AGENT_RUNNING");
  const finished = events.filter((event) => event.eventKind !== "AGENT_RUNNING");
  const agentDone = stats?.todayAgentDoneCount ?? 0;
  const customerCount = stats?.customerCount ?? 0;
  const sampleCount = stats?.sampleCount ?? 0;
  const newWorkspace = customerCount === 0 && sampleCount === 0;
  const shipments = shipping.data ?? [];

  // 动态只显示 10 条，但可能跨好几天：先按时间倒序，再按自然日分组。
  // 不分组时 23:15 → 11:18 → 00:01 的回跳会被误读成同一小时内的顺序错乱。
  const recentFinished = [...finished]
    .sort((left, right) => right.createdAt.localeCompare(left.createdAt))
    .slice(0, 10);
  const finishedGroups: Array<{ day: string; events: typeof recentFinished }> = [];
  for (const event of recentFinished) {
    const day = relativeDayLabel(event.createdAt);
    const last = finishedGroups[finishedGroups.length - 1];
    if (last?.day === day) last.events.push(event);
    else finishedGroups.push({ day, events: [event] });
  }
  // 时间线视图只取渲染需要的字段：组件不依赖 hooks/接口类型，便于静态渲染单测。
  const timelineIntents: TimelineIntentRow[] = intentGroups.map(({ intent, count }) => ({
    id: intent.id,
    status: intent.status,
    statusLabel: intent.statusLabel,
    text: intent.text,
    count,
    cancellableUntil: intent.cancellableUntil,
  }));

  // 开张清单：完成判定只看服务端统计；首次完成时间与收起/跳过存在后端，换设备一致。
  const {
    state: onboardingSaved,
    update: saveOnboarding,
    updating: onboardingSaving,
    saveError: onboardingSaveError,
  } = useOnboardingState(api);
  const quoteContext = useMemo(
    () =>
      onboardingQuoteContextFrom(
        panorama.data
          ? { customers: panorama.data.customers, samples: panorama.data.samples }
          : undefined,
      ),
    [panorama.data],
  );
  const onboarding = useMemo(
    () =>
      onboardingSteps(
        {
          customerCount,
          sampleCount,
          quoteCount: stats?.quoteCount ?? 0,
          sentQuoteCount: stats?.sentQuoteCount ?? 0,
          confirmedShipmentCount: stats?.confirmedShipmentCount ?? 0,
        },
        quoteContext,
      ),
    [
      customerCount,
      sampleCount,
      stats?.quoteCount,
      stats?.sentQuoteCount,
      stats?.confirmedShipmentCount,
      quoteContext,
    ],
  );

  // 业务上已经完成、进度表还没有首次时间的步骤：上报一次，时间由服务端给。
  const recordSteps = useCallback(
    async (keys: ReturnType<typeof stepsToRecord>) => {
      if (keys.length === 0) return;
      try {
        await saveOnboarding({ completeSteps: keys });
      } catch {
        // 错误由 onboardingSaveError 在清单里就地展示，不吞掉也不假装成功。
      }
    },
    [saveOnboarding],
  );

  useEffect(() => {
    if (loading || !onboardingSaved || onboardingSaving) return;
    void recordSteps(stepsToRecord(onboarding, onboardingSaved));
  }, [loading, onboarding, onboardingSaved, onboardingSaving, recordSteps]);

  const handleCollapse = useCallback(
    (collapsed: boolean) => {
      void saveOnboarding({ collapsed }).catch(() => {
        // 同上：失败由 saveError 显示。
      });
    },
    [saveOnboarding],
  );

  const handleSkip = useCallback(() => {
    void saveOnboarding({ skipped: true, collapsed: true }).catch(() => {});
  }, [saveOnboarding]);

  // 第③步带过来的客户 + 样品：作为意图 context 一起落库，用户只补数量与价格。
  const intentContext = onboardingQuote
    ? onboardingIntentContext(
        panorama.data
          ? { customers: panorama.data.customers, samples: panorama.data.samples }
          : undefined,
      )
    : undefined;

  const headline = todayHeadline({
    agentDone,
    pendingCount,
    isNewWorkspace: newWorkspace,
  });

  useEffect(() => {
    if (!scene.data?.entityId) return;
    // 剧本解析到真实 id 后滚到高亮卡片；找不到就保持页面原位，不打断演示。
    document
      .querySelector('[data-scene-highlight="true"]')
      ?.scrollIntoView({ behavior: "smooth", block: "center" });
  }, [scene.data?.entityId]);

  async function approve(id: string, kind: "quote" | "sample_shipment") {
    setError(null);
    setNotice(null);
    try {
      const result = await decide.mutateAsync({ id, kind, decision: "APPROVE" });
      if (result.ok) {
        setNotice("已批准，报价已发给客户，后面的跟进会自动排上。");
      } else {
        setError(result.error.message);
      }
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "批准失败，请稍后重试");
    }
  }

  const syncLabel = new Date().toLocaleTimeString("zh-CN", {
    hour: "2-digit",
    minute: "2-digit",
    hour12: false,
  });
  const now = new Date();
  const weekday = ["周日", "周一", "周二", "周三", "周四", "周五", "周六"][now.getDay()] ?? "";
  const dateLabel = `${now.getMonth() + 1} 月 ${now.getDate()} 日，${weekday}`;

  /*
   * 迁移期注册表：每张现有卡片原样包成一条描述符（含完整 wx-card 外壳），
   * 保持原来的列位置与顺序；最终视觉与分组归 WAN-424 / WAN-425。
   * 页头徽章只认 attention.decide.legacy 声明的 count，与卡片列表同源。
   */
  const sections: WorkbenchSection[] = [
    defineSection({
      id: "intent.entry",
      title: "一句话开工",
      slot: "main",
      priority: 0,
      load: () =>
        resolved({
          empty: false,
          /*
           * 深链追问条并入输入条分区：若单独注册，主槽会变成 5 条并被 ADR
           * 的上限截断，待发货卡消失，折叠链接又是没有目标元素的死链。
           * 放在同一分区正文里，主槽恒为 4 条，深链行为不变。
           */
          body: (
            <>
              <section className="wx-card">
                <IntentEntry />
              </section>
              {showInlineComposer && (
                <section id="intent" className="wx-card">
                  <div className="wx-card-head">
                    <h2>接着补充这一单</h2>
                    <span className="right">补充完在下一页确认理解</span>
                  </div>
                  <div className="wx-card-body">
                    {onboardingQuote && (
                      <div className="wx-notice blue mb-2">
                        <span>
                          {intentContext
                            ? `已带上客户 ${intentContext.customerName ?? ""}${
                                intentContext.sampleCode
                                  ? ` · 样品 ${intentContext.sampleCode}`
                                  : ""
                              }，只补数量和价格。`
                            : "先在客户/样品页建好一个，这里提交时就会自动带上。"}
                        </span>
                      </div>
                    )}
                    <IntentComposer
                      initialText={initialIntent}
                      autoFocus={autoFocusComposer}
                      submitLabel="下一步：补充并确认"
                      submittingLabel="正在打开…"
                      submittingHint="正在打开统一输入页，原话会带过去，不会丢。"
                      hint="点「下一步」会打开统一输入页：可以补充图片/附件、确认理解，再发给小织。"
                      busy={intentChannel.submitting}
                      error={intentChannel.submitError}
                      onSubmit={(text) => {
                        const params = new URLSearchParams({ text });
                        for (const [key, value] of Object.entries(intentContext ?? {})) {
                          params.set(key, String(value));
                        }
                        router.push(`/inbound?${params.toString()}`);
                        return Promise.resolve(true);
                      }}
                    />
                  </div>
                </section>
              )}
            </>
          ),
        }),
    }),
    /*
     * 开张清单迁到副列：仅新工作台或未完成时注册（跳过 / 已完成且已收起后
     * 不再占一个分区）。完成判定与收起/跳过仍由服务端状态与清单组件负责。
     */
    ...(!loading &&
    onboardingSaved &&
    !onboardingSaved.skipped &&
    !(onboardingProgress(onboarding).allDone && onboardingSaved.collapsed)
      ? [
          defineSection({
            id: "onboarding",
            title: "开张清单",
            slot: "aside" as const,
            priority: 30,
            load: () =>
              resolved({
                empty: false,
                body: (
                  <OnboardingChecklist
                    steps={onboarding}
                    state={onboardingSaved}
                    onCollapse={handleCollapse}
                    onSkip={handleSkip}
                    saveError={
                      onboardingSaveError instanceof Error
                        ? onboardingSaveError.message
                        : onboardingSaveError
                          ? "网络或服务暂时不可用"
                          : null
                    }
                    autoCollapse={customerCount > 0 || sampleCount > 0}
                    doneSummary={onboardingDoneSummary({
                      customerCount,
                      sampleCount,
                      quoteCount: stats?.quoteCount ?? 0,
                      sentQuoteCount: stats?.sentQuoteCount ?? 0,
                      confirmedShipmentCount: stats?.confirmedShipmentCount ?? 0,
                    })}
                  />
                ),
              }),
          }),
        ]
      : []),
    defineSection({
      id: "agent.timeline",
      title: "小织",
      slot: "main",
      priority: 50,
      load: () =>
        resolved({
          empty: false,
          body: (
            <AgentTimeline
              running={running}
              intentGroups={timelineIntents}
              dayGroups={finishedGroups}
              agentDone={agentDone}
              submitError={intentChannel.submitError}
              onRetry={(id) => {
                const intent = intentGroups.find((group) => group.intent.id === id)?.intent;
                if (intent) void intentChannel.retry(intent);
              }}
              onCancel={(id) => void intentChannel.cancel(id)}
            />
          ),
        }),
    }),
    defineSection({
      id: "attention.decide.legacy",
      title: "等你决定",
      slot: "main",
      priority: 40,
      // 徽章与卡片列表同源：只认这一条 count，不再从 stats 另算一遍。
      count: () => resolved(pendingCount),
      load: () =>
        resolved({
          empty: false,
          body: (
            <section id="decisions" className="wx-card">
              <div className="wx-card-head">
                <h2>等你决定</h2>
                <span className="sub">
                  报价/寄样 {pending.length}
                  {agentCards.length > 0 ? ` · 执行 ${agentCards.length}` : ""}
                </span>
                <span className="right">数量实时更新</span>
              </div>
              <div className="wx-card-body" style={{ paddingTop: 4, paddingBottom: 6 }}>
                {agentCards.map((card) => (
                  <div className="wx-decide-row" key={card.id}>
                    <span className="wx-tag amber">执行</span>
                    <div className="wx-decide-main">
                      <b title={card.action}>{agentToolLabel(card.action)}</b>
                      <span>
                        需要 {capabilityLabel(card.requiredCapability)} ·{" "}
                        {relativeTime(card.expiresAt)}
                        到期
                      </span>
                    </div>
                    <div className="flex gap-1">
                      <button
                        type="button"
                        className="wx-btn small secondary"
                        disabled={cardBusy === card.id}
                        onClick={() => void decideAgentCard(card, false)}
                      >
                        拒绝
                      </button>
                      <button
                        type="button"
                        className="wx-btn small primary"
                        disabled={cardBusy === card.id}
                        onClick={() => void decideAgentCard(card, true)}
                      >
                        批准
                      </button>
                    </div>
                  </div>
                ))}

                {approvals.isLoading && (
                  <div className="py-3">
                    <Spinner />
                  </div>
                )}

                {!approvals.isLoading && pending.length === 0 && agentCards.length === 0 && (
                  <div className="wx-empty">
                    <b>今天没有需要您决定的事项</b>
                    <p>
                      {customerCount > 0
                        ? `${customerCount} 个客户在跟；新的草稿会出现在这里。`
                        : "有了客户和样品，小织就能开始报价。新的草稿会出现在这里。"}
                    </p>
                    <Link href="/panorama/customers" className="wx-btn small secondary">
                      去建客户
                    </Link>
                  </div>
                )}

                {pending.slice(0, 8).map((item) => {
                  const highlighted =
                    scene.data?.highlight === "approval" && scene.data.entityId === item.id;
                  return (
                    <div
                      key={item.id}
                      data-scene-highlight={highlighted ? "true" : undefined}
                      className={cn("wx-decide-row", highlighted && "bg-[#E9F0F7]")}
                    >
                      <span className="wx-tag blue">{KIND_LABEL[item.kind] ?? item.kind}</span>
                      <div className="wx-decide-main">
                        <b>{item.title}</b>
                        <span>
                          {item.summary} · {relativeTime(item.createdAt)}
                        </span>
                      </div>
                      <div className="wx-decide-amt">
                        {item.amountCents !== null && item.currency ? (
                          <MoneyText
                            money={{ amount: item.amountCents, currency: item.currency }}
                          />
                        ) : null}
                      </div>
                      <Link
                        href={`/approvals?id=${item.id}&kind=${item.kind}`}
                        className="wx-btn small secondary"
                      >
                        看详情
                      </Link>
                      {canApprove(item.kind) ? (
                        <button
                          type="button"
                          className="wx-btn small primary"
                          disabled={decide.isPending}
                          onClick={() => void approve(item.id, item.kind)}
                        >
                          批准
                        </button>
                      ) : null}
                    </div>
                  );
                })}
              </div>
              {pending.length > 8 && (
                <div className="wx-card-foot">
                  <span>还有 {pending.length - 8} 件待决定</span>
                  <Link href="/panorama/quotes" className="wx-link-btn ml-auto">
                    去报价工作台 →
                  </Link>
                </div>
              )}
            </section>
          ),
        }),
    }),
    defineSection({
      id: "shipping.legacy",
      title: "待发货",
      slot: "main",
      priority: 50,
      load: () =>
        resolved({
          empty: false,
          body: (
            <section className="wx-card">
              <div className="wx-card-head">
                <h2>待发货</h2>
                <span className="sub">{shipments.length} 单</span>
                <span className="right">有差异一眼看清</span>
              </div>
              {shipments.length === 0 ? (
                <div className="wx-empty">
                  <b>没有待发货的订单</b>
                  <p>确认寄样或订单后，待发货会出现在这里。</p>
                </div>
              ) : (
                <>
                  <table className="wx-table">
                    <thead>
                      <tr>
                        <th>订单</th>
                        <th>客户</th>
                        <th className="t-right">已发 / 总量</th>
                        <th className="t-right">发货单</th>
                        <th className="t-right">差异</th>
                      </tr>
                    </thead>
                    <tbody>
                      {shipments.slice(0, 6).map((item) => (
                        <tr key={item.orderId}>
                          <td className="t-num">{item.orderNo}</td>
                          <td className="t-strong">{item.customerName}</td>
                          <td className="t-right t-num">
                            {item.shippedQuantity} / {item.totalQuantity}
                          </td>
                          <td className="t-right t-num">{item.shipmentCount} 张</td>
                          <td
                            className={cn(
                              "t-right",
                              item.hasDiscrepancy ? "wx-ship-diff" : "wx-ship-none",
                            )}
                          >
                            {item.hasDiscrepancy ? "待复核" : "—"}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                  <div className="wx-card-foot">
                    <span>差异单需先处理；未处理前禁止打印与发货。</span>
                    <Link href="/panorama/orders" className="wx-link-btn ml-auto">
                      查看全部 →
                    </Link>
                  </div>
                </>
              )}
            </section>
          ),
        }),
    }),

    // ---- 副列：今日摘要 / 收件箱 / 开张清单（后者按条件在上方注册） ----
    defineSection({
      id: "summary.today",
      title: "今日",
      slot: "aside",
      priority: 10,
      load: () =>
        resolved({
          empty: false,
          body: (
            <section className="wx-card">
              <div className="wx-card-head">
                <h2>今日</h2>
              </div>
              <div className="wx-card-body">
                <p className="wx-today-line">{headline}。</p>
                <div className="wx-stats mt-2">
                  <div className="wx-stat">
                    <div className="k">完成</div>
                    <div className="v">{agentDone}</div>
                  </div>
                  <div className="wx-stat">
                    <div className="k">待决定</div>
                    <div className="v">{pendingCount}</div>
                  </div>
                  <div className="wx-stat">
                    <div className="k">客户</div>
                    <div className="v">{customerCount}</div>
                  </div>
                </div>
              </div>
            </section>
          ),
        }),
    }),
    defineSection({
      id: "inbox",
      title: "收件箱",
      slot: "aside",
      priority: 20,
      load: () => resolved({ empty: false, body: <InboxPanel /> }),
    }),
  ];

  return (
    <WorkbenchHost
      sections={sections}
      capabilities={capabilities}
      titleRow={(badge) => (
        <>
          {loading ? <Spinner label="正在汇总今天的事…" /> : <h1>{dateLabel}</h1>}
          {!loading && newWorkspace && <span className="wx-badge neutral">开张第 1 天</span>}
          {!loading && !newWorkspace && badge > 0 && (
            <span className="wx-badge info">{badge} 件等你决定</span>
          )}
        </>
      )}
      meta={
        <>
          <span>小织 · 自动执行</span>
          <span className="sep">·</span>
          <span>数据范围 全部</span>
          <span className="sep">·</span>
          <span className="wx-mono">同步于 {syncLabel}</span>
        </>
      }
      actions={
        <>
          <button type="button" className="wx-btn ghost" onClick={() => openPrintDrawer()}>
            打印中心
          </button>
          <Link href="/xiaozhi?compose=1" className="wx-btn primary">
            一句话开工
          </Link>
        </>
      }
      notices={
        (scene.data || notice || error) && (
          <div className="mb-3 grid gap-2">
            {scene.data && (
              <div data-demo-scene={scene.data.key} className="wx-notice blue">
                <span>
                  <b>{scene.data.title}</b> {scene.data.description}
                  {!scene.data.resolved && (
                    <span className="text-vermilion-600">
                      {" "}
                      剧本单据不在当前库，先运行 <code>pnpm demo:reset</code>。
                    </span>
                  )}
                </span>
              </div>
            )}
            {notice && <div className="wx-notice green">{notice}</div>}
            {error && <div className="wx-notice red">{error}</div>}
          </div>
        )
      }
    />
  );
}

/**
 * 导出供单测：标题只数真正列出来的几条。
 *
 * 接口一次取回 20 条，卡片只列 4 行；写总量就是「20 条 / 4 行」自相矛盾
 * （WAN-403 B08）。合并重复请求后同样只数列出来的组数（WAN-404）。
 */
export function RecentIntentCount({ total }: { total: number }) {
  return <span className="sub">最近 {Math.min(4, Math.max(0, total))} 条</span>;
}

/**
 * 首页的开口处：与 s-005 效果图一致的单行输入条。
 *
 * 它只负责把人送到小织面板；真正的输入、附件与理解为同一条链路。
 * 保留真实链接（可聚焦、可新标签打开），不做成假输入框。
 */
export function IntentEntry() {
  return (
    <Link href="/xiaozhi?compose=1" className="wx-input-bar" aria-label="说句话，小织就开工">
      <span className="ico" aria-hidden>
        <svg
          width="14"
          height="14"
          viewBox="0 0 16 16"
          fill="none"
          stroke="currentColor"
          strokeWidth="1.5"
        >
          <path d="M8 2.4v11.2M2.4 8h11.2" />
        </svg>
      </span>
      <span className="min-w-0 flex-1 truncate text-[13px] text-[#8A8175]">
        说句话，小织就开工：帮云锦起一版斜纹报价，200 米
      </span>
      <span className="hint">文本 4000 字 · 附件 20 个</span>
      <span className="wx-btn small primary">理解</span>
    </Link>
  );
}

/** 时间线事件行：脱掉接口对象的其它字段，便于脱离 hooks 静态渲染单测。 */
export interface TimelineEventRow {
  id: string;
  actorLabel: string;
  summary: string;
  createdAt: string;
  actorType: PanoramaEvent["actorType"];
  eventKind: PanoramaEvent["eventKind"];
}

/** 时间线意图行：状态词/原话/重复次数/撤销截止，保留原交互所需字段。 */
export interface TimelineIntentRow {
  id: string;
  status: IntentView["status"];
  statusLabel: string;
  text: string;
  count: number;
  cancellableUntil: string | null;
}

export interface AgentTimelineProps {
  running: readonly TimelineEventRow[];
  intentGroups: readonly TimelineIntentRow[];
  dayGroups: readonly { day: string; events: readonly TimelineEventRow[] }[];
  agentDone: number;
  submitError?: string | null;
  onRetry: (id: string) => void;
  onCancel: (id: string) => void;
}

/** 与原「小织在做」一致：卡片只列 4 行，头数也只数这 4 行。 */
const INTENT_ROW_LIMIT = 4;

/**
 * 「进行中」只数还在跑或还等人的意图：SUCCEEDED / FAILED / CANCELLED / TIMEOUT
 * 都是终态，它们只是最近记录，不能混进「进行中」（review 1 P2）。
 */
function isActiveIntent(intent: TimelineIntentRow): boolean {
  return (
    intent.status === "QUEUED" || intent.status === "RUNNING" || intent.status === "NEEDS_INPUT"
  );
}

/**
 * 小织合并时间线（WAN-425）：原「小织在做 / 正在进行 / 最近动态」三卡合一。
 *
 * 上部进行中（意图行 + 运行事件，保留重试/撤销与 ×重复计数），虚线分隔后
 * 是按自然日分组的历史时间线；全空时给一句能开工的引导，不再指向旧锚点。
 */
export function AgentTimeline({
  running,
  intentGroups,
  dayGroups,
  agentDone,
  submitError,
  onRetry,
  onCancel,
}: AgentTimelineProps) {
  const shownIntents = intentGroups.slice(0, INTENT_ROW_LIMIT);
  const activeCount = running.length + shownIntents.filter(isActiveIntent).length;
  const hasTopRows = running.length + shownIntents.length > 0;
  const history = dayGroups.filter((group) => group.events.length > 0);
  const empty = !hasTopRows && history.length === 0;

  return (
    <section className="wx-card">
      <div className="wx-card-head">
        <h2>小织</h2>
        <span className="sub">小织实时跟进 · 进展实时更新</span>
        <span className="right">
          进行中 {activeCount} · 今日完成 {agentDone}
        </span>
      </div>
      <div className="wx-card-body" style={{ paddingTop: 4, paddingBottom: 6 }}>
        <div className="wx-timeline">
          {shownIntents.map((intent) => {
            const tone =
              intent.status === "SUCCEEDED"
                ? "moss"
                : intent.status === "FAILED" || intent.status === "TIMEOUT"
                  ? "danger"
                  : intent.status === "QUEUED" || intent.status === "RUNNING"
                    ? "amber"
                    : "faint";
            return (
              <div className="wx-intent-row" key={intent.id}>
                <span className={cn("wx-dot", tone)} />
                <div className="txt">
                  <b>{intent.statusLabel}</b> {intent.text}
                  {intent.count > 1 ? (
                    <span className="wx-mono" title={`相同的请求发过 ${intent.count} 次`}>
                      {" "}
                      ×{intent.count}
                    </span>
                  ) : null}
                </div>
                {(intent.status === "FAILED" || intent.status === "TIMEOUT") && (
                  <button
                    type="button"
                    className="wx-btn tiny secondary"
                    onClick={() => onRetry(intent.id)}
                  >
                    重试
                  </button>
                )}
                {intent.cancellableUntil && (
                  <button type="button" className="wx-link-btn" onClick={() => onCancel(intent.id)}>
                    撤销
                  </button>
                )}
              </div>
            );
          })}

          {running.map((event) => (
            <div className="wx-intent-row" key={event.id}>
              <span className="wx-dot amber" />
              <div className="txt">
                <b>{event.actorLabel}</b> {event.summary}
              </div>
              <span className="wx-list-meta">{relativeTime(event.createdAt)}</span>
            </div>
          ))}

          {hasTopRows && history.length > 0 && <div className="wx-run-sep" />}

          {history.map((group) => (
            <Fragment key={group.day}>
              <div className="wx-time-day">{group.day}</div>
              {group.events.map((event) => (
                <div className="wx-time-row" key={event.id}>
                  <time>{clockTime(event.createdAt)}</time>
                  <span>
                    <span className="who">{event.actorLabel}</span> {event.summary}
                  </span>
                  <span className="tail">
                    {event.eventKind === "MILESTONE"
                      ? "里程碑"
                      : event.actorType === "AGENT"
                        ? "自主完成"
                        : "人工完成"}
                  </span>
                </div>
              ))}
            </Fragment>
          ))}

          {empty && (
            <div className="wx-empty">
              <b>小织还没接到活</b>
              <p>说一句话，或从客户 360 派一单，进展会出现在这里。</p>
              <Link href="/panorama/customers" className="wx-btn small secondary">
                去建客户
              </Link>
            </div>
          )}
        </div>
        {submitError && <div className="wx-notice red mt-2">{submitError}</div>}
      </div>
    </section>
  );
}
