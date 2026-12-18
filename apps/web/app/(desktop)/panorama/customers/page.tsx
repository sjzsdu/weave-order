"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useCallback, useEffect, useMemo, useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { useAuthContext, useCustomerList } from "@weave-order/core";
import type { Customer, CustomerFilter, CustomerListOptions } from "@weave-order/schema";
import { MEMBER_ROLE_LABEL } from "@weave-order/schema";
import { Spinner, formatMoney } from "@weave-order/ui";
import { useApi } from "@/providers";
import { useMounted } from "@/use-mounted";
import { ApiErrorNotice } from "@/api-error-notice";
import { Customer360Panel } from "@/customer-360";
import { CustomerForm } from "@/customer-form";
import { CustomerImport } from "@/customer-import";
import { FieldOptionsManager, optionLabel, useFieldOptions } from "@/field-options-manager";
import { ownerLabel } from "@/format";
import styles from "./customers.module.css";

const PAGE_SIZE = 100;

const SCOPE_LABEL: Record<string, string> = {
  ALL: "全部",
  TEAM: "本组",
  OWN: "本人",
};

/** 列表里的最近联系用「月-日 时:分」，与效果图一致；不换算成「几分钟前」。 */
function shortDateTime(iso: string): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return iso;
  const pad = (value: number) => String(value).padStart(2, "0");
  return `${pad(date.getMonth() + 1)}-${pad(date.getDate())} ${pad(date.getHours())}:${pad(date.getMinutes())}`;
}

function syncLabel(): string {
  return new Date().toLocaleTimeString("zh-CN", {
    hour: "2-digit",
    minute: "2-digit",
    hour12: false,
  });
}

export default function CustomersPage() {
  const mounted = useMounted();
  if (!mounted) {
    return <div className="p-6 text-sm text-ink-400">正在连接织序…</div>;
  }
  return <CustomersPageContent />;
}

function CustomersPageContent() {
  const api = useApi();
  const router = useRouter();
  const queryClient = useQueryClient();
  const me = useAuthContext(api);
  const membership = me.data && !("tenants" in me.data) ? me.data.membership : null;
  const capabilities = me.data && !("tenants" in me.data) ? me.data.capabilities : [];
  const myMembershipId = membership?.id ?? null;
  const canWrite = capabilities.includes("customer.write");
  const canImport = capabilities.includes("data.import");
  const canViewPii = capabilities.includes("contact.pii.view");
  // TEAM 范围下「我的」等于本组：后端已按团队过滤，这里把文案对齐。
  const mineLabel = membership?.dataScope === "TEAM" ? "本组" : "我的";
  const meLabel = me.data && !("tenants" in me.data) ? me.data.name?.trim() || "我" : "我";
  const [query, setQuery] = useState("");
  const [owner, setOwner] = useState<"mine" | "all">("mine");
  const [tier, setTier] = useState("");
  const [overdueOnly, setOverdueOnly] = useState(false);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [formOpen, setFormOpen] = useState(false);
  const [importOpen, setImportOpen] = useState(false);
  const [manageTierOpen, setManageTierOpen] = useState(false);
  const [created, setCreated] = useState<Customer | null>(null);
  // 商机转客户深链：商机 id 随 query 带入，保存后回跳并把商机绑定到此客户。
  const [opportunityId, setOpportunityId] = useState<string | null>(null);
  const [prefillName, setPrefillName] = useState<string | null>(null);
  const [convertError, setConvertError] = useState<unknown>(null);
  // 连停用项一起取：历史客户的等级 label 要靠它解析，下拉只展示 active。
  const tierOptions = useFieldOptions("customer.tier");
  const [exporting, setExporting] = useState(false);
  const [exportError, setExportError] = useState<unknown>(null);
  const [limit, setLimit] = useState(PAGE_SIZE);

  // 从时间线 / 别人发来的链接带 ?id= 进来直接选中；筛选也能分享。
  useEffect(() => {
    const params = new URLSearchParams(window.location.search);
    const id = params.get("id");
    if (id) setSelectedId(id);
    const initialQuery = params.get("q");
    if (initialQuery) setQuery(initialQuery);
    const initialOwner = params.get("owner");
    if (initialOwner === "all" || initialOwner === "mine") setOwner(initialOwner);
    const initialTier = params.get("tier");
    if (initialTier) setTier(initialTier);
    if (params.get("overdue") === "1") setOverdueOnly(true);
    // 深链入口：开张清单与 ⌘K 命令直接落到「新建客户 / 导入 CSV」，少两次点击。
    if (params.get("new") === "1") setFormOpen(true);
    // 商机「转为客户」：带 id 与公司名进来，预填表单；保存后回跳商机页并绑定。
    const opportunity = params.get("opportunityId");
    if (opportunity) {
      setOpportunityId(opportunity);
      const company = params.get("name");
      if (company) setPrefillName(company);
    }
    if (params.get("import") === "1") setImportOpen(true);
    // 设置页「客户与字段」直接打开等级治理弹层。
    if (params.get("manageTiers") === "1") setManageTierOpen(true);
  }, []);

  // 搜索走防抖，避免每敲一个字打一次后端。
  const [debouncedQuery, setDebouncedQuery] = useState("");
  useEffect(() => {
    const timer = setTimeout(() => setDebouncedQuery(query.trim()), 250);
    return () => clearTimeout(timer);
  }, [query]);

  // 列表与导出共用同一份筛选：导出范围必须等于用户看到的列表范围（WAN-285）。
  const sharedFilter = useMemo<CustomerFilter>(
    () => ({
      owner,
      ...(debouncedQuery ? { query: debouncedQuery } : {}),
      ...(tier ? { tier } : {}),
      ...(overdueOnly ? { overdueOnly: true } : {}),
    }),
    [owner, debouncedQuery, tier, overdueOnly],
  );

  const filters = useMemo<CustomerListOptions>(
    () => ({ ...sharedFilter, limit }),
    [sharedFilter, limit],
  );

  const customers = useCustomerList(api, filters);
  const items = customers.data ?? [];

  // 效果图里右列始终有客户全景：没有深链 id 时默认选中列表第一行。
  useEffect(() => {
    if (selectedId || items.length === 0) return;
    setSelectedId(items[0]!.id);
  }, [items, selectedId]);

  /*
   * WAN-403 B09：筛选后的结果集才是右列的真相。选中的客户被筛掉后还拿旧 id
   * 渲染「客户全景」，就会同屏出现「列表 0 家 / 详情 1 家」两种事实。
   * 这里按当前列表派生可见选中项；selectedId 状态不清空，清掉筛选后原选中
   * 还能回来，但结果集里没有它时右列只给空态，绝不拿旧数据冒充当前事实。
   */
  const selectedCustomer = items.find((customer) => customer.id === selectedId) ?? null;
  const selectionFilteredOut =
    selectedId !== null &&
    customers.data !== undefined &&
    !customers.isLoading &&
    !selectedCustomer;

  // 「一个客户都没有」和「筛选没结果」是两种空状态，文案与 CTA 完全不同。
  const narrowed = debouncedQuery !== "" || tier !== "" || overdueOnly || owner !== "mine";
  const isEmpty = items.length === 0;
  const overdueCount = items.filter((customer) => customer.overdueReceivableCount > 0).length;
  const canLoadMore = items.length >= limit && limit < 200;

  async function refreshCustomers() {
    await Promise.all([
      queryClient.invalidateQueries({ queryKey: ["customers"] }),
      // 全景的客户数要跟着变，否则切回工作台还是旧数字。
      queryClient.invalidateQueries({ queryKey: ["panorama"] }),
    ]);
  }

  /**
   * 导出联系人：后端按能力掩码并写一条 AUDIT_EXPORTED；前端只负责下载。
   * 带上当前筛选，导出范围 = 当前视图范围。
   */
  async function exportContacts() {
    if (exporting) return;
    setExporting(true);
    setExportError(null);
    try {
      const result = await api.exportContacts(sharedFilter);
      const blob = new Blob([`\uFEFF${result.csv}`], { type: "text/csv;charset=utf-8" });
      const url = URL.createObjectURL(blob);
      const anchor = document.createElement("a");
      anchor.href = url;
      anchor.download = `客户联系人-${new Date().toISOString().slice(0, 10)}.csv`;
      anchor.click();
      URL.revokeObjectURL(url);
    } catch (caught) {
      // 导出失败必须说一声：以前这里直接吞掉，用户以为点了没反应。
      setExportError(caught);
    } finally {
      setExporting(false);
    }
  }

  async function handleCreated(customer: Customer) {
    setFormOpen(false);
    setCreated(customer);
    // 从商机转来：客户已经建成，再把商机绑定到它并回跳；绑定失败也不能假装成功。
    if (opportunityId) {
      setConvertError(null);
      try {
        await api.convertOpportunity(opportunityId, { customerId: customer.id });
        await queryClient.invalidateQueries({ queryKey: ["opportunities"] });
        router.push(
          `/panorama/opportunities?converted=${encodeURIComponent(customer.name)}&tab=converted`,
        );
        return;
      } catch (caught) {
        setConvertError(caught);
        return;
      }
    }
    void refreshCustomers();
  }

  const dismissCreated = useCallback(() => setCreated(null), []);

  function clearFilters() {
    setQuery("");
    setTier("");
    setOverdueOnly(false);
    setOwner("mine");
    setLimit(PAGE_SIZE);
  }

  function openCustomer(id: string) {
    setSelectedId(id);
    const url = new URL(window.location.href);
    url.searchParams.set("id", id);
    window.history.replaceState(null, "", url.toString());
  }

  return (
    <div className={styles.page}>
      <div className="wx-pagehead">
        <div className="wx-ph-left">
          <div className="wx-eyebrow">客户 · 列表与客户全景</div>
          <div className="wx-title-row">
            <h1>客户</h1>
            {customers.data ? (
              <span className={owner === "mine" ? "wx-badge moss" : "wx-badge info"}>
                {owner === "mine" ? `${mineLabel}客户 ` : "全部 "}
                {items.length} 家
              </span>
            ) : null}
          </div>
          <div className="wx-ph-meta">
            <span>
              {meLabel}
              {membership ? ` · ${MEMBER_ROLE_LABEL[membership.role]}` : ""}
            </span>
            <span className="sep">·</span>
            <span>数据范围 {SCOPE_LABEL[membership?.dataScope ?? "OWN"] ?? "本人"}</span>
            <span className="sep">·</span>
            <span>{overdueOnly ? "仅看逾期" : "按最近联系倒序"}</span>
            <span className="sep">·</span>
            <span className="wx-mono">同步于 {syncLabel()}</span>
          </div>
        </div>
        <div className="wx-ph-actions">
          <button
            type="button"
            className="wx-btn secondary"
            disabled={!canImport}
            onClick={() => setImportOpen(true)}
          >
            导入客户 CSV
          </button>
          <button
            type="button"
            className="wx-btn secondary"
            disabled={!canViewPii || exporting}
            onClick={() => void exportContacts()}
          >
            {exporting ? "导出中…" : "导出联系人 CSV"}
          </button>
          <button
            type="button"
            className="wx-btn primary"
            disabled={!canWrite}
            onClick={() => setFormOpen(true)}
          >
            新建客户
          </button>
        </div>
      </div>

      {exportError ? (
        <div className="px-4 pt-3">
          <ApiErrorNotice
            error={exportError}
            fallbackTitle="导出联系人失败"
            onRetry={() => void exportContacts()}
            retrying={exporting}
          />
        </div>
      ) : null}

      <div className={`wx-content ${styles.content}`}>
        {/* ---------- 主区：客户表 ---------- */}
        <div className={`wx-col ${styles.mainCol}`}>
          <section className={`wx-card ${styles.listCard}`}>
            <div className="wx-card-head">
              <h2>客户列表</h2>
              <span className="sub">{customers.data ? `${items.length} 家` : "—"}</span>
              <div className="right">最近联系取客户回复 / 报价发送 / 寄样 / 人工跟进</div>
            </div>

            <div className={styles.toolbar}>
              <input
                className={`wx-input ${styles.search}`}
                value={query}
                onChange={(event) => setQuery(event.target.value)}
                placeholder="客户名 / 编号 / 联系人 / 手机 / 微信"
                aria-label="搜索客户"
              />
              <select
                className={`${styles.select}${owner === "mine" ? ` ${styles.selectHit}` : ""}`}
                value={owner}
                onChange={(event) => setOwner(event.target.value as "mine" | "all")}
                aria-label="负责人筛选"
              >
                <option value="mine">负责人：{mineLabel}</option>
                <option value="all">负责人：全部</option>
              </select>
              <select
                className={styles.select}
                value={tier}
                onChange={(event) => setTier(event.target.value)}
                aria-label="等级筛选"
              >
                <option value="">等级：全部</option>
                {tierOptions.options
                  .filter((option) => option.active)
                  .map((option) => (
                    <option key={option.id} value={option.code}>
                      {option.label}
                    </option>
                  ))}
              </select>
              <span className={styles.switchLabel}>
                <button
                  type="button"
                  role="switch"
                  aria-checked={overdueOnly}
                  aria-label="仅看逾期"
                  className={`${styles.switch}${overdueOnly ? ` ${styles.switchOn}` : ""}`}
                  onClick={() => setOverdueOnly((current) => !current)}
                />
                仅看逾期
              </span>
              {/* 治理入口长在选项被使用的地方：筛选旁就能改名/排序/合并/停用。 */}
              <button
                type="button"
                className={`wx-link-btn ${styles.manageLink}`}
                onClick={() => setManageTierOpen(true)}
              >
                管理等级
              </button>
            </div>

            <div className={styles.tableWrap}>
              {customers.isLoading ? (
                <div className={styles.tableState}>
                  <Spinner label="正在汇总客户…" />
                </div>
              ) : customers.isError ? (
                <div className={styles.tableState}>
                  <ApiErrorNotice
                    error={customers.error}
                    fallbackTitle="客户列表暂时不可用"
                    onRetry={() => void customers.refetch()}
                    retrying={customers.isFetching}
                  />
                </div>
              ) : isEmpty && !narrowed ? (
                <div className="wx-empty">
                  <b>还没有客户</b>
                  <p>
                    点「新建客户」手动建一个，或用页头的「导入客户 CSV」批量建（可先下载模板）。
                  </p>
                  <div className="flex flex-wrap justify-center gap-2">
                    <button
                      type="button"
                      className="wx-btn primary small"
                      disabled={!canWrite}
                      onClick={() => setFormOpen(true)}
                    >
                      新建客户
                    </button>
                  </div>
                </div>
              ) : isEmpty ? (
                <div className="wx-empty">
                  <b>没有匹配的客户</b>
                  <p>换个关键词或清掉筛选。</p>
                  <button type="button" className="wx-btn secondary small" onClick={clearFilters}>
                    清空筛选
                  </button>
                </div>
              ) : (
                <table className={`wx-table ${styles.custTable}`}>
                  <thead>
                    <tr>
                      <th>客户</th>
                      <th>负责人</th>
                      <th>最近联系</th>
                      <th className="t-right">未决报价</th>
                      <th className="t-right">在途寄样</th>
                      <th className="t-right">应收余额</th>
                      <th>等级</th>
                    </tr>
                  </thead>
                  <tbody>
                    {items.map((customer) => {
                      const selected = selectedId === customer.id;
                      return (
                        <tr
                          key={customer.id}
                          tabIndex={0}
                          className={`${styles.custRow}${selected ? ` ${styles.custRowSel}` : ""}`}
                          onClick={() => openCustomer(customer.id)}
                          onKeyDown={(event) => {
                            if (event.key === "Enter" || event.key === " ") {
                              event.preventDefault();
                              openCustomer(customer.id);
                            }
                          }}
                        >
                          <td>
                            <span className={styles.custName}>{customer.name}</span>
                            <span className={styles.custSub}>
                              {customer.code}
                              {customer.contactName ? ` · ${customer.contactName}` : ""}
                            </span>
                          </td>
                          <td>
                            {ownerLabel(customer.ownerName, customer.ownerId, myMembershipId)}
                          </td>
                          <td className="t-num">
                            {customer.lastContactAt ? shortDateTime(customer.lastContactAt) : "—"}
                          </td>
                          <td className="t-right t-num">{customer.pendingQuoteCount}</td>
                          <td className="t-right t-num">{customer.inTransitSampleCount}</td>
                          <td className="t-right">
                            {customer.receivableBalance.length === 0 ? (
                              <span className={styles.custMoney}>—</span>
                            ) : (
                              customer.receivableBalance.map((money) => (
                                <span key={money.currency} className={styles.custMoney}>
                                  {formatMoney(money)}
                                </span>
                              ))
                            )}
                            {customer.overdueReceivableCount > 0 ? (
                              <span className={styles.custOverdue}>
                                逾期 {customer.overdueReceivableCount} 笔
                              </span>
                            ) : (
                              <span className={styles.custClear}>
                                {customer.receivableBalance.length === 0 ? "已结清" : "未逾期"}
                              </span>
                            )}
                          </td>
                          <td>
                            <span className={`wx-tag${customer.tier === "VIP" ? " blue" : ""}`}>
                              {optionLabel(tierOptions.options, customer.tier)}
                            </span>
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              )}
            </div>

            <div className="wx-card-foot">
              <span>
                {customers.data
                  ? `共 ${items.length} 家${canLoadMore ? "（已加载当前批次）" : ""} · 其中 ${overdueCount} 家有逾期 · 未决报价含草稿与已确认未成交`
                  : "正在汇总…"}
              </span>
              {canLoadMore ? (
                <button type="button" className="wx-link-btn ml-auto" onClick={() => setLimit(200)}>
                  加载更多
                </button>
              ) : null}
            </div>
          </section>
        </div>

        {/* ---------- 右列：客户全景 ---------- */}
        <div className={`wx-col ${styles.sideCol}`}>
          {selectedCustomer ? (
            <Customer360Panel customerId={selectedCustomer.id} />
          ) : selectionFilteredOut ? (
            <section className={`wx-card ${styles.listCard}`}>
              <div className="wx-card-head">
                <h2>客户全景</h2>
                <div className="right">所选客户不在当前筛选结果中</div>
              </div>
              <div className={styles.sideEmpty}>
                <p className="text-[11.5px] text-[#8A8175]">
                  左侧已按当前条件筛选，原来选中的客户不在结果里。清空筛选或重新选一家，这里才会显示它的全景。
                </p>
                <button type="button" className="wx-btn small secondary" onClick={clearFilters}>
                  清空筛选
                </button>
              </div>
              <div className="wx-card-foot">无删除、无手动归档 · 归档仅在合并时发生</div>
            </section>
          ) : (
            <section className={`wx-card ${styles.listCard}`}>
              <div className="wx-card-head">
                <h2>客户全景</h2>
                <div className="right">最近联系 —</div>
              </div>
              <div className={styles.sideEmpty}>
                <p className="text-[11.5px] text-[#8A8175]">
                  选中左侧任意客户，这里显示 360 信息与动作入口。
                </p>
              </div>
              <div className="wx-card-foot">无删除、无手动归档 · 归档仅在合并时发生</div>
            </section>
          )}
        </div>
      </div>

      {convertError ? (
        <div className="px-4 pt-3">
          <ApiErrorNotice error={convertError} fallbackTitle="客户已建，但商机绑定失败" />
        </div>
      ) : null}

      {formOpen && (
        <CustomerForm
          onClose={() => setFormOpen(false)}
          onCreated={(customer) => void handleCreated(customer)}
          prefillName={prefillName ?? undefined}
        />
      )}

      {importOpen && (
        <CustomerImport
          onClose={() => setImportOpen(false)}
          onImported={() => void refreshCustomers()}
        />
      )}

      {manageTierOpen && (
        <FieldOptionsManager
          fieldKey="customer.tier"
          onClose={() => setManageTierOpen(false)}
          onChanged={() => {
            void tierOptions.reload();
            void refreshCustomers();
          }}
        />
      )}

      {created && (
        <CreatedToast
          customer={created}
          onDismiss={dismissCreated}
          onView={() => {
            dismissCreated();
            openCustomer(created.id);
          }}
        />
      )}
    </div>
  );
}

/** 动作级 toast：不阻塞，带下一步，而不是让列表悄悄刷新。 */
function CreatedToast({
  customer,
  onDismiss,
  onView,
}: {
  customer: Customer;
  onDismiss: () => void;
  onView: () => void;
}) {
  useEffect(() => {
    const timer = setTimeout(onDismiss, 8000);
    return () => clearTimeout(timer);
  }, [onDismiss]);

  return (
    <div
      role="status"
      className="wx-notice green fixed inset-x-0 top-20 z-50 mx-auto flex w-[min(92vw,640px)] flex-wrap items-center gap-3 px-4 py-3 text-sm shadow-card"
    >
      <span className="font-medium text-[#14202B]">客户「{customer.name}」已建</span>
      <span className="wx-mono text-[11px] text-[#3D4B57]">{customer.code}</span>
      <Link
        href={`/inbound?text=${encodeURIComponent(`给${customer.name}报价：`)}&customerId=${encodeURIComponent(customer.id)}`}
        className="wx-link-btn"
      >
        用他报第一张价 →
      </Link>
      <button type="button" onClick={onView} className="wx-link-btn">
        看客户 360
      </button>
      <button
        type="button"
        onClick={onDismiss}
        aria-label="关闭提示"
        className="ml-auto text-[#8A8175] hover:text-[#14202B]"
      >
        ✕
      </button>
    </div>
  );
}
