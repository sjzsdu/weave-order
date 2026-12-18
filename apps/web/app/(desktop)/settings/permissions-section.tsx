"use client";

import type { MemberRole } from "@weave-order/schema";
import {
  CAPABILITY_ROLES,
  Capability as CapabilityEnum,
  memberRoleLabel,
} from "@weave-order/schema";
import { CAPABILITY_LABEL } from "@/capability-label";
import styles from "./settings.module.css";

/** 矩阵里的角色列顺序：与成员页的角色说明卡保持同一顺序。 */
const MATRIX_ROLES: MemberRole[] = [
  "OWNER",
  "MANAGER",
  "SALES",
  "MERCHANDISER",
  "SAMPLE_ADMIN",
  "FINANCE",
  "VIEWER",
];

/**
 * 权限一览（独立分栏，WAN-446）。
 *
 * 这张表是「谁能做什么」的单一事实源：角色 × 能力。独立成栏后它独占整宽，
 * 不再挤在成员页的 340px 右栏里（WAN-402：每列被压到 22–38px，勾几乎看不清）。
 * 人人可读——它不是「谁能改」的设置项，是给所有人看的对照表。
 */
export function PermissionsSection() {
  return (
    <section className={`wx-card ${styles.matrixCard}`}>
      <div className="wx-card-head">
        <h2>权限一览</h2>
        <span className="sub">{MATRIX_ROLES.length} 种角色</span>
        <span className="right">按实际生效权限显示</span>
      </div>
      <div className={`${styles.roleBody} ${styles.scrollX}`} style={{ padding: "0 8px 8px" }}>
        <table className={styles.matrixTable}>
          <thead>
            <tr>
              <th>权限</th>
              {MATRIX_ROLES.map((item) => (
                <th
                  key={item}
                  title={item}
                  data-abbr={
                    item === "MERCHANDISER"
                      ? "MERCH"
                      : item === "SAMPLE_ADMIN"
                        ? "SAMPLE"
                        : item === "MANAGER"
                          ? "MGR"
                          : item === "FINANCE"
                            ? "FIN"
                            : item === "VIEWER"
                              ? "VIEW"
                              : item
                  }
                  className={styles.matrixHeadAbbr}
                >
                  {memberRoleLabel(item)}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {CapabilityEnum.options.map((capability) => (
              <tr key={capability}>
                <td title={capability}>
                  <b>{CAPABILITY_LABEL[capability]}</b>
                </td>
                {MATRIX_ROLES.map((item) => {
                  const allowed = CAPABILITY_ROLES[capability].includes(item);
                  return (
                    <td
                      key={`${capability}-${item}`}
                      className={`${styles.mxCell} ${allowed ? "" : styles.mxNone}`}
                    >
                      {allowed ? (
                        <svg
                          width="11"
                          height="11"
                          viewBox="0 0 12 12"
                          fill="none"
                          stroke="currentColor"
                          strokeWidth="1.7"
                          aria-hidden
                        >
                          <path d="M2 6.4l2.6 2.6L10 3.4" />
                        </svg>
                      ) : (
                        "—"
                      )}
                    </td>
                  );
                })}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <div className={`wx-card-foot ${styles.matrixFoot}`}>
        <span className={styles.mxLegend}>
          <svg
            width="11"
            height="11"
            viewBox="0 0 12 12"
            fill="none"
            stroke="var(--wx-moss)"
            strokeWidth="1.7"
            aria-hidden
          >
            <path d="M2 6.4l2.6 2.6L10 3.4" />
          </svg>
          可执行
        </span>
        <span className={styles.mxLegend}>— 无此能力</span>
        <span className="u-right">界面隐藏只减少误触，实际权限以这张表为准</span>
      </div>
    </section>
  );
}
