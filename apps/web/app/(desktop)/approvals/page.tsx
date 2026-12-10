"use client";

import Link from "next/link";
import { useCallback, useEffect, useRef, useState } from "react";
import { useApprovalDetail, useApprovalQueue, useDecideApproval } from "@weave-order/core";
import { useAuthContext } from "@weave-order/core";
import type { ApprovalItem, ApprovalKind, CreatedQuoteShare } from "@weave-order/schema";
import { approvalActionCapabilities } from "@weave-order/schema";
import { ApprovalSheet, Badge, EmptyState, MoneyText, Spinner, cn } from "@weave-order/ui";
import { useApi } from "@/providers";
import { SharePanel } from "@/share-panel";
import { useMounted } from "@/use-mounted";
import { useWorkspaceIA } from "@/workspace-ia";
import { KIND_LABEL, relativeTime, STATUS_LABEL } from "@/format";

interface Selection {
  id: string;
  kind: ApprovalKind;
}

function isTypingTarget(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) return false;
  return (
    target.tagName === "INPUT" ||
    target.tagName === "TEXTAREA" ||
    target.tagName === "SELECT" ||
    target.isContentEditable
  );
}

export default function ApprovalsPage() {
  const mounted = useMounted();
  if (!mounted) {
    return <div className="p-6 text-sm text-ink-400">正在连接织序…</div>;
  }
  return <ApprovalsGate />;
}

/**
 * 新 IA 没有独立审批队列：确认入口在工作台「等你决定」与报价工作台。
 * 但工作台卡片、客户 360、小织面板仍会带 `?id=&kind=` 深链进来，
 * 直接落到「审批已取消」的死路等于把用户从决策路径上踢下去。
 * 这里按深链渲染那一张单据，能当场批准 / 驳回；没有深链才提示去哪里。
 */
function ApprovalsGate() {
  const ia = useWorkspaceIA();
  if (ia === "legacy") return <ApprovalsPageContent />;
  return <ApprovalLinkGate />;
}

function ApprovalLinkGate() {
  const [target, setTarget] = useState<Selection | null | undefined>(undefined);

  useEffect(() => {
    const params = new URLSearchParams(window.location.search);
    const id = params.get("id");
    const kind = params.get("kind");
    setTarget(id && (kind === "quote" || kind === "sample_shipment") ? { id, kind } : null);
  }, []);

  if (target === undefined) {
    return <div className="p-6 text-sm text-ink-400">正在读取待办…</div>;
  }
  if (!target) {
    return (
      <EmptyState
        title="待你决定的单都在工作台"
        description="报价和小织草稿会出现在工作台「等你决定」，点开即可确认或驳回；这里只处理带链接的单张单据。"
        actions={
          <>
            <Link
              href="/workbench#decisions"
              className="inline-flex min-h-11 items-center rounded-md bg-ink-900 px-4 text-sm text-white hover:bg-ink-700"
            >
              去工作台
            </Link>
            <Link
              href="/panorama/quotes"
              className="inline-flex min-h-11 items-center rounded-md border border-line px-4 text-sm text-ink-700 hover:border-ink-400"
            >
              去报价工作台
            </Link>
          </>
        }
      />
    );
  }
  return <FocusedApproval target={target} />;
}

/** 深链单选：只读聚合 + 批准 / 驳回，决策后原地给出结果与分享入口。 */
function FocusedApproval({ target }: { target: Selection }) {
  const api = useApi();
  const me = useAuthContext(api);
  const capabilities = me.data && !("tenants" in me.data) ? me.data.capabilities : [];
  // 三个动作各有独立的内核闸：销售没有定稿权，但仍可驳回小额草稿、也可改价。
  const permission = approvalActionCapabilities(capabilities, target.kind);
  const detail = useApprovalDetail(api, target.id, target.kind);
  const decide = useDecideApproval(api);
  const [decisionError, setDecisionError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [shareTarget, setShareTarget] = useState<{
    id: string;
    title: string;
    created?: CreatedQuoteShare;
  } | null>(null);

  const submit = async (decision: "APPROVE" | "REJECT") => {
    setDecisionError(null);
    setNotice(null);
    try {
      const result = await decide.mutateAsync({ ...target, decision });
      if (!result.ok) {
        setDecisionError(result.error.message);
        return;
      }
      setNotice(
        decision === "APPROVE"
          ? "已确认，报价已定稿并记入审计。"
          : "已驳回，原因已记录，后续同类草稿会参考。",
      );
      if (decision === "APPROVE" && target.kind === "quote") {
        const title = detail.data?.item.title ?? target.id.slice(0, 8);
        try {
          const created = await api.createQuoteShare({
            quoteId: target.id,
            requirePhoneTail: true,
            allowPdf: true,
          });
          setShareTarget({ id: target.id, title, created });
        } catch {
          // 生成失败不否定确认结果；业务员可在报价工作台重试。
        }
      }
    } catch (cause) {
      setDecisionError(cause instanceof Error ? cause.message : "决策失败，请稍后重试");
    }
  };

  // 已经决策过的单据点进来不该还写着「待你决定」——标题跟着单据的实际状态走。
  const pending = detail.data?.item.pending ?? true;
  const noun = target.kind === "quote" ? "这份报价" : "这张寄样单";
  const expired = detail.data?.item.status === "EXPIRED";
  // 没有定稿权但能驳回 / 改价的人，看到的是「处理」而不是「确认」或死路。
  const canDoAnything = permission.canApprove || permission.canReject || permission.canRevise;
  const eyebrow = !pending ? "已决策" : canDoAnything ? "待你决定" : "待有权的人决定";
  const heading = !pending
    ? `查看${noun}`
    : permission.canApprove
      ? `确认${noun}`
      : canDoAnything
        ? `处理${noun}`
        : `查看${noun}`;

  return (
    <div className="grid gap-4">
      <header className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <p className="text-xs uppercase tracking-[0.18em] text-indigo-600">{eyebrow}</p>
          <h1 className="mt-1 text-2xl font-semibold text-ink-900">{heading}</h1>
          <p className="mt-1 text-sm text-ink-400">
            {expired
              ? "这份单据已过期，不能再确认；要继续谈请另起一单。"
              : !pending
                ? "这张单据已经决策过了，只可查看；当时是谁确认的记在审计里。"
                : permission.canApprove
                  ? "确认后即定稿并记入审计；驳回需写明原因。"
                  : permission.canReject
                    ? "你可以驳回并写明原因；确认最终价格仍需有权的人。"
                    : "这张单据等有权的人拍板；你可以先看依据与依据来源。"}
          </p>
        </div>
        <Link
          href="/workbench#decisions"
          className="text-sm text-indigo-600 underline underline-offset-2"
        >
          返回工作台
        </Link>
      </header>

      {notice && (
        <p className="rounded-md border border-moss-600/30 bg-moss-600/10 px-3 py-2 text-sm text-moss-600">
          {notice}
        </p>
      )}

      <ApprovalSheet
        detail={detail.data ?? null}
        loading={detail.isLoading}
        error={
          detail.isError
            ? detail.error instanceof Error
              ? detail.error.message
              : "读取失败"
            : null
        }
        busy={decide.isPending}
        decisionError={decisionError}
        canApprove={permission.canApprove}
        canReject={permission.canReject}
        canRevise={permission.canRevise}
        noPermissionHint={
          target.kind === "quote"
            ? permission.canReject || permission.canRevise
              ? "确认最终价格需要 OWNER / MANAGER；你可以驳回或改价，定稿交给他们。"
              : "确认报价需要 OWNER / MANAGER；你可以先看依据，改价后交给他们定稿。"
            : "确认寄样需要 sampleShipment.confirm 能力；你可以先看依据。"
        }
        onApprove={() => void submit("APPROVE")}
        onReject={() => void submit("REJECT")}
        onRevise={() =>
          setNotice(
            `改价请到报价工作台打开这张草稿（${target.id.slice(0, 8)}）改价，改完回到这里确认。`,
          )
        }
        onAskAgent={() => setNotice("已请小织解释这张草稿的依据，稍后会在这里回复。")}
      />

      {shareTarget && (
        <SharePanel
          quoteId={shareTarget.id}
          title={shareTarget.title}
          initialCreated={shareTarget.created}
          onClose={() => setShareTarget(null)}
        />
      )}
    </div>
  );
}

function ApprovalsPageContent() {
  const api = useApi();
  const approvals = useApprovalQueue(api);
  const decide = useDecideApproval(api);
  const [selection, setSelection] = useState<Selection | null>(null);
  const [decisionError, setDecisionError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [shareTarget, setShareTarget] = useState<{
    id: string;
    title: string;
    created?: CreatedQuoteShare;
  } | null>(null);
  const urlSelectionRef = useRef(false);

  const items = approvals.items;
  const detail = useApprovalDetail(api, selection?.id ?? null, selection?.kind ?? "quote");

  // 从工作台「看详情」带着 ?id=&kind= 进来，直接定位。
  useEffect(() => {
    const params = new URLSearchParams(window.location.search);
    const id = params.get("id");
    const kind = params.get("kind");
    if (id && (kind === "quote" || kind === "sample_shipment")) {
      urlSelectionRef.current = true;
      setSelection({ id, kind });
    }
  }, []);

  useEffect(() => {
    if (!selection && !urlSelectionRef.current && items[0]) {
      setSelection({ id: items[0].id, kind: items[0].kind });
    }
  }, [items, selection]);

  const submit = useCallback(
    async (decision: "APPROVE" | "REJECT") => {
      if (!selection) return;
      setDecisionError(null);
      setNotice(null);
      try {
        const result = await decide.mutateAsync({ ...selection, decision });
        if (result.ok) {
          setNotice(
            decision === "APPROVE"
              ? "已批准并发给客户。"
              : "已驳回，原因已记录，后续同类草稿会参考。",
          );
          const approved = selection;
          const title =
            items.find((item) => item.id === approved.id)?.title ?? approved.id.slice(0, 8);
          setSelection(null);
          // 批准后立即生成客户链接并展示：明文 token 只返回一次，不能等下次再取。
          if (decision === "APPROVE" && approved.kind === "quote") {
            try {
              const created = await api.createQuoteShare({
                quoteId: approved.id,
                requirePhoneTail: true,
                allowPdf: true,
              });
              setShareTarget({ id: approved.id, title, created });
            } catch {
              // 生成失败不否定批准结果；业务员可在全景窗口重试。
            }
          }
        } else {
          setDecisionError(result.error.message);
        }
      } catch (cause) {
        setDecisionError(cause instanceof Error ? cause.message : "决策失败，请稍后重试");
      }
    },
    [api, decide, items, selection],
  );

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (isTypingTarget(event.target) || event.metaKey || event.ctrlKey || event.altKey) return;
      const index = items.findIndex((item) => item.id === selection?.id);
      if (event.key === "j" || event.key === "J") {
        const next = items[Math.min(index + 1, items.length - 1)];
        if (next) setSelection({ id: next.id, kind: next.kind });
        event.preventDefault();
      } else if (event.key === "k" || event.key === "K") {
        const next = items[Math.max(index - 1, 0)];
        if (next) setSelection({ id: next.id, kind: next.kind });
        event.preventDefault();
      } else if (event.key === "a" || event.key === "A") {
        void submit("APPROVE");
      } else if (event.key === "r" || event.key === "R") {
        void submit("REJECT");
      } else if (event.key === "Escape") {
        setSelection(null);
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [items, selection, submit]);

  return (
    <div className="grid gap-4">
      <header className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <p className="text-xs uppercase tracking-[0.18em] text-indigo-600">审批</p>
          <h1 className="mt-1 text-2xl font-semibold text-ink-900">
            小织把草稿备好了，你只管点头或打回
          </h1>
          <p className="mt-1 text-sm text-ink-400">
            快捷键：J/K 切换 · A 批准 · R 驳回 · Esc 关闭详情
          </p>
        </div>
        <div className="flex items-center gap-2">
          {approvals.hasMore && (
            <span className="text-xs text-ink-400">已加载 {items.length} 条，下面还有更多</span>
          )}
          <Badge tone={items.length > 0 ? "danger" : "success"}>
            {approvals.hasMore ? `${items.length}+` : items.length} 件待批
          </Badge>
        </div>
      </header>

      {notice && (
        <p className="rounded-md border border-moss-600/30 bg-moss-600/10 px-3 py-2 text-sm text-moss-600">
          {notice}
        </p>
      )}

      <div className="grid gap-4 lg:grid-cols-[340px_1fr]">
        <aside className="grid content-start gap-2" aria-label="待审批队列">
          {approvals.isLoading && <Spinner label="读取审批队列…" />}
          {approvals.isError && (
            <p className="rounded-md border border-vermilion-600/30 bg-vermilion-600/10 px-3 py-2 text-sm text-vermilion-600">
              审批队列读取失败：
              {approvals.error instanceof Error ? approvals.error.message : "未知错误"}
            </p>
          )}
          {!approvals.isLoading && items.length === 0 && (
            <EmptyState title="队列空了" description="批准或驳回后，这里会自动消失。" />
          )}
          {items.map((item) => (
            <QueueRow
              key={item.id}
              item={item}
              active={selection?.id === item.id}
              onClick={() => {
                setSelection({ id: item.id, kind: item.kind });
                setDecisionError(null);
              }}
            />
          ))}
          {approvals.hasMore && (
            <button
              type="button"
              disabled={approvals.isFetchingNextPage}
              onClick={() => void approvals.fetchNextPage()}
              className="rounded-lg border border-dashed border-line px-3 py-2 text-xs text-ink-400 transition-colors hover:border-ink-400 hover:text-ink-900 disabled:opacity-50"
            >
              {approvals.isFetchingNextPage
                ? "正在加载更多…"
                : `加载更多待批单据（已显示 ${items.length} 条）`}
            </button>
          )}
        </aside>

        <section aria-live="polite">
          {!selection ? (
            <EmptyState
              title={items.length > 0 ? "选一条待批单据" : "当前没有待批单据"}
              description={
                items.length > 0
                  ? "点左侧任意一条查看详情，或用 J / K 键上下切换。批准之后报价才生效，并生成给客户的链接。"
                  : "新的智能体草稿会出现在队列里。"
              }
            />
          ) : (
            <ApprovalSheet
              detail={detail.data ?? null}
              loading={detail.isLoading}
              error={
                detail.isError
                  ? detail.error instanceof Error
                    ? detail.error.message
                    : "读取失败"
                  : null
              }
              busy={decide.isPending}
              decisionError={decisionError}
              onApprove={() => void submit("APPROVE")}
              onReject={() => void submit("REJECT")}
              onRevise={() =>
                setNotice("改价请直接在草稿里写一句，例如「按客户要求让 1%」，金额会重新计算。")
              }
              onAskAgent={() => setNotice("已请小织解释这张草稿的依据，稍后会在这里回复。")}
            />
          )}
        </section>
      </div>

      {shareTarget && (
        <SharePanel
          quoteId={shareTarget.id}
          title={shareTarget.title}
          initialCreated={shareTarget.created}
          onClose={() => setShareTarget(null)}
        />
      )}
    </div>
  );
}

function QueueRow({
  item,
  active,
  onClick,
}: {
  item: ApprovalItem;
  active: boolean;
  onClick: () => void;
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      aria-current={active ? "true" : undefined}
      className={cn(
        "rounded-lg border px-3 py-3 text-left transition-colors",
        active
          ? "border-indigo-600 bg-indigo-100/60 ring-1 ring-indigo-600/20"
          : "border-line bg-surface hover:border-ink-400",
      )}
    >
      <div className="flex items-center justify-between gap-2">
        <span className="flex items-center gap-2">
          <Badge tone="info">{KIND_LABEL[item.kind] ?? item.kind}</Badge>
          <span className="truncate text-sm font-medium text-ink-900">{item.title}</span>
        </span>
        <MoneyText
          money={
            item.amountCents !== null && item.currency
              ? { amount: item.amountCents, currency: item.currency }
              : null
          }
          size="sm"
        />
      </div>
      <p className="mt-1 truncate text-xs text-ink-400">{item.summary}</p>
      <div className="mt-2 flex items-center justify-between text-xs text-ink-400">
        <span>{STATUS_LABEL[item.status] ?? item.status}</span>
        <span>{relativeTime(item.createdAt)}</span>
      </div>
    </button>
  );
}
