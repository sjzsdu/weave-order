import type { Capability } from "./capabilities";

/**
 * 工作台分区注册协议（ADR-0002）。
 *
 * 纯数据与纯函数，零 React 依赖：桌面端、单测与未来的其它壳共用同一份契约与宿主规则。
 * 渲染边界（骨架/空/错/无权限）在前端 `workbench-host` 里实现，但「谁能看、排第几、
 * 算多少、超几个」这四条判定只在本文件，杜绝两套口径。
 */

export type WorkbenchSlot = "main" | "aside";

/** ADR-0002 规则 5：槽内可见分区上限。 */
export const WORKBENCH_SLOT_LIMIT: Readonly<Record<WorkbenchSlot, number>> = {
  main: 4,
  aside: 3,
};

/**
 * 六类边界的自声明。缺项不上线（ADR-0002 规则 4）。
 *
 * `noCapability` 由宿主执行（整组不渲染），其余由分区边界组件执行。
 */
export interface SectionStates {
  loading: "skeleton" | "spinner";
  empty: "placeholder";
  error: "inline";
  noCapability: "hidden";
  overflow: "link";
  narrow: "stack";
}

/** 分区描述符（ADR-0002 v1 契约）。 */
export interface WorkbenchSectionDescriptor<TData = unknown> {
  /** 稳定标识，如 "attention.decide"。 */
  id: string;
  title: string;
  slot: WorkbenchSlot;
  /** 槽内排序，小者靠前。 */
  priority: number;
  /** 任一命中即可见；缺省全员可见。 */
  requiredCapabilities?: readonly Capability[];
  /** 徽章与标题同源口径；null = 不计数。 */
  count?: () => Promise<number | null>;
  /** 数据自取；失败由调用方隔离在本分区内。 */
  load: () => Promise<TData>;
  states: SectionStates;
}

/**
 * 能力显隐：与 `visibleNav` 同构——无 `requiredCapabilities` 全员可见，
 * 有则命中任一即可见。传入的能力集合必须来自 `/api/auth/me` 同一份下发。
 */
export function visibleWorkbenchSections<T extends WorkbenchSectionDescriptor>(
  sections: readonly T[],
  capabilities: readonly Capability[],
): T[] {
  return sections.filter(
    (section) =>
      section.requiredCapabilities === undefined ||
      section.requiredCapabilities.some((capability) => capabilities.includes(capability)),
  );
}

/** 槽内按 priority 升序；同值保持注册顺序（稳定排序）。 */
export function sortWorkbenchSections<T extends WorkbenchSectionDescriptor>(
  sections: readonly T[],
): T[] {
  return sections
    .map((section, index) => ({ section, index }))
    .sort(
      (left, right) => left.section.priority - right.section.priority || left.index - right.index,
    )
    .map(({ section }) => section);
}

/** 截断到 `limit`，溢出的分区折叠为链接，不丢失注册项。 */
export function truncateWorkbenchSections<T extends WorkbenchSectionDescriptor>(
  sections: readonly T[],
  limit: number,
): { visible: T[]; overflow: T[] } {
  return {
    visible: sections.slice(0, Math.max(0, limit)),
    overflow: sections.slice(Math.max(0, limit)),
  };
}

/** 同源计数聚合：忽略 null（不计数），全空得 0。 */
export function aggregateSectionCounts(counts: readonly (number | null | undefined)[]): number {
  return counts.reduce<number>((total, count) => total + (count ?? 0), 0);
}
