"use client";

import { Fragment, useEffect, useState } from "react";
import type { Capability, Currency, DataScope, MemberRole, TeamInvite } from "@weave-order/schema";
import {
  CAPABILITY_ROLES,
  Capability as CapabilityEnum,
  MEMBER_ROLE_LABEL,
  memberRoleLabel,
} from "@weave-order/schema";
import { useApi } from "@/providers";
import { track } from "@/analytics";
import { formatMoney } from "@weave-order/ui";
import { ApiErrorNotice } from "@/api-error-notice";
import styles from "./settings.module.css";

/**
 * 角色下拉与能力矩阵必须共用同一份中文名，否则会出现
 * 「矩阵里有经理、邀请时只能选主管」的权限认知断层（WAN-204）。
 */
const ROLE_OPTIONS: Array<{ value: MemberRole; label: string }> = (
  Object.keys(MEMBER_ROLE_LABEL) as MemberRole[]
).map((value) => ({ value, label: memberRoleLabel(value) }));

const SCOPE_OPTIONS: Array<{ value: DataScope; label: string }> = [
  { value: "ALL", label: "全公司" },
  { value: "TEAM", label: "本组" },
  { value: "OWN", label: "本人" },
];

const INVITE_STATUS_LABEL: Record<TeamInvite["status"], string> = {
  INVITED: "待接受",
  ACTIVE: "已加入",
  DISABLED: "已停用",
};

/** 成员行怎么称呼：姓名 → 邮箱 → 状态兜底，绝不显示 SSO 主键。 */
function memberLabel(item: TeamInvite): string {
  if (item.isSelf) return "我";
  const name = item.displayName?.trim();
  if (name) return name;
  if (item.email.includes("@")) return item.email;
  return item.status === "INVITED"
    ? "待接受的邀请"
    : item.status === "DISABLED"
      ? "已停用的同事"
      : "已加入的同事";
}

/**
 * 失败提示的统一口径（WAN-389）：标题 + 说明 + 下一步（重试 / 重新登录）。
 *
 * 这里只存原始异常，展示时交给 `ApiErrorNotice` 分流；
 * 以前各处只取 `triageApiError(...).detail`，标题被丢掉，
 * 401 类失败也没有「重新登录」入口。
 */
type Failure = { cause: unknown; fallbackTitle: string };

/** 行内错误：接口失败走统一口径，本地校验（比如审批额度填错）只是一句话。 */
type RowError =
  | { id: string; kind: "text"; message: string }
  | { id: string; kind: "api"; cause: unknown; fallbackTitle: string };

const CAPABILITY_LABEL: Record<Capability, string> = {
  "customer.write": "维护客户 / 联系人",
  "sample.write": "维护样品",
  "sample.cost.view": "查看成本底线",
  "quote.write": "起草 / 修改报价",
  "quote.approve": "审批报价",
  "quote.confirm": "确认最终价格",
  "quote.workbench.view": "使用报价工作台",
  "quote.price.override": "越过建议价定价",
  "sampleShipment.confirm": "确认寄样",
  "item.write": "新建 / 流转事项",
  "shipment.write": "创建发货单",
  "shipment.confirm": "确认发货",
  "pricing.cross_person.read": "查看他人定价",
  "pricing.policy.edit": "编辑定价策略",
  "pricing.policy.edit.company": "编辑公司级定价策略",
  "member.invite": "邀请 / 管理成员",
  "member.owner.grant": "授予老板角色",
  "settings.edit": "编辑组织设置",
  "resource.merge": "合并客户 / 样品",
  "print.template.publish.html": "发布打印模板",
  "print.execute": "发起打印 / 补打",
  "receivable.read": "查看应收",
  "payment.record": "登记回款",
  "panorama.orders.view": "查看订单",
  "audit.read.all": "查看全公司日志",
  "audit.read.own": "查看自己的操作",
  "contact.pii.view": "查看联系人手机 / 邮箱",
  "field_options.manage": "管理字段选项",
  "data.import": "导入数据",
  "billing.view": "查看用量与订阅",
};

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
 * 成员与权限（设置左栏第二个分栏）。
 *
 * 编辑控件只在 `member.invite` 具备时渲染；真正的拒绝来自服务端能力表，
 * 前端隐藏只减少误触，不是安全边界。
 */
export function MembersSection({
  selfMembershipId,
  canManage,
  canGrantOwner,
  currency,
}: {
  selfMembershipId: string;
  canManage: boolean;
  canGrantOwner: boolean;
  currency: Currency;
  role: MemberRole;
}) {
  const api = useApi();
  const [members, setMembers] = useState<TeamInvite[]>([]);
  const [loading, setLoading] = useState(true);
  const [email, setEmail] = useState("");
  const [inviteRole, setInviteRole] = useState<MemberRole>("SALES");
  // 邀请时定的数据范围：与角色叠加生效，默认「本人」。
  const [inviteScope, setInviteScope] = useState<DataScope>("OWN");
  const [channel, setChannel] = useState<"email" | "sms">("email");
  const [phone, setPhone] = useState("");
  const [busy, setBusy] = useState(false);
  const [inviteFailure, setInviteFailure] = useState<Failure | null>(null);
  const [link, setLink] = useState<string | null>(null);
  const [delivery, setDelivery] = useState<TeamInvite["delivery"]>(null);
  const [toast, setToast] = useState<string | null>(null);
  const [editingId, setEditingId] = useState<string | null>(null);
  const [editRole, setEditRole] = useState<MemberRole>("SALES");
  const [editScope, setEditScope] = useState<DataScope>("OWN");
  const [editLimit, setEditLimit] = useState("");
  const [savingId, setSavingId] = useState<string | null>(null);
  const [rowError, setRowError] = useState<RowError | null>(null);
  const [revokingId, setRevokingId] = useState<string | null>(null);
  // 撤销邀请是权限变更，要先问一句（WAN-383：以前一点就真删，跟样品归档的确认不一致）。
  const [revokeConfirmId, setRevokeConfirmId] = useState<string | null>(null);
  const [statusBusyId, setStatusBusyId] = useState<string | null>(null);
  const [memberSearch, setMemberSearch] = useState("");
  const [roleFilter, setRoleFilter] = useState<MemberRole | "ALL">("ALL");
  const [statusFilter, setStatusFilter] = useState<TeamInvite["status"] | "ALL">("ALL");
  // 名单读失败要说清楚是哪一类失败，并给重试（WAN-383）；
  // 读不出来时不能再说「没有匹配的成员」，把用户引到错误结论上（WAN-389）。
  const [listFailure, setListFailure] = useState<Failure | null>(null);
  const [refreshing, setRefreshing] = useState(false);

  useEffect(() => {
    let cancelled = false;
    api
      .listTeam()
      .then((rows) => {
        if (cancelled) return;
        setMembers(rows);
        setListFailure(null);
      })
      .catch((cause) => {
        // 没权限时矩阵仍然可读，但要说清楚「成员名单没读出来」而不是假装没有成员。
        if (!cancelled) setListFailure({ cause, fallbackTitle: "成员名单暂时读不出来" });
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [api]);

  useEffect(() => {
    if (!toast) return;
    const timer = window.setTimeout(() => setToast(null), 4000);
    return () => window.clearTimeout(timer);
  }, [toast]);

  // 邀请不能直接给 OWNER（契约 `MemberRole.exclude(["OWNER"])`）：老板身份只能
  // 通过「调整已有成员」授予，避免邀请链接被转发后直接拿到最高权限。
  const inviteRoleChoices = ROLE_OPTIONS.filter((option) => option.value !== "OWNER");
  const roleChoices = ROLE_OPTIONS.filter((option) => option.value !== "OWNER" || canGrantOwner);

  /** 重读名单：成功就更新行，失败就说清楚是哪一类失败（WAN-383）。 */
  async function refresh() {
    setRefreshing(true);
    try {
      const rows = await api.listTeam();
      setMembers(rows);
      setListFailure(null);
    } catch (cause) {
      setListFailure({ cause, fallbackTitle: "成员名单暂时读不出来" });
    } finally {
      setRefreshing(false);
    }
  }

  async function invite(event: React.FormEvent) {
    event.preventDefault();
    setBusy(true);
    setInviteFailure(null);
    setLink(null);
    try {
      const created = await api.inviteMember({
        email: email.trim(),
        role: inviteRole as Exclude<MemberRole, "OWNER">,
        dataScope: inviteScope,
        channel,
        ...(channel === "sms" && phone.trim() ? { phone: phone.trim() } : {}),
      });
      setLink(created.url);
      setDelivery(created.delivery);
      track("invite_created", { role: inviteRole });
      setEmail("");
      await refresh();
    } catch (cause) {
      setInviteFailure({ cause, fallbackTitle: "邀请失败" });
    } finally {
      setBusy(false);
    }
  }

  function startEdit(item: TeamInvite) {
    setEditingId(item.membershipId);
    setRowError(null);
    setEditRole(item.role);
    setEditScope(item.dataScope ?? "OWN");
    setEditLimit(
      item.approvalLimitAmount === null || item.approvalLimitAmount === undefined
        ? ""
        : (item.approvalLimitAmount / 100).toFixed(2),
    );
  }

  async function saveEdit(item: TeamInvite) {
    const trimmed = editLimit.trim();
    const limitCents = trimmed === "" ? null : Math.round(Number(trimmed) * 100);
    if (limitCents !== null && (!Number.isFinite(limitCents) || limitCents < 0)) {
      setRowError({
        id: item.membershipId,
        kind: "text",
        message: "审批额度要填正数金额，或留空表示按角色规则",
      });
      return;
    }
    setSavingId(item.membershipId);
    setRowError(null);
    try {
      const updated = await api.updateTeamMember(item.membershipId, {
        role: editRole,
        dataScope: editScope,
        approvalLimitAmount: limitCents,
      });
      setMembers((rows) =>
        rows.map((row) => (row.membershipId === updated.membershipId ? updated : row)),
      );
      setEditingId(null);
      setToast(`已更新 ${memberLabel(updated)} 的权限`);
    } catch (cause) {
      setRowError({
        id: item.membershipId,
        kind: "api",
        cause,
        fallbackTitle: "保存失败",
      });
    } finally {
      setSavingId(null);
    }
  }

  async function revoke(item: TeamInvite) {
    setRevokingId(item.membershipId);
    setRowError(null);
    try {
      await api.revokeInvite(item.membershipId);
      setMembers((rows) => rows.filter((row) => row.membershipId !== item.membershipId));
      setToast(`已撤销给 ${item.email} 的邀请，原链接已失效`);
    } catch (cause) {
      setRowError({
        id: item.membershipId,
        kind: "api",
        cause,
        fallbackTitle: "撤销失败",
      });
    } finally {
      setRevokingId(null);
      setRevokeConfirmId(null);
    }
  }

  async function toggleStatus(item: TeamInvite, status: "ACTIVE" | "DISABLED") {
    setStatusBusyId(item.membershipId);
    setRowError(null);
    try {
      const updated = await api.setTeamMemberStatus(item.membershipId, { status });
      setMembers((rows) =>
        rows.map((row) => (row.membershipId === updated.membershipId ? updated : row)),
      );
      setToast(
        status === "DISABLED"
          ? `已停用 ${memberLabel(updated)}，对方立即失去访问`
          : `已恢复 ${memberLabel(updated)} 的访问`,
      );
    } catch (cause) {
      setRowError({
        id: item.membershipId,
        kind: "api",
        cause,
        fallbackTitle: status === "DISABLED" ? "停用失败" : "恢复失败",
      });
    } finally {
      setStatusBusyId(null);
    }
  }

  const activeCount = members.filter((item) => item.status === "ACTIVE").length;
  const disabledCount = members.filter((item) => item.status === "DISABLED").length;
  // 待接受的邀请也是一等人：以前它不进任何桶，「2 人」对不上「1 启用 / 0 停用」（WAN-383）。
  const invitedCount = members.filter((item) => item.status === "INVITED").length;
  const shown = members.filter((item) => {
    const keyword = memberSearch.trim().toLowerCase();
    if (keyword && !`${memberLabel(item)} ${item.email}`.toLowerCase().includes(keyword)) return false;
    if (roleFilter !== "ALL" && item.role !== roleFilter) return false;
    if (statusFilter !== "ALL" && item.status !== statusFilter) return false;
    return true;
  });

  // 名单读不出来、手上又没有任何成员时，表格体换成错误态：
  // 一条红色报错下面跟一句「没有匹配的成员」，用户会以为真的没成员（WAN-389）。
  const listUnavailable = listFailure !== null && members.length === 0;
  const listNotice = listFailure ? (
    <ApiErrorNotice
      error={listFailure.cause}
      fallbackTitle={listFailure.fallbackTitle}
      onRetry={() => void refresh()}
      retrying={refreshing}
    />
  ) : null;

  return (
    <div className={`wx-content ${styles.contentMbr}`}>
      <div className="wx-col">
      <section className={`wx-card ${styles.memCard}`}>
        <div className="wx-card-head">
          <h2>成员</h2>
          {/* 名单读不出来时不能说「成员 0」，与 :389 共用 listUnavailable（WAN-393）。 */}
          <span className="sub">{listUnavailable ? "—" : members.length}</span>
          <span className="right">角色决定上限 · 数据范围单独设</span>
        </div>
        <div className={styles.filterBar}>
          <input
            className={`wx-input ${styles.filterSearch}`}
            value={memberSearch}
            aria-label="搜索成员"
            placeholder="搜索姓名或邮箱"
            onChange={(event) => setMemberSearch(event.target.value)}
          />
          <select
            className={`wx-input ${styles.filterSelect}`}
            aria-label="筛选"
            value={roleFilter}
            onChange={(event) => setRoleFilter(event.target.value as MemberRole | "ALL")}
          >
            <option value="ALL">全部角色</option>
            {ROLE_OPTIONS.map((option) => (
              <option key={option.value} value={option.value}>
                {option.label}
              </option>
            ))}
          </select>
          <select
            className={`wx-input ${styles.filterSelect}`}
            aria-label="状态筛选"
            value={statusFilter}
            onChange={(event) =>
              setStatusFilter(event.target.value as TeamInvite["status"] | "ALL")
            }
          >
            <option value="ALL">全部状态</option>
            <option value="ACTIVE">已加入</option>
            <option value="INVITED">待接受</option>
            <option value="DISABLED">已停用</option>
          </select>
          <span className={styles.hint}>
            {listUnavailable
              ? "名单没读出来，人数未知"
              : `共 ${members.length} 人 · ${activeCount} 启用 / ${disabledCount} 停用 / ${invitedCount} 待接受`}
          </span>
        </div>

        {toast ? (
          <div className="wx-notice green" style={{ margin: "8px 12px 0" }}>
            <span>{toast}</span>
          </div>
        ) : null}

        {loading ? (
          <div className="wx-card-body">
            <p className={styles.hint}>正在读取成员…</p>
          </div>
        ) : listUnavailable ? (
          // 读不出来就用错误态替换表格体，不再同时显示「没有匹配的成员」。
          <div className="wx-card-body" style={{ padding: 0 }}>
            <div style={{ margin: 12 }}>{listNotice}</div>
          </div>
        ) : (
          <div className="wx-card-body" style={{ padding: 0 }}>
            {listNotice ? <div style={{ margin: "8px 12px 0" }}>{listNotice}</div> : null}
            <table className={`wx-table ${styles.memT}`}>
              <thead>
                <tr>
                  <th>成员</th>
                  <th>角色</th>
                  <th>数据范围</th>
                  <th>审批上限</th>
                  <th>状态</th>
                  <th>加入时间</th>
                  {canManage ? <th className="t-right">操作</th> : null}
                </tr>
              </thead>
              <tbody>
                {shown.length === 0 ? (
                  <tr>
                    <td colSpan={canManage ? 7 : 6}>
                      <div className="wx-empty">
                        <b>没有匹配的成员</b>
                        <p>换个姓名、角色或状态试试。</p>
                      </div>
                    </td>
                  </tr>
                ) : (
                  shown.map((item) => {
                    const editing = editingId === item.membershipId;
                    const ownerRow = item.role === "OWNER";
                    const isSelf = item.isSelf === true || item.membershipId === selfMembershipId;
                    const canEditRow = canManage && (!ownerRow || canGrantOwner) && !isSelf;
                    return (
                      <Fragment key={item.membershipId}>
                        <tr>
                          <td>
                            <span className={styles.mem}>
                              <span className={`wx-avatar ${styles.avatar}`}>
                                {memberLabel(item).slice(0, 1)}
                              </span>
                              <span className={styles.memMain}>
                                <b>{memberLabel(item)}</b>
                                <span>{item.email}</span>
                              </span>
                            </span>
                          </td>
                          <td>
                            {editing ? (
                              <select
                                aria-label="改派"
                                value={editRole}
                                onChange={(event) => setEditRole(event.target.value as MemberRole)}
                                className="wx-input"
                              >
                                {roleChoices.map((option) => (
                                  <option key={option.value} value={option.value}>
                                    {option.label}
                                  </option>
                                ))}
                              </select>
                            ) : (
                              <span>
                                <span className={`wx-tag blue ${styles.roleChip}`}>
                                  {item.role}
                                </span>
                                <span className="t-sub">{memberRoleLabel(item.role)}</span>
                              </span>
                            )}
                          </td>
                          <td>
                            {editing ? (
                              <select
                                aria-label="数据范围"
                                value={editScope}
                                onChange={(event) => setEditScope(event.target.value as DataScope)}
                                className="wx-input"
                              >
                                {SCOPE_OPTIONS.map((option) => (
                                  <option key={option.value} value={option.value}>
                                    {option.label}
                                  </option>
                                ))}
                              </select>
                            ) : (
                              <span>
                                <span className="wx-mono">{item.dataScope ?? "OWN"}</span>
                                <span className="t-sub">
                                  {SCOPE_OPTIONS.find((option) => option.value === item.dataScope)
                                    ?.label ?? "本人"}
                                </span>
                              </span>
                            )}
                          </td>
                          <td>
                            {editing ? (
                              <input
                                aria-label="审批上限"
                                inputMode="decimal"
                                value={editLimit}
                                onChange={(event) => setEditLimit(event.target.value)}
                                placeholder="留空 = 按角色规则"
                                className="wx-input"
                              />
                            ) : item.approvalLimitAmount === null ||
                              item.approvalLimitAmount === undefined ? (
                              <span className="wx-mono">不限</span>
                            ) : (
                              <span className="wx-mono">
                                {formatMoney({ amount: item.approvalLimitAmount, currency })}
                              </span>
                            )}
                          </td>
                          <td>
                            <span
                              className={`wx-badge ${
                                item.status === "ACTIVE"
                                  ? "ok"
                                  : item.status === "INVITED"
                                    ? "draft"
                                    : "neutral"
                              }`}
                            >
                              {INVITE_STATUS_LABEL[item.status] ?? "已加入"}
                            </span>
                          </td>
                          <td className="wx-mono">
                            {new Date(item.createdAt).toLocaleDateString("zh-CN")}
                          </td>
                          {canManage ? (
                            <td className="t-actions">
                              {editing ? (
                                <span className="inline-flex gap-2">
                                  <button
                                    type="button"
                                    className="wx-btn tiny primary"
                                    onClick={() => void saveEdit(item)}
                                    disabled={savingId === item.membershipId}
                                  >
                                    {savingId === item.membershipId ? "保存中…" : "保存"}
                                  </button>
                                  <button
                                    type="button"
                                    className="wx-btn tiny ghost"
                                    onClick={() => setEditingId(null)}
                                  >
                                    取消
                                  </button>
                                </span>
                              ) : item.status === "INVITED" ? (
                                revokeConfirmId === item.membershipId ? (
                                  <span className="inline-flex items-center gap-2">
                                    <span className="t-sub">撤销后原链接失效？</span>
                                    <button
                                      type="button"
                                      className="wx-link-btn"
                                      onClick={() => void revoke(item)}
                                      disabled={revokingId === item.membershipId}
                                    >
                                      {revokingId === item.membershipId ? "撤销中…" : "确认撤销"}
                                    </button>
                                    <button
                                      type="button"
                                      className="wx-link-btn"
                                      onClick={() => setRevokeConfirmId(null)}
                                      disabled={revokingId === item.membershipId}
                                    >
                                      取消
                                    </button>
                                  </span>
                                ) : (
                                  <button
                                    type="button"
                                    className="wx-link-btn"
                                    onClick={() => setRevokeConfirmId(item.membershipId)}
                                    disabled={revokingId === item.membershipId}
                                  >
                                    {revokingId === item.membershipId ? "撤销中…" : "撤销邀请"}
                                  </button>
                                )
                              ) : item.status === "DISABLED" ? (
                                canEditRow ? (
                                  <button
                                    type="button"
                                    className="wx-link-btn"
                                    onClick={() => void toggleStatus(item, "ACTIVE")}
                                    disabled={statusBusyId === item.membershipId}
                                  >
                                    {statusBusyId === item.membershipId ? "恢复中…" : "恢复"}
                                  </button>
                                ) : (
                                  <span className="wx-faint">—</span>
                                )
                              ) : canEditRow ? (
                                <span className="inline-flex gap-3">
                                  <button
                                    type="button"
                                    className="wx-link-btn"
                                    onClick={() => startEdit(item)}
                                  >
                                    调整
                                  </button>
                                  <button
                                    type="button"
                                    className="wx-link-btn"
                                    onClick={() => void toggleStatus(item, "DISABLED")}
                                    disabled={statusBusyId === item.membershipId}
                                  >
                                    {statusBusyId === item.membershipId ? "停用中…" : "停用"}
                                  </button>
                                </span>
                              ) : (
                                <span className="wx-faint">—</span>
                              )}
                            </td>
                          ) : null}
                        </tr>
                        {rowError && rowError.id === item.membershipId ? (
                          <tr>
                            <td colSpan={canManage ? 7 : 6}>
                              {rowError.kind === "api" ? (
                                // 接口失败与全局提示同一口径：标题 + 说明 + 下一步（WAN-389）。
                                <div style={{ margin: "0 12px 8px" }}>
                                  <ApiErrorNotice
                                    error={rowError.cause}
                                    fallbackTitle={rowError.fallbackTitle}
                                  />
                                </div>
                              ) : (
                                <div className="wx-notice red" style={{ margin: "0 12px 8px" }}>
                                  <span>{rowError.message}</span>
                                </div>
                              )}
                            </td>
                          </tr>
                        ) : null}
                      </Fragment>
                    );
                  })
                )}
              </tbody>
            </table>
          </div>
        )}
        <div className="wx-card-foot">
          <span>角色只决定能力上限，数据范围决定同一能力下能看到多少数据。</span>
          <span className="u-right">审批上限仅旧版审批形态使用</span>
        </div>
      </section>

      {canManage ? (
        <section className="wx-card">
          <div className="wx-card-head">
            <h2>邀请成员</h2>
            <span className="sub">链接 7 天有效</span>
            <span className="right">不能授予 OWNER</span>
          </div>
          <div className="wx-card-body">
            <form onSubmit={(event) => void invite(event)} className={styles.invGrid}>
              <label className="wx-field full">
                邮箱
                <input
                  type="email"
                  required
                  value={email}
                  aria-label="邮箱"
                  onChange={(event) => setEmail(event.target.value)}
                  placeholder="name@yunjin.cn"
                  className="wx-input"
                />
              </label>
              <label className="wx-field">
                角色
                <select
                  value={inviteRole}
                  aria-label="角色"
                  onChange={(event) => setInviteRole(event.target.value as MemberRole)}
                  className="wx-input"
                >
                  {inviteRoleChoices.map((option) => (
                    <option key={option.value} value={option.value}>
                      {option.label}
                    </option>
                  ))}
                </select>
              </label>
              {/* 数据范围：邀请时定一次，与角色叠加生效（WAN-383 之前这里挂的是通知方式）。 */}
              <label className="wx-field">
                数据范围
                <select
                  value={inviteScope}
                  aria-label="数据范围"
                  onChange={(event) => setInviteScope(event.target.value as DataScope)}
                  className="wx-input"
                >
                  {SCOPE_OPTIONS.map((option) => (
                    <option key={option.value} value={option.value}>
                      {option.label}
                    </option>
                  ))}
                </select>
              </label>
              <label className="wx-field">
                通知方式
                <select
                  value={channel}
                  aria-label="通知方式"
                  onChange={(event) => setChannel(event.target.value as "email" | "sms")}
                  className="wx-input"
                >
                  <option value="email">邮件通知</option>
                  <option value="sms">短信通知</option>
                </select>
              </label>
              {channel === "sms" ? (
                <label className="wx-field full">
                  手机号
                  <input
                    required
                    value={phone}
                    onChange={(event) => setPhone(event.target.value)}
                    placeholder="13800000000"
                    className="wx-input"
                  />
                </label>
              ) : null}
              <div className="full" style={{ display: "flex", gap: 8, alignItems: "center" }}>
                <button
                  type="submit"
                  className="wx-btn primary"
                  disabled={
                    busy || !email.includes("@") || (channel === "sms" && phone.trim().length < 6)
                  }
                >
                  {busy ? "生成中…" : "生成邀请链接"}
                </button>
              </div>
            </form>
            {inviteFailure ? (
              // 邀请失败与全局提示同一口径：标题 + 说明 + 下一步（WAN-389）。
              <div style={{ marginTop: 8 }}>
                <ApiErrorNotice
                  error={inviteFailure.cause}
                  fallbackTitle={inviteFailure.fallbackTitle}
                />
              </div>
            ) : null}
            {delivery ? (
              <p className={styles.hint} style={{ marginTop: 8 }}>
                {delivery.ok
                  ? `已通过${delivery.channel === "sms" ? "短信" : "邮件"}发送，也可以复制下面的链接。`
                  : `没有发出通知（${delivery.detail ?? "发送通道不可用"}），请复制下面的链接自己发送。`}
              </p>
            ) : null}
            {link ? (
              <div style={{ display: "flex", gap: 8, marginTop: 8 }}>
                <input
                  readOnly
                  value={link}
                  aria-label="邀请链接"
                  onFocus={(event) => event.currentTarget.select()}
                  className="wx-input mono"
                />
                <button
                  type="button"
                  className="wx-btn secondary"
                  onClick={() => void navigator.clipboard.writeText(link)}
                >
                  复制
                </button>
              </div>
            ) : null}
          </div>
        </section>
      ) : null}

      </div>
      <div className="wx-col">
        <section className={`wx-card ${styles.roleCard}`}>
          <div className="wx-card-head">
            <h2>角色说明</h2>
            <span className="sub">{MATRIX_ROLES.length}</span>
            <span className="right">固定角色</span>
          </div>
          <div className={styles.roleBody}>
            {MATRIX_ROLES.map((item) => (
              <div className={styles.roleRow} key={item}>
                <div className={styles.rl}>
                  <b>{item}</b>
                  <span>{memberRoleLabel(item)}</span>
                </div>
                <p>
                  {item === "OWNER"
                    ? "全部能力；唯一可授予 OWNER、合并客户/样品、发布打印模板。"
                    : item === "MANAGER"
                      ? "除公司级策略、授予老板外的全部管理能力。"
                      : item === "SALES"
                        ? "报价起草与审批；不能确认最终价、不能看成本底线。"
                        : item === "MERCHANDISER"
                          ? "订单、打印、样品读；没有报价写权限。"
                          : item === "SAMPLE_ADMIN"
                            ? "样品维护与成本可见；不能报价、不能管成员。"
                            : item === "FINANCE"
                              ? "应收、成本、打印；不能起草或审批报价。"
                              : "只读；手机与邮箱脱敏，不可打印外发。"}
                </p>
              </div>
            ))}
            <div className={styles.roleSec}>
              <span className={styles.secT}>数据范围</span>
              <span className={styles.hint}>与能力叠加生效</span>
            </div>
            <div className={styles.scopeList}>
              {SCOPE_OPTIONS.map((option) => (
                <div className={styles.scopeRow} key={option.value}>
                  <span className="wx-tag">{option.value}</span>
                  <span>{option.label}</span>
                </div>
              ))}
            </div>
            <div className="wx-notice blue" style={{ marginTop: 8 }}>
              <span>公司至少保留一名已加入的 OWNER；最后一名 OWNER 不能被降级或停用。</span>
            </div>
          </div>
        </section>

        <section className={`wx-card ${styles.roleCard}`}>
          <div className="wx-card-head">
            <h2>能力矩阵（只读）</h2>
            <span className="sub">{MATRIX_ROLES.length} 角色</span>
            <span className="right">服务端能力表为准</span>
          </div>
          <div className={styles.roleBody} style={{ padding: "0 8px 8px" }}>
            <table className={styles.matrixTable}>
              <thead>
                <tr>
                  <th>能力</th>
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
                    <td>
                      <b>{capability}</b>
                      <span>{CAPABILITY_LABEL[capability]}</span>
                    </td>
                    {MATRIX_ROLES.map((item) => {
                      const allowed = CAPABILITY_ROLES[capability].includes(item);
                      return (
                        <td
                          key={`${capability}-${item}`}
                          className={`${styles.mxCell} ${allowed ? "" : styles.mxNone}`}
                        >
                          {allowed ? (
                            <svg width="11" height="11" viewBox="0 0 12 12" fill="none" stroke="currentColor" strokeWidth="1.7" aria-hidden>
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
              <svg width="11" height="11" viewBox="0 0 12 12" fill="none" stroke="var(--wx-moss)" strokeWidth="1.7" aria-hidden>
                <path d="M2 6.4l2.6 2.6L10 3.4" />
              </svg>
              可执行
            </span>
            <span className={styles.mxLegend}>— 无此能力</span>
            <span className="u-right">前端隐藏只减少误触</span>
          </div>
        </section>
      </div>
    </div>
  );
}
