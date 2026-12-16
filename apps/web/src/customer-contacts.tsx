"use client";

import { useEffect, useMemo, useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { ApiError, useAuthContext } from "@weave-order/core";
import type { ContactWarning, CustomerContact } from "@weave-order/schema";
import { useApi } from "@/providers";
import { zodIssueList, zodIssueText } from "@/zod-issues";
import styles from "./customer-contacts.module.css";

/**
 * 客户 360 的联系人区 + 编辑抽屉（WAN-177）。
 *
 * 三条产品规则直接体现在交互里：
 * - 主要联系人只有一个，换主是独立动作，不需要先归档；
 * - 归档主要联系人必须先选继任者，防止客户突然「没有联系人」；
 * - VIEWER（无 contact.pii.view）看到掩码手机/邮箱，也没有编辑入口，
 *   避免把 `138****8000` 当成真实值回写。
 *
 * 展示层对齐 s-007：26px 头像、姓名 + 角色 tag + 主联系人 chip、手机/邮箱一行；
 * 换主 / 编辑 / 归档收进 hover 操作，保持右栏紧凑。
 */
export function CustomerContactsSection({
  customerId,
  contacts,
  onChanged,
}: {
  customerId: string;
  contacts: CustomerContact[];
  onChanged: () => Promise<unknown> | void;
}) {
  const api = useApi();
  const me = useAuthContext(api);
  const queryClient = useQueryClient();
  const capabilities = me.data && !("tenants" in me.data) ? me.data.capabilities : [];
  const canEdit = capabilities.includes("contact.pii.view");
  const [editing, setEditing] = useState<CustomerContact | "new" | null>(null);
  const [archiveTarget, setArchiveTarget] = useState<CustomerContact | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [warnings, setWarnings] = useState<ContactWarning[]>([]);
  // 折叠摘要：默认只展示前 3 位，客户联系人多的不把 360 首屏撑长。
  const [expanded, setExpanded] = useState(false);

  const primary = contacts.find((contact) => contact.isPrimary) ?? contacts[0] ?? null;

  async function refresh() {
    await Promise.all([
      onChanged(),
      queryClient.invalidateQueries({ queryKey: ["customers"] }),
    ]);
  }

  async function setPrimary(contact: CustomerContact) {
    if (busy) return;
    setBusy(true);
    setError(null);
    setWarnings([]);
    try {
      await api.setPrimaryCustomerContact(customerId, contact.id);
      await refresh();
    } catch (cause) {
      setError(messageOf(cause));
    } finally {
      setBusy(false);
    }
  }

  async function archive(contact: CustomerContact, successorContactId?: string) {
    if (busy) return;
    setBusy(true);
    setError(null);
    try {
      await api.archiveCustomerContact(customerId, contact.id, {
        ...(successorContactId ? { successorContactId } : {}),
      });
      setArchiveTarget(null);
      await refresh();
    } catch (cause) {
      setError(messageOf(cause));
    } finally {
      setBusy(false);
    }
  }

  return (
    <section className={styles.section} aria-label="联系人">
      <div className={styles.secHead}>
        <span className={styles.secTitle}>
          联系人 {contacts.length} 位
          {primary ? ` · 主联系人 ${primary.name}` : ""}
        </span>
        {canEdit && (
          <button type="button" className="wx-link-btn" onClick={() => setEditing("new")}>
            新增
          </button>
        )}
      </div>

      {warnings.length > 0 && (
        <div role="status" className={styles.warningBox}>
          {warnings.map((warning) => (
            <p key={`${warning.customerId}-${warning.message}`}>{warning.message}</p>
          ))}
        </div>
      )}
      {error && (
        <p role="alert" className={styles.errorBox}>
          {error}
        </p>
      )}

      {contacts.length === 0 ? (
        <p className={styles.empty}>还没有联系人，先补一位主要联系人。</p>
      ) : (
        <ul className={styles.contacts}>
          {(expanded ? contacts : contacts.slice(0, 3)).map((contact) => (
            <li key={contact.id} className={styles.contactRow}>
              <span
                className={`wx-avatar ${styles.avatar}${contact.isPrimary ? "" : ` ${styles.avatarBlue}`}`}
                aria-hidden
              >
                {contact.name.slice(0, 1)}
              </span>
              <div className={styles.contactMain}>
                <div className={styles.nameRow}>
                  <span className={styles.contactName}>{contact.name}</span>
                  {contact.role && <span className="wx-tag">{contact.role}</span>}
                  {contact.isPrimary && <span className={styles.primaryChip}>主联系人</span>}
                  {canEdit && (
                    <span className={styles.rowActions}>
                      {!contact.isPrimary && (
                        <button
                          type="button"
                          disabled={busy}
                          onClick={() => void setPrimary(contact)}
                          className={styles.rowAction}
                        >
                          设为主
                        </button>
                      )}
                      <button
                        type="button"
                        disabled={busy}
                        onClick={() => setEditing(contact)}
                        className={styles.rowAction}
                      >
                        编辑
                      </button>
                      <button
                        type="button"
                        disabled={busy}
                        onClick={() => setArchiveTarget(contact)}
                        className={`${styles.rowAction} ${styles.rowActionDanger}`}
                      >
                        归档
                      </button>
                    </span>
                  )}
                </div>
                <div className={styles.contactMeta}>
                  {contact.phone ?? "—"} · {contact.email ?? "—"}
                  {contact.wechat ? ` · 微信 ${contact.wechat}` : ""}
                </div>
                {contact.note && <div className={styles.contactNote}>备注 {contact.note}</div>}
              </div>
            </li>
          ))}
        </ul>
      )}

      {contacts.length > 3 && (
        <button
          type="button"
          onClick={() => setExpanded((current) => !current)}
          className={styles.expandBtn}
        >
          {expanded ? "收起" : `展开全部 ${contacts.length} 位联系人`}
        </button>
      )}

      {editing && (
        <ContactEditor
          customerId={customerId}
          contact={editing === "new" ? null : editing}
          onClose={() => setEditing(null)}
          onSaved={async (result) => {
            setEditing(null);
            setWarnings(result.warnings);
            await refresh();
          }}
        />
      )}

      {archiveTarget && (
        <ArchiveDialog
          contact={archiveTarget}
          candidates={contacts.filter((contact) => contact.id !== archiveTarget.id)}
          busy={busy}
          error={error}
          onCancel={() => {
            setArchiveTarget(null);
            setError(null);
          }}
          onConfirm={(successorContactId) => void archive(archiveTarget, successorContactId)}
        />
      )}
    </section>
  );
}

function messageOf(cause: unknown): string {
  if (cause instanceof ApiError) return cause.message;
  if (cause instanceof Error && cause.message) return cause.message;
  return "保存失败，请稍后重试";
}

/** 联系人字段 → 中文名：把 Zod issue 的 path 翻成用户认得的词。 */
const CONTACT_FIELD_LABEL: Record<string, string> = {
  name: "姓名",
  role: "角色",
  phone: "手机",
  email: "邮箱",
  wechat: "微信",
  note: "备注",
};

/** 保存失败的可读文案：Zod 的 issues JSON 一律不直接展示。 */
function contactSaveError(cause: unknown): string {
  const issues = zodIssueList(cause);
  if (issues) {
    const first = issues[0]!;
    return zodIssueText(first, CONTACT_FIELD_LABEL[first.path] ?? "联系人资料");
  }
  return messageOf(cause);
}

function ContactEditor({
  customerId,
  contact,
  onClose,
  onSaved,
}: {
  customerId: string;
  contact: CustomerContact | null;
  onClose: () => void;
  onSaved: (result: { warnings: ContactWarning[] }) => Promise<void> | void;
}) {
  const api = useApi();
  const [name, setName] = useState(contact?.name ?? "");
  const [role, setRole] = useState(contact?.role ?? "");
  const [phone, setPhone] = useState(contact?.phone ?? "");
  const [email, setEmail] = useState(contact?.email ?? "");
  const [wechat, setWechat] = useState(contact?.wechat ?? "");
  const [note, setNote] = useState(contact?.note ?? "");
  const [isPrimary, setIsPrimary] = useState(contact?.isPrimary ?? false);
  const [roles, setRoles] = useState<string[]>([]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    void api
      .contactRoles()
      .then((result) => {
        if (!cancelled) setRoles(result.roles.map((item) => item.label));
      })
      .catch(() => {
        // 选项加载失败不影响手输：角色本来就是自由文本，只少了建议。
      });
    return () => {
      cancelled = true;
    };
  }, [api]);

  const title = contact ? "编辑联系人" : "新增联系人";

  // 改任何一处输入就撤掉上一次保存的红条：否则用户改完还挂着旧错误，以为没生效。
  useEffect(() => {
    setError(null);
  }, [name, role, phone, email, wechat, note, isPrimary]);

  async function submit() {
    if (busy) return;
    const trimmed = name.trim();
    if (!trimmed) {
      setError("联系人姓名必填");
      return;
    }
    setBusy(true);
    setError(null);
    const payload = {
      name: trimmed,
      role: role.trim() || null,
      phone: phone.trim() || null,
      email: email.trim() || null,
      wechat: wechat.trim() || null,
      note: note.trim() || null,
      isPrimary,
    };
    try {
      const result = contact
        ? await api.updateCustomerContact(customerId, contact.id, payload)
        : await api.createCustomerContact(customerId, payload);
      await onSaved({ warnings: result.warnings });
    } catch (cause) {
      setError(contactSaveError(cause));
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className={styles.overlay} role="dialog" aria-modal="true" aria-label={title} onClick={onClose}>
      <form
        className={styles.drawer}
        onClick={(event) => event.stopPropagation()}
        onSubmit={(event) => {
          event.preventDefault();
          void submit();
        }}
      >
        <header className={styles.drawerHead}>
          <h3>{title}</h3>
          <button
            type="button"
            className="wx-btn ghost small"
            onClick={onClose}
            disabled={busy}
          >
            关闭
          </button>
        </header>
        <div className={styles.drawerBody}>
          {error && (
            <p role="alert" className={styles.errorBox}>
              {error}
            </p>
          )}
          <label className={styles.fieldLabel}>
            姓名（必填）
            <input
              autoFocus
              value={name}
              onChange={(event) => setName(event.target.value)}
              className="wx-input"
              placeholder="例如 周敏"
              maxLength={255}
            />
          </label>
          <label className={styles.fieldLabel}>
            角色
            <input
              list="contact-role-options"
              value={role}
              onChange={(event) => setRole(event.target.value)}
              className="wx-input"
              placeholder="采购 / 财务 / 跟单，或自定义"
              maxLength={64}
            />
            <datalist id="contact-role-options">
              {roles.map((option) => (
                <option key={option} value={option} />
              ))}
            </datalist>
          </label>
          <div className={styles.grid2}>
            <label className={styles.fieldLabel}>
              手机
              <input
                value={phone}
                onChange={(event) => setPhone(event.target.value)}
                className="wx-input"
                inputMode="tel"
                maxLength={64}
              />
            </label>
            <label className={styles.fieldLabel}>
              微信
              <input
                value={wechat}
                onChange={(event) => setWechat(event.target.value)}
                className="wx-input"
                maxLength={128}
              />
            </label>
          </div>
          <label className={styles.fieldLabel}>
            邮箱
            <input
              type="email"
              value={email}
              onChange={(event) => setEmail(event.target.value)}
              className="wx-input"
              maxLength={255}
            />
          </label>
          <label className={styles.fieldLabel}>
            备注
            <textarea
              value={note}
              onChange={(event) => setNote(event.target.value)}
              className="wx-textarea"
              maxLength={2000}
            />
          </label>
          <label className={styles.checkRow}>
            <input
              type="checkbox"
              checked={isPrimary}
              onChange={(event) => setIsPrimary(event.target.checked)}
              disabled={contact?.isPrimary}
            />
            设为主要联系人
            {contact?.isPrimary && (
              <span className={styles.contactMeta}>（要换主请用列表里的「设为主」）</span>
            )}
          </label>
        </div>
        <footer className={styles.drawerFoot}>
          <button type="button" className="wx-btn secondary small" onClick={onClose} disabled={busy}>
            取消
          </button>
          <button type="submit" className="wx-btn primary small" disabled={busy}>
            {busy ? "保存中…" : "保存"}
          </button>
        </footer>
      </form>
    </div>
  );
}

function ArchiveDialog({
  contact,
  candidates,
  busy,
  error,
  onCancel,
  onConfirm,
}: {
  contact: CustomerContact;
  candidates: CustomerContact[];
  busy: boolean;
  error: string | null;
  onCancel: () => void;
  onConfirm: (successorContactId?: string) => void;
}) {
  const [successorId, setSuccessorId] = useState(candidates[0]?.id ?? "");
  const needsSuccessor = contact.isPrimary;
  const canConfirm = !needsSuccessor || successorId !== "";
  const explanation = useMemo(
    () =>
      needsSuccessor
        ? "这是主要联系人。归档前必须选一位继任者，他会同时成为新的主要联系人。"
        : "归档后联系人不再出现在列表和下拉里，历史外发记录仍保留快照。",
    [needsSuccessor],
  );

  return (
    <div
      className={`${styles.overlay} ${styles.modalOverlay}`}
      role="dialog"
      aria-modal="true"
      aria-label="归档联系人"
      onClick={onCancel}
    >
      <div className={styles.modalCard} onClick={(event) => event.stopPropagation()}>
        <h3>归档「{contact.name}」</h3>
        <p>{explanation}</p>
        {needsSuccessor && (
          <label className={styles.fieldLabel} style={{ marginTop: 12 }}>
            继任的主要联系人
            <select
              value={successorId}
              onChange={(event) => setSuccessorId(event.target.value)}
              className="wx-input"
            >
              {candidates.length === 0 && <option value="">没有其他联系人可选</option>}
              {candidates.map((candidate) => (
                <option key={candidate.id} value={candidate.id}>
                  {candidate.name}
                  {candidate.role ? ` · ${candidate.role}` : ""}
                </option>
              ))}
            </select>
          </label>
        )}
        {error && <p className={styles.errorBox}>{error}</p>}
        <div className={styles.modalActions}>
          <button type="button" className="wx-btn secondary small" onClick={onCancel} disabled={busy}>
            取消
          </button>
          <button
            type="button"
            className="wx-btn primary small"
            disabled={busy || !canConfirm}
            onClick={() => onConfirm(needsSuccessor ? successorId : undefined)}
          >
            {busy ? "归档中…" : "确认归档"}
          </button>
        </div>
      </div>
    </div>
  );
}
