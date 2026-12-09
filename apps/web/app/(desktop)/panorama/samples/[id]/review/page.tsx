"use client";

import { useParams } from "next/navigation";
import { ResourceReviewPanel } from "../../../resource-review-panel";

/** 样品草稿确认页（P0a）：标签字段出处 → 逐字段确认 → 确认可用。 */
export default function SampleReviewPage() {
  const params = useParams<{ id: string }>();
  const id = params?.id;
  if (!id) return <p className="p-6 text-sm text-ink-400">缺少样品编号</p>;
  return <ResourceReviewPanel resourceType="sample" resourceId={id} />;
}
