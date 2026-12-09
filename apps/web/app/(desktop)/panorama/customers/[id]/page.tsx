"use client";

import Link from "next/link";
import { useParams } from "next/navigation";
import { useMounted } from "@/use-mounted";
import { Customer360Panel } from "@/customer-360";
import styles from "./customer-detail.module.css";

/**
 * 客户 360 独立页：抽屉之外的可收藏 / 可分享地址。
 *
 * 版式沿用效果图 s-007：页头（eyebrow / 标题 / 面包屑 / 回列表），
 * 下面左列是客户全景卡，右列是客户上下文卡。
 */
export default function CustomerDetailPage() {
  const mounted = useMounted();
  const params = useParams<{ id: string }>();
  if (!mounted) {
    return <div className="p-6 text-sm text-ink-400">正在连接织序…</div>;
  }
  const id = params?.id;
  if (!id) {
    return (
      <div className="p-6 text-sm text-ink-400">
        客户不存在。
        <Link href="/panorama/customers" className="ml-2 text-indigo-600 underline">
          回客户列表
        </Link>
      </div>
    );
  }
  return (
    <div className={styles.page}>
      <header className="wx-pagehead">
        <div className="wx-ph-left">
          <div className="wx-eyebrow">客户 · 客户全景</div>
          <div className="wx-title-row">
            <h1>客户全景</h1>
          </div>
          <div className="wx-ph-meta">
            <span>档案、联系人、动态与快捷动作都收在这一页</span>
            <span className="sep">·</span>
            <span className="wx-mono">{id.slice(0, 8).toUpperCase()}</span>
          </div>
        </div>
        <div className="wx-ph-actions">
          <Link href="/panorama/customers" className="wx-btn secondary">
            回客户列表
          </Link>
        </div>
      </header>

      <div className={styles.content}>
        <Customer360Panel customerId={id} embedded withContext />
      </div>
    </div>
  );
}
