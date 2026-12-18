"use client";

import Link from "next/link";
import { useState, type ReactNode } from "react";
import type { Capability } from "@weave-order/schema";
import { cn } from "@weave-order/ui";

/**
 * 待关注区（A 区）：一组注册项共享一张卡（WAN-424）。
 *
 * 四组按 ADR-0002 的分区思路各自声明「能力 + 数据源 + 动作」，但视觉上收在
 * 同一张卡里（spec.md §3）：组间软分隔、组头 h3 + 同源计数 + 去处理锚链接。
 * 无能力的组整组不渲染；全为 0 时整区空态；单组失败只在自己组内报错重试。
 *
 * 这里只负责「投影 + 布局」，每组的行内容由调用方作为 `rows` 传入——
 * 行的业务语义（批准、发货差异、回款登记）留在各自的工作面，不在这里复制。
 */

export type AttentionGroupId =
  "attention.decide" | "attention.issues" | "attention.shipping" | "attention.receivable";

export interface AttentionGroupDef {
  id: AttentionGroupId;
  title: string;
  /** 计数单位，跟在同源计数后面：3 件 / 2 项 / 6 单 / 3 笔。 */
  unit: string;
  /** 组头右侧的去处理链接文案。 */
  action: string;
  href: string;
  /** 页内锚点：决定组的「去决定」深链指到这里。 */
  anchor?: string;
  /** 命中任一即可见；VIEWER 只有 receivable.read，落到这里靠组内计数判空。 */
  requiredCapabilities: readonly Capability[];
}

export const ATTENTION_GROUPS: readonly AttentionGroupDef[] = [
  {
    id: "attention.decide",
    title: "等你决定",
    unit: "件",
    action: "去审批",
    href: "/approvals",
    anchor: "decisions",
    requiredCapabilities: ["quote.approve", "sampleShipment.confirm"],
  },
  {
    id: "attention.issues",
    title: "有异常",
    unit: "项",
    action: "查看全部",
    href: "/panorama/quotes",
    requiredCapabilities: ["quote.write", "shipment.write", "receivable.read"],
  },
  {
    id: "attention.shipping",
    title: "待发货",
    unit: "单",
    action: "查看全部",
    href: "/panorama/orders",
    requiredCapabilities: ["shipment.write", "shipment.confirm"],
  },
  {
    id: "attention.receivable",
    title: "待收款",
    unit: "笔",
    action: "去应收",
    href: "/panorama/receivables",
    requiredCapabilities: ["payment.record"],
  },
];

/** 能力投影：无对应能力的组整组不进 DOM（与 visibleNav 同构）。 */
export function visibleAttentionGroups(
  capabilities: readonly Capability[],
): readonly AttentionGroupDef[] {
  return ATTENTION_GROUPS.filter((group) =>
    group.requiredCapabilities.some((capability) => capabilities.includes(capability)),
  );
}

export interface AttentionGroupData {
  /** 与 rows 同源：计数就是这组实际有的条数，批准成功后一起 -1。 */
  count: number;
  /** 组头副标题（业务口语，不是实现术语）。 */
  hint?: string;
  rows: ReactNode;
  /** 超出组内上限时的卡脚，如「还有 N 件」+ 深链。 */
  footer?: ReactNode;
  error?: string | null;
  onRetry?: () => void;
  loading?: boolean;
}

export interface AttentionCardProps {
  capabilities: readonly Capability[];
  groups: Record<AttentionGroupId, AttentionGroupData>;
  hint?: string;
}

export function AttentionCard({
  capabilities,
  groups,
  hint = "按你的角色投影 · 计数同源",
}: AttentionCardProps) {
  const visible = visibleAttentionGroups(capabilities);
  // 组折叠：计数归零由数据驱动自动收起，用户折叠另记——两者互不覆盖。
  const [collapsed, setCollapsed] = useState<Record<string, boolean>>({});
  const toggle = (id: AttentionGroupId) => setCollapsed((prev) => ({ ...prev, [id]: !prev[id] }));
  // 整区空态：可见组里既没有数据、也没有加载中/失败（失败要留在组内报错）。
  const wholeEmpty = visible.every((group) => {
    const data = groups[group.id];
    return !data?.loading && !data?.error && (data?.count ?? 0) === 0;
  });

  return (
    <section className="wx-card" data-attention-card>
      <div className="wx-card-head">
        <h2>待关注</h2>
        <span className="right">{wholeEmpty ? "按你的角色投影" : hint}</span>
      </div>
      <div className="wx-card-body" style={{ paddingTop: 4, paddingBottom: 6 }}>
        {wholeEmpty ? (
          <div className="wx-empty">
            <b>今日无需你处理</b>
            <p>新的草稿、差异与超期会按角色出现在这里。</p>
            <Link href="/panorama/customers" className="wx-btn small secondary">
              去建客户
            </Link>
          </div>
        ) : (
          visible.map((group, index) => {
            const data = groups[group.id];
            if (!data) return null;
            const countZero = data.count === 0;
            // 计数归零自动收起；错误/加载中强制展开，避免重试入口被折叠藏起来。
            const expanded =
              Boolean(data.error || data.loading) || (!countZero && !collapsed[group.id]);
            const bodyId = `attention-body-${group.id.replace(".", "-")}`;
            return (
              <div
                key={group.id}
                id={group.anchor}
                data-attention-group={group.id}
                className={cn("attention-group", index > 0 && "attention-group-split")}
              >
                <div className="attention-group-head">
                  <h3>
                    <button
                      type="button"
                      className="attention-group-toggle"
                      aria-expanded={expanded}
                      aria-controls={bodyId}
                      disabled={countZero && !data.error && !data.loading}
                      onClick={() => toggle(group.id)}
                    >
                      {group.title}
                      {data.count > 0 ? ` ${data.count} ${group.unit}` : ""}
                      <span className="attention-caret" aria-hidden="true">
                        {expanded ? "▾" : "▸"}
                      </span>
                    </button>
                  </h3>
                  {data.hint && <span className="sub">{data.hint}</span>}
                  <Link href={group.href} className="wx-link-btn">
                    {group.action} →
                  </Link>
                </div>

                <div
                  id={bodyId}
                  className="attention-group-body"
                  data-expanded={expanded ? "true" : "false"}
                  aria-hidden={!expanded}
                  inert={expanded ? undefined : true}
                >
                  <div className="attention-group-body-inner">
                    {data.error ? (
                      <div className="wx-notice red" role="alert">
                        <span>
                          {group.title}暂时读不出来：{data.error}
                        </span>
                        {data.onRetry && (
                          <button
                            type="button"
                            className="wx-btn small secondary"
                            onClick={data.onRetry}
                          >
                            重试
                          </button>
                        )}
                      </div>
                    ) : data.loading ? (
                      <div className="wx-section-skeleton" />
                    ) : countZero ? null : (
                      <>
                        {data.rows}
                        {data.footer}
                      </>
                    )}
                  </div>
                </div>
                {countZero && !data.loading && !data.error && (
                  <div className="attention-collapsed">无</div>
                )}
              </div>
            );
          })
        )}
      </div>
    </section>
  );
}
