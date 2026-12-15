"use client";

import Link from "next/link";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useSearchParams } from "next/navigation";
import type {
  AgentConfirmationView,
  AgentMessageView,
  AgentSessionDetail,
  AgentSessionView,
  AgentToolCallView,
  IntentView,
  TeamInvite,
  ToolDescriptor,
} from "@weave-order/schema";
import { Badge, Button } from "@weave-order/ui";
import { triageApiError, useIntentChannel } from "@weave-order/core";
import { useApi } from "@/providers";
import { relativeTime } from "@/format";
import { InboxPanel } from "@/inbox-panel";
import { openInbound } from "@/inbound-drawer";
import { capabilityLabel } from "@/capability-label";
import { agentToolLabel } from "@/agent-tool-label";
import { groupRecentIntents, intentTitle, intentTone } from "@/xiaozhi-recent";
import { visibleSessions } from "@/xiaozhi-sessions";
import { lastUserTurnBefore } from "@/agent-turn-retry";

/** 详情轮询间隔：与 C-004 的 SSE 快照节奏一致，先保证无头浏览器与弱网也能用。 */
const POLL_INTERVAL_MS = 5_000;

const TOOL_STATUS_TONE: Record<
  AgentToolCallView["status"],
  "neutral" | "info" | "success" | "warning" | "danger"
> = {
  RUNNING: "info",
  SUCCEEDED: "success",
  FAILED: "danger",
  NEEDS_CONFIRMATION: "warning",
  REJECTED: "neutral",
};

const CONFIRMATION_TONE: Record<
  AgentConfirmationView["status"],
  "neutral" | "info" | "success" | "warning" | "danger"
> = {
  PENDING: "warning",
  APPROVED: "success",
  REJECTED: "danger",
  EXPIRED: "neutral",
  CANCELLED: "neutral",
};

const TOOL_STATUS_LABEL: Record<AgentToolCallView["status"], string> = {
  RUNNING: "执行中",
  SUCCEEDED: "已成功",
  FAILED: "失败",
  NEEDS_CONFIRMATION: "待确认",
  REJECTED: "已拒绝",
};

const CONFIRMATION_STATUS_LABEL: Record<AgentConfirmationView["status"], string> = {
  PENDING: "待批准",
  APPROVED: "已批准",
  REJECTED: "已拒绝",
  EXPIRED: "已过期",
  CANCELLED: "已撤回",
};

const WRITE_LEVEL_LABEL: Record<AgentToolCallView["writeLevel"], string> = {
  READ: "读取",
  DRAFT: "草稿",
  ACTION: "执行",
  TERMINAL: "终态",
};

/** 确认卡的对象类型也是内部标识，展示前翻成业务名字。 */
const CONFIRMATION_TARGET_LABEL: Record<string, string> = {
  CUSTOMER: "客户",
  SAMPLE: "样品",
  QUOTE: "报价",
  ORDER: "订单",
  SHIPMENT: "发货单",
};

function newRequestId(): string {
  return (
    globalThis.crypto?.randomUUID?.() ?? `${Date.now()}-${Math.random().toString(16).slice(2)}`
  );
}

/**
 * 小织面板（`/xiaozhi`，S-012）。
 *
 * 会话按人隔离：左侧只列当前账号自己的会话，右侧是消息流、工具轨迹与确认卡。
 * 客户留言收件箱固定在同一面板顶部；读失败与空态分开呈现。
 * 会话已归档时输入框禁用，但历史与确认卡仍可查看。
 */
export function XiaozhiPanel() {
  const api = useApi();
  const channel = useIntentChannel(api);
  const searchParams = useSearchParams();
  const compose = searchParams.get("compose") === "1";
  const inputRef = useRef<HTMLTextAreaElement | null>(null);
  const [expandedId, setExpandedId] = useState<string | null>(null);

  // 连点几次的同一句话合并成一条，用户不用猜哪条才是当前状态。
  const recent = groupRecentIntents(channel.items).slice(0, 10);

  const [status, setStatus] = useState<"ACTIVE" | "ARCHIVED">("ACTIVE");
  const [sessions, setSessions] = useState<AgentSessionView[]>([]);
  const [activeId, setActiveId] = useState<string | null>(null);
  const [detail, setDetail] = useState<AgentSessionDetail | null>(null);
  const [listError, setListError] = useState<string | null>(null);
  const [detailError, setDetailError] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [text, setText] = useState("");
  const [busy, setBusy] = useState(false);
  const [actionError, setActionError] = useState<string | null>(null);
  const [acting, setActing] = useState<string | null>(null);
  const [tools, setTools] = useState<ToolDescriptor[]>([]);
  const [toolError, setToolError] = useState<string | null>(null);
  // 确认卡的待办人与转交目标是成员，不该让用户手输成员 ID（WAN-404 F01）。
  const [members, setMembers] = useState<TeamInvite[]>([]);
  const [memberError, setMemberError] = useState<string | null>(null);
  const [renaming, setRenaming] = useState(false);
  const [draftTitle, setDraftTitle] = useState("");

  useEffect(() => {
    let stopped = false;
    api
      .agentTools()
      .then((next) => {
        if (!stopped) setTools(next);
      })
      .catch((cause) => {
        if (!stopped) setToolError(triageApiError(cause, "工具目录暂时读不出来").detail);
      });
    return () => {
      stopped = true;
    };
  }, [api]);

  useEffect(() => {
    let stopped = false;
    api
      .listTeam()
      .then((next) => {
        if (!stopped) setMembers(next);
      })
      .catch((cause) => {
        if (!stopped) setMemberError(triageApiError(cause, "成员列表暂时读不出来").detail);
      });
    return () => {
      stopped = true;
    };
  }, [api]);

  const loadSessions = useCallback(
    async (nextStatus: "ACTIVE" | "ARCHIVED" = status) => {
      setLoading(true);
      try {
        const result = await api.agentSessions({ status: nextStatus });
        setSessions(result.sessions);
        setListError(null);
        setActiveId((current) =>
          current && result.sessions.some((session) => session.id === current)
            ? current
            : (result.sessions[0]?.id ?? null),
        );
      } catch (cause) {
        setListError(triageApiError(cause, "会话列表暂时读不出来").detail);
      } finally {
        setLoading(false);
      }
    },
    [api, status],
  );

  useEffect(() => {
    void loadSessions();
  }, [loadSessions]);

  useEffect(() => {
    if (compose) inputRef.current?.focus();
  }, [compose]);

  const refreshDetail = useCallback(
    async (sessionId: string) => {
      try {
        const next = await api.agentSession(sessionId);
        setDetail(next);
        setDetailError(null);
      } catch (cause) {
        setDetailError(triageApiError(cause, "这次会话暂时读不出来").detail);
      }
    },
    [api],
  );

  useEffect(() => {
    if (!activeId) {
      setDetail(null);
      return;
    }
    let stopped = false;
    const load = async () => {
      try {
        const next = await api.agentSession(activeId);
        if (!stopped) {
          setDetail(next);
          setDetailError(null);
        }
      } catch (cause) {
        if (!stopped) setDetailError(triageApiError(cause, "这次会话暂时读不出来").detail);
      }
    };
    void load();
    const timer = setInterval(() => void load(), POLL_INTERVAL_MS);
    return () => {
      stopped = true;
      clearInterval(timer);
    };
  }, [api, activeId]);

  const createSession = async () => {
    setBusy(true);
    setActionError(null);
    try {
      const session = await api.createAgentSession({});
      setStatus("ACTIVE");
      setSessions((current) => [session, ...current.filter((item) => item.id !== session.id)]);
      setActiveId(session.id);
      inputRef.current?.focus();
    } catch (cause) {
      setActionError(triageApiError(cause, "新建会话失败").detail);
    } finally {
      setBusy(false);
    }
  };

  const send = async () => {
    const value = text.trim();
    if (!value || busy) return;
    let sessionId = activeId;
    setBusy(true);
    setActionError(null);
    try {
      if (!sessionId) {
        const session = await api.createAgentSession({});
        setSessions((current) => [session, ...current]);
        setActiveId(session.id);
        sessionId = session.id;
      }
      if (!sessionId) throw new Error("会话创建失败");
      await api.sendAgentMessage(sessionId, {
        text: value,
        attachmentIds: [],
        clientRequestId: newRequestId(),
      });
      setText("");
      await refreshDetail(sessionId);
      await loadSessions();
    } catch (cause) {
      setActionError(triageApiError(cause, "没发出去，请稍后再试").detail);
    } finally {
      setBusy(false);
    }
  };

  const toggleArchive = async () => {
    if (!detail) return;
    setActing(detail.session.id);
    setActionError(null);
    try {
      const archived = detail.session.status === "ACTIVE";
      await api.updateAgentSession(detail.session.id, { archived });
      await loadSessions();
      await refreshDetail(detail.session.id);
    } catch (cause) {
      setActionError(
        triageApiError(cause, detail.session.status === "ACTIVE" ? "归档失败" : "恢复失败").detail,
      );
    } finally {
      setActing(null);
    }
  };

  const decide = async (
    card: AgentConfirmationView,
    decision: "approve" | "reject",
    reason?: string,
  ) => {
    setActing(card.id);
    setActionError(null);
    try {
      if (decision === "approve") {
        await api.approveAgentConfirmation(card.id, { idempotencyKey: newRequestId() });
      } else {
        await api.rejectAgentConfirmation(card.id, {
          reason: reason?.trim() || "不批准，请修改后再提交",
        });
      }
      if (activeId) await refreshDetail(activeId);
    } catch (cause) {
      setActionError(
        triageApiError(cause, decision === "approve" ? "批准失败" : "拒绝失败").detail,
      );
    } finally {
      setActing(null);
    }
  };

  const transfer = async (card: AgentConfirmationView, assigneeId: string) => {
    setActing(card.id);
    setActionError(null);
    try {
      await api.transferAgentConfirmation(card.id, { assigneeId });
      if (activeId) await refreshDetail(activeId);
    } catch (cause) {
      setActionError(triageApiError(cause, "转交失败").detail);
    } finally {
      setActing(null);
    }
  };

  const rename = async () => {
    if (!detail) return;
    const title = draftTitle.trim();
    if (!title || title === detail.session.title) {
      setRenaming(false);
      return;
    }
    setActing(detail.session.id);
    setActionError(null);
    try {
      await api.updateAgentSession(detail.session.id, { title });
      await refreshDetail(detail.session.id);
      await loadSessions();
      setRenaming(false);
    } catch (cause) {
      setActionError(triageApiError(cause, "重命名失败").detail);
    } finally {
      setActing(null);
    }
  };

  /** 10 分钟内可撤销：只撤意图，不删消息；撤销后结果不再覆盖。 */
  const cancelIntent = async (intent: IntentView) => {
    setActing(intent.id);
    setActionError(null);
    try {
      await api.cancelIntent(intent.id);
      if (activeId) await refreshDetail(activeId);
    } catch (cause) {
      setActionError(triageApiError(cause, "撤销失败，可能已经超过可撤销时间").detail);
    } finally {
      setActing(null);
    }
  };

  /** 失败/待补时按原话重发；新幂等键保证这是一次新的理解。 */
  const retryIntent = async (intent: IntentView) => {
    if (!activeId) return;
    setActing(intent.id);
    setActionError(null);
    try {
      await api.sendAgentMessage(activeId, {
        text: intent.text,
        attachmentIds: intent.attachments,
        clientRequestId: newRequestId(),
      });
      await refreshDetail(activeId);
    } catch (cause) {
      setActionError(triageApiError(cause, "重试失败").detail);
    } finally {
      setActing(null);
    }
  };

  /**
   * 失败的助手回复没有意图可挂（真实模型这一路不建意图），
   * 所以按上一条用户原话重发：原话在，就还能再来一次（WAN-383）。
   */
  const retryTurn = async (source: { text: string; attachmentIds: string[] }) => {
    if (!activeId) return;
    setActing("retry-turn");
    setActionError(null);
    try {
      await api.sendAgentMessage(activeId, {
        text: source.text,
        attachmentIds: source.attachmentIds,
        clientRequestId: newRequestId(),
      });
      await refreshDetail(activeId);
    } catch (cause) {
      setActionError(triageApiError(cause, "重试失败").detail);
    } finally {
      setActing(null);
    }
  };

  const archived = detail?.session.status === "ARCHIVED";
  const pendingCards = detail?.confirmations.filter((card) => card.status === "PENDING") ?? [];
  const decidedCards = detail?.confirmations.filter((card) => card.status !== "PENDING") ?? [];
  const intentByMessage = new Map(
    (detail?.messages ?? [])
      .filter((message) => message.intentId)
      .map((message) => [
        message.id,
        detail?.intents.find((intent) => intent.id === message.intentId) ?? null,
      ]),
  );
  /**
   * 每条助手消息对应的「上一条用户原话」。
   * 失败回复没有意图可挂，重试就靠这份原话（WAN-383）。
   */
  const retrySourceByMessage = useMemo(
    () => lastUserTurnBefore(detail?.messages ?? []),
    [detail?.messages],
  );
  const contextLabels = detail?.session.context
    ? Object.entries(detail.session.context).filter(([, value]) => typeof value === "string")
    : [];
  const shownSessions = visibleSessions(sessions, activeId);

  return (
    <div className="mx-auto max-w-6xl space-y-5">
      <section className="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-line bg-surface px-4 py-3">
        <div className="flex items-center gap-2">
          <span
            aria-hidden
            className="flex h-9 w-9 items-center justify-center rounded-full bg-indigo-600 text-sm font-semibold text-white"
          >
            织
          </span>
          <div>
            <p className="text-sm font-semibold text-ink-900">小织在值守</p>
            <p className="mt-0.5 text-xs text-ink-500">
              会话只属于你；工具按能力挂载，执行前先出确认卡
            </p>
          </div>
        </div>
        <div className="flex items-center gap-3">
          <button
            type="button"
            className="text-xs text-ink-500 underline underline-offset-2"
            onClick={() => openInbound({ mode: "enhance" })}
          >
            更多选项
          </button>
          <Button variant="primary" onClick={() => void createSession()} disabled={busy}>
            新建会话
          </Button>
        </div>
      </section>

      <InboxPanel />

      <section className="rounded-lg border border-line bg-surface p-5">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h2 className="text-sm font-medium text-ink-700">最近说过的话</h2>
          {channel.isLoading && <span className="text-xs text-ink-400">正在读取…</span>}
        </div>

        {/* 读失败 ≠ 没有记录：失败时说「读不出来」，用户才知道可以重试。 */}
        {channel.listError && (
          <p className="mt-3 rounded-md border border-vermilion-600/30 bg-vermilion-600/10 px-3 py-2 text-sm text-vermilion-600">
            最近说过的话暂时读不出来：{channel.listError}
          </p>
        )}

        {!channel.listError && recent.length === 0 && !channel.isLoading && (
          <p className="mt-3 text-sm text-ink-400">
            还没有记录。上面说一句，小织做完的事会留在这里。
          </p>
        )}

        <ul className="mt-3 space-y-2">
          {recent.map(({ intent, count }) => {
            const expanded = expandedId === intent.id;
            return (
              <li key={intent.id} className="rounded-md border border-line">
                <button
                  type="button"
                  aria-expanded={expanded}
                  onClick={() => setExpandedId(expanded ? null : intent.id)}
                  className="flex w-full items-center justify-between gap-3 px-3 py-2 text-left"
                >
                  <span className="min-w-0">
                    <span className="block truncate text-sm text-ink-900">
                      {intentTitle(intent)}
                    </span>
                    <span className="mt-0.5 block text-xs text-ink-400">
                      {relativeTime(intent.createdAt)}
                      {count > 1 ? ` · ${count} 次` : ""}
                    </span>
                  </span>
                  <Badge tone={intentTone(intent)}>{intent.statusLabel}</Badge>
                </button>
                {expanded && (
                  <div className="border-t border-line px-3 py-2">
                    <p className="whitespace-pre-wrap text-sm text-ink-700">{intent.text}</p>
                    {intent.draft && (
                      <Link
                        href={`/approvals?id=${encodeURIComponent(intent.draft.id)}&kind=${intent.draft.kind}`}
                        className="mt-2 inline-block text-sm text-indigo-600 underline underline-offset-2"
                      >
                        去确认「{intent.draft.title}」
                      </Link>
                    )}
                  </div>
                )}
              </li>
            );
          })}
        </ul>
      </section>

      {actionError && (
        <p className="rounded-md border border-vermilion-600/30 bg-vermilion-600/10 px-3 py-2 text-sm text-vermilion-600">
          {actionError}
        </p>
      )}

      <div className="grid gap-4 lg:grid-cols-[16rem_minmax(0,1fr)]">
        <aside className="space-y-2 rounded-lg border border-line bg-surface p-3">
          <div className="flex items-center gap-1 rounded-md bg-paper/60 p-1">
            {(["ACTIVE", "ARCHIVED"] as const).map((value) => (
              <button
                key={value}
                type="button"
                onClick={() => setStatus(value)}
                className={`flex-1 rounded px-2 py-1 text-xs ${
                  status === value ? "bg-surface text-ink-900 shadow-sm" : "text-ink-500"
                }`}
              >
                {value === "ACTIVE" ? "进行中" : "已归档"}
              </button>
            ))}
          </div>

          {listError && (
            <p className="rounded-md border border-vermilion-600/30 bg-vermilion-600/10 px-2 py-1.5 text-xs text-vermilion-600">
              列表读不出来：{listError}
            </p>
          )}

          {!listError && !loading && shownSessions.length === 0 && (
            <p className="px-1 py-3 text-xs text-ink-400">
              {status === "ACTIVE" ? "还没有会话，点右上角新建。" : "没有已归档的会话。"}
            </p>
          )}

          {sessions.length > shownSessions.length && (
            <p className="px-1 pb-1 text-[11px] text-ink-400">
              已隐藏 {sessions.length - shownSessions.length} 个还没有消息的会话
            </p>
          )}

          <ul className="space-y-1">
            {shownSessions.map((session) => (
              <li key={session.id}>
                <button
                  type="button"
                  onClick={() => setActiveId(session.id)}
                  className={`w-full rounded-md px-2 py-2 text-left ${
                    session.id === activeId ? "bg-indigo-600/10" : "hover:bg-paper/60"
                  }`}
                >
                  <span className="block truncate text-sm text-ink-900">{session.title}</span>
                  <span className="mt-0.5 flex items-center justify-between gap-2 text-xs text-ink-400">
                    <span>{relativeTime(session.lastActivityAt)}</span>
                    <span>{session.messageCount} 条</span>
                  </span>
                </button>
              </li>
            ))}
          </ul>

          <div className="rounded-md border border-line bg-paper/30 p-2">
            <p className="text-xs font-medium text-ink-500">小织能做的事（{tools.length}）</p>
            {toolError ? (
              <p className="mt-1 text-[11px] text-vermilion-600">{toolError}</p>
            ) : (
              <ul className="mt-1 max-h-40 space-y-1 overflow-y-auto">
                {tools.map((tool) => (
                  <li key={tool.toolKey} className="text-[11px] leading-tight">
                    <span title={tool.toolKey}>{tool.label}</span>
                    <span className="ml-1 text-ink-400">{WRITE_LEVEL_LABEL[tool.writeLevel]}</span>
                    {(tool.writeLevel === "ACTION" || tool.writeLevel === "TERMINAL") && (
                      <span className="ml-1 text-amber-700">需确认</span>
                    )}
                  </li>
                ))}
              </ul>
            )}
          </div>
        </aside>

        <section className="flex min-h-[32rem] flex-col rounded-lg border border-line bg-surface">
          {detail ? (
            <>
              <header className="flex flex-wrap items-start justify-between gap-2 border-b border-line px-4 py-3">
                <div className="min-w-0">
                  {renaming ? (
                    <form
                      className="flex items-center gap-2"
                      onSubmit={(event) => {
                        event.preventDefault();
                        void rename();
                      }}
                    >
                      <input
                        autoFocus
                        value={draftTitle}
                        onChange={(event) => setDraftTitle(event.target.value)}
                        maxLength={80}
                        className="rounded border border-line bg-paper/40 px-2 py-1 text-sm"
                      />
                      <Button variant="primary" disabled={!draftTitle.trim()}>
                        保存
                      </Button>
                      <button
                        type="button"
                        className="text-xs text-ink-500 underline underline-offset-2"
                        onClick={() => setRenaming(false)}
                      >
                        取消
                      </button>
                    </form>
                  ) : (
                    <div className="flex items-center gap-2">
                      <h2 className="truncate text-sm font-medium text-ink-900">
                        {detail.session.title}
                      </h2>
                      <button
                        type="button"
                        className="text-xs text-ink-400 underline underline-offset-2"
                        onClick={() => {
                          setDraftTitle(detail.session.title);
                          setRenaming(true);
                        }}
                      >
                        重命名
                      </button>
                    </div>
                  )}
                  <p className="mt-0.5 text-xs text-ink-400">
                    最近活动 {relativeTime(detail.session.lastActivityAt)} · 已用{" "}
                    {detail.session.creditsUsed} 积分 · 保留至{" "}
                    {new Date(detail.session.retentionUntil).toLocaleDateString("zh-CN")}
                  </p>
                  <p className="mt-1 flex flex-wrap gap-1.5 text-[11px] text-ink-500">
                    {contextLabels.length === 0 ? (
                      <span>未指定客户或样品</span>
                    ) : (
                      contextLabels.map(([key, value]) => (
                        <span key={key} className="rounded bg-paper/70 px-1.5 py-0.5">
                          {key}: {formatSlotValue(value).slice(0, 8)}
                        </span>
                      ))
                    )}
                  </p>
                </div>
                <div className="flex items-center gap-2">
                  <Badge tone={detail.session.status === "ACTIVE" ? "success" : "neutral"}>
                    {detail.session.status === "ACTIVE" ? "进行中" : "已归档"}
                  </Badge>
                  <button
                    type="button"
                    onClick={() => void toggleArchive()}
                    disabled={acting === detail.session.id}
                    className="text-xs text-ink-500 underline underline-offset-2"
                  >
                    {archived ? "恢复会话" : "归档会话"}
                  </button>
                </div>
              </header>

              {detailError && (
                <p className="m-3 rounded-md border border-vermilion-600/30 bg-vermilion-600/10 px-3 py-2 text-sm text-vermilion-600">
                  这次会话暂时读不出来：{detailError}
                </p>
              )}

              <div className="flex-1 space-y-3 overflow-y-auto px-4 py-3">
                {detail.messages.length === 0 && (
                  <p className="text-sm text-ink-400">先说一句，小织会把它记在这次会话里。</p>
                )}
                {detail.messages.map((message) => (
                  <MessageBubble
                    key={message.id}
                    message={message}
                    intent={intentByMessage.get(message.id) ?? null}
                    busy={
                      acting === (intentByMessage.get(message.id)?.id ?? "") ||
                      (message.status === "FAILED" && acting === "retry-turn")
                    }
                    retrySource={retrySourceByMessage.get(message.id) ?? null}
                    onRetryTurn={(source) => {
                      void retryTurn(source);
                    }}
                    onCancel={(intent) => {
                      void cancelIntent(intent);
                    }}
                    onRetry={(intent) => {
                      void retryIntent(intent);
                    }}
                  />
                ))}

                {detail.toolCalls.length > 0 && (
                  <div className="rounded-md border border-line bg-paper/40 p-3">
                    <p className="text-xs font-medium text-ink-500">工具轨迹</p>
                    <ul className="mt-2 space-y-1.5">
                      {detail.toolCalls.map((call) => (
                        <li key={call.id} className="flex flex-wrap items-center gap-2 text-xs">
                          <Badge tone={TOOL_STATUS_TONE[call.status]}>
                            {TOOL_STATUS_LABEL[call.status]}
                          </Badge>
                          <span title={call.toolKey}>{agentToolLabel(call.toolKey)}</span>
                          <span className="text-ink-400">{WRITE_LEVEL_LABEL[call.writeLevel]}</span>
                          {call.errorCode && (
                            <span className="text-vermilion-600">{call.errorCode}</span>
                          )}
                          {call.draftRef && (
                            <span className="text-ink-500">
                              草稿 {call.draftRef.kind} · {call.draftRef.id.slice(0, 8)}
                            </span>
                          )}
                        </li>
                      ))}
                    </ul>
                  </div>
                )}

                {pendingCards.length > 0 && (
                  <div className="space-y-2">
                    <p className="text-xs font-medium text-ink-500">等你确认</p>
                    {pendingCards.map((card) => (
                      <ConfirmationCard
                        key={card.id}
                        card={card}
                        busy={acting === card.id}
                        members={members}
                        memberError={memberError}
                        onApprove={() => void decide(card, "approve")}
                        onReject={(reason) => void decide(card, "reject", reason)}
                        onTransfer={(assigneeId) => void transfer(card, assigneeId)}
                      />
                    ))}
                  </div>
                )}

                {decidedCards.length > 0 && (
                  <details className="rounded-md border border-line bg-paper/30 p-3">
                    <summary className="cursor-pointer text-xs font-medium text-ink-500">
                      已处理的确认卡（{decidedCards.length}）
                    </summary>
                    <ul className="mt-2 space-y-1.5">
                      {decidedCards.map((card) => (
                        <li key={card.id} className="flex flex-wrap items-center gap-2 text-xs">
                          <Badge tone={CONFIRMATION_TONE[card.status]}>
                            {CONFIRMATION_STATUS_LABEL[card.status]}
                          </Badge>
                          <span title={card.action}>{agentToolLabel(card.action)}</span>
                          <span className="text-ink-400" title={card.requiredCapability}>
                            {capabilityLabel(card.requiredCapability)}
                          </span>
                          {card.decidedAt && (
                            <span className="text-ink-400">{relativeTime(card.decidedAt)}</span>
                          )}
                        </li>
                      ))}
                    </ul>
                  </details>
                )}
              </div>

              <div className="border-t border-line p-3">
                <label htmlFor="xiaozhi-session-input" className="sr-only">
                  对小织说
                </label>
                <textarea
                  id="xiaozhi-session-input"
                  ref={inputRef}
                  value={text}
                  onChange={(event) => setText(event.target.value)}
                  onKeyDown={(event) => {
                    if ((event.metaKey || event.ctrlKey) && event.key === "Enter") {
                      event.preventDefault();
                      void send();
                    }
                  }}
                  rows={3}
                  maxLength={4000}
                  disabled={archived || busy}
                  placeholder={
                    archived
                      ? "会话已归档，恢复后才能继续发消息"
                      : "比如：给青禾服饰报 32S 精梳棉 500 米的价格"
                  }
                  className="w-full resize-y rounded-md border border-line bg-paper/40 px-3 py-2 text-sm text-ink-900 outline-none focus:border-indigo-600 disabled:opacity-60"
                />
                <div className="mt-2 flex flex-wrap items-center justify-between gap-2">
                  <span className="text-xs text-ink-400">⌘/Ctrl + Enter 发送</span>
                  <Button
                    variant="primary"
                    onClick={() => void send()}
                    disabled={archived || busy || !text.trim()}
                  >
                    {busy ? "正在发送…" : "发给小织"}
                  </Button>
                </div>
              </div>
            </>
          ) : (
            <div className="flex flex-1 flex-col items-center justify-center gap-2 p-8 text-center">
              <p className="text-sm text-ink-600">
                {loading ? "正在读取会话…" : "还没有选中的会话"}
              </p>
              <Button variant="primary" onClick={() => void createSession()} disabled={busy}>
                新建会话
              </Button>
            </div>
          )}
        </section>
      </div>
    </div>
  );
}

/** 导出供单测：失败回合的呈现与重试入口（WAN-383）。 */
export function MessageBubble({
  message,
  intent,
  busy,
  onCancel,
  onRetry,
  retrySource,
  onRetryTurn,
}: {
  message: AgentMessageView;
  intent: IntentView | null;
  busy: boolean;
  onCancel: (intent: IntentView) => void;
  onRetry: (intent: IntentView) => void;
  /** 这条失败回复对应的上一条用户原话：有就能重试（WAN-383）。 */
  retrySource?: { text: string; attachmentIds: string[] } | null;
  onRetryTurn?: (source: { text: string; attachmentIds: string[] }) => void;
}) {
  const mine = message.role === "user";
  // 失败回合：服务端写回 FAILED，读侧要说明原因并给重试，
  // 不能只留一句「模型服务暂时不可用」让人干瞪眼。
  const failed = message.status === "FAILED";
  const cancellable =
    intent?.cancellableUntil && new Date(intent.cancellableUntil).getTime() > Date.now();
  return (
    <div className={`flex ${mine ? "justify-end" : "justify-start"}`}>
      <div className={`max-w-[85%] space-y-2 ${mine ? "items-end" : "items-start"}`}>
        <div
          className={`rounded-lg px-3 py-2 text-sm ${
            failed
              ? "border border-vermilion-600/30 bg-vermilion-600/10 text-vermilion-600"
              : mine
                ? "bg-indigo-600 text-white"
                : "border border-line bg-paper/50 text-ink-800"
          }`}
        >
          {failed ? <p className="text-[11px] opacity-80">这次没成功</p> : null}
          <p className="whitespace-pre-wrap break-words">{message.content}</p>
          <p className={`mt-1 text-[11px] ${mine && !failed ? "text-indigo-100" : "text-ink-400"}`}>
            {relativeTime(message.createdAt)}
            {intent ? ` · ${intent.statusLabel}` : ""}
          </p>
          {failed && retrySource && onRetryTurn ? (
            <div className="mt-1 flex flex-wrap items-center gap-2 text-[11px]">
              <span>原话还在，可以重试这一句。</span>
              <button
                type="button"
                onClick={() => onRetryTurn(retrySource)}
                disabled={busy}
                className="underline underline-offset-2 disabled:opacity-50"
              >
                重试
              </button>
            </div>
          ) : null}
          {intent && mine && (
            <div
              className={`mt-1 flex flex-wrap gap-2 text-[11px] ${mine ? "text-indigo-100" : "text-ink-500"}`}
            >
              {cancellable && (
                <button
                  type="button"
                  onClick={() => onCancel(intent)}
                  disabled={busy}
                  className="underline underline-offset-2 disabled:opacity-50"
                >
                  撤销
                </button>
              )}
              {(intent.status === "FAILED" || intent.status === "NEEDS_INPUT") && (
                <button
                  type="button"
                  onClick={() => onRetry(intent)}
                  disabled={busy}
                  className="underline underline-offset-2 disabled:opacity-50"
                >
                  重试
                </button>
              )}
              <Link href="/workbench#decisions" className="underline underline-offset-2">
                待你决定
              </Link>
            </div>
          )}
        </div>

        {intent && <IntentCard intent={intent} />}
      </div>
    </div>
  );
}

function formatSlotValue(value: unknown): string {
  if (value === null || value === undefined || value === "") return "—";
  if (typeof value === "string") return value;
  if (typeof value === "number" || typeof value === "boolean") return String(value);
  if (typeof value === "object") return JSON.stringify(value);
  return "—";
}

const INTENT_TONE: Record<
  IntentView["status"],
  "neutral" | "info" | "success" | "warning" | "danger"
> = {
  QUEUED: "neutral",
  RUNNING: "info",
  SUCCEEDED: "success",
  NEEDS_INPUT: "warning",
  FAILED: "danger",
  CANCELLED: "neutral",
  TIMEOUT: "neutral",
};

/** 理解卡 / 产物卡：把模型这次读到了什么、产出什么摊开给人看。 */
function IntentCard({ intent }: { intent: IntentView }) {
  const understanding = intent.understanding;
  return (
    <div className="rounded-md border border-line bg-surface p-2.5 text-xs">
      <div className="flex flex-wrap items-center gap-2">
        <Badge tone={INTENT_TONE[intent.status]}>{intent.statusLabel}</Badge>
        <span className="text-ink-400">执行器 {intent.executorState}</span>
        {intent.cancellableUntil && new Date(intent.cancellableUntil).getTime() > Date.now() && (
          <span className="text-ink-400">可在 {relativeTime(intent.cancellableUntil)} 前撤销</span>
        )}
      </div>

      {intent.notice && <p className="mt-1 text-ink-600">{intent.notice}</p>}
      {intent.failureReason && <p className="mt-1 text-vermilion-600">{intent.failureReason}</p>}

      {understanding && (
        <div className="mt-2 space-y-1">
          <p className="font-medium text-ink-700">理解卡</p>
          <p className="text-ink-600">{understanding.summary}</p>
          {understanding.fields.length > 0 && (
            <ul className="space-y-0.5">
              {understanding.fields.slice(0, 8).map((field) => (
                <li key={field.fieldName} className="flex flex-wrap items-center gap-1.5">
                  <span className="text-ink-500">{field.label}</span>
                  <span className={field.pending ? "text-amber-700" : "text-ink-800"}>
                    {formatSlotValue(field.value)}
                  </span>
                  <span className="rounded bg-paper/70 px-1 text-[10px] text-ink-400">
                    {field.sourceKind}
                  </span>
                  {field.pending && <span className="text-[10px] text-amber-700">待补</span>}
                </li>
              ))}
            </ul>
          )}
          {understanding.pendingQuestions.length > 0 && (
            <p className="text-amber-700">待补：{understanding.pendingQuestions.join("；")}</p>
          )}
        </div>
      )}

      {intent.draft && (
        <div className="mt-2 rounded border border-line bg-paper/40 p-2">
          <p className="font-medium text-ink-700">产物卡</p>
          <p className="text-ink-600">
            {intent.draft.kind} · {intent.draft.title}
          </p>
        </div>
      )}
    </div>
  );
}

function ConfirmationCard({
  card,
  busy,
  members,
  memberError,
  onApprove,
  onReject,
  onTransfer,
}: {
  card: AgentConfirmationView;
  busy: boolean;
  members: TeamInvite[];
  memberError: string | null;
  onApprove: () => void;
  onReject: (reason: string) => void;
  onTransfer: (assigneeId: string) => void;
}) {
  const [mode, setMode] = useState<"idle" | "reject" | "transfer">("idle");
  const [reason, setReason] = useState("不批准，请修改后再提交");
  const [assignee, setAssignee] = useState("");
  const assigneeName = members.find((item) => item.membershipId === card.assigneeId)?.displayName?.trim();
  const memberOptions = members.map((item) => ({
    id: item.membershipId,
    label: item.displayName?.trim() || item.email,
  }));

  return (
    <div className="rounded-md border border-amber-600/40 bg-amber-600/5 p-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex flex-wrap items-center gap-2">
          <Badge tone="warning">待批准</Badge>
          <span className="text-sm text-ink-900" title={card.action}>
            {agentToolLabel(card.action)}
          </span>
          <span className="text-xs text-ink-500" title={card.requiredCapability}>
            需要 {capabilityLabel(card.requiredCapability)}
          </span>
        </div>
        <span className="text-xs text-ink-400">到期 {relativeTime(card.expiresAt)}</span>
      </div>

      <p className="mt-1 text-xs text-ink-500">
        对象 {CONFIRMATION_TARGET_LABEL[card.targetType] ?? "业务记录"}
        {card.targetId ? ` · ${card.targetId.slice(0, 8)}` : ""} · 待办{" "}
        {assigneeName ?? (card.assigneeId ? "已指定成员" : "未指派")}
      </p>

      {card.payload && (
        <details className="mt-2 text-[11px] text-ink-400">
          <summary className="cursor-pointer">查看原始数据（排障用）</summary>
          <pre className="mt-1 max-h-32 overflow-auto rounded bg-paper/70 p-2 text-ink-600">
            {JSON.stringify(card.payload, null, 2)}
          </pre>
        </details>
      )}

      {mode === "reject" && (
        <div className="mt-2 space-y-1">
          <textarea
            value={reason}
            onChange={(event) => setReason(event.target.value)}
            rows={2}
            className="w-full rounded border border-line bg-surface px-2 py-1 text-xs"
            placeholder="拒绝原因"
          />
          <div className="flex gap-2">
            <Button
              variant="primary"
              onClick={() => {
                onReject(reason);
                setMode("idle");
              }}
              disabled={busy}
            >
              确认拒绝
            </Button>
            <button
              type="button"
              className="text-xs text-ink-500 underline underline-offset-2"
              onClick={() => setMode("idle")}
            >
              取消
            </button>
          </div>
        </div>
      )}

      {mode === "transfer" && (
        <div className="mt-2 space-y-1">
          {memberError ? (
            <p className="text-[11px] text-vermilion-600">{memberError}</p>
          ) : memberOptions.length === 0 ? (
            <p className="text-[11px] text-ink-400">正在读取成员…</p>
          ) : (
            <select
              value={assignee}
              onChange={(event) => setAssignee(event.target.value)}
              className="w-full rounded border border-line bg-surface px-2 py-1 text-xs"
              aria-label="转交给谁"
            >
              <option value="">选择成员</option>
              {memberOptions.map((option) => (
                <option key={option.id} value={option.id}>
                  {option.label}
                </option>
              ))}
            </select>
          )}
          <div className="flex gap-2">
            <Button
              variant="primary"
              onClick={() => {
                if (assignee.trim()) onTransfer(assignee.trim());
                setMode("idle");
              }}
              disabled={busy || !assignee.trim()}
            >
              确认转交
            </Button>
            <button
              type="button"
              className="text-xs text-ink-500 underline underline-offset-2"
              onClick={() => setMode("idle")}
            >
              取消
            </button>
          </div>
        </div>
      )}

      {mode === "idle" && (
        <div className="mt-2 flex flex-wrap gap-3">
          <Button variant="primary" onClick={onApprove} disabled={busy}>
            {busy ? "处理中…" : "批准并执行"}
          </Button>
          <button
            type="button"
            className="text-xs text-ink-600 underline underline-offset-2"
            onClick={() => setMode("reject")}
          >
            拒绝
          </button>
          <button
            type="button"
            className="text-xs text-ink-600 underline underline-offset-2"
            onClick={() => setMode("transfer")}
          >
            转交
          </button>
        </div>
      )}
    </div>
  );
}
