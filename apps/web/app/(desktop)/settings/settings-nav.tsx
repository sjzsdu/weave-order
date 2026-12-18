"use client";

import Link from "next/link";
import type { Capability } from "@weave-order/schema";
import { SETTINGS_NAV_GROUPS, SETTINGS_NAV_ITEMS } from "@weave-order/schema";
import styles from "./settings.module.css";

/**
 * 设置页左栏：一层直达 13 个分栏，分四组小标题（WAN-446）。
 *
 * 为什么是真链接而不是按钮：`?section=` 是可分享的深链，
 * 「把这一栏的设置发给同事」要用中键或新窗口打开才顺手。
 * 当前分栏用 `aria-current="page"` 标记（不是 tablist——这里没有第二层页签）。
 */
export function SettingsNav({ activeKey }: { activeKey: string }) {
  return (
    <nav aria-label="设置分栏" className={styles.nav}>
      {SETTINGS_NAV_GROUPS.map((group) => (
        <div key={group.key} className={styles.navGroup}>
          <div className={styles.navGroupLabel}>{group.label}</div>
          {group.items.map((item) => {
            const active = item.key === activeKey;
            return (
              <Link
                key={item.key}
                href={`/settings?section=${item.key}`}
                scroll={false}
                aria-current={active ? "page" : undefined}
                className={`${styles.navItem} ${active ? styles.navItemOn : ""}`}
              >
                {item.label}
              </Link>
            );
          })}
        </div>
      ))}
    </nav>
  );
}

/**
 * `?section=` → 分栏键。
 *
 * 旧键一律直达：同事发过的深链不能因为改了 IA 就失效。
 * 不认识的键回落到默认落点：有成员管理权的人落在「成员与权限」（旧结构第一组），
 * 其余人落在第一个能调整的分栏——一个都不能调就只能落到第一个分栏的只读态。
 */
export function resolveSectionKey(requested: string, capabilities: readonly Capability[]): string {
  const known = SETTINGS_NAV_ITEMS.find((item) => item.key === requested);
  if (known) return known.key;
  const members = SETTINGS_NAV_ITEMS.find((item) => item.key === "members");
  if (members?.manageCapability && capabilities.includes(members.manageCapability)) {
    return members.key;
  }
  const manageable = SETTINGS_NAV_ITEMS.find(
    (item) => item.manageCapability && capabilities.includes(item.manageCapability),
  );
  return manageable?.key ?? SETTINGS_NAV_ITEMS[0]!.key;
}
