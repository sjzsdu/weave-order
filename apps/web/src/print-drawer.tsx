"use client";

import Link from "next/link";
import { useEffect, useState } from "react";
import {
  PrintDocumentKindLabel,
  type PrintAgent,
  type PrintJob,
  type PrintLogEntry,
  type PrintTemplate,
} from "@weave-order/schema";
import { Spinner } from "@weave-order/ui";
import {
  useCancelPrintJob,
  usePrintCenter,
  useRegisterPrintAgent,
  useRetryPrintJob,
} from "@weave-order/core";
import { useApi } from "@/providers";
import { relativeTime } from "@/format";
import { TemplatePreviewModal } from "@/print-template-preview";
import styles from "./print-drawer.module.css";

const TABS = ["队列", "模板", "设备", "记录"] as const;
type Tab = (typeof TABS)[number];

const STATUS_LABEL: Record<PrintJob["status"], string> = {
  QUEUED: "排队",
  SENT: "已下发",
  PRINTING: "打印中",
  DONE: "成功",
  FAILED: "失败",
  CANCELLED: "已取消",
};

const STATUS_TONE: Record<PrintJob["status"], string> = {
  QUEUED: "wx-badge neutral",
  SENT: "wx-badge info",
  PRINTING: "wx-badge info",
  DONE: "wx-badge ok",
  FAILED: "wx-badge danger",
  CANCELLED: "wx-badge neutral",
};

const SCOPE_LABEL: Record<PrintTemplate["scope"], string> = {
  SYSTEM: "系统层 SYSTEM · 全租户只读",
  COMPANY: "公司层 COMPANY · 覆盖同类型系统模板",
  DOCUMENT_TYPE: "单据类型层 DOCUMENT_TYPE · 覆盖公司模板",
};

const FORMAT_LABEL = { HTML: "HTML", ZPL: "ZPL", TSPL: "TSPL" } as const;

const QUEUE_FILTERS = [
  { key: "ALL", label: "全部" },
  { key: "QUEUED", label: "待打" },
  { key: "FAILED", label: "失败" },
  { key: "DONE", label: "成功" },
  { key: "PRINTING", label: "打印中" },
  { key: "CANCELLED", label: "已取消" },
] as const;
type QueueFilter = (typeof QUEUE_FILTERS)[number]["key"];

function timeOf(value: string): string {
  return new Date(value).toLocaleTimeString("zh-CN", {
    hour: "2-digit",
    minute: "2-digit",
    hour12: false,
  });
}

function timeLabel(value: string | null): string {
  if (!value) return "—";
  return new Date(value).toLocaleString("zh-CN", { hour12: false });
}

function documentLabel(job: PrintJob): string {
  if (job.boxId) return `箱 ${job.boxId.slice(0, 8)}`;
  if (job.labelSeq) return `标签 #${job.labelSeq}`;
  return job.documentId.slice(0, 12);
}

function matchesFilter(job: PrintJob, filter: QueueFilter): boolean {
  if (filter === "ALL") return true;
  if (filter === "QUEUED") return job.status === "QUEUED" || job.status === "SENT";
  return job.status === filter;
}

/**
 * 全局打印抽屉的页面级入口：页面只发事件，抽屉实例仍由外壳持有。
 * 这样「打印中心」不占一级导航，任何页面都能打开同一个队列。
 */
export function openPrintDrawer(): void {
  if (typeof window !== "undefined") {
    window.dispatchEvent(new Event("weave:open-print"));
  }
}

/**
 * 打印中心（s-011）是全局抽屉，不是第四个窗口（IA 铁律）。
 * 入口只有顶栏「打印」、单据详情「打印」、手机扫码；这里只是队列/模板/设备/记录。
 */
export function PrintDrawer({ open, onClose }: { open: boolean; onClose: () => void }) {
  const api = useApi();
  const center = usePrintCenter(api);
  const cancel = useCancelPrintJob(api);
  const retry = useRetryPrintJob(api);
  const register = useRegisterPrintAgent(api);
  const [tab, setTab] = useState<Tab>("队列");
  const [queueFilter, setQueueFilter] = useState<QueueFilter>("ALL");
  const [agentName, setAgentName] = useState("仓库打印代理");
  const [agentLocation, setAgentLocation] = useState("仓库");
  const [token, setToken] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [reprintJob, setReprintJob] = useState<PrintJob | null>(null);
  const [reprintReason, setReprintReason] = useState("");

  useEffect(() => {
    if (!open) return;
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") onClose();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [open, onClose]);

  const data = center.data;
  const jobs = data?.queue.jobs ?? [];
  const counts = data?.queue.counts;
  const templates = data?.templates ?? [];
  const agents = data?.devices.agents ?? [];
  const logs = data?.logs ?? [];
  const pendingShipments = data?.pendingShipments ?? [];
  const online = agents.filter((agent) => agent.status === "ONLINE").length;
  const printers = agents.flatMap((agent) => agent.printers);
  const waitingJobs = jobs.filter((job) => job.status === "QUEUED" || job.status === "SENT");
  const oldestWait = waitingJobs.reduce<string | null>(
    (oldest, job) => (!oldest || job.createdAt < oldest ? job.createdAt : oldest),
    null,
  );

  async function run(action: () => Promise<unknown>, done: string) {
    setError(null);
    setNotice(null);
    try {
      await action();
      setNotice(done);
      await center.refetch();
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "操作失败");
    }
  }

  async function submitReprint() {
    if (!reprintJob || !reprintReason.trim()) return;
    const job = reprintJob;
    const reason = reprintReason.trim();
    if (job.status === "FAILED" || job.status === "CANCELLED") {
      await run(() => retry.mutateAsync(job.id), `任务已重新入队：${reason}`);
    } else if (job.kind === "BOX_LABEL" && job.boxId) {
      await run(() => api.reprintBox(job.boxId as string, "OTHER", job.copies), `已重打：${reason}`);
    } else if (job.kind === "SAMPLE_LABEL") {
      await run(
        () =>
          api.reprintSampleLabel(job.documentId, {
            reason: "OTHER",
            format: job.format === "HTML" ? "HTML" : "ZPL",
            copies: job.copies,
          }),
        `已重打：${reason}`,
      );
    } else {
      setError("该单据类型的重打需从原单据页发起，打印中心不生成新任务。");
    }
    setReprintJob(null);
    setReprintReason("");
  }

  const headBadge =
    online === 0 && waitingJobs.length > 0
      ? { tone: "wx-badge danger", text: "代理离线 · 任务排队" }
      : { tone: "wx-badge ok", text: `代理 ${online} 在线` };

  // 关闭时不要留在 DOM 里：`fixed` + 全屏抽屉仍会撑出横向滚动区域。
  if (!open) return null;

  return (
    <>
      <button
        type="button"
        aria-label="关闭打印中心"
        onClick={onClose}
        className={styles.backdrop}
      />
      <aside
        role="dialog"
        aria-modal="true"
        aria-label="打印中心"
        className={styles.drawer}
      >
        <header className={styles.head}>
          <div className={styles.headMain}>
            <div className="wx-eyebrow">全局抽屉 · 不占一级导航 · 任何页面可唤出</div>
            <div className="wx-title-row">
              <h2>打印中心</h2>
              <span className={headBadge.tone}>{headBadge.text}</span>
              {counts && counts.failed > 0 ? (
                <span className="wx-badge draft">失败 {counts.failed} 笔</span>
              ) : null}
            </div>
            <div className="wx-ph-meta">
              <span>
                打印机 <span className="wx-mono">{printers.length}</span> 台
              </span>
              <span className="sep">·</span>
              <span>
                队列 <span className="wx-mono">{jobs.length}</span> 条
              </span>
              <span className="sep">·</span>
              <span>
                模板 <span className="wx-mono">{templates.length}</span>
              </span>
              <span className="sep">·</span>
              <span>记录保留 90 天</span>
            </div>
          </div>
          <button
            type="button"
            aria-label="关闭"
            onClick={onClose}
            className={`wx-icon-btn ${styles.close}`}
          >
            ✕
          </button>
        </header>

        <div className={styles.tabs} role="tablist" aria-label="打印中心分组">
          {TABS.map((item) => (
            <button
              key={item}
              type="button"
              role="tab"
              aria-selected={tab === item}
              className={`${styles.tab} ${tab === item ? styles.tabActive : ""}`}
              onClick={() => setTab(item)}
            >
              {item}
              <span className={styles.tabCount}>
                {item === "队列"
                  ? jobs.length
                  : item === "模板"
                    ? templates.length
                    : item === "设备"
                      ? agents.length
                      : logs.length}
              </span>
            </button>
          ))}
          <span className={styles.tabHint}>全局打印 · 任务按代理领取</span>
        </div>

        {error || notice ? (
          <div className={styles.noticeStack}>
            <div className={`wx-notice ${error ? "red" : "green"}`}>
              <span>{error ?? notice}</span>
            </div>
          </div>
        ) : null}

        <div className={styles.body}>
          {center.isLoading ? (
            <div className={styles.pane}>
              <Spinner label="正在读取打印队列…" />
            </div>
          ) : center.isError ? (
            <div className={styles.pane}>
              <div className="wx-empty">
                <b>打印中心暂时不可用</b>
                <p>{center.error instanceof Error ? center.error.message : "请稍后重试"}</p>
              </div>
            </div>
          ) : tab === "队列" ? (
            <QueueTab
              jobs={jobs.filter((job) => matchesFilter(job, queueFilter))}
              allJobs={jobs}
              filter={queueFilter}
              onFilter={setQueueFilter}
              queued={counts?.queued ?? 0}
              failed={counts?.failed ?? 0}
              online={online}
              agents={agents}
              oldestWait={oldestWait}
              onCancel={(id) => void run(() => cancel.mutateAsync(id), "任务已取消")}
              onRetry={(id) => void run(() => retry.mutateAsync(id), "任务已重新排队")}
              onReprint={setReprintJob}
            />
          ) : tab === "模板" ? (
            <TemplatesTab templates={templates} />
          ) : tab === "设备" ? (
            <DevicesTab
              agents={agents}
              token={token}
              agentName={agentName}
              agentLocation={agentLocation}
              busy={register.isPending}
              onName={setAgentName}
              onLocation={setAgentLocation}
              onRegister={() => {
                setError(null);
                setToken(null);
                void register
                  .mutateAsync({ name: agentName, location: agentLocation })
                  .then((result) => setToken(result.token))
                  .catch((cause: unknown) =>
                    setError(cause instanceof Error ? cause.message : "注册失败"),
                  );
              }}
            />
          ) : (
            <LogsTab logs={logs} />
          )}
        </div>

        <footer className={styles.foot}>
          {pendingShipments.length > 0 ? (
            <div>
              <p className={styles.pendingLabel}>待发货</p>
              <div className={styles.pendingLinks}>
                {pendingShipments.slice(0, 4).map((order) => (
                  <Link
                    key={order.orderId}
                    href={`/shipping/${order.orderId}`}
                    onClick={onClose}
                    className="wx-link-btn"
                  >
                    {order.orderNo} · {order.customerName}
                  </Link>
                ))}
              </div>
            </div>
          ) : null}
          <p className={styles.footNote}>
            打印是全局抽屉：队列 / 模板 / 设备 / 记录，不新增一级导航。
          </p>
        </footer>
      </aside>

      {token ? (
        <div className={styles.overlay} role="dialog" aria-modal="true" aria-label="注册打印代理">
          <div className={styles.modal}>
            <h2>注册打印代理</h2>
            <p>token 只显示一次，服务端只存哈希；丢失需重新注册。</p>
            <div className={styles.modalSummary}>
              <div className={styles.modalRow}>
                <span>代理名</span>
                <b>{agentName}</b>
              </div>
              <div className={styles.modalRow}>
                <span>位置</span>
                <b>{agentLocation || "未标注"}</b>
              </div>
            </div>
            <div className="wx-field">
              <label>一次性 token（关闭后不再显示）</label>
              <div className={styles.tokenBox}>{token}</div>
            </div>
            <div className="wx-notice amber" style={{ marginTop: 8 }}>
              <span>注册与停用需 settings.edit；token 只能打印，不能读业务数据。</span>
            </div>
            <div className={styles.modalActions}>
              <button type="button" className="wx-btn secondary" onClick={() => setToken(null)}>
                关闭
              </button>
              <button
                type="button"
                className="wx-btn primary"
                onClick={() => {
                  void navigator.clipboard?.writeText(token);
                  setNotice("已复制 token，请尽快在代理端配置。");
                  setToken(null);
                }}
              >
                复制 token
              </button>
            </div>
          </div>
        </div>
      ) : null}

      {reprintJob ? (
        <div className={styles.overlay} role="dialog" aria-modal="true" aria-label="重打单据">
          <div className={styles.modal}>
            <h2>重打这张单据？</h2>
            <p>重打会生成新任务；箱唛重打生成新序号，旧标签作废。</p>
            <div className={styles.modalSummary}>
              <div className={styles.modalRow}>
                <span>单据</span>
                <b>
                  {PrintDocumentKindLabel[reprintJob.kind]} · {documentLabel(reprintJob)}
                </b>
              </div>
              <div className={styles.modalRow}>
                <span>原任务</span>
                <b className="wx-mono">{reprintJob.id.slice(0, 12)}</b>
              </div>
              <div className={styles.modalRow}>
                <span>格式 / 份数</span>
                <b>
                  {FORMAT_LABEL[reprintJob.format]} ·{" "}
                  {reprintJob.format === "HTML" ? "A4" : "80×50"} · {reprintJob.copies} 份
                </b>
              </div>
            </div>
            <div className="wx-field">
              <label htmlFor="wxReprintReason">重打原因（必填，写入打印记录）</label>
              <textarea
                id="wxReprintReason"
                className="wx-textarea"
                maxLength={120}
                value={reprintReason}
                placeholder="例：物流换单，原发货单收件信息有误"
                onChange={(event) => setReprintReason(event.target.value)}
              />
            </div>
            <div className={styles.row} style={{ marginTop: 6 }}>
              <span className="wx-faint wx-mono" style={{ fontSize: 10.5 }}>
                {reprintReason.trim().length} / 120
              </span>
              <span className={styles.footNote} style={{ marginLeft: "auto" }}>
                填写原因后才可提交重打
              </span>
            </div>
            <div className={styles.modalActions}>
              <button
                type="button"
                className="wx-btn secondary"
                onClick={() => {
                  setReprintJob(null);
                  setReprintReason("");
                }}
              >
                取消
              </button>
              <button
                type="button"
                className="wx-btn primary"
                disabled={!reprintReason.trim()}
                onClick={() => void submitReprint()}
              >
                提交重打
              </button>
            </div>
          </div>
        </div>
      ) : null}
    </>
  );
}

function QueueTab({
  jobs,
  allJobs,
  filter,
  onFilter,
  queued,
  failed,
  online,
  agents,
  oldestWait,
  onCancel,
  onRetry,
  onReprint,
}: {
  jobs: PrintJob[];
  allJobs: PrintJob[];
  filter: QueueFilter;
  onFilter: (filter: QueueFilter) => void;
  queued: number;
  failed: number;
  online: number;
  agents: PrintAgent[];
  oldestWait: string | null;
  onCancel: (id: string) => void;
  onRetry: (id: string) => void;
  onReprint: (job: PrintJob) => void;
}) {
  const waiting = allJobs.filter((job) => job.status === "QUEUED" || job.status === "SENT");
  const noAgentOnline = online === 0 && waiting.length > 0;

  return (
    <div className={styles.pane}>
      <div className={styles.stats}>
        <div className={styles.stat}>
          <div className={styles.statK}>待打</div>
          <div className={styles.statValue}>{queued}</div>
          <div className={styles.statSub}>
            {oldestWait ? `最久已等 ${relativeTime(oldestWait)}` : "暂无排队"}
          </div>
        </div>
        <div className={styles.stat}>
          <div className={styles.statK}>失败</div>
          <div className={`${styles.statValue} ${failed > 0 ? styles.statDanger : ""}`}>{failed}</div>
          <div className={styles.statSub}>可重试 · 原因取机器可读码</div>
        </div>
        <div className={styles.stat}>
          <div className={styles.statK}>在线代理</div>
          <div className={styles.statValue}>{online}</div>
          <div className={`${styles.statSub} ${online === 0 ? styles.statAmber : ""}`}>
            {online === 0 ? "代理离线 · 任务保持排队" : "心跳正常"}
          </div>
        </div>
      </div>

      <div className={styles.split}>
        <section className={styles.flat}>
          <div className={styles.flatHead}>
            <h3>打印代理</h3>
            <span className="sub">{agents.length}</span>
            <span className="right">心跳 30 秒</span>
          </div>
          {agents.length === 0 ? (
            <div className="wx-empty">
              <b>还没有打印代理</b>
              <p>到「设备」页注册代理，任务才会被领取。</p>
            </div>
          ) : (
            agents.map((agent) => (
              <div className={styles.agent} key={agent.id}>
                <span
                  className={`wx-dot ${agent.status === "ONLINE" ? "moss" : agent.status === "OFFLINE" ? "danger" : "faint"}`}
                />
                <div className={styles.agentNm}>
                  <b>{agent.name}</b>
                  <span>
                    {agent.location ?? "未标注位置"} · 心跳 {agent.lastSeenAt ? relativeTime(agent.lastSeenAt) : "从未上线"}
                  </span>
                </div>
                <span
                  className={`wx-badge ${agent.status === "ONLINE" ? "ok" : agent.status === "OFFLINE" ? "danger" : "neutral"}`}
                >
                  {agent.status}
                </span>
              </div>
            ))
          )}
          <div className={styles.printersNote}>
            代理离线时任务保持排队，不自动改派；超过 2 小时自动失败。
          </div>
        </section>

        <section className={styles.flat}>
          <div className={styles.flatHead}>
            <h3>打印任务</h3>
            <span className="sub">
              {queued} 待打 · {failed} 失败
            </span>
            <span className="right">失败必须显示机器可读原因</span>
          </div>
          <div style={{ padding: "7px 11px" }}>
            <div className={styles.queueFilter}>
              {QUEUE_FILTERS.map((item) => {
                const count =
                  item.key === "ALL"
                    ? allJobs.length
                    : allJobs.filter((job) => matchesFilter(job, item.key)).length;
                return (
                  <button
                    type="button"
                    key={item.key}
                    className={`${styles.filterChip} ${filter === item.key ? styles.filterChipOn : ""}`}
                    onClick={() => onFilter(item.key)}
                  >
                    {item.label}
                    <span className={styles.n}>{count}</span>
                  </button>
                );
              })}
            </div>
          </div>

          {noAgentOnline ? (
            <div className="wx-notice amber" style={{ margin: "0 11px 8px" }}>
              <span>
                没有打印代理在线：任务会一直排队。超过 2 小时未领取会自动标记失败，之后可重试。
              </span>
            </div>
          ) : null}

          {jobs.length === 0 ? (
            <div className="wx-empty">
              <b>{allJobs.length === 0 ? "队列里还没有打印任务" : "这个分组没有任务"}</b>
              <p>
                {allJobs.length === 0
                  ? "在发货单里点「一键打印」，拣货单、箱唛、发货单会在这里排队。"
                  : "换个分组看看，或等任务状态更新。"}
              </p>
            </div>
          ) : (
            <table className={`wx-table ${styles.table}`}>
              <thead>
                <tr>
                  <th>类型</th>
                  <th>单据</th>
                  <th>格式</th>
                  <th className="t-right">份数</th>
                  <th>状态</th>
                  <th>时间</th>
                  <th className="t-actions">操作</th>
                </tr>
              </thead>
              <tbody>
                {jobs.map((job) => (
                  <tr key={job.id}>
                    <td className="t-strong">
                      {PrintDocumentKindLabel[job.kind]}
                      <span className={`${styles.rowSub} wx-mono`}>{job.kind}</span>
                    </td>
                    <td>
                      {documentLabel(job)}
                      {job.reprintReason ? (
                        <span className={styles.rowSub}>补打 · {job.reprintReason}</span>
                      ) : (
                        <span className={`${styles.rowSub} wx-mono`}>
                          {job.documentId.slice(0, 12)}
                        </span>
                      )}
                    </td>
                    <td className="wx-mono">{job.format}</td>
                    <td className="t-right t-num">{job.copies}</td>
                    <td>
                      <span className={STATUS_TONE[job.status]}>{STATUS_LABEL[job.status]}</span>
                      {noAgentOnline && (job.status === "QUEUED" || job.status === "SENT") ? (
                        <span className={styles.rowSub}>等待代理领取</span>
                      ) : null}
                      {job.lastError ? (
                        <span className={`${styles.rowSub} ${styles.rowSubDanger} wx-mono`}>
                          {job.lastError}
                        </span>
                      ) : null}
                    </td>
                    <td className="t-num">{timeOf(job.createdAt)}</td>
                    <td className="t-actions">
                      {job.status === "FAILED" || job.status === "CANCELLED" ? (
                        <button type="button" className="wx-btn tiny secondary" onClick={() => onRetry(job.id)}>
                          重试
                        </button>
                      ) : job.status === "PRINTING" ? (
                        <span className="wx-faint" style={{ fontSize: 10.5 }}>—</span>
                      ) : job.status === "DONE" || job.status === "SENT" ? (
                        <button type="button" className="wx-btn tiny secondary" onClick={() => onReprint(job)}>
                          重打
                        </button>
                      ) : (
                        <button type="button" className="wx-btn tiny secondary" onClick={() => onCancel(job.id)}>
                          取消
                        </button>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
        </section>
      </div>

      <div className={styles.strip}>
        <svg width="14" height="14" viewBox="0 0 16 16" fill="none" stroke="var(--wx-amber)" strokeWidth="1.4" aria-hidden>
          <path d="M8 2.4l5.6 10.2H2.4z" />
          <path d="M8 6.4v3" />
          <circle cx="8" cy="11.2" r=".6" fill="var(--wx-amber)" stroke="none" />
        </svg>
        <div className={styles.stripTx}>
          注册打印代理生成一次性 token
          <span>只显示一次，服务端只存哈希；丢失需重新注册。</span>
        </div>
      </div>
    </div>
  );
}

function TemplatesTab({ templates }: { templates: PrintTemplate[] }) {
  const [scope, setScope] = useState<PrintTemplate["scope"] | "ALL">("ALL");
  const [previewId, setPreviewId] = useState<string | null>(null);
  const [previewTitle, setPreviewTitle] = useState("");
  const visible = templates.filter((template) => scope === "ALL" || template.scope === scope);
  const selected = visible[0] ?? null;
  const groups: Array<PrintTemplate["scope"]> = ["SYSTEM", "COMPANY", "DOCUMENT_TYPE"];

  return (
    <div className={styles.pane}>
      <div className={`${styles.split} ${styles.splitTpl}`}>
        <section className={styles.flat}>
          <div className={styles.flatHead}>
            <h3>模板层</h3>
          </div>
          <div style={{ padding: 5 }}>
            <button
              type="button"
              className={`${styles.layerItem} ${scope === "ALL" ? styles.layerActive : ""}`}
              onClick={() => setScope("ALL")}
            >
              全部<span className={styles.n}>{templates.length}</span>
            </button>
            {groups.map((group) => (
              <button
                key={group}
                type="button"
                className={`${styles.layerItem} ${scope === group ? styles.layerActive : ""}`}
                onClick={() => setScope(group)}
              >
                {group === "SYSTEM" ? "系统" : group === "COMPANY" ? "公司" : "单据类型"}
                <span className={styles.n}>
                  {templates.filter((template) => template.scope === group).length}
                </span>
              </button>
            ))}
          </div>
          <div className={styles.layerNote}>
            生效顺序：单据类型 &gt; 公司 &gt; 系统。系统模板只读，不可编辑或删除。
          </div>
        </section>

        <section className={styles.flat}>
          <div className={styles.flatHead}>
            <h3>模板</h3>
            <span className="sub">{visible.length}</span>
            <span className="right">已发布版本不可改</span>
          </div>
          {visible.length === 0 ? (
            <div className="wx-empty">
              <b>这个模板层还没有模板</b>
              <p>系统模板会随版本内置，公司覆盖发布后出现在这里。</p>
            </div>
          ) : (
            <table className={`wx-table ${styles.table}`}>
              <thead>
                <tr>
                  <th>单据类型 / 变体</th>
                  <th>格式</th>
                  <th>当前版本</th>
                  <th>生效状态</th>
                  <th className="t-actions">操作</th>
                </tr>
              </thead>
              <tbody>
                {groups.flatMap((group) => {
                  const rows = visible.filter((template) => template.scope === group);
                  if (rows.length === 0) return [];
                  return [
                    <tr className={styles.grpRow} key={`group-${group}`}>
                      <td colSpan={5}>{SCOPE_LABEL[group]}</td>
                    </tr>,
                    ...rows.map((template) => (
                      <tr key={template.id}>
                        <td className="t-strong">
                          {template.name}
                          <span className={`${styles.rowSub} wx-mono`}>{template.kind}</span>
                        </td>
                        <td className="wx-mono">{FORMAT_LABEL[template.format]}</td>
                        <td className="t-num">{template.activeVersion?.version ?? "—"}</td>
                        <td>
                          <span className={template.activeVersion ? "wx-tag green" : "wx-tag"}>
                            {template.activeVersion ? "生效" : "未启用"}
                          </span>
                        </td>
                        <td className="t-actions">
                          <button
                            type="button"
                            className="wx-btn tiny ghost"
                            onClick={() => {
                              setPreviewId(template.id);
                              setPreviewTitle(template.name);
                            }}
                          >
                            查看版式
                          </button>
                        </td>
                      </tr>
                    )),
                  ];
                })}
              </tbody>
            </table>
          )}
        </section>

        <section className={styles.flat}>
          <div className={styles.flatHead}>
            <h3>版本与预览</h3>
            <span className="sub">{selected?.name ?? "—"}</span>
          </div>
          <div style={{ padding: "8px 11px 10px" }}>
            {selected ? (
              <>
                <div className={styles.row}>
                  <span className="wx-tag blue">{FORMAT_LABEL[selected.format]}</span>
                  <span className="wx-tag">{SCOPE_LABEL[selected.scope].split(" ")[0]}</span>
                </div>
                <div className={styles.devRow} style={{ marginTop: 8 }}>
                  <span className={styles.k}>当前版本</span>
                  <span className={styles.v}>v{selected.activeVersion?.version ?? "—"}</span>
                </div>
                <div className={styles.devRow}>
                  <span className={styles.k}>版本数</span>
                  <span className={styles.v}>{selected.versionCount}</span>
                </div>
                <div className={styles.devRow}>
                  <span className={styles.k}>草稿</span>
                  <span className={styles.v}>{selected.hasDraft ? "有" : "无"}</span>
                </div>
                <div className="wx-notice blue" style={{ marginTop: 8 }}>
                  <span>已发布版本不可改，启用只切 activeVersionId 指针。</span>
                </div>
                <button
                  type="button"
                  className="wx-btn secondary small block"
                  style={{ marginTop: 8 }}
                  onClick={() => {
                    setPreviewId(selected.id);
                    setPreviewTitle(selected.name);
                  }}
                >
                  查看版式
                </button>
              </>
            ) : (
              <div className="wx-empty">
                <b>没有可预览的模板</b>
              </div>
            )}
          </div>
        </section>
      </div>
      <TemplatePreviewModal
        templateId={previewId}
        title={previewTitle}
        onClose={() => setPreviewId(null)}
      />
    </div>
  );
}

function DevicesTab({
  agents,
  token,
  agentName,
  agentLocation,
  busy,
  onName,
  onLocation,
  onRegister,
}: {
  agents: PrintAgent[];
  token: string | null;
  agentName: string;
  agentLocation: string;
  busy: boolean;
  onName: (value: string) => void;
  onLocation: (value: string) => void;
  onRegister: () => void;
}) {
  return (
    <div className={styles.pane}>
      <div className={`${styles.split} ${styles.splitDev}`}>
        <section className={styles.flat}>
          <div className={styles.flatHead}>
            <h3>打印代理</h3>
            <span className="sub">{agents.length}</span>
            <span className="right">运行在客户电脑</span>
          </div>
          <div style={{ padding: "9px 11px" }}>
            {agents.length === 0 ? (
              <div className="wx-empty">
                <b>还没有打印代理</b>
                <p>在办公室/仓库的一台常开电脑上安装打印代理，注册后会自动发现打印机。</p>
              </div>
            ) : (
              agents.map((agent) => (
                <div key={agent.id} style={{ paddingBottom: 8 }}>
                  <div className={styles.spread}>
                    <div className={styles.row}>
                      <span
                        className={`wx-dot ${agent.status === "ONLINE" ? "moss" : agent.status === "OFFLINE" ? "danger" : "faint"}`}
                      />
                      <b style={{ fontSize: 12.5 }}>{agent.name}</b>
                      <span
                        className={`wx-badge ${agent.status === "ONLINE" ? "ok" : agent.status === "OFFLINE" ? "danger" : "neutral"}`}
                      >
                        {agent.status}
                      </span>
                    </div>
                    <span className="wx-faint wx-mono" style={{ fontSize: 10 }}>
                      {agent.appVersion ?? "版本未知"}
                    </span>
                  </div>
                  <div className={styles.devRow}>
                    <span className={styles.k}>位置</span>
                    <span className={styles.v}>{agent.location ?? "未标注"}</span>
                  </div>
                  <div className={styles.devRow}>
                    <span className={styles.k}>心跳</span>
                    <span className={styles.v}>{agent.lastSeenAt ? relativeTime(agent.lastSeenAt) : "从未上线"}</span>
                  </div>
                </div>
              ))
            )}
          </div>

          <div className={styles.strip} style={{ margin: "0 11px 11px" }}>
            <div className={styles.stripTx}>
              注册打印代理生成一次性 token
              <span>只显示一次，服务端只存哈希。</span>
            </div>
          </div>
          <div style={{ padding: "0 11px 11px", display: "flex", gap: 8, flexWrap: "wrap" }}>
            <input
              value={agentName}
              onChange={(event) => onName(event.target.value)}
              placeholder="代理名称"
              aria-label="代理名称"
              className="wx-input"
              style={{ maxWidth: 200 }}
            />
            <input
              value={agentLocation}
              onChange={(event) => onLocation(event.target.value)}
              placeholder="位置"
              aria-label="位置"
              className="wx-input"
              style={{ maxWidth: 120 }}
            />
            <button type="button" className="wx-btn primary small" disabled={busy} onClick={onRegister}>
              {busy ? "注册中…" : "注册代理"}
            </button>
          </div>
          {token ? (
            <div className={styles.tokenBox} style={{ margin: "0 11px 11px" }}>
              新 token 已生成，请在弹窗中复制。
            </div>
          ) : null}
        </section>

        <section className={styles.flat}>
          <div className={styles.flatHead}>
            <h3>打印机</h3>
            <span className="sub">{agents.reduce((sum, agent) => sum + agent.printers.length, 0)}</span>
            <span className="right">纸张、驱动、校准</span>
          </div>
          <div style={{ padding: "4px 11px 8px" }}>
            {agents.flatMap((agent) => agent.printers).length === 0 ? (
              <div className="wx-empty">
                <b>还没有上报打印机</b>
                <p>代理上线后会自动发现打印机。</p>
              </div>
            ) : (
              agents.flatMap((agent) =>
                agent.printers.map((printer) => (
                  <div className={styles.devBlock} key={printer.id}>
                    <div className={styles.spread}>
                      <div className={styles.row}>
                        <b style={{ fontSize: 12.5 }}>{printer.name}</b>
                        <span className="wx-tag">{printer.kind}</span>
                        <span
                          className={`wx-tag ${printer.status === "READY" ? "green" : printer.status === "NEEDS_ATTENTION" ? "amber" : ""}`}
                        >
                          {printer.status}
                        </span>
                      </div>
                      <span className="wx-faint" style={{ fontSize: 10.5 }}>
                        {agent.name} 驱动
                      </span>
                    </div>
                    <div className={styles.devRow}>
                      <span className={styles.k}>连接</span>
                      <span className={styles.v}>{printer.connection}</span>
                    </div>
                    <div className={styles.devRow}>
                      <span className={styles.k}>心跳</span>
                      <span className={styles.v}>{agent.lastSeenAt ? relativeTime(agent.lastSeenAt) : "从未上线"}</span>
                    </div>
                  </div>
                )),
              )
            )}
            <div className="wx-notice blue" style={{ marginTop: 6 }}>
              <span>热敏标签偏位先调校准再重打；试打不写业务状态、不占正式序号。</span>
            </div>
          </div>
        </section>
      </div>
    </div>
  );
}

function LogsTab({ logs }: { logs: PrintLogEntry[] }) {
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const selected = logs.find((log) => log.id === selectedId) ?? logs[0] ?? null;

  return (
    <div className={styles.pane}>
      <div className={`${styles.split} ${styles.splitDev}`}>
        <section className={styles.flat}>
          <div className={styles.flatHead}>
            <h3>任务事件</h3>
            <span className="sub">{selected?.id.slice(0, 12) ?? "—"}</span>
            <span className="right">入队 / 领取 / 开始 / 成功 / 失败 / 取消 / 重试</span>
          </div>
          <div style={{ padding: "6px 11px 8px" }}>
            {logs.length === 0 ? (
              <div className="wx-empty">
                <b>还没有打印记录</b>
                <p>每次打印都会留下：谁、何时、哪版、几份、结果。</p>
              </div>
            ) : (
              <div className="wx-timeline">
                {logs.map((log) => (
                  <button
                    type="button"
                    key={log.id}
                    className="wx-time-row"
                    style={{ width: "100%", textAlign: "left" }}
                    onClick={() => setSelectedId(log.id)}
                  >
                    <time>{timeOf(log.createdAt)}</time>
                    <span>
                      <span className="who">{PrintDocumentKindLabel[log.kind]}</span>{" "}
                      {log.boxNo ? `· ${log.boxNo} · ` : "· "}
                      {log.copies} 份 · {log.requestedBy}
                      {log.reprintReason ? ` · 补打：${log.reprintReason}` : ""}
                      {log.message ? ` · ${log.message}` : ""}
                    </span>
                    <span className="tail">{log.status}</span>
                  </button>
                ))}
              </div>
            )}
          </div>
        </section>

        <section className={styles.flat}>
          <div className={styles.flatHead}>
            <h3>任务详情</h3>
            <span className="right">记录不删除</span>
          </div>
          <div style={{ padding: "8px 11px 10px" }}>
            {selected ? (
              <>
                <div className="kv" style={{ gridTemplateColumns: "64px minmax(0,1fr)" }}>
                  <span className="k">任务</span>
                  <span className="v mono">{selected.id.slice(0, 12)}</span>
                  <span className="k">单据</span>
                  <span className="v">
                    {PrintDocumentKindLabel[selected.kind]} · {selected.documentId.slice(0, 12)}
                  </span>
                  <span className="k">格式</span>
                  <span className="v">
                    {selected.templateVersion ? `v${selected.templateVersion}` : "—"} · {selected.copies} 份
                  </span>
                  <span className="k">结果</span>
                  <span className="v">
                    <span className={STATUS_TONE[selected.status]}>{STATUS_LABEL[selected.status]}</span>
                  </span>
                </div>
                <div className="wx-notice red" style={{ marginTop: 8 }}>
                  <span>
                    失败原因取机器可读码：E_DRIVER_NOT_READY 驱动未就绪 / E_PAPER_JAM 卡纸 /
                    E_TEMPLATE_VAR 模板变量缺失。
                  </span>
                </div>
              </>
            ) : (
              <div className="wx-empty">
                <b>没有可查看的记录</b>
              </div>
            )}
          </div>
        </section>
      </div>
    </div>
  );
}
