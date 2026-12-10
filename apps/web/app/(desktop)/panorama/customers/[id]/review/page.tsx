"use client";

import { useParams } from "next/navigation";
import { ResourceReviewPanel } from "../../../resource-review-panel";

/** 客户草稿确认页（P0a）：字段出处 → 逐字段确认 → 确认可用。 */
export default function CustomerReviewPage() {
  const params = useParams<{ id: string }>();
  const id = params?.id;
  if (!id) return <p className="p-6 text-sm text-ink-400">缺少客户编号</p>;
  return <ResourceReviewPanel resourceType="customer" resourceId={id} />;
}
