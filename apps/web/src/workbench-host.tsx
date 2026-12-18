import Link from "next/link";
import { useCallback, useEffect, useState, type ReactNode } from "react";
import type { Capability, WorkbenchSlot } from "@weave-order/schema";
import {
  WORKBENCH_SLOT_LIMIT,
  aggregateSectionCounts,
  sortWorkbenchSections,
  truncateWorkbenchSections,
  visibleWorkbenchSections,
} from "@weave-order/schema";
import type { WorkbenchSection, WorkbenchSectionData } from "./workbench-section";

export interface WorkbenchHostProps {
  /** 注册表：新增分区只需加一条描述符，不改本文件。 */
  sections: readonly WorkbenchSection[];
  /** `/api/auth/me` 下发的同一份能力集合。 */
  capabilities: readonly Capability[];
  /** 页头标题行；badge 为各可见分区 count 之和（同源口径）。 */
  titleRow?: (badge: number) => ReactNode;
  meta?: ReactNode;
  actions?: ReactNode;
  notices?: ReactNode;
  /** 迁移期临时覆盖槽内上限；缺省 ADR-0002 的 主 4 / 副 3。 */
  slotLimits?: Partial<Record<WorkbenchSlot, number>>;
}

type LoadState =
  | { phase: "loading" }
  | { phase: "ready"; data: WorkbenchSectionData }
  | { phase: "error"; message: string };

function sameCounts(a: Record<string, number | null>, b: Record<string, number | null>): boolean {
  const keys = Object.keys(a);
  return keys.length === Object.keys(b).length && keys.every((key) => a[key] === b[key]);
}

/**
 * 同源计数：宿主只认分区自己声明的 `count()`，不在页头另算一遍。
 * 每次渲染都重新求值，但只有数字真变了才写 state，避免注册表每次渲染都新建
 * 闭包时陷入「setState → 重渲染 → 再 set」的循环。
 */
function useSectionCounts(sections: readonly WorkbenchSection[]): Record<string, number | null> {
  const [counts, setCounts] = useState<Record<string, number | null>>({});
  useEffect(() => {
    let alive = true;
    void Promise.all(
      sections.map(async (section) => {
        if (!section.count) return [section.id, null] as const;
        try {
          return [section.id, await section.count()] as const;
        } catch {
          return [section.id, null] as const;
        }
      }),
    ).then((entries) => {
      if (!alive) return;
      const next: Record<string, number | null> = {};
      for (const [id, value] of entries) next[id] = value;
      setCounts((prev) => (sameCounts(prev, next) ? prev : next));
    });
    return () => {
      alive = false;
    };
  });
  return counts;
}

/** 分区边界：loading 骨架 / empty / error（卡内错误条 + 重试）/ 正文。 */
export function SectionBoundary({ section }: { section: WorkbenchSection }) {
  const [state, setState] = useState<LoadState>({ phase: "loading" });
  const [attempt, setAttempt] = useState(0);
  const retry = useCallback(() => setAttempt((value) => value + 1), []);

  useEffect(() => {
    let alive = true;
    // 刷新时保留上一版正文，避免轮询把整张卡闪成骨架。
    setState((prev) => (prev.phase === "ready" ? prev : { phase: "loading" }));
    // 用 Promise.resolve().then 包一层：load() 同步抛错与返回 Promise 后 reject
    // 走同一个 error 分支，错误不会从 effect 冒泡出去把整张工作台带崩。
    void Promise.resolve()
      .then(() => section.load())
      .then(
        (data) => {
          if (alive) setState({ phase: "ready", data });
        },
        (cause: unknown) => {
          if (alive) {
            setState({
              phase: "error",
              message: cause instanceof Error ? cause.message : "请稍后再试",
            });
          }
        },
      );
    return () => {
      alive = false;
    };
  }, [section.id, section.load, attempt]);

  return (
    <div data-workbench-section={section.id} data-workbench-title={section.title}>
      {state.phase === "loading" && (
        <section className="wx-card" aria-label={`${section.title}正在加载`}>
          <div className="wx-card-head">
            <h2>{section.title}</h2>
          </div>
          <div className="wx-card-body">
            <div className="wx-section-skeleton" />
            <div className="wx-section-skeleton short" />
          </div>
        </section>
      )}

      {state.phase === "error" && (
        <section className="wx-card">
          <div className="wx-card-head">
            <h2>{section.title}</h2>
          </div>
          <div className="wx-card-body">
            <div className="wx-notice red" role="alert">
              <span>
                {section.title}暂时读不出来：{state.message}
              </span>
              <button type="button" className="wx-btn small secondary" onClick={retry}>
                重试
              </button>
            </div>
          </div>
        </section>
      )}

      {state.phase === "ready" &&
        (state.data.empty ? (
          <section className="wx-card">
            <div className="wx-card-head">
              <h2>{section.title}</h2>
            </div>
            <div className="wx-card-body">
              <div className="wx-empty">
                <b>{state.data.emptyMessage ?? "暂无内容"}</b>
              </div>
            </div>
          </section>
        ) : (
          state.data.body
        ))}
    </div>
  );
}

/** 工作台宿主：页头 + 输入/通知 + 主副两槽循环渲染注册分区。 */
export function WorkbenchHost({
  sections,
  capabilities,
  titleRow = () => null,
  meta,
  actions,
  notices,
  slotLimits,
}: WorkbenchHostProps) {
  const counts = useSectionCounts(sections);
  // 规则 1：能力显隐；无能力分区整组不进 DOM。
  const visible = visibleWorkbenchSections(sections, capabilities);
  // 规则 2：页头徽章 = 可见分区 count 之和。
  const badge = aggregateSectionCounts(visible.map((section) => counts[section.id] ?? null));

  const renderSlot = (slot: WorkbenchSlot) => {
    // 规则 4：priority 排序。
    const inSlot = sortWorkbenchSections(visible.filter((section) => section.slot === slot));
    // 规则 5：截断，超出折叠为链接。
    const { visible: shown, overflow } = truncateWorkbenchSections(
      inSlot,
      slotLimits?.[slot] ?? WORKBENCH_SLOT_LIMIT[slot],
    );
    return (
      <>
        {shown.map((section) => (
          <SectionBoundary key={section.id} section={section} />
        ))}
        {overflow.length > 0 && (
          <section className="wx-card" data-workbench-overflow={slot}>
            <div className="wx-card-foot">
              <span>还有 {overflow.length} 个分区</span>
              {overflow.map((section) => (
                <Link
                  key={section.id}
                  href={`#workbench-${section.id}`}
                  className="wx-link-btn ml-auto"
                >
                  {section.title} →
                </Link>
              ))}
            </div>
          </section>
        )}
      </>
    );
  };

  return (
    <div>
      <div className="wx-pagehead">
        <div className="wx-ph-left">
          <div className="wx-eyebrow">工作台 · 今日</div>
          <div className="wx-title-row">
            {titleRow(badge)}
            {/*
             * 徽章的读屏播报（spec §7）：批准成功后徽章数变化，这里用 polite 播报
             * 「还剩 N 件待决定」。独立 live region 而非给整行加 aria-live，避免
             * 标题/日期一起被念；aria-atomic 保证每次读整句而不是只念数字。
             */}
            <span className="sr-only" aria-live="polite" aria-atomic="true">
              {badge > 0 ? `还剩 ${badge} 件待决定` : "没有待决定的事项"}
            </span>
          </div>
          <div className="wx-ph-meta">{meta}</div>
        </div>
        <div className="wx-ph-actions">{actions}</div>
      </div>

      {notices}

      <div className="wx-content">
        <div className="wx-col">{renderSlot("main")}</div>
        <div className="wx-col">{renderSlot("aside")}</div>
      </div>
    </div>
  );
}
