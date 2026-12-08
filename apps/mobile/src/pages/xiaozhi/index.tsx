import { Image, Text, Textarea, View } from "@tarojs/components";
import Taro, { useRouter } from "@tarojs/taro";
import { useCallback, useEffect, useRef, useState } from "react";
import type {
  AgentConfirmationView,
  AgentMessageView,
  AgentSessionAttachmentView,
  AgentSessionDetail,
  AgentSessionView,
  IntentView,
} from "@weave-order/schema";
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
import { relativeTime } from "../../lib/format";
import { compressImage, uploadInboundFile, uploadInboundImage } from "../../lib/media";
import { useVoiceNote } from "../../lib/recorder";
import { api, IS_H5, IS_WEAPP } from "../../lib/runtime";

/** 与 `MEDIA_MAX_BYTES` 一致：PDF 不压缩，超过这个体积直接提示用户。 */
const MAX_ATTACHMENT_BYTES = 10 * 1024 * 1024;

interface PendingAttachment {
  id: string;
  preview: string;
  kind: "image" | "pdf";
  name: string;
}

interface PreviewAttachment {
  url: string;
  kind: "image" | "pdf";
  name?: string;
}

const POLL_INTERVAL_MS = 5_000;

function formatSlotValue(value: unknown): string {
  if (value === null || value === undefined || value === "") return "—";
  if (typeof value === "string") return value;
  if (typeof value === "number" || typeof value === "boolean") return String(value);
  if (typeof value === "object") return JSON.stringify(value);
  return "—";
}

function newRequestId(): string {
  return (
    globalThis.crypto?.randomUUID?.() ?? `${Date.now()}-${Math.random().toString(16).slice(2)}`
  );
}

function messageOf(cause: unknown, fallback: string): string {
  return cause instanceof Error && cause.message ? cause.message : fallback;
}

/**
 * 移动端小织（module 12 §1）。
 *
 * 与桌面 `/xiaozhi` 共用同一份会话、消息、工具轨迹与确认卡；
 * 移动端只做输入与审批，不复算金额，也不在本地伪造助手回复。
 */
export default function XiaozhiPage() {
  const router = useRouter();
  const prompt = router.params.prompt ? decodeURIComponent(router.params.prompt) : "";
  const entrySessionId = router.params.sessionId
    ? decodeURIComponent(router.params.sessionId)
    : null;

  const [sessions, setSessions] = useState<AgentSessionView[]>([]);
  const [detail, setDetail] = useState<AgentSessionDetail | null>(null);
  const [activeId, setActiveId] = useState<string | null>(entrySessionId);
  const [text, setText] = useState("");
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [attachments, setAttachments] = useState<AgentSessionAttachmentView[]>([]);
  const [pending, setPending] = useState<PendingAttachment[]>([]);
  const [previews, setPreviews] = useState<Record<string, PreviewAttachment>>({});
  const [attaching, setAttaching] = useState(false);
  const voice = useVoiceNote();
  const actedRef = useRef(false);
  /** Web Speech 会多次给累计文本；只追加新增部分，避免同一句话被重复贴进输入框。 */
  const appendedTranscript = useRef("");

  const loadList = useCallback(async () => {
    const result = await api.agentSessions({ status: "ACTIVE" });
    setSessions(result.sessions);
    return result.sessions;
  }, []);

  const createSession = useCallback(async () => {
    const session = await api.createAgentSession({});
    setSessions((current) => [session, ...current.filter((item) => item.id !== session.id)]);
    setActiveId(session.id);
    return session;
  }, []);

  useEffect(() => {
    let stopped = false;
    const boot = async () => {
      setLoading(true);
      try {
        const list = await loadList();
        if (stopped) return;
        let sessionId = entrySessionId ?? list[0]?.id ?? null;
        if (!sessionId) {
          const created = await createSession();
          if (stopped) return;
          sessionId = created.id;
        }
        if (!entrySessionId) setActiveId(sessionId);
        if (prompt) {
          await api.sendAgentMessage(sessionId, {
            text: prompt,
            attachmentIds: [],
            clientRequestId: newRequestId(),
          });
        }
        const next = await api.agentSession(sessionId);
        if (!stopped) {
          setDetail(next);
          setError(null);
        }
      } catch (cause) {
        if (!stopped) setError(messageOf(cause, "小织暂时连不上"));
      } finally {
        if (!stopped) setLoading(false);
      }
    };
    if (!actedRef.current) {
      actedRef.current = true;
      void boot();
    }
    return () => {
      stopped = true;
    };
  }, [createSession, entrySessionId, loadList, prompt]);

  useEffect(() => {
    if (!activeId) return;
    let stopped = false;
    const load = async () => {
      try {
        const next = await api.agentSession(activeId);
        const files = await api.agentSessionAttachments(activeId).catch(() => null);
        if (!stopped) {
          setDetail(next);
          if (files) setAttachments(files);
          setError(null);
        }
      } catch (cause) {
        if (!stopped) setError(messageOf(cause, "这次会话暂时读不出来"));
      }
    };
    void load();
    const timer = setInterval(() => void load(), POLL_INTERVAL_MS);
    return () => {
      stopped = true;
      clearInterval(timer);
    };
  }, [activeId]);

  // 语音转写只追加到输入框，不覆盖用户已输入的内容；小程序未接 ASR 时保持文字入口。
  useEffect(() => {
    if (!voice.transcript) {
      appendedTranscript.current = "";
      return;
    }
    if (voice.transcript === appendedTranscript.current) return;
    const previous = appendedTranscript.current;
    const delta = voice.transcript.startsWith(previous)
      ? voice.transcript.slice(previous.length)
      : voice.transcript;
    appendedTranscript.current = voice.transcript;
    if (!delta.trim()) return;
    setText((current) => (current.trim() ? `${current} ${delta.trim()}` : delta.trim()));
  }, [voice.transcript]);

  const refresh = async () => {
    if (!activeId) return;
    const next = await api.agentSession(activeId);
    setDetail(next);
    const files = await api.agentSessionAttachments(activeId).catch(() => null);
    if (files) setAttachments(files);
    await loadList();
  };

  /** 拍照进会话：直传对象存储 → 登记 sources → 发消息时只带附件 ID。 */
  const attachPhoto = async (source: "camera" | "album") => {
    if (attaching) return;
    setAttaching(true);
    setError(null);
    try {
      let sessionId = activeId;
      if (!sessionId) {
        const created = await createSession();
        sessionId = created.id;
      }
      const picked = await Taro.chooseImage({
        count: 1,
        sizeType: ["original", "compressed"],
        sourceType: [source],
      });
      const path = picked.tempFilePaths[0];
      if (!path) return;
      const compressed = await compressImage(path);
      if (compressed.byteSize > 1024 * 1024) {
        setError("压缩后仍超过 1MB，请换一张或裁剪后重试。");
        return;
      }
      const uploaded = await uploadInboundImage(compressed, api);
      const registered = await api.registerAgentAttachments(sessionId, {
        attachments: [
          {
            objectKey: uploaded.objectKey,
            mimeType: compressed.mimeType,
            byteSize: compressed.byteSize,
          },
        ],
      });
      const id = registered.attachmentIds[0];
      if (!id) {
        setError("附件登记失败，请重试");
        return;
      }
      setPreviews((current) => ({
        ...current,
        [id]: { url: compressed.path, kind: "image" },
      }));
      setPending((current) => [
        ...current,
        { id, preview: compressed.path, kind: "image", name: "照片" },
      ]);
    } catch (cause) {
      if (!(cause instanceof Error && /cancel/i.test(cause.message))) {
        setError(messageOf(cause, "图片上传失败，请重试"));
      }
    } finally {
      setAttaching(false);
    }
  };

  /** PDF 进会话：小程序走文件选择，H5 走 `<input type=file>`，App 暂不支持。 */
  const attachDocument = async () => {
    if (attaching) return;
    setAttaching(true);
    setError(null);
    try {
      let picked: { path: string; byteSize: number; name: string; blob?: Blob } | null = null;
      if (IS_WEAPP) {
        const result = await Taro.chooseMessageFile({ count: 1, type: "file", extension: ["pdf"] });
        const file = result.tempFiles[0];
        if (file) picked = { path: file.path, byteSize: file.size, name: file.name };
      } else if (IS_H5) {
        const file = await new Promise<File | null>((resolve) => {
          const input = document.createElement("input");
          input.type = "file";
          input.accept = "application/pdf";
          input.onchange = () => resolve(input.files?.[0] ?? null);
          input.click();
        });
        if (file) {
          picked = {
            path: URL.createObjectURL(file),
            byteSize: file.size,
            name: file.name,
            blob: file,
          };
        }
      } else {
        setError("当前端暂不支持添加 PDF，请用小程序或网页上传。");
        return;
      }
      if (!picked) return;
      if (picked.byteSize > MAX_ATTACHMENT_BYTES) {
        setError("PDF 超过 10MB，请拆分或压缩后重试。");
        return;
      }
      let sessionId = activeId;
      if (!sessionId) {
        const created = await createSession();
        sessionId = created.id;
      }
      const uploaded = await uploadInboundFile(
        {
          path: picked.path,
          byteSize: picked.byteSize,
          mimeType: "application/pdf",
          ...(picked.blob ? { blob: picked.blob } : {}),
        },
        api,
      );
      const registered = await api.registerAgentAttachments(sessionId, {
        attachments: [
          {
            objectKey: uploaded.objectKey,
            mimeType: "application/pdf",
            byteSize: picked.byteSize,
          },
        ],
      });
      const id = registered.attachmentIds[0];
      if (!id) {
        setError("附件登记失败，请重试");
        return;
      }
      setPreviews((current) => ({
        ...current,
        [id]: { url: picked.path, kind: "pdf", name: picked.name },
      }));
      setPending((current) => [
        ...current,
        { id, preview: picked.path, kind: "pdf", name: picked.name },
      ]);
    } catch (cause) {
      if (!(cause instanceof Error && /cancel/i.test(cause.message))) {
        setError(messageOf(cause, "PDF 上传失败，请重试"));
      }
    } finally {
      setAttaching(false);
    }
  };

  const send = async () => {
    const value = text.trim();
    // 纯附件也可以发：模型会直接看图/文件，不需要用户编占位文字。
    if ((!value && pending.length === 0) || busy) return;
    setBusy(true);
    setError(null);
    try {
      let sessionId = activeId;
      if (!sessionId) {
        const created = await createSession();
        sessionId = created.id;
      }
      await api.sendAgentMessage(sessionId, {
        text: value,
        attachmentIds: pending.map((item) => item.id),
        clientRequestId: newRequestId(),
      });
      setText("");
      setPending([]);
      voice.reset();
      await refresh();
    } catch (cause) {
      setError(messageOf(cause, "没发出去，请稍后再试"));
    } finally {
      setBusy(false);
    }
  };

  const decide = async (card: AgentConfirmationView, approve: boolean) => {
    setBusy(true);
    setError(null);
    try {
      if (approve) {
        await api.approveAgentConfirmation(card.id, { idempotencyKey: newRequestId() });
      } else {
        await api.rejectAgentConfirmation(card.id, { reason: "不批准，请修改后再提交" });
      }
      await refresh();
      await Taro.showToast({ title: approve ? "已批准" : "已拒绝", icon: "success" });
    } catch (cause) {
      setError(messageOf(cause, approve ? "批准失败" : "拒绝失败"));
    } finally {
      setBusy(false);
    }
  };

  const openSession = async (sessionId: string) => {
    setActiveId(sessionId);
    setPending([]);
    voice.reset();
    setLoading(true);
    try {
      setDetail(await api.agentSession(sessionId));
      setError(null);
    } catch (cause) {
      setError(messageOf(cause, "这次会话暂时读不出来"));
    } finally {
      setLoading(false);
    }
  };

  const pendingCards = detail?.confirmations.filter((card) => card.status === "PENDING") ?? [];
  const intentOf = (message: AgentMessageView): IntentView | null =>
    detail?.intents.find((intent) => intent.id === message.intentId) ?? null;

  return (
    <Page>
      <NavBar title="小织" subtitle="人拍板，小织起稿；执行前先出确认卡" />

      {error && <View className="footnote">{error}</View>}

      {sessions.length > 1 && (
        <>
          <SectionTitle title="最近会话" hint="继续之前的对话" />
          <View style={{ display: "flex", gap: 8, overflowX: "auto", paddingBottom: 8 }}>
            {sessions.slice(0, 6).map((session) => (
              <View
                key={session.id}
                onClick={() => void openSession(session.id)}
                style={{
                  flex: "0 0 auto",
                  maxWidth: 180,
                  border: "1px solid #e3e3df",
                  borderRadius: 8,
                  padding: "8px 10px",
                  background: session.id === activeId ? "#eef7f3" : "#fff",
                }}
              >
                <Text style={{ fontSize: 13, color: "#1f2937" }}>
                  {session.title.length > 14 ? `${session.title.slice(0, 14)}…` : session.title}
                </Text>
                <View style={{ marginTop: 2, fontSize: 11, color: "#8a8f98" }}>
                  {relativeTime(session.lastActivityAt)} · {session.messageCount} 条
                </View>
              </View>
            ))}
          </View>
        </>
      )}

      {loading && !detail ? (
        <Loading label="正在读取会话…" />
      ) : !detail ? (
        <EmptyState
          title="还没有会话"
          desc="说一句要办的事，小织会记在这里。"
          action={<Button onClick={() => void createSession()}>新建会话</Button>}
        />
      ) : (
        <>
          <Card>
            <View style={{ display: "flex", justifyContent: "space-between", gap: 8 }}>
              <View style={{ minWidth: 0 }}>
                <Text style={{ fontSize: 15, fontWeight: 600, color: "#1f2937" }}>
                  {detail.session.title}
                </Text>
                <View style={{ marginTop: 2, fontSize: 11, color: "#8a8f98" }}>
                  最近活动 {relativeTime(detail.session.lastActivityAt)} ·{" "}
                  {detail.session.creditsUsed} 积分
                </View>
              </View>
              <Badge tone={detail.session.status === "ACTIVE" ? "accent" : "neutral"}>
                {detail.session.status === "ACTIVE" ? "进行中" : "已归档"}
              </Badge>
            </View>
          </Card>

          <View style={{ display: "flex", flexDirection: "column", gap: 10, padding: "10px 0" }}>
            {detail.messages.length === 0 && (
              <View className="footnote">先说一句，小织会把它记在这次会话里。</View>
            )}
            {detail.messages.map((message) => {
              const mine = message.role === "user";
              const intent = intentOf(message);
              return (
                <View
                  key={message.id}
                  style={{
                    display: "flex",
                    justifyContent: mine ? "flex-end" : "flex-start",
                  }}
                >
                  <View style={{ maxWidth: "88%" }}>
                    <View
                      style={{
                        borderRadius: 10,
                        padding: "9px 11px",
                        background: mine ? "#1f6f5c" : "#f2f2ef",
                        color: mine ? "#fff" : "#1f2937",
                        fontSize: 14,
                        lineHeight: 1.45,
                      }}
                    >
                      <Text>{message.content || "（附件）"}</Text>
                      {message.attachmentIds.length > 0 && (
                        <View style={{ display: "flex", flexWrap: "wrap", gap: 6, marginTop: 6 }}>
                          {message.attachmentIds.map((attachmentId) => {
                            const preview = previews[attachmentId];
                            const stored = attachments.find((item) => item.id === attachmentId);
                            const isPdf =
                              preview?.kind === "pdf" || stored?.mimeType === "application/pdf";
                            if (isPdf) {
                              return (
                                <View
                                  key={attachmentId}
                                  style={{
                                    fontSize: 11,
                                    padding: "6px 8px",
                                    borderRadius: 6,
                                    background: mine ? "rgba(255,255,255,0.16)" : "#e7e7e2",
                                    color: mine ? "#fff" : "#374151",
                                  }}
                                >
                                  PDF 附件{preview?.name ? ` · ${preview.name}` : ""}
                                </View>
                              );
                            }
                            const src = preview?.url ?? stored?.url;
                            return src ? (
                              <Image
                                key={attachmentId}
                                src={src}
                                mode="aspectFill"
                                style={{ width: 120, height: 120, borderRadius: 8 }}
                              />
                            ) : (
                              <View
                                key={attachmentId}
                                style={{ fontSize: 11, opacity: 0.8, padding: "4px 0" }}
                              >
                                图片附件
                              </View>
                            );
                          })}
                        </View>
                      )}
                      <View
                        style={{
                          marginTop: 4,
                          fontSize: 11,
                          color: mine ? "#d6ece4" : "#8a8f98",
                        }}
                      >
                        {relativeTime(message.createdAt)}
                        {intent ? ` · ${intent.statusLabel}` : ""}
                      </View>
                    </View>
                    {intent && <IntentCard intent={intent} />}
                  </View>
                </View>
              );
            })}
          </View>

          {detail.toolCalls.length > 0 && (
            <Card>
              <View style={{ fontSize: 12, color: "#6b7280", marginBottom: 6 }}>工具轨迹</View>
              {detail.toolCalls.map((call) => (
                <View
                  key={call.id}
                  style={{
                    display: "flex",
                    flexWrap: "wrap",
                    gap: 8,
                    fontSize: 12,
                    padding: "3px 0",
                  }}
                >
                  <Badge
                    tone={
                      call.status === "SUCCEEDED"
                        ? "accent"
                        : call.status === "FAILED"
                          ? "danger"
                          : "warn"
                    }
                  >
                    {call.status === "SUCCEEDED"
                      ? "已成功"
                      : call.status === "FAILED"
                        ? "失败"
                        : call.status}
                  </Badge>
                  <Text style={{ fontFamily: "monospace", color: "#374151" }}>{call.toolKey}</Text>
                  {call.errorCode && <Text style={{ color: "#b42318" }}>{call.errorCode}</Text>}
                </View>
              ))}
            </Card>
          )}

          {pendingCards.length > 0 && (
            <>
              <SectionTitle title="等你确认" hint="执行类动作由你拍板" />
              {pendingCards.map((card) => (
                <Card key={card.id} style={{ borderColor: "#d9a441" }}>
                  <View style={{ display: "flex", justifyContent: "space-between", gap: 8 }}>
                    <Text style={{ fontFamily: "monospace", fontSize: 13 }}>{card.action}</Text>
                    <Badge tone="warn">待批准</Badge>
                  </View>
                  <View style={{ marginTop: 4, fontSize: 12, color: "#6b7280" }}>
                    需要 {card.requiredCapability} · 到期 {relativeTime(card.expiresAt)}
                  </View>
                  {card.payload !== null && (
                    <View
                      style={{
                        marginTop: 6,
                        padding: 8,
                        background: "#faf8f2",
                        borderRadius: 6,
                        fontSize: 11,
                        color: "#6b7280",
                      }}
                    >
                      <Text>{JSON.stringify(card.payload).slice(0, 300)}</Text>
                    </View>
                  )}
                  <View style={{ display: "flex", gap: 10, marginTop: 10 }}>
                    <Button onClick={() => void decide(card, true)} disabled={busy} small>
                      批准并执行
                    </Button>
                    <Button
                      variant="ghost"
                      onClick={() => void decide(card, false)}
                      disabled={busy}
                      small
                    >
                      拒绝
                    </Button>
                  </View>
                </Card>
              ))}
            </>
          )}

          <Card>
            {pending.length > 0 && (
              <View style={{ display: "flex", gap: 8, flexWrap: "wrap", marginBottom: 8 }}>
                {pending.map((item) => (
                  <View
                    key={item.id}
                    onClick={() =>
                      setPending((current) => current.filter((entry) => entry.id !== item.id))
                    }
                    style={{ position: "relative" }}
                  >
                    {item.kind === "pdf" ? (
                      <View
                        style={{
                          width: 64,
                          height: 64,
                          borderRadius: 6,
                          background: "#f2f2ef",
                          display: "flex",
                          alignItems: "center",
                          justifyContent: "center",
                          fontSize: 11,
                          color: "#4b5563",
                          textAlign: "center",
                        }}
                      >
                        PDF
                      </View>
                    ) : (
                      <Image
                        src={item.preview}
                        mode="aspectFill"
                        style={{ width: 64, height: 64, borderRadius: 6 }}
                      />
                    )}
                    <View
                      style={{
                        position: "absolute",
                        top: -6,
                        right: -6,
                        width: 18,
                        height: 18,
                        borderRadius: 9,
                        background: "#b42318",
                        color: "#fff",
                        fontSize: 12,
                        textAlign: "center",
                        lineHeight: "18px",
                      }}
                    >
                      ×
                    </View>
                  </View>
                ))}
              </View>
            )}
            <Textarea
              value={text}
              onInput={(event) => setText(event.detail.value)}
              maxlength={4000}
              placeholder="比如：给青禾服饰报 32S 精梳棉 500 米的价格"
              style={{
                width: "100%",
                minHeight: 72,
                background: "#f7f7f5",
                borderRadius: 8,
                padding: 10,
                fontSize: 14,
              }}
            />
            <View
              style={{
                display: "flex",
                justifyContent: "space-between",
                alignItems: "center",
                gap: 8,
                marginTop: 8,
              }}
            >
              <View style={{ display: "flex", gap: 8 }}>
                <Button
                  variant="ghost"
                  small
                  onClick={() => void attachPhoto("camera")}
                  loading={attaching}
                >
                  拍照
                </Button>
                <Button
                  variant="ghost"
                  small
                  onClick={() => void attachDocument()}
                  loading={attaching}
                >
                  PDF
                </Button>
                <Button
                  variant="ghost"
                  small
                  disabled={voice.transcribing}
                  onClick={() => (voice.recording ? voice.stop() : void voice.start())}
                >
                  {voice.recording
                    ? `停止 ${voice.seconds}s`
                    : voice.transcribing
                      ? "转写中…"
                      : "语音"}
                </Button>
              </View>
              <Button
                onClick={() => void send()}
                loading={busy}
                disabled={busy || (!text.trim() && pending.length === 0)}
              >
                发给小织
              </Button>
            </View>
            {voice.error && <View className="footnote">{voice.error}</View>}
            {voice.transcribing && <View className="footnote">正在转写录音…</View>}
            {voice.transcript && <View className="footnote">转写：{voice.transcript}</View>}
            {voice.audioPath && !voice.transcript && !voice.transcribing && !voice.error && (
              <View className="footnote">录音已保留；语音转写未接通，请用文字发送。</View>
            )}
          </Card>
        </>
      )}
    </Page>
  );
}

const INTENT_TONE: Record<string, "neutral" | "accent" | "warn" | "danger" | "info"> = {
  QUEUED: "neutral",
  RUNNING: "info",
  SUCCEEDED: "accent",
  NEEDS_INPUT: "warn",
  FAILED: "danger",
  CANCELLED: "neutral",
  TIMEOUT: "neutral",
};

function IntentCard({ intent }: { intent: IntentView }) {
  return (
    <Card style={{ marginTop: 6, padding: 10 }}>
      <View style={{ display: "flex", alignItems: "center", gap: 8 }}>
        <Badge tone={INTENT_TONE[intent.status] ?? "neutral"}>{intent.statusLabel}</Badge>
        <Text style={{ fontSize: 11, color: "#8a8f98" }}>执行器 {intent.executorState}</Text>
      </View>
      {intent.notice && (
        <View style={{ marginTop: 4, fontSize: 12, color: "#4b5563" }}>{intent.notice}</View>
      )}
      {intent.failureReason && (
        <View style={{ marginTop: 4, fontSize: 12, color: "#b42318" }}>{intent.failureReason}</View>
      )}
      {intent.understanding && (
        <View style={{ marginTop: 6 }}>
          <Text style={{ fontSize: 12, fontWeight: 600, color: "#374151" }}>理解卡</Text>
          <View style={{ fontSize: 12, color: "#4b5563" }}>{intent.understanding.summary}</View>
          {intent.understanding.fields.slice(0, 8).map((field) => (
            <View key={field.fieldName} style={{ fontSize: 11, color: "#6b7280", marginTop: 2 }}>
              {field.label}：{field.pending ? "待补" : formatSlotValue(field.value)}（
              {field.sourceKind}）
            </View>
          ))}
          {intent.understanding.pendingQuestions.length > 0 && (
            <View style={{ fontSize: 11, color: "#92400e", marginTop: 2 }}>
              待补：{intent.understanding.pendingQuestions.join("；")}
            </View>
          )}
        </View>
      )}
      {intent.draft && (
        <View style={{ marginTop: 6, fontSize: 12, color: "#374151" }}>
          产物卡：{intent.draft.kind} · {intent.draft.title}
        </View>
      )}
    </Card>
  );
}
