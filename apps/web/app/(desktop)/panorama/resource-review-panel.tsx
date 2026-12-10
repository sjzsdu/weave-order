"use client";

import Link from "next/link";
import { useQuery } from "@tanstack/react-query";
import { ResourceReview } from "@/resource-review";
import { useApi } from "@/providers";
import styles from "./review.module.css";

type ResourceKind = "customer" | "sample";

const COPY: Record<
  ResourceKind,
  { eyebrow: string; title: string; backHref: string; backText: string }
> = {
  sample: {
    eyebrow: "样品 · 逐字段确认",
    title: "确认样品信息",
    backHref: "/panorama/samples",
    backText: "回样品列表",
  },
  customer: {
    eyebrow: "客户 · 逐字段确认",
    title: "确认客户信息",
    backHref: "/panorama/customers",
    backText: "回客户列表",
  },
};

/**
 * 资源审阅页外壳（客户 / 样品共用）。
 *
 * 页头沿用效果图的 pagehead 结构：eyebrow、标题、状态徽章、meta 与返回动作；
 * 字段卡、逐字段确认与状态流转都在 ResourceReview 里，这里只负责版式。
 */
export function ResourceReviewPanel({
  resourceType,
  resourceId,
}: {
  resourceType: ResourceKind;
  resourceId: string;
}) {
  const api = useApi();
  const copy = COPY[resourceType];
  // 与 ResourceReview 用同一个 query key：同一份字段矩阵，不会重复请求。
  const fields = useQuery({
    queryKey: [resourceType, resourceId, "fields"],
    queryFn: () =>
      resourceType === "customer"
        ? api.customerFields(resourceId)
        : api.sampleFields(resourceId),
  });
  const data = fields.data;
  const draft = data?.resourceStatus === "DRAFT";
  const pending = data?.pendingCount ?? 0;
  // 状态只用一个徽章表达：草稿 / 待确认是同一件事的两半，不并列成两个状态。
  const statusText = pending > 0 ? `${draft ? "草稿" : "可用"} · ${pending} 项待确认` : draft ? "草稿" : "可用";
  const statusTone = draft || pending > 0 ? "warn" : "ok";
  // 编号直接从字段矩阵里取；取不到就退回 id 前 8 位，不编造编号。
  const codeField = data?.fields.find((field) => field.fieldName === "code");
  const code = typeof codeField?.value === "string" && codeField.value ? codeField.value : null;

  return (
    <div className={styles.page}>
      <div className="wx-pagehead">
        <div className="wx-ph-left">
          <div className="wx-eyebrow">{copy.eyebrow}</div>
          <div className="wx-title-row">
            <h1>{copy.title}</h1>
            {data ? <span className={`wx-badge ${statusTone}`}>{statusText}</span> : null}
          </div>
          <div className="wx-ph-meta">
            <span>每个字段都能看到出处；确认错了可以直接改</span>
            <span className="sep">·</span>
            <span className="wx-mono">{code ?? resourceId.slice(0, 8).toUpperCase()}</span>
          </div>
        </div>
        <div className="wx-ph-actions">
          <Link href={copy.backHref} className="wx-btn secondary">
            {copy.backText}
          </Link>
        </div>
      </div>

      <div className={styles.reviewBody}>
        <ResourceReview resourceType={resourceType} resourceId={resourceId} />
      </div>
    </div>
  );
}
