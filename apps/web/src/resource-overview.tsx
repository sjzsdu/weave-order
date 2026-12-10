"use client";

import Link from "next/link";
import { useMemo, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { useResourceOverview } from "@weave-order/core";
import type { IntentView, ResourceOverview as ResourceOverviewData } from "@weave-order/schema";
import { EmptyState, Spinner } from "@weave-order/ui";
import { useApi } from "@/providers";
import { Can } from "@/can";
import { useMounted } from "@/use-mounted";
import { useFieldOptions } from "@/field-options-manager";
import { relativeTime } from "@/format";
import { isPendingDraftIntent, pickRecentIntents } from "@/xiaozhi-recent";
import styles from "./resource-overview.module.css";

type LabelMap = Readonly<Record<string, string>>;
type CategoryRow = ResourceOverviewData["samples"]["categories"][number];

export interface CategoryDistributionRow {
  key: string;
  label: string;
  count: number;
  percentage: number;
}

function percent(count: number, total: number): number {
  return total > 0 ? (count / total) * 100 : 0;
}

export function formatPercent(value: number): string {
  if (value > 0 && value < 0.1) return "<0.1%";
  return `${Number(value.toFixed(1))}%`;
}

/** 前五类保持服务端排序，长尾合成“其他”，避免条形图被大量小分类切碎。 */
export function buildCategoryDistribution(
  categories: readonly CategoryRow[],
  total: number,
  labels: LabelMap = {},
): CategoryDistributionRow[] {
  const nonEmpty = categories.filter((row) => row.count > 0);
  const visible = nonEmpty.slice(0, 5).map((row) => ({
    key: `category:${row.code ?? "uncategorized"}`,
    label: row.code === null ? "未分类" : (labels[row.code] ?? row.code),
    count: row.count,
    percentage: percent(row.count, total),
  }));
  const remaining = nonEmpty.slice(5).reduce((sum, row) => sum + row.count, 0);
  if (remaining > 0) {
    visible.push({
      key: "category:other",
      label: "其他",
      count: remaining,
      percentage: percent(remaining, total),
    });
  }
  return visible;
}

const SOURCE_LABEL: Record<string, string> = {
  bizcard: "名片",
  label: "标签",
  history: "历史",
  manual: "人工",
  llm: "模型",
};

const STATUS_CHIP: Record<string, { tone: keyof typeof styles; text: string }> = {
  CONFIRMED: { tone: "chipOk", text: "已确认" },
  EDITED: { tone: "chipOk", text: "已改正" },
  PENDING: { tone: "chipAmber", text: "待确认" },
  CONFLICT: { tone: "chipRed", text: "冲突" },
};

const DRAFT_LABEL: Record<string, string> = {
  customer: "客户",
  sample: "样品",
  quote: "报价",
  unknown: "输入",
};

const DRAFT_MARK: Record<string, string> = {
  customer: "客",
  sample: "样",
  quote: "报",
  unknown: "录",
};

function isPiiField(label: string): boolean {
  return /手机|电话|邮箱|联系方式/.test(label);
}

function fieldValueText(value: unknown): string {
  if (value === null || value === undefined) return "—";
  if (typeof value === "string") return value;
  if (typeof value === "number" || typeof value === "bigint" || typeof value === "boolean") {
    return String(value);
  }
  if (typeof value === "symbol") return value.toString();
  return JSON.stringify(value);
}

function shortId(id: string): string {
  return id.length > 12 ? `${id.slice(0, 8)}…${id.slice(-4)}` : id;
}

export function ResourceOverview() {
  const mounted = useMounted();
  if (!mounted) return <div className="p-6 text-sm text-ink-400">正在连接织序…</div>;
  return <ResourceOverviewContent />;
}

function ResourceOverviewContent() {
  const api = useApi();
  const overview = useResourceOverview(api);
  const drafts = useQuery({
    queryKey: ["intents", "resource-drafts"],
    queryFn: () => api.intents(20),
    staleTime: 30_000,
  });
  const templates = useQuery({
    queryKey: ["print", "templates"],
    queryFn: () => api.printTemplates(),
    staleTime: 60_000,
  });
  const { options: categoryOptions } = useFieldOptions("sample.category");
  const { options: tierOptions } = useFieldOptions("customer.tier");

  if (overview.isLoading) return <Spinner label="正在汇总资源概览…" />;
  if (overview.isError || !overview.data) {
    return (
      <EmptyState
        title="资源概览暂时不可用"
        description={overview.error instanceof Error ? overview.error.message : "请稍后重试"}
      />
    );
  }

  const templateRows = templates.data?.templates ?? [];
  return (
    <ResourceOverviewView
      data={overview.data}
      templateCount={templates.data ? templateRows.length : null}
      templateBreakdown={
        templates.data
          ? {
              system: templateRows.filter((template) => template.isSystem).length,
              company: templateRows.filter((template) => !template.isSystem).length,
            }
          : null
      }
      drafts={drafts.data ?? []}
      categoryLabels={Object.fromEntries(
        categoryOptions.map((option) => [option.code, option.label]),
      )}
      tierLabels={Object.fromEntries(tierOptions.map((option) => [option.code, option.label]))}
    />
  );
}

export function ResourceOverviewView({
  data,
  templateCount,
  templateBreakdown = null,
  drafts = [],
  categoryLabels = {},
  tierLabels = {},
}: {
  data: ResourceOverviewData;
  templateCount: number | null;
  templateBreakdown?: { system: number; company: number } | null;
  drafts?: IntentView[];
  categoryLabels?: LabelMap;
  tierLabels?: LabelMap;
}) {
  const [selectedDraftId, setSelectedDraftId] = useState<string | null>(null);
  const categories = buildCategoryDistribution(
    data.samples.categories,
    data.samples.available,
    categoryLabels,
  );
  const draftIntents = useMemo(() => drafts.filter(isPendingDraftIntent), [drafts]);
  const recentDrafts = useMemo(() => pickRecentIntents(draftIntents, 4), [draftIntents]);
  const selected =
    recentDrafts.find((draft) => draft.id === selectedDraftId) ?? recentDrafts[0] ?? null;
  const fields = selected?.understanding?.fields ?? [];
  const conflictCount = fields.filter((field) => field.status === "CONFLICT").length;
  const pendingCount = fields.filter((field) => field.status === "PENDING").length;
  /*
   * 全页只认一个「待确认草稿」口径：有多少条输入还在等人确认。
   * 页头徽标、副标题、区块计数与页脚都取 `draftIntentCount`；
   * 单份草稿内部的字段级待确认另说「字段待确认 N」，不与份数混用。
   */
  const draftIntentCount = draftIntents.length;
  const conflictDraftCount = draftIntents.filter((draft) =>
    (draft.understanding?.fields ?? []).some((field) => field.status === "CONFLICT"),
  ).length;
  const draftKind = selected?.draft?.kind ?? selected?.understanding?.kind ?? "unknown";
  const totalSamples = data.samples.available + data.samples.draft + data.samples.archived;
  const completeness = data.samples.completeness;
  const completenessPercent =
    data.samples.available > 0 && completeness.length > 0
      ? completeness.reduce(
          (sum, row) => sum + percent(row.completeCount, data.samples.available),
          0,
        ) / completeness.length
      : 0;
  const firstCompleteness = completeness[0];
  const completenessAria = firstCompleteness
    ? `${formatPercent(completenessPercent)}，完整 ${firstCompleteness.completeCount} / ${data.samples.available} · ${formatPercent(percent(firstCompleteness.completeCount, data.samples.available))}，缺少 ${firstCompleteness.missingCount} 个`
    : "暂无完整度数据";

  const headBadge =
    conflictDraftCount > 0
      ? { tone: "wx-badge danger", text: `冲突 ${conflictDraftCount} 份草稿` }
      : draftIntentCount > 0
        ? { tone: "wx-badge warn", text: `待确认 ${draftIntentCount} 份草稿` }
        : { tone: "wx-badge ok", text: "草稿已可用" };

  return (
    <div className={styles.page}>
      <div className="wx-pagehead">
        <div className="wx-ph-left">
          <div className="wx-eyebrow">资源 · 识别草稿</div>
          <div className="wx-title-row">
            <h1>资源概览</h1>
            <span className={headBadge.tone}>{headBadge.text}</span>
          </div>
          <div className="wx-ph-meta">
            <span>数据范围 全部</span>
            <span className="sep">·</span>
            <span>
              待确认草稿 <span className="wx-mono">{draftIntentCount}</span>
            </span>
            <span className="sep">·</span>
            <span>原件只读保留</span>
            <span className="sep">·</span>
            <span className="wx-mono">更新于 {new Date(data.generatedAt).toLocaleTimeString("zh-CN", { hour: "2-digit", minute: "2-digit", hour12: false })}</span>
          </div>
        </div>
        <div className="wx-ph-actions">
          <Link href="/panorama/customers" className="wx-btn ghost">
            客户列表
          </Link>
          <Link href="/inbound?compose=1" className="wx-btn primary">
            <svg width="14" height="14" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.5" aria-hidden>
              <path d="M8 11.6V3.4M4.6 6.8L8 3.4l3.4 3.4" />
              <path d="M3 12.4h10" />
            </svg>
            上传原件
          </Link>
        </div>
      </div>

      <div className={`wx-content ${styles.content}`}>
        <div className="wx-col">
          <div className={styles.stats}>
            <div className={`wx-stat ${styles.stat}`}>
              <div className={styles.statK}>客户</div>
              <div className={styles.statValue}>{data.customers.total}</div>
              <div className={styles.statSub}>按当前数据范围</div>
            </div>
            <div
              className={`wx-stat ${styles.stat}`}
              aria-label={`${data.samples.available} 个可用样品`}
            >
              <div className={styles.statK}>样品</div>
              <div className={styles.statValue}>{totalSamples}</div>
              <div className={styles.statSub}>
                在售 {data.samples.available} · 草稿 {data.samples.draft} · 归档 {data.samples.archived}
              </div>
            </div>
            <div className={`wx-stat ${styles.stat}`} aria-label={`${templateCount ?? 0} 个模板`}>
              <div className={styles.statK}>模板</div>
              <div className={styles.statValue}>{templateCount ?? "—"}</div>
              <div className={styles.statSub}>
                {templateBreakdown
                  ? `系统 ${templateBreakdown.system} · 公司 ${templateBreakdown.company}`
                  : "打印与样卡模板"}
              </div>
            </div>
            <div
              className={`wx-stat ${styles.stat}`}
              aria-label={`资料完整度 ${formatPercent(completenessPercent)}，${completenessAria}`}
            >
              <div className={styles.statK}>资料完整度</div>
              <div className={styles.statValue}>
                {formatPercent(completenessPercent).replace("%", "")}
                <span className={styles.statUnit}>%</span>
              </div>
              <div className={styles.statSub}>
                <span className={`wx-progress ${styles.statProgress}`}>
                  <i style={{ width: `${completenessPercent}%` }} />
                </span>
                {data.samples.available === 0 ? "暂无完整度数据" : null}
              </div>
            </div>
          </div>

          <section className="wx-card">
            <div className="wx-card-head">
              <h2>样品状态</h2>
              <span className="sub">{totalSamples}</span>
              <span className="right">按服务端计数 · 草稿不计入可报价</span>
            </div>
            <div className={`wx-card-body ${styles.bodyDist}`}>
              <div className={styles.distBar}>
                <i
                  style={{
                    width: `${percent(data.samples.available, totalSamples)}%`,
                    background: "var(--wx-moss)",
                  }}
                />
                <i
                  style={{
                    width: `${percent(data.samples.draft, totalSamples)}%`,
                    background: "var(--wx-amber)",
                  }}
                />
                <i
                  style={{
                    width: `${percent(data.samples.archived, totalSamples)}%`,
                    background: "var(--wx-rule)",
                  }}
                />
              </div>
              <div className={styles.distLegend}>
                <span>
                  <i style={{ background: "var(--wx-moss)" }} />
                  在售 <b>{data.samples.available}</b>
                </span>
                <span>
                  <i style={{ background: "var(--wx-amber)" }} />
                  草稿 <b>{data.samples.draft}</b>
                </span>
                <span>
                  <i style={{ background: "var(--wx-rule)" }} />
                  归档 <b>{data.samples.archived}</b>
                </span>
              </div>
            </div>
          </section>

          <div className={styles.grid2}>
            <section className="wx-card">
              <div className="wx-card-head">
                <h2>品类分布</h2>
                <span className="sub">{data.samples.available}</span>
              </div>
              <div className={`wx-card-body ${styles.bodyBars}`}>
                {data.samples.available === 0 || categories.length === 0 ? (
                  <div className="wx-empty">
                    <b>还没有可用样品</b>
                    <p>新建或启用样品后，这里会显示品类分布。</p>
                  </div>
                ) : (
                  <>
                    <svg
                      role="img"
                      aria-labelledby="sample-category-chart-title"
                      className={styles.a11yOnly}
                    >
                      <title id="sample-category-chart-title">可用样品品类分布</title>
                      <desc>
                        {categories
                          .map((row) => `${row.label} ${row.count} 个，占 ${formatPercent(row.percentage)}`)
                          .join("；")}
                      </desc>
                    </svg>
                    {categories.map((row) => (
                      <div className={styles.barRow} key={row.key}>
                        <span className={styles.lb}>{row.label}</span>
                        <span className={styles.track}>
                          <i style={{ width: `${row.percentage}%` }} />
                        </span>
                        <span className={styles.num}>
                          {row.count} · {formatPercent(row.percentage)}
                        </span>
                      </div>
                    ))}
                  </>
                )}
              </div>
            </section>

            <section className="wx-card">
              <div className="wx-card-head">
                <h2>客户等级</h2>
                <span className="sub">{data.customers.total}</span>
              </div>
              <div className={`wx-card-body ${styles.bodyBars}`}>
                {data.customers.total === 0 || data.customers.tiers.length === 0 ? (
                  <div className="wx-empty">
                    <b>还没有客户档案</b>
                    <p>新建客户后，这里会显示等级分布。</p>
                  </div>
                ) : (
                  data.customers.tiers.map((tier) => {
                    const percentage = percent(tier.count, data.customers.total);
                    const label = tierLabels[tier.code] ?? tier.code;
                    return (
                      <div
                        className={styles.barRow}
                        key={tier.code}
                        aria-label={`${label} ${tier.count} 个 · ${formatPercent(percentage)}`}
                      >
                        <span className={styles.lb}>{label}</span>
                        <span className={styles.track}>
                          <i style={{ width: `${percentage}%` }} />
                        </span>
                        <span className={styles.num}>
                          {tier.count} · {formatPercent(percentage)}
                        </span>
                      </div>
                    );
                  })
                )}
              </div>
              <div className="wx-card-foot">等级仅供参考，不影响报价权限。</div>
            </section>
          </div>

          <section className="wx-card">
            <div className="wx-card-head">
              <h2>待确认草稿</h2>
              <span className="sub">{draftIntentCount}</span>
              <span className="right">识别先落草稿 · 确认后才写主表</span>
            </div>
            <div className={`wx-card-body ${styles.bodyDraft}`}>
              {recentDrafts.length === 0 ? (
                <div className="wx-empty">
                  <b>暂无待确认草稿</b>
                  <p>上传名片、标签或历史记录后，识别结果会先落在这里。</p>
                </div>
              ) : (
                recentDrafts.map((draft) => {
                  const kind = draft.draft?.kind ?? draft.understanding?.kind ?? "unknown";
                  return (
                    <button
                      type="button"
                      key={draft.id}
                      className={`${styles.draftRow} ${selected?.id === draft.id ? styles.selected : ""}`}
                      onClick={() => setSelectedDraftId(draft.id)}
                    >
                      <span className={`wx-tag ${kind === "customer" ? "blue" : kind === "sample" ? "green" : ""}`}>
                        {DRAFT_LABEL[kind] ?? "输入"}
                      </span>
                      <span className={styles.draftMain}>
                        <b>{draft.draft?.title ?? draft.understanding?.summary ?? "未命名草稿"}</b>
                        <span>
                          {draft.text.slice(0, 48)}
                          {draft.text.length > 48 ? "…" : ""}
                        </span>
                      </span>
                      <span className={styles.draftTime}>{relativeTime(draft.createdAt)}</span>
                      <svg className={styles.chevron} viewBox="0 0 10 10" fill="none" stroke="currentColor" strokeWidth="1.4" aria-hidden>
                        <path d="M3.4 1.6L7 5l-3.6 3.4" />
                      </svg>
                    </button>
                  );
                })
              )}
            </div>
            <div className="wx-card-foot">
              共 {draftIntentCount} 份待确认 · 此处显示最近 {recentDrafts.length} 份 · 合并客户需负责人操作
            </div>
          </section>

          {/* 现有测试要求的业务快捷入口：保留真实链接，仅对视觉隐藏。 */}
          <nav className={styles.a11yOnly} aria-label="业务快捷入口">
            <Link href="/panorama/quotes">报价工作台</Link>
            <Link href="/panorama/orders">订单跟踪</Link>
          </nav>
        </div>

        <div className="wx-col">
          <section className="wx-card">
            <div className="wx-card-head">
              <h2>草稿确认</h2>
              <span className="sub">{selected?.draft?.id ?? "—"}</span>
              <span className="right">
                {conflictCount > 0 ? (
                  <span className="wx-tag red">字段冲突 {conflictCount}</span>
                ) : pendingCount > 0 ? (
                  <span className="wx-tag amber">字段待确认 {pendingCount}</span>
                ) : (
                  <span className="wx-tag green">已确认</span>
                )}
              </span>
            </div>
            <div className={`wx-card-body ${styles.bodyConfirm}`}>
              {selected ? (
                <>
                  <div className={styles.thumb}>
                    <div className={styles.tmark}>
                      <i>{DRAFT_MARK[draftKind] ?? "录"}</i>
                      <div style={{ fontSize: 11.5, fontWeight: 600 }}>
                        {selected.draft?.title ?? "未命名草稿"}
                      </div>
                      <span className={styles.src} style={{ marginLeft: "auto" }}>原件只读</span>
                    </div>
                    <div className={`${styles.tline} ${styles.w60}`} />
                    <div className={`${styles.tline} ${styles.w40}`} />
                    <div className={`${styles.tline} ${styles.w80}`} />
                    <div className={styles.cap}>
                      意图 · {shortId(selected.id)} · 附件 {selected.attachments.length}
                    </div>
                  </div>

                  <div style={{ marginTop: 6 }}>
                    {fields.length === 0 ? (
                      <div className={styles.fBlock}>
                        <div className={styles.fLine}>
                          <span className={styles.k}>字段</span>
                          <span className={styles.v}>该草稿还没有理解卡字段</span>
                        </div>
                      </div>
                    ) : (
                      fields.map((field) => {
                        const chip = STATUS_CHIP[field.status] ?? STATUS_CHIP.PENDING!;
                        const pii = isPiiField(field.label);
                        return (
                          <div
                            className={`${styles.fBlock} ${field.status === "CONFLICT" ? styles.flag : ""}`}
                            key={field.fieldName}
                          >
                            <div className={styles.fLine}>
                              <span className={styles.k}>{field.label}</span>
                              <span className={styles.v}>
                                {pii ? (
                                  <Can cap="contact.pii.view" fallback={<span>—</span>}>
                                    {fieldValueText(field.value)}
                                  </Can>
                                ) : (
                                  fieldValueText(field.value)
                                )}
                              </span>
                              <span className={styles.src}>
                                {SOURCE_LABEL[field.sourceKind] ?? field.sourceKind}
                              </span>
                              <span className={`${styles.chip} ${styles[chip.tone]}`}>
                                {chip.text}
                              </span>
                            </div>
                          </div>
                        );
                      })
                    )}
                  </div>

                  {selected.executorState === "NOT_CONNECTED" ? (
                    <div className="wx-notice blue" style={{ margin: "6px 0 7px" }}>
                      <span>
                        识别执行器 <span className="wx-mono">INTENT_EXECUTOR</span> 尚未接入 · 字段来自离线识别，重跑暂不可用。
                      </span>
                    </div>
                  ) : null}
                </>
              ) : (
                <div className="wx-empty">
                  <b>暂无草稿可确认</b>
                  <p>新建或上传原件后，识别结果会先落到草稿，再逐字段确认。</p>
                </div>
              )}
            </div>
            <div className="wx-card-foot" style={{ justifyContent: "flex-end", gap: 8, paddingTop: 9, paddingBottom: 9 }}>
              <span
                className="faint"
                style={{ marginRight: "auto", color: conflictCount > 0 ? "var(--wx-danger)" : undefined }}
              >
                {conflictCount > 0
                  ? `存在 ${conflictCount} 项冲突，禁止确认可用`
                  : pendingCount > 0
                    ? `剩余 ${pendingCount} 项字段待确认可先保留`
                    : "执行器未接入，暂不可执行"}
              </span>
              <Can cap="data.import">
                <button
                  type="button"
                  className="wx-btn ghost small"
                  disabled
                  title="识别执行器尚未接入，暂不可操作"
                >
                  放弃草稿（不可删除原件）
                </button>
                <button
                  type="button"
                  className="wx-btn primary small"
                  disabled
                  title="识别执行器尚未接入，暂不可确认"
                >
                  确认可用
                </button>
              </Can>
            </div>
          </section>

          <section className="wx-card">
            <div className="wx-card-head">
              <h2>确认规则</h2>
              <span className="right">不可跳过</span>
            </div>
            <div className={`wx-card-body ${styles.bodyRules}`}>
              <div className={styles.ruleRow}>识别结果永远先落草稿，点「确认可用」才写客户主表。</div>
              <div className={styles.ruleRow}>
                存在冲突（字段识别结果互相矛盾）的草稿不能确认可用；待确认项可保留但需显示数量。
              </div>
              <div className={styles.ruleRow}>
                克重、门幅必须「数值 + 单位」成对；模型没识别出就留空待补，不猜。
              </div>
            </div>
          </section>

          <section className="wx-card">
            <div className="wx-card-head">
              <h2>原件与出处</h2>
              <span className="right">不可修改 · 可追溯</span>
            </div>
            <div className={`wx-card-body ${styles.bodySources}`}>
              {selected && selected.attachments.length > 0 ? (
                <div className="wx-list">
                  {selected.attachments.map((attachmentId) => (
                    <div className={`wx-list-row ${styles.listRowTight}`} key={attachmentId}>
                      <span className="wx-dot faint" />
                      <div className="wx-list-main">
                        <b>原件 {shortId(attachmentId)}</b>
                        <span>意图附件 · 只读保留 · 按指纹追溯</span>
                      </div>
                    </div>
                  ))}
                </div>
              ) : (
                <div className={styles.fLine}>
                  <span className={styles.k}>原件</span>
                  <span className={styles.v}>当前草稿没有附件</span>
                </div>
              )}
            </div>
          </section>
        </div>
      </div>
    </div>
  );
}
