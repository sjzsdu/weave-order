import type { ReactNode } from "react";
import type { SectionStates, WorkbenchSectionDescriptor } from "@weave-order/schema";

/**
 * 分区自取的数据。分区自己渲染完整卡片（含 `wx-card` 外壳），宿主边界只负责
 * 加载/空/错三种占位，不 prematurely 套一层卡壳——这样迁移期的现有卡片可以
 * 原样挂进注册表而不改一层 DOM。
 */
export interface WorkbenchSectionData {
  /** 是否空态；与 `count` 同源，由分区自报。 */
  empty: boolean;
  /** 空态文案；缺省用宿主通用文案。 */
  emptyMessage?: string;
  /** 有数据时的正文（通常是完整的 `<section className="wx-card">…`）。 */
  body?: ReactNode;
}

/** 前端分区描述符：在 schema 契约上绑定本应用的数据形态。 */
export type WorkbenchSection = WorkbenchSectionDescriptor<WorkbenchSectionData>;

/** 六类边界的默认声明；分区可覆盖（如无限列表用 spinner）。 */
export const DEFAULT_SECTION_STATES: SectionStates = {
  loading: "skeleton",
  empty: "placeholder",
  error: "inline",
  noCapability: "hidden",
  overflow: "link",
  narrow: "stack",
};

/** 注册分区的小工具：省去每条都重复写 states。 */
export function defineSection(
  section: Omit<WorkbenchSection, "states"> & { states?: SectionStates },
): WorkbenchSection {
  return { states: DEFAULT_SECTION_STATES, ...section };
}

/** 同步数据包装成 Promise，符合 load/count 的异步契约，省去无谓的 async 函数。 */
export function resolved<T>(value: T): Promise<T> {
  return Promise.resolve(value);
}
