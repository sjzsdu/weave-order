"use client";

import { Suspense } from "react";
import { useSearchParams } from "next/navigation";
import { useAuthContext } from "@weave-order/core";
import { SETTINGS_NAV_ITEMS, memberRoleLabel } from "@weave-order/schema";
import { EmptyState, Spinner } from "@weave-order/ui";
import { useApi } from "@/providers";
import { SupportMailto } from "@/support";
import { useMounted } from "@/use-mounted";
import { SettingsNav, resolveSectionKey } from "./settings-nav";
import { SettingsSection } from "./settings-section";
import styles from "./settings.module.css";

/** 成员姓名：`name` 为空时退到邮箱，再退到「我」；绝不回退到 SSO 主键。 */
function memberDisplayName(me: { name: string | null; email: string | null }): string {
  return me.name?.trim() || me.email?.trim() || "我";
}

/**
 * 设置（⌘,）：管理面，不是业务窗口。
 *
 * 左栏一层直达 13 个分栏（组织 / 业务配置 / 小织 / 数据 四组小标题，WAN-446）；
 * 分栏选中态写进 `?section=`，因此「把某条设置发给同事」是一条可分享的深链。
 */
export default function SettingsPage() {
  return (
    <Suspense fallback={<div className="p-6 text-sm text-ink-400">正在连接织序…</div>}>
      <SettingsShell />
    </Suspense>
  );
}

function SettingsShell() {
  const mounted = useMounted();
  if (!mounted) {
    return <div className="p-6 text-sm text-ink-400">正在连接织序…</div>;
  }
  return <SettingsContent />;
}

function SettingsContent() {
  const api = useApi();
  const params = useSearchParams();
  const me = useAuthContext(api);

  if (me.isLoading) return <Spinner label="读取组织信息…" />;
  if (me.isError || !me.data) {
    return (
      <EmptyState
        title="组织信息读取失败"
        description={
          me.error instanceof Error
            ? me.error.message
            : "刷新页面重试一次；仍然不行就联系公司管理员。"
        }
        actions={
          <SupportMailto
            className="text-sm text-indigo-600 underline underline-offset-2"
            label="写信给我们"
          />
        }
      />
    );
  }
  if ("tenants" in me.data) {
    return (
      <EmptyState
        title="请先选择公司"
        description="选择要进入的公司后，这里会显示该公司的组织资料。"
      />
    );
  }

  const { tenant, membership, capabilities } = me.data;
  const activeKey = resolveSectionKey(params.get("section") ?? "", capabilities);
  const active = SETTINGS_NAV_ITEMS.find((item) => item.key === activeKey)!;
  // 无权限的分栏照常列出，进入后是只读态：藏起来只会让人以为功能不存在（WAN-446）。
  const canManage = !active.manageCapability || capabilities.includes(active.manageCapability);

  return (
    <div className={styles.page}>
      <div className="wx-pagehead">
        <div className="wx-ph-left">
          <div className="wx-eyebrow">设置</div>
          <div className="wx-title-row">
            <h1>{active.label}</h1>
            {canManage ? null : <span className="wx-badge neutral">只读</span>}
          </div>
          <div className="wx-ph-meta">
            <span>{tenant.name}</span>
            <span className="sep">·</span>
            <span>
              {memberDisplayName(me.data)}（{memberRoleLabel(membership.role)}）
            </span>
          </div>
        </div>
      </div>

      <div className={styles.layout}>
        <SettingsNav activeKey={activeKey} />
        <div className={styles.main}>
          <SettingsSection
            sectionKey={activeKey}
            tenant={tenant}
            membership={membership}
            selfName={memberDisplayName(me.data)}
            email={me.data.email}
            capabilities={capabilities}
            canManage={canManage}
          />
        </div>
      </div>
    </div>
  );
}
