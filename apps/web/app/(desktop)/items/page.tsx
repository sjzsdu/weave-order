"use client";

import { useSearchParams } from "next/navigation";
import { useMounted } from "@/use-mounted";
import { ItemsScreen, parseItemFilter } from "./items-screen";

/**
 * 事项列表（s-006）：左列是最近事项 / 待我处理，右列在未选中时给出选择引导。
 * 具体布局与列表逻辑在 items-screen.tsx，与详情页共用同一副骨架。
 */
export default function ItemsPage() {
  const mounted = useMounted();
  const params = useSearchParams();
  const filter = parseItemFilter(params.get("filter"));
  if (!mounted) return <div className="p-6 text-sm text-ink-400">正在连接织序…</div>;
  return <ItemsScreen filter={filter} />;
}