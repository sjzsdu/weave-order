"use client";

import Link from "next/link";
import { Fragment, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useSearchParams } from "next/navigation";
import type {
  AgentConfirmationView,
  AgentMessageView,
  AgentSessionDetail,
  AgentSessionView,
  AgentToolCallView,
  IntentView,
  TeamInvite,
} from "@weave-order/schema";
import { triageApiError } from "@weave-order/core";
import { cn } from "@weave-order/ui";
import { useApi } from "@/providers";
import { relativeDayLabel, relativeTime } from "@/format";
import { openInbound } from "@/inbound-drawer";
import { capabilityLabel } from "@/capability-label";
import { agentToolLabel } from "@/agent-tool-label";
import { visibleSessions } from "@/xiaozhi-sessions";
import { lastUserTurnBefore } from "@/agent-turn-retry";
import styles from "@/xiaozhi.module.css";

/** 详情轮询间隔：与 C-004 的 SSE 快照节奏一致，先保证无头浏览器与弱网也能用。 */
const POLL_INTERVAL_MS = 5_000;

const TOOL_STATUS_TONE: Record<AgentToolCallView["status"], string | undefined> = {
  RUNNING: styles.dotRun,
  SUCCEEDED: styles.dot,
  FAILED: styles.dotFail,
  NEEDS_CONFIRMATION: styles.dotWait,
  REJECTED: styles.dotOff,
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

const CONFIRMATION_BADGE: Record<AgentConfirmationView["status"], string> = {
  PENDING: "warn",
  APPROVED: "ok",
  REJECTED: "danger",
  EXPIRED: "neutral",
  CANCELLED: "neutral",
};

/** 确认卡的对象类型也是内部标识，展示前翻成业务名字。 */
const CONFIRMATION_TARGET_LABEL: Record<string, string> = {
  CUSTOMER: "客户",
  SAMPLE: "样品",
  QUOTE: "报价",
  ORDER: "订单",
  SHIPMENT: "发货单",
  AGENT_SESSION: "会话",
};

/** 上下文槽位：只提供默认参数，不放大数据范围。 */
const CONTEXT_META: Record<string, { label: string; href?: (id: string) => string }> = {
  customerId: { label: "客户", href: (id) => `/panorama/customers/${encodeURIComponent(id)}` },
  sampleId: { label: "样品", href: (id) => `/panorama/samples/${encodeURIComponent(id)}` },
  orderId: { label: "订单", href: (id) => `/panorama/orders/${encodeURIComponent(id)}` },
  // 事项详情页已下线（WAN-421）：上下文只显示「事项」标签，不再给会弹回工作台的深链。
  itemId: { label: "事项" },
  quoteId: { label: "报价" },
};

const FIELD_SOURCE_LABEL: Record<string, string> = {
  bizcard: "名片",
  label: "标签",
  history: "历史",
  manual: "手填",
  llm: "小织读的",
};

const STARTERS: readonly { label: string; text: string }[] = [
  { label: "查客户近况", text: "查一下青禾服饰最近三个月的报价和回款" },
  { label: "起一版报价", text: "给青禾服饰报 32S 精梳棉 500 米的价格" },
  { label: "记一笔寄样", text: "给青禾服饰寄一份 A4 色卡，走顺丰" },
  { label: "看逾期应收", text: "列出所有逾期未回款的客户" },
];

function newRequestId(): string {
  return (
    globalThis.crypto?.randomUUID?.() ?? `${Date.now()}-${Math.random().toString(16).slice(2)}`
  );
}

/** 会话标题取自用户第一句话：比「新会话」好认，也避免列表堆满同名空会话。 */
function titleFromText(text: string): string {
  const clean = text.trim().replace(/\s+/g, " ");
  if (clean.length <= 24) return clean;
  return `${clean.slice(0, 24)}…`;
}

/** 未来的时间不能说成「X 分钟前」：到期、保留期都要正着数。 */
function untilTime(iso: string): string {
  const diff = new Date(iso).getTime() - Date.now();
  if (Number.isNaN(diff)) return iso;
  if (diff <= 0) return "已到期";
  const minutes = Math.round(diff / 60_000);
  if (minutes < 60) return `${minutes} 分钟后`;
  const hours = Math.round(minutes / 60);
  if (hours < 24) return `${hours} 小时后`;
  return `${Math.round(hours / 24)} 天后`;
}

/** 上下文只有业务 ID：露前 8 位便于核对，完整值留在 title 里。 */
function shortId(value: string): string {
  return value.length > 12 ? `${value.slice(0, 8)}…` : value;
}

/**
 * 小织面板（`/xiaozhi`，S-012）。
 *
 * 三栏 Agent 工作区：
 * - 左：本人会话列表（按最近活动排序）+ 最近说过的话；
 * - 中：对话流（消息、工具轨迹、理解卡、产物卡）+ 常驻输入框；
 * - 右：等你确认的确认卡、客户留言、会话上下文与工具目录。
 *
 * 首屏就能说话：没有会话时发第一句会自动建会话，标题取自这句话。
 * 会话按人隔离，归档后输入框禁用，但历史与确认卡仍可查看。
 */
export function XiaozhiPanel() {
  const api = useApi();
  const searchParams = useSearchParams();
  const compose = searchParams.get("compose") === "1";
  const inputRef = useRef<HTMLTextAreaElement | null>(null);
  const streamRef = useRef<HTMLDivElement | null>(null);
  /** 用户翻历史时别把视图拽回底部；停在底部附近才继续跟随。 */
  const stickRef = useRef(true);
  /** 「新建会话」只是清空对话区，第一次发送时才真正建会话。 */
  const draftingRef = useRef(false);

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
  const [notice, setNotice] = useState<string | null>(null);
  const [acting, setActing] = useState<string | null>(null);
  const [cards, setCards] = useState<AgentConfirmationView[]>([]);
  const [cardsError, setCardsError] = useState<string | null>(null);
  // 确认卡的待办人与转交目标是成员，不该让用户手输成员 ID（WAN-404 F01）。
  const [members, setMembers] = useState<TeamInvite[]>([]);
  const [memberError, setMemberError] = useState<string | null>(null);
  const [renaming, setRenaming] = useState(false);
  const [draftTitle, setDraftTitle] = useState("");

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

  /** 跨会话的「我的确认卡」：右栏待办以它为准，切会话也不会漏。 */
  const loadCards = useCallback(async () => {
    try {
      const next = await api.agentConfirmations();
      setCards(next);
      setCardsError(null);
    } catch (cause) {
      setCardsError(triageApiError(cause, "确认卡暂时读不出来").detail);
    }
  }, [api]);

  useEffect(() => {
    void loadCards();
  }, [loadCards]);

  const loadSessions = useCallback(
    async (nextStatus: "ACTIVE" | "ARCHIVED" = status) => {
      setLoading(true);
      try {
        const result = await api.agentSessions({ status: nextStatus });
        setSessions(result.sessions);
        setListError(null);
        setActiveId((current) => {
          if (current && result.sessions.some((session) => session.id === current)) return current;
          // 正在起草新会话时不要自动跳到旧会话。
          if (draftingRef.current) return null;
          return result.sessions[0]?.id ?? null;
        });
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

  useEffect(() => {
    setNotice(null);
    setActionError(null);
  }, [activeId]);

  // 新消息到达时滚到底部；用户自己翻过历史就保持原位。
  const messageCount = detail?.messages.length ?? 0;
  useEffect(() => {
    const node = streamRef.current;
    if (node && stickRef.current) node.scrollTop = node.scrollHeight;
  }, [messageCount, detail?.toolCalls.length, activeId, busy]);

  /** 「新建会话」= 清空中栏，第一句话发送时才建会话（不堆空会话）。 */
  const startNewDraft = () => {
    draftingRef.current = true;
    setActiveId(null);
    setDetail(null);
    setDetailError(null);
    setStatus("ACTIVE");
    setRenaming(false);
    setActionError(null);
    setNotice(null);
    stickRef.current = true;
    inputRef.current?.focus();
  };

  const selectSession = (sessionId: string) => {
    draftingRef.current = false;
    stickRef.current = true;
    setActiveId(sessionId);
    setDetail(null);
    setRenaming(false);
  };

  const send = async () => {
    const value = text.trim();
    if (!value || busy) return;
    setBusy(true);
    setActionError(null);
    setNotice(null);
    let sessionId = activeId;
    try {
      if (!sessionId) {
        const session = await api.createAgentSession({ title: titleFromText(value) });
        sessionId = session.id;
        draftingRef.current = false;
        setStatus("ACTIVE");
        setActiveId(session.id);
        setSessions((current) => [session, ...current.filter((item) => item.id !== session.id)]);
      }
      await api.sendAgentMessage(sessionId, {
        text: value,
        attachmentIds: [],
        clientRequestId: newRequestId(),
      });
      setText("");
      stickRef.current = true;
      await refreshDetail(sessionId);
      // 新建的会话一定属于「进行中」：当前可能停在已归档 tab，按 ACTIVE 重读。
      await loadSessions("ACTIVE");
      await loadCards();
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
    setNotice(null);
    const archiving = detail.session.status === "ACTIVE";
    try {
      await api.updateAgentSession(detail.session.id, { archived: archiving });
      setNotice(archiving ? "会话已归档，随时可以在这里恢复。" : "会话已恢复。");
      // 归档就停在「已归档」、恢复就回到「进行中」：视图与会话状态始终一致，
      // 不出现「归档了却还在进行中列表里、或者刚恢复又在已归档里」。
      const nextStatus = archiving ? "ARCHIVED" : "ACTIVE";
      setStatus(nextStatus);
      await loadSessions(nextStatus);
      await refreshDetail(detail.session.id);
    } catch (cause) {
      setActionError(triageApiError(cause, archiving ? "归档失败" : "恢复失败").detail);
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
    setNotice(null);
    try {
      if (decision === "approve") {
        await api.approveAgentConfirmation(card.id, { idempotencyKey: newRequestId() });
        setNotice("已批准，内核正在执行；结果会写回这条会话。");
      } else {
        await api.rejectAgentConfirmation(card.id, {
          reason: reason?.trim() || "不批准，请修改后再提交",
        });
        setNotice("已拒绝这张确认卡，参数可以改后再让小织来一次。");
      }
      await loadCards();
      if (activeId) await refreshDetail(activeId);
      await loadSessions();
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
    setNotice(null);
    try {
      await api.transferAgentConfirmation(card.id, { assigneeId });
      setNotice("已转交，这张卡不再出现在你的待办里。");
      await loadCards();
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
  const decidedCards = detail?.confirmations.filter((card) => card.status !== "PENDING") ?? [];
  const otherPendingCards =
    detail?.confirmations.filter(
      (card) => card.status === "PENDING" && !cards.some((mine) => mine.id === card.id),
    ) ?? [];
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

  const messageRows = useMemo(() => {
    let lastDay = "";
    return (detail?.messages ?? []).map((message) => {
      const day = relativeDayLabel(message.createdAt);
      const newDay = day !== lastDay;
      lastDay = day;
      return { message, day, newDay };
    });
  }, [detail?.messages]);

  const callsByMessage = useMemo(() => {
    const map = new Map<string, AgentToolCallView[]>();
    for (const call of detail?.toolCalls ?? []) {
      if (!call.messageId) continue;
      const list = map.get(call.messageId) ?? [];
      list.push(call);
      map.set(call.messageId, list);
    }
    return map;
  }, [detail?.toolCalls]);
  const detachedCalls = (detail?.toolCalls ?? []).filter((call) => !call.messageId);

  const contextEntries = detail?.session.context
    ? Object.entries(detail.session.context).filter(
        (entry): entry is [string, string] => typeof entry[1] === "string",
      )
    : [];
  const shownSessions = visibleSessions(sessions, activeId);
  const hiddenCount = sessions.length - shownSessions.length;
  const running = detail?.toolCalls.some((call) => call.status === "RUNNING") ?? false;

  const chatTitle = detail?.session.title ?? (activeId ? "正在读取会话…" : "新的对话");

  return (
    <div className={styles.page}>
      <header className="wx-pagehead">
        <div className="wx-ph-left">
          <div className="wx-eyebrow">小织 · 专属会话与确认卡</div>
          <div className="wx-title-row">
            <h1>小织</h1>
            {cards.length > 0 ? (
              <span className="wx-badge warn">{cards.length} 张确认卡待批准</span>
            ) : running ? (
              <span className="wx-badge info">小织正在执行</span>
            ) : null}
          </div>
          <div className="wx-ph-meta">
            <span>小织在值守，按你的权限办事，执行前先出确认卡</span>
            <span className="sep">·</span>
            <span>会话只属于你</span>
            {!loading && (
              <>
                <span className="sep">·</span>
                <span>{sessions.length} 个会话</span>
              </>
            )}
          </div>
        </div>
        <div className="wx-ph-actions">
          <button
            type="button"
            className="wx-btn ghost"
            onClick={() => openInbound({ mode: "enhance" })}
          >
            更多选项
          </button>
          <button type="button" className="wx-btn primary" onClick={startNewDraft} disabled={busy}>
            新建会话
          </button>
        </div>
      </header>

      {(notice || actionError) && (
        <div className={styles.notices}>
          {notice && <div className="wx-notice green">{notice}</div>}
          {actionError && <div className="wx-notice red">{actionError}</div>}
        </div>
      )}

      <div className={styles.workspace}>
        {/* ---------- 左栏：会话 ---------- */}
        <aside className={styles.rail}>
          <section className={cn("wx-card", styles.sessionCard)}>
            <div className="wx-card-head">
              <h2>会话</h2>
              <span className="right">{sessions.length}</span>
            </div>
            <div className={styles.seg}>
              {(["ACTIVE", "ARCHIVED"] as const).map((value) => (
                <button
                  key={value}
                  type="button"
                  onClick={() => setStatus(value)}
                  className={cn(styles.segBtn, status === value && styles.segBtnActive)}
                >
                  {value === "ACTIVE" ? "进行中" : "已归档"}
                </button>
              ))}
            </div>

            {listError && (
              <div className="wx-notice red" style={{ margin: "6px 10px" }}>
                会话列表暂时读不出来：{listError}
              </div>
            )}

            <div className={styles.sessionList}>
              {loading && sessions.length === 0 && <p className={styles.railHint}>正在读取会话…</p>}
              {!listError && !loading && shownSessions.length === 0 && (
                <p className={styles.railHint}>
                  {status === "ACTIVE"
                    ? "还没有会话。在中栏直接说一句，小织会自动开一个。"
                    : "没有已归档的会话。"}
                </p>
              )}
              {shownSessions.map((session) => (
                <button
                  key={session.id}
                  type="button"
                  onClick={() => selectSession(session.id)}
                  className={cn(styles.session, session.id === activeId && styles.sessionActive)}
                >
                  <span className={styles.sessionTitle}>{session.title}</span>
                  <span className={styles.sessionSub}>
                    <span>{relativeTime(session.lastActivityAt)}</span>
                    <span>{session.messageCount} 条</span>
                  </span>
                </button>
              ))}
            </div>

            {hiddenCount > 0 && (
              <p className={styles.railFoot}>已隐藏 {hiddenCount} 个还没有消息的会话</p>
            )}
          </section>
        </aside>

        {/* ---------- 中栏：对话 ---------- */}
        <section className={cn("wx-card", styles.chatCard)}>
          <header className={styles.chatHead}>
            <div className={styles.chatHeadMain}>
              {renaming && detail ? (
                <form
                  className={styles.renameForm}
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
                    aria-label="会话名称"
                    className={styles.renameInput}
                  />
                  <button
                    type="submit"
                    className="wx-btn tiny primary"
                    disabled={!draftTitle.trim()}
                  >
                    保存
                  </button>
                  <button type="button" className="wx-link-btn" onClick={() => setRenaming(false)}>
                    取消
                  </button>
                </form>
              ) : (
                <div className={styles.titleRow}>
                  <h2>{chatTitle}</h2>
                  {detail && (
                    <button
                      type="button"
                      className="wx-link-btn"
                      onClick={() => {
                        setDraftTitle(detail.session.title);
                        setRenaming(true);
                      }}
                    >
                      重命名
                    </button>
                  )}
                </div>
              )}
              <div className={styles.chatMeta}>
                {detail ? (
                  <>
                    <span>最近活动 {relativeTime(detail.session.lastActivityAt)}</span>
                    <span>·</span>
                    <span>已用 {detail.session.creditsUsed} 积分</span>
                    <span>·</span>
                    <span>
                      保留至 {new Date(detail.session.retentionUntil).toLocaleDateString("zh-CN")}
                    </span>
                  </>
                ) : (
                  <span>说一句就开工；标题取自你这句话，之后可以重命名</span>
                )}
              </div>
            </div>
            {detail && (
              <div className={styles.chatHeadActions}>
                <span className={cn("wx-badge", archived ? "neutral" : "ok")}>
                  {archived ? "已归档" : "进行中"}
                </span>
                <button
                  type="button"
                  onClick={() => void toggleArchive()}
                  disabled={acting === detail.session.id}
                  className="wx-link-btn"
                >
                  {archived ? "恢复会话" : "归档会话"}
                </button>
              </div>
            )}
          </header>

          {detailError && (
            <div className="wx-notice red" style={{ margin: "10px 16px 0" }}>
              这次会话暂时读不出来：{detailError}
            </div>
          )}

          <div
            ref={streamRef}
            className={styles.stream}
            onScroll={() => {
              const node = streamRef.current;
              if (!node) return;
              stickRef.current = node.scrollHeight - node.scrollTop - node.clientHeight < 80;
            }}
          >
            {!detail && activeId && !detailError && (
              <p className={styles.railHint} style={{ textAlign: "center" }}>
                正在读取会话…
              </p>
            )}

            {!detail && !activeId && (
              <Welcome
                onPick={(value) => {
                  setText(value);
                  inputRef.current?.focus();
                }}
              />
            )}

            {detail && detail.messages.length === 0 && (
              <Welcome
                onPick={(value) => {
                  setText(value);
                  inputRef.current?.focus();
                }}
              />
            )}

            {messageRows.map(({ message, day, newDay }) => (
              <Fragment key={message.id}>
                {newDay && <div className={styles.day}>{day}</div>}
                <MessageBubble
                  message={message}
                  intent={intentByMessage.get(message.id) ?? null}
                  toolCalls={callsByMessage.get(message.id)}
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
              </Fragment>
            ))}

            {detachedCalls.length > 0 && (
              <details className={styles.trace} style={{ display: "block" }}>
                <summary className={styles.traceLabel}>
                  其他工具调用（{detachedCalls.length}）
                </summary>
                <div style={{ display: "flex", flexWrap: "wrap", gap: 6, marginTop: 6 }}>
                  {detachedCalls.map((call) => (
                    <span
                      key={call.id}
                      className={cn(
                        styles.toolChip,
                        call.status === "FAILED" && styles.toolChipFailed,
                      )}
                    >
                      <span className={cn(styles.dot, TOOL_STATUS_TONE[call.status])} />
                      {agentToolLabel(call.toolKey)} · {TOOL_STATUS_LABEL[call.status]}
                    </span>
                  ))}
                </div>
              </details>
            )}

            {/* 等待回应时给一个明确的「在办」信号，别让用户盯着空白猜有没有发出去。 */}
            {busy && <TypingIndicator label="小织正在读你的话，马上回来…" />}
            {!busy && running && <TypingIndicator label="小织正在执行，完成后会写回这里…" />}
          </div>

          <div className={styles.composer}>
            {archived ? (
              <div className={styles.archiveNotice}>
                <span>会话已归档，恢复后才能继续发消息；历史与确认卡仍可查看。</span>
                <button
                  type="button"
                  className="wx-btn small secondary"
                  onClick={() => void toggleArchive()}
                >
                  恢复会话
                </button>
              </div>
            ) : (
              <div className={styles.composerBox}>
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
                  disabled={busy}
                  placeholder={
                    detail
                      ? "接着说，比如：数量改成 800 米，交期 12 月 20 日"
                      : "比如：给青禾服饰报 32S 精梳棉 500 米的价格"
                  }
                  className={styles.composerInput}
                />
                <div className={styles.composerFoot}>
                  <span>⌘/Ctrl + Enter 发送</span>
                  <span className={styles.composerCount}>{text.length}/4000</span>
                  <button
                    type="button"
                    className="wx-btn small primary"
                    onClick={() => void send()}
                    disabled={busy || !text.trim()}
                  >
                    {busy ? "正在发送…" : "发给小织"}
                  </button>
                </div>
              </div>
            )}
          </div>
        </section>

        {/* ---------- 右栏：待确认、收件箱、上下文与工具 ---------- */}
        <aside className={styles.rightRail}>
          {(cards.length > 0 || otherPendingCards.length > 0 || decidedCards.length > 0) && (
            <section className={cn("wx-card", styles.sideCard)}>
              <div className="wx-card-head">
                <h2>等你确认</h2>
                {cards.length > 0 ? (
                  <span className="wx-badge warn">{cards.length} 张</span>
                ) : (
                  <span className="right">当前无待办</span>
                )}
              </div>
              <div className="wx-card-body">
                {cardsError && <div className="wx-notice red">{cardsError}</div>}
                {cards.length === 0 && !cardsError && (
                  <p className={styles.capNote}>没有需要你批准的确认卡。</p>
                )}
                {cards.map((card) => (
                  <ConfirmationCard
                    key={card.id}
                    card={card}
                    busy={acting === card.id}
                    members={members}
                    memberError={memberError}
                    otherSession={Boolean(activeId) && card.sessionId !== activeId}
                    onApprove={() => void decide(card, "approve")}
                    onReject={(reason) => void decide(card, "reject", reason)}
                    onTransfer={(assigneeId) => void transfer(card, assigneeId)}
                  />
                ))}
                {otherPendingCards.length > 0 && (
                  <p className={styles.capNote} style={{ marginTop: 8 }}>
                    另有 {otherPendingCards.length} 张在这个会话里等待其他成员批准。
                  </p>
                )}
                {decidedCards.length > 0 && (
                  <details className={styles.decided}>
                    <summary>已处理（{decidedCards.length}）</summary>
                    <div className={styles.decidedList}>
                      {decidedCards.map((card) => (
                        <div key={card.id} className={styles.decidedRow}>
                          <span className={cn("wx-badge", CONFIRMATION_BADGE[card.status])}>
                            {CONFIRMATION_STATUS_LABEL[card.status]}
                          </span>
                          <span>{agentToolLabel(card.action)}</span>
                          {card.decidedAt && (
                            <span className="time">{relativeTime(card.decidedAt)}</span>
                          )}
                        </div>
                      ))}
                    </div>
                  </details>
                )}
              </div>
            </section>
          )}

          {detail && (
            <section className={cn("wx-card", styles.sideCard)}>
              <div className="wx-card-head">
                <h2>会话上下文</h2>
                <span className="right">
                  {contextEntries.length > 0 ? `已绑定 ${contextEntries.length}` : "未绑定"}
                </span>
              </div>
              <div className="wx-card-body">
                {contextEntries.length === 0 ? (
                  <p className={styles.capNote}>未指定客户或样品，小织只按你说的话做事。</p>
                ) : (
                  <>
                    {contextEntries.map(([key, value]) => {
                      const meta = CONTEXT_META[key];
                      // 报价详情挂在事项下：没有 itemId 只能显示编号，给不出深链。
                      const href =
                        key === "quoteId" && detail.session.context?.itemId
                          ? `/items/${encodeURIComponent(detail.session.context.itemId)}/quotes/${encodeURIComponent(value)}`
                          : meta?.href?.(value);
                      return (
                        <div key={key} className={styles.ctxRow}>
                          <span className={styles.ctxK}>{meta?.label ?? key}</span>
                          <span className={styles.ctxV} title={value}>
                            {shortId(value)}
                          </span>
                          {href && (
                            <Link href={href} className={styles.ctxLink}>
                              打开
                            </Link>
                          )}
                        </div>
                      );
                    })}
                    <p className={styles.capNote} style={{ marginTop: 8 }}>
                      绑定对象只提供默认参数，不放大数据范围。
                    </p>
                  </>
                )}
                <p className={styles.credits}>
                  本次会话已用 {detail.session.creditsUsed} 积分 · 保留至{" "}
                  {new Date(detail.session.retentionUntil).toLocaleDateString("zh-CN")}
                  <br />
                  会话仅创建人可读；确认卡可以转交，不复制。
                </p>
              </div>
            </section>
          )}
        </aside>
      </div>
    </div>
  );
}

/** 空对话：先给一句人话 + 几个贴合纺织生意的起手式。 */
function Welcome({ onPick }: { onPick: (text: string) => void }) {
  return (
    <div className={styles.welcome}>
      <span className={styles.welcomeMark} aria-hidden>
        织
      </span>
      <div>
        <b className={styles.welcomeTitle}>说一句，小织就开工</b>
        <p className={styles.welcomeText}>
          查客户、找样品、起报价草稿，都先用一句话说清。动手之前小织会先查资料、出确认卡，等你点头再执行。
        </p>
      </div>
      <div className={styles.starters}>
        {STARTERS.map((starter) => (
          <button
            key={starter.label}
            type="button"
            className={styles.starter}
            onClick={() => onPick(starter.text)}
          >
            {starter.label}
          </button>
        ))}
      </div>
      <p className={styles.welcomeHint}>点一个起手式会填进输入框，改成你的客户与规格再发送。</p>
    </div>
  );
}

function TypingIndicator({ label }: { label: string }) {
  return (
    <div className={styles.msg}>
      <span className={cn(styles.avatar, styles.avatarBot)} aria-hidden>
        织
      </span>
      <div className={styles.typing} role="status" aria-live="polite">
        <span className={styles.typingDots} aria-hidden>
          <i />
          <i />
          <i />
        </span>
        {label}
      </div>
    </div>
  );
}

function ToolTrace({ calls }: { calls: AgentToolCallView[] }) {
  if (calls.length === 0) return null;
  return (
    <div className={styles.trace}>
      <span className={styles.traceLabel}>工具轨迹</span>
      {calls.map((call) => (
        <span
          key={call.id}
          className={cn(styles.toolChip, call.status === "FAILED" && styles.toolChipFailed)}
          title={`${call.toolKey} · ${TOOL_STATUS_LABEL[call.status]}${
            call.errorCode ? ` · ${call.errorCode}` : ""
          }`}
        >
          <span className={cn(styles.dot, TOOL_STATUS_TONE[call.status])} />
          {agentToolLabel(call.toolKey)}
        </span>
      ))}
    </div>
  );
}

/** 导出供单测：失败回合的呈现与重试入口（WAN-383）。 */
export function MessageBubble({
  message,
  intent,
  toolCalls,
  busy,
  onCancel,
  onRetry,
  retrySource,
  onRetryTurn,
}: {
  message: AgentMessageView;
  intent: IntentView | null;
  /** 这条助手消息触发的工具调用：轨迹挂在消息下面，不另起一坨。 */
  toolCalls?: AgentToolCallView[];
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
    <div className={cn(styles.msg, mine && styles.msgUser)}>
      <span className={cn(styles.avatar, mine ? styles.avatarUser : styles.avatarBot)} aria-hidden>
        {mine ? "我" : "织"}
      </span>
      <div className={cn(styles.msgBody, mine && styles.msgBodyUser)}>
        <div
          className={cn(
            styles.bubble,
            failed ? styles.bubbleFailed : mine ? styles.bubbleUser : styles.bubbleBot,
          )}
        >
          {failed ? <p className={styles.failLabel}>这次没成功</p> : null}
          <p className={styles.bubbleText}>{message.content}</p>
          <p className={styles.meta}>
            <span>{relativeTime(message.createdAt)}</span>
            {intent ? <span>· {intent.statusLabel}</span> : null}
          </p>
          {failed && retrySource && onRetryTurn ? (
            <div className={styles.metaActions}>
              <span>原话还在，可以重试这一句。</span>
              <button type="button" onClick={() => onRetryTurn(retrySource)} disabled={busy}>
                重试
              </button>
            </div>
          ) : null}
          {intent && mine && (
            <div className={styles.metaActions}>
              {cancellable && (
                <button type="button" onClick={() => onCancel(intent)} disabled={busy}>
                  撤销
                </button>
              )}
              {(intent.status === "FAILED" || intent.status === "NEEDS_INPUT") && (
                <button type="button" onClick={() => onRetry(intent)} disabled={busy}>
                  重试
                </button>
              )}
              <Link href="/workbench#decisions">待你决定</Link>
            </div>
          )}
        </div>

        {!mine && <ToolTrace calls={toolCalls ?? []} />}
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

/** 理解卡 / 产物卡：把模型这次读到了什么、产出什么摊开给人看。 */
function IntentCard({ intent }: { intent: IntentView }) {
  const understanding = intent.understanding;
  return (
    <div className={styles.icard}>
      <div className={styles.icardHead}>
        <span className="wx-tag blue">理解卡</span>
        <b>{intent.statusLabel}</b>
        <span className={styles.icardRight}>
          {intent.executorState === "CONNECTED" ? "已接入" : "未接入"}
        </span>
      </div>
      <div className={styles.icardBody}>
        {intent.notice && <p className={styles.icardNotice}>{intent.notice}</p>}
        {intent.failureReason && <p className={styles.icardFail}>{intent.failureReason}</p>}

        {understanding && (
          <>
            <div className={styles.icardLine}>
              <span className="k">一句话解读</span>
              <span>{understanding.summary}</span>
            </div>
            {understanding.fields.length > 0 && (
              <div className={styles.slots}>
                {understanding.fields.slice(0, 6).map((field) => (
                  <div key={field.fieldName} className={styles.slot}>
                    <span className={styles.slotK}>{field.label}</span>
                    <span className={cn(styles.slotV, field.pending && styles.slotVPending)}>
                      {formatSlotValue(field.value)}
                    </span>
                    <span className={styles.slotSrc}>
                      {field.pending ? "待补" : (FIELD_SOURCE_LABEL[field.sourceKind] ?? "识别")}
                    </span>
                  </div>
                ))}
              </div>
            )}
            {understanding.pendingQuestions.length > 0 && (
              <p className={styles.icardPending}>
                待补：{understanding.pendingQuestions.join("；")}
              </p>
            )}
          </>
        )}

        {intent.draft && (
          <div className={styles.pcard}>
            <span className="wx-tag green">产物</span>
            <span className={styles.pcardTitle} title={intent.draft.title}>
              {intent.draft.title}
            </span>
            <Link
              className="wx-link-btn"
              href={`/approvals?id=${encodeURIComponent(intent.draft.id)}&kind=${intent.draft.kind}`}
            >
              去确认
            </Link>
          </div>
        )}
      </div>
    </div>
  );
}

function ConfirmationCard({
  card,
  busy,
  members,
  memberError,
  otherSession,
  onApprove,
  onReject,
  onTransfer,
}: {
  card: AgentConfirmationView;
  busy: boolean;
  members: TeamInvite[];
  memberError: string | null;
  /** 卡来自别的会话：在右栏也能处理，但要标出来免得用户以为是当前这轮的。 */
  otherSession: boolean;
  onApprove: () => void;
  onReject: (reason: string) => void;
  onTransfer: (assigneeId: string) => void;
}) {
  const [mode, setMode] = useState<"idle" | "reject" | "transfer">("idle");
  const [reason, setReason] = useState("不批准，请修改后再提交");
  const [assignee, setAssignee] = useState("");
  const assigneeName = members
    .find((item) => item.membershipId === card.assigneeId)
    ?.displayName?.trim();
  const memberOptions = members.map((item) => ({
    id: item.membershipId,
    label: item.displayName?.trim() || item.email,
  }));

  return (
    <div className={styles.confirmCard}>
      <div className={styles.confirmHead}>
        <span className="wx-tag amber">确认卡</span>
        <b title={card.action}>{agentToolLabel(card.action)}</b>
        <span className={cn("wx-badge", CONFIRMATION_BADGE[card.status])}>
          {CONFIRMATION_STATUS_LABEL[card.status]}
        </span>
      </div>
      <div className={styles.confirmBody}>
        {otherSession && <p className={styles.confirmSession}>来自其他会话</p>}
        <div className={styles.kvGrid}>
          <div className={styles.kv}>
            <span className="k">对象</span>
            <span className="v">
              {CONFIRMATION_TARGET_LABEL[card.targetType] ?? "业务记录"}
              {card.targetId ? ` · ${card.targetId.slice(0, 8)}` : ""}
            </span>
          </div>
          <div className={styles.kv}>
            <span className="k">所需能力</span>
            <span className="v" title={card.requiredCapability}>
              {capabilityLabel(card.requiredCapability)}
            </span>
          </div>
          <div className={styles.kv}>
            <span className="k">待办人</span>
            <span className="v">{assigneeName ?? (card.assigneeId ? "已指定成员" : "未指派")}</span>
          </div>
          <div className={styles.kv}>
            <span className="k">有效期</span>
            <span className="v">{untilTime(card.expiresAt)}</span>
          </div>
        </div>
        <p className={styles.confirmNote}>
          批准后由内核执行并写审计，同一件事不会重复执行；到期未处理自动失效。
        </p>

        {card.payload && (
          <details className={styles.payload}>
            <summary>查看原始数据（排障用）</summary>
            <pre>{JSON.stringify(card.payload, null, 2)}</pre>
          </details>
        )}

        {mode === "reject" && (
          <div className={styles.confirmForm}>
            <textarea
              value={reason}
              onChange={(event) => setReason(event.target.value)}
              rows={2}
              aria-label="拒绝原因"
              placeholder="拒绝原因"
            />
            <div className={styles.confirmFormRow}>
              <button
                type="button"
                className="wx-btn tiny primary"
                onClick={() => {
                  onReject(reason);
                  setMode("idle");
                }}
                disabled={busy}
              >
                确认拒绝
              </button>
              <button type="button" className="wx-link-btn" onClick={() => setMode("idle")}>
                取消
              </button>
            </div>
          </div>
        )}

        {mode === "transfer" && (
          <div className={styles.confirmForm}>
            {memberError ? (
              <p className={styles.icardFail}>{memberError}</p>
            ) : memberOptions.length === 0 ? (
              <p className={styles.capNote}>正在读取成员…</p>
            ) : (
              <select
                value={assignee}
                onChange={(event) => setAssignee(event.target.value)}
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
            <div className={styles.confirmFormRow}>
              <button
                type="button"
                className="wx-btn tiny primary"
                onClick={() => {
                  if (assignee.trim()) onTransfer(assignee.trim());
                  setMode("idle");
                }}
                disabled={busy || !assignee.trim()}
              >
                确认转交
              </button>
              <button type="button" className="wx-link-btn" onClick={() => setMode("idle")}>
                取消
              </button>
            </div>
          </div>
        )}

        {mode === "idle" && (
          <div className={styles.confirmFoot}>
            <button
              type="button"
              className="wx-btn tiny primary"
              onClick={onApprove}
              disabled={busy}
            >
              {busy ? "处理中…" : "批准并执行"}
            </button>
            <button
              type="button"
              className="wx-btn tiny secondary"
              onClick={() => setMode("transfer")}
            >
              转交
            </button>
            <button type="button" className="wx-btn tiny ghost" onClick={() => setMode("reject")}>
              拒绝
            </button>
          </div>
        )}
      </div>
    </div>
  );
}
