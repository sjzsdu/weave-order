"use client";

import Link from "next/link";
import { Suspense, useEffect, useState } from "react";
import { useSearchParams } from "next/navigation";
import { useAuthContext } from "@weave-order/core";
import type { Capability, Currency, MemberRole, WeightUnit, WidthUnit } from "@weave-order/schema";
import {
  FIELD_KEYS,
  SETTINGS_NAV_ITEMS,
  WEIGHT_UNITS,
  WEIGHT_UNIT_LABEL,
  WIDTH_UNITS,
  WIDTH_UNIT_LABEL,
  memberRoleLabel,
} from "@weave-order/schema";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Badge, Button, EmptyState, Spinner } from "@weave-order/ui";
import { formatMoney } from "@weave-order/ui";
import { useApi } from "@/providers";
import { SUPPORT_EMAIL, SupportMailto } from "@/support";
import { useMounted } from "@/use-mounted";
import {
  FIELD_LABEL,
  FieldOptionsManager,
  useFieldOptions,
} from "@/field-options-manager";
import { AuditLogView } from "@/audit-log";
import { useWorkspaceIA } from "@/workspace-ia";
import { useMeasureUnits } from "@/measure-units";
import { CodeRulesSection } from "./code-rules-section";
import { ModelSection } from "./model-section";
import { MembersSection } from "./members-section";
import { PermissionsSection } from "./permissions-section";
import { SettingsNav, resolveSectionKey } from "./settings-nav";
import styles from "./settings.module.css";

const SCOPE_LABEL: Record<string, string> = {
  ALL: "全公司",
  TEAM: "本组",
  OWN: "本人",
};

const STATUS_LABEL: Record<string, string> = {
  TRIAL: "试用中",
  ACTIVE: "正常使用",
  OVERDUE: "已逾期",
  SUSPENDED: "已暂停",
  CANCELLED: "已停用",
};

const ISOLATION_LABEL: Record<string, string> = {
  SHARED_RLS: "共享库 · 按公司隔离",
  SCHEMA: "独立 schema",
  DATABASE: "独立数据库",
};

const CURRENCY_LABEL: Record<string, string> = {
  CNY: "人民币（CNY）",
  USD: "美元（USD）",
  EUR: "欧元（EUR）",
  HKD: "港币（HKD）",
};

function Field({ label, value, hint }: { label: string; value: React.ReactNode; hint?: string }) {
  return (
    <div className="border-b border-line py-3 last:border-b-0">
      <dt className="text-xs text-ink-400">{label}</dt>
      <dd className="mt-0.5 text-sm text-ink-900">{value}</dd>
      {hint && <p className="mt-1 text-xs text-ink-400">{hint}</p>}
    </div>
  );
}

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

/**
 * 一个分栏的内容。
 *
 * 分栏键来自左栏的一层导航（WAN-446）：`?section=` 旧键全部直达，没有第二层页签，
 * 也没有「数据与安全」那种四块同屏的网格（审计日志 / 数据导入 / 用量各自独立成栏）。
 */
export function SettingsSection({
  sectionKey,
  tenant,
  membership,
  selfName,
  email,
  capabilities,
  canManage,
}: {
  sectionKey: string;
  tenant: {
    name: string;
    brand: string | null;
    slug: string;
    currency: Currency;
    status: string;
    isolationMode: string;
  };
  membership: {
    id: string;
    role: MemberRole;
    dataScope: "ALL" | "TEAM" | "OWN";
    approvalLimitAmount: number | null;
  };
  selfName: string;
  email: string | null;
  capabilities: Capability[];
  canManage: boolean;
}) {
  switch (sectionKey) {
    case "members":
      // 成员名单全员可读（GET /api/team/invites 不按能力收口），能不能邀请与调整由 canManage 决定。
      return (
        <MembersSection
          selfMembershipId={membership.id}
          canManage={canManage}
          canGrantOwner={capabilities.includes("member.owner.grant")}
          currency={tenant.currency}
          role={membership.role}
        />
      );
    case "permissions":
      return <PermissionsSection />;
    case "fields":
      return <FieldsTab canEdit={canManage} />;
    case "codes":
      return <CodeRulesSection canEdit={canManage} />;
    case "model":
      return <ModelSection canEdit={canManage} />;
    case "units":
      return canManage ? <MeasureUnitsSection /> : <ReadOnlyNotice label="计量单位" />;
    case "input":
      return canManage ? <InputSection /> : <ReadOnlyNotice label="输入与识别" />;
    case "print":
      return canManage ? <PrintSection /> : <ReadOnlyNotice label="打印与外设" />;
    case "agent":
      return canManage ? <AgentSessionSection /> : <ReadOnlyNotice label="小织会话" />;
    case "import":
      return canManage ? <DataImportCard /> : <ReadOnlyNotice label="数据导入" />;
    case "audit":
      return canManage ? <AuditSection /> : <ReadOnlyNotice label="审计日志" />;
    case "billing":
      return canManage ? <BillingSection /> : <ReadOnlyNotice label="用量与订阅" />;
    case "organization":
    default:
      return canManage ? (
        <OrgSection tenant={tenant} membership={membership} selfName={selfName} email={email} />
      ) : (
        <ReadOnlyNotice label="组织资料" />
      );
  }
}

/**
 * 只读态：不能调整的分栏不渲染控件，只说清「谁能改」（spec §4）。
 *
 * 不渲染 disabled 控件——那会让人分不清「我不能改」和「暂时坏了」。
 */
function ReadOnlyNotice({ label }: { label: string }) {
  return (
    <section className="wx-card">
      <div className="wx-card-body">
        <div className="wx-notice amber">
          <span>
            「{label}」这一栏当前只读：你的角色不能调整它。需要调整请联系老板或公司管理员。
          </span>
        </div>
      </div>
    </section>
  );
}

function OrgSection({
  tenant,
  membership,
  selfName,
  email,
}: {
  tenant: {
    name: string;
    brand: string | null;
    slug: string;
    currency: Currency;
    status: string;
    isolationMode: string;
  };
  membership: {
    role: MemberRole;
    dataScope: "ALL" | "TEAM" | "OWN";
    approvalLimitAmount: number | null;
  };
  selfName: string;
  email: string | null;
}) {
  const limit = membership.approvalLimitAmount;
  const ia = useWorkspaceIA();
  return (
    <div className="grid gap-6">
      <div className="grid gap-6 xl:grid-cols-2">
        <section className="rounded-lg border border-line bg-surface px-5 py-3">
          <h2 className="py-2 text-sm font-medium text-ink-900">组织资料</h2>
          <dl>
            <Field label="组织名称" value={tenant.name} />
            <Field label="品牌抬头" value={tenant.brand ?? "—"} hint="用于报价页与打印单证抬头" />
            <Field
              label="公司标识"
              value={<code className="font-mono text-xs">{tenant.slug}</code>}
              hint="和技术支持沟通时提供这一串即可"
            />
            <Field
              label="计费币种"
              value={CURRENCY_LABEL[tenant.currency] ?? tenant.currency}
              hint="报价、订单与账单都按这个币种计算"
            />
            <Field
              label="状态"
              value={
                <span className="flex items-center gap-2">
                  <Badge tone={tenant.status === "ACTIVE" ? "success" : "warning"}>
                    {STATUS_LABEL[tenant.status] ?? "状态未知"}
                  </Badge>
                  <span className="text-xs text-ink-400">
                    {ISOLATION_LABEL[tenant.isolationMode] ?? "按公司隔离"}
                  </span>
                </span>
              }
            />
          </dl>
        </section>

        <section className="rounded-lg border border-line bg-surface px-5 py-3">
          <h2 className="py-2 text-sm font-medium text-ink-900">我的角色与数据范围</h2>
          <dl>
            <Field
              label="成员"
              value={selfName}
              hint={selfName !== email && email ? email : undefined}
            />
            <Field label="角色" value={memberRoleLabel(membership.role)} />
            <Field label="数据范围" value={SCOPE_LABEL[membership.dataScope] ?? "本人"} />
            <Field
              label="审批上限"
              value={
                limit === null
                  ? "不限（按角色规则）"
                  : formatMoney({ amount: limit, currency: tenant.currency })
              }
              hint="超过上限的金额会自动升级给上级审批"
            />
            <Field
              label="登录方式"
              value="公司统一账号"
              hint="不保存密码；忘记密码在统一登录页重置"
            />
          </dl>
        </section>
      </div>

      <div className="grid gap-6 xl:grid-cols-2">
        <section className="rounded-lg border border-line bg-surface px-5 py-4">
          <h2 className="text-sm font-medium text-ink-900">登录与安全</h2>
          <dl>
            <Field label="身份提供方" value="公司统一账号（单点登录）" />
            <Field
              label="账号归属"
              value="一个公司一个独立空间"
              hint="不会看到其他公司的任何数据"
            />
            <Field label="会话" value="登录一次即可使用" hint="换电脑或清空浏览器后需要重新登录" />
          </dl>
        </section>

        <section className="rounded-lg border border-line bg-surface px-5 py-4">
          <h2 className="text-sm font-medium text-ink-900">日常使用</h2>
          <dl>
            <Field
              label="窗口"
              value={
                ia === "new"
                  ? "事项 ⌘1 · 资源 ⌘2 · 设置 ⌘3"
                  : "工作台 ⌘1 · 审批 ⌘2 · 业务 ⌘3 · 日志 ⌘4"
              }
            />
            <Field label="设置" value="组织与设置 ⌘," />
            <Field label="打印" value="任意页面调用打印面板，桌面版直连打印机" />
            <Field label="外设" value="扫码枪、电子秤、标签机即插即用" />
          </dl>
        </section>
      </div>

      <p className="text-xs text-ink-400">
        公司资料由平台管理员维护；成员邀请与权限在「成员与权限」分栏调整。需要改公司名、抬头或增加账号数，
        <SupportMailto
          className="text-indigo-600 underline underline-offset-2"
          label="写信给我们"
        />{" "}
        或联系你的对接人。
      </p>
    </div>
  );
}

/** 打印与外设：打印是全局抽屉，不占一级入口，这里只放使用说明与排障入口。 */
function PrintSection() {
  return (
    <div className="grid gap-6">
      <section className="rounded-lg border border-line bg-surface px-5 py-4">
        <h2 className="text-sm font-medium text-ink-900">打印与外设</h2>
        <p className="mt-1 text-xs text-ink-400">
          打印面板在任意页面都能打开（顶栏「打印」），不单独占一个窗口。寄样标签、报价单与对账单都在那里发起。
        </p>
        <dl className="mt-2">
          <Field label="标签机" value="即插即用，打印面板选择设备即可" />
          <Field label="扫码枪" value="按键盘输入处理，不需要额外驱动" />
          <Field label="电子秤" value="串口/USB 接入后在寄样与出库流程可用" />
          <Field
            label="故障排查"
            value={<SupportMailto className="text-indigo-600 underline" label="联系技术支持" />}
            hint="带上设备型号与打印面板里的错误提示"
          />
        </dl>
      </section>
      <SalesContactSection />
    </div>
  );
}

/**
 * 业务员联系方式：样卡与客户报价页共用一份。
 *
 * 这里允许留空保存（半成品也是有效状态），但打印样卡时会显式提示缺字段；
 * 不做「猜一个电话填进去」——纸上印错电话比印不出来更糟。
 */
function SalesContactSection() {
  const api = useApi();
  const queryClient = useQueryClient();
  const contactQuery = useQuery({
    queryKey: ["settings", "sales-contact"],
    queryFn: () => api.salesContact(),
  });
  const [name, setName] = useState("");
  const [phone, setPhone] = useState("");
  const [feedback, setFeedback] = useState<string | null>(null);

  useEffect(() => {
    if (!contactQuery.data) return;
    setName(contactQuery.data.name);
    setPhone(contactQuery.data.phone);
  }, [contactQuery.data]);

  const save = useMutation({
    mutationFn: () => api.updateSalesContact({ name, phone }),
    onSuccess: () => {
      setFeedback("已保存：下次打印的样卡与二维码页会使用新联系方式");
      void queryClient.invalidateQueries({ queryKey: ["settings", "sales-contact"] });
    },
    onError: (error) => {
      setFeedback(error instanceof Error ? error.message : "保存失败，请稍后重试");
    },
  });

  return (
    <section className="rounded-lg border border-line bg-surface px-5 py-4">
      <h2 className="text-sm font-medium text-ink-900">业务员联系方式</h2>
      <p className="mt-1 text-xs text-ink-400">
        样卡背面、二维码扫码页与客户报价页共用这份名片。留空也能保存，但打印样卡前必须先填电话。
      </p>
      {contactQuery.isPending ? (
        <Spinner />
      ) : (
        <div className="mt-3 grid gap-3 sm:grid-cols-2">
          <label className="grid gap-1 text-xs text-ink-400">
            姓名
            <input
              value={name}
              onChange={(event) => setName(event.target.value)}
              maxLength={40}
              className="min-h-11 rounded-md border border-line bg-surface px-3 text-sm text-ink-900"
              placeholder="例如：孙巨中"
            />
          </label>
          <label className="grid gap-1 text-xs text-ink-400">
            电话
            <input
              value={phone}
              onChange={(event) => setPhone(event.target.value)}
              maxLength={32}
              inputMode="tel"
              className="min-h-11 rounded-md border border-line bg-surface px-3 text-sm text-ink-900"
              placeholder="例如：13800000000"
            />
          </label>
          <div className="sm:col-span-2 flex flex-wrap items-center gap-3">
            <Button
              variant="primary"
              className="min-h-11"
              disabled={save.isPending}
              onClick={() => {
                setFeedback(null);
                save.mutate();
              }}
            >
              {save.isPending ? "保存中…" : "保存联系方式"}
            </Button>
            {feedback ? (
              <span className="text-xs text-ink-700" role="status">
                {feedback}
              </span>
            ) : null}
          </div>
        </div>
      )}
    </section>
  );
}

/**
 * 小织会话保留天数：默认 180 天，范围 30–365。
 *
 * 只影响之后新建的会话；已经建好的会话沿用创建时的保留期，
 * 避免改设置时把正在使用的历史会话提前清空。
 */
function AgentSessionSection() {
  const api = useApi();
  const queryClient = useQueryClient();
  const settingsQuery = useQuery({
    queryKey: ["settings", "agent-session"],
    queryFn: () => api.agentSessionSettings(),
  });
  const [days, setDays] = useState("180");
  const [feedback, setFeedback] = useState<string | null>(null);

  useEffect(() => {
    if (!settingsQuery.data) return;
    setDays(String(settingsQuery.data.retentionDays));
  }, [settingsQuery.data]);

  const save = useMutation({
    mutationFn: () => {
      const parsed = Number(days);
      if (!Number.isInteger(parsed) || parsed < 30 || parsed > 365) {
        throw new Error("保留天数需在 30–365 之间");
      }
      return api.updateAgentSessionSettings({ retentionDays: parsed });
    },
    onSuccess: (data) => {
      setFeedback(`已保存：之后新建的会话保留 ${data.retentionDays} 天`);
      void queryClient.invalidateQueries({ queryKey: ["settings", "agent-session"] });
    },
    onError: (error) => {
      setFeedback(error instanceof Error ? error.message : "保存失败，请稍后重试");
    },
  });

  return (
    <section className="rounded-lg border border-line bg-surface px-5 py-4">
      <h2 className="text-sm font-medium text-ink-900">小织与会话</h2>
      <p className="mt-1 text-xs text-ink-400">
        会话正文与附件按保留天数清理，工具调用与确认卡的审计摘要保留。只影响之后新建的会话。
      </p>
      {settingsQuery.isPending ? (
        <Spinner />
      ) : (
        <div className="mt-3 flex flex-wrap items-end gap-3">
          <label className="grid gap-1 text-xs text-ink-400">
            会话保留天数
            <input
              type="number"
              min={30}
              max={365}
              value={days}
              onChange={(event) => setDays(event.target.value)}
              className="min-h-11 w-40 rounded-md border border-line bg-surface px-3 text-sm text-ink-900"
            />
          </label>
          <Button
            variant="primary"
            className="min-h-11"
            disabled={save.isPending}
            onClick={() => {
              setFeedback(null);
              save.mutate();
            }}
          >
            {save.isPending ? "保存中…" : "保存保留天数"}
          </Button>
          {feedback ? (
            <span className="text-xs text-ink-700" role="status">
              {feedback}
            </span>
          ) : null}
        </div>
      )}
    </section>
  );
}

/**
 * 输入与识别：说明「预填 + 逐字段确认」的边界。
 *
 * OCR 结论（WAN-192）是可预填字段逐字段改正、不可预填字段留空；
 * 这里不提供第二套配置，不让用户以为模型能替他们猜克重/门幅。
 */
function InputSection() {
  return (
    <div className="grid gap-6">
      <section className="rounded-lg border border-line bg-surface px-5 py-4">
        <h2 className="text-sm font-medium text-ink-900">输入与识别</h2>
        <p className="mt-1 text-xs text-ink-400">
          一段话或一张照片进来，系统先给理解卡；识别只是预填，关键字段必须由人确认后才算数。
        </p>
        <dl className="mt-2">
          <Field label="可预填" value="联系人、职务、手机/固话、邮箱、地址、成分" />
          <Field
            label="必须人工录入"
            value="克重、门幅、批号、主营、品名"
            hint="标签上经常没有这些信息，模型容易编；系统宁可留空也不猜。"
          />
          <Field label="出处" value="每个字段都记录来自名片、标签、历史还是人工" />
          <Field label="识别失败" value="保留原件可回看，未识别字段高亮为待补，不假装成功" />
        </dl>
      </section>
      <section className="rounded-lg border border-line bg-surface px-5 py-4">
        <h2 className="text-sm font-medium text-ink-900">从一句话开始</h2>
        <p className="mt-1 text-xs text-ink-400">
          新建客户、样品或报价都可以从同一个输入框开始；工作台会提示下一步要补什么。
        </p>
        <div className="mt-3 flex flex-wrap gap-2">
          <Link
            href="/workbench"
            className="inline-flex min-h-11 items-center rounded-md bg-ink-900 px-4 text-sm text-white hover:bg-ink-700"
          >
            去工作台
          </Link>
          <Link
            href="/resources"
            className="inline-flex min-h-11 items-center rounded-md border border-line px-4 text-sm text-ink-700 hover:border-ink-400"
          >
            去资源
          </Link>
        </div>
      </section>
    </div>
  );
}

/**
 * 默认计量单位：公司层面的录入习惯。
 *
 * 克重与门幅的单位是有限集合，所以单位不猜：录入面上是「数值框 + 单位下拉」，
 * 下拉默认选中这里配的单位。用户随时可以改成别的单位，改公司默认值不会动历史数据。
 */
function MeasureUnitsSection() {
  const api = useApi();
  const queryClient = useQueryClient();
  const defaults = useMeasureUnits();
  const [weight, setWeight] = useState<WeightUnit>(defaults.weight);
  const [width, setWidth] = useState<WidthUnit>(defaults.width);
  const [feedback, setFeedback] = useState<string | null>(null);

  useEffect(() => {
    setWeight(defaults.weight);
    setWidth(defaults.width);
  }, [defaults.weight, defaults.width]);

  const save = useMutation({
    mutationFn: () => api.updateMeasureUnits({ weight, width }),
    onSuccess: (saved) => {
      setFeedback(
        `已保存：之后新建样品的克重按 ${WEIGHT_UNIT_LABEL[saved.weight]}、门幅按 ${WIDTH_UNIT_LABEL[saved.width]} 录入`,
      );
      void queryClient.invalidateQueries({ queryKey: ["settings", "measure-units"] });
    },
    onError: (error) => {
      setFeedback(error instanceof Error ? error.message : "保存失败，请稍后重试");
    },
  });

  return (
    <section className="wx-card">
      <div className="wx-card-head">
        <h2>计量单位</h2>
        <span className="sub">新建样品默认值</span>
        <span className="right">
          <span className="wx-tag">租户可配置</span>
        </span>
      </div>
      <div className="wx-card-body">
        <div className={styles.unitGrid}>
          <div>
            <div className={styles.unitLabel}>
              克重默认单位<span className={styles.k}>weightUnit</span>
            </div>
            <div className="segmented" role="group" aria-label="克重默认单位">
              {WEIGHT_UNITS.map((unit) => (
                <button
                  key={unit}
                  type="button"
                  className={unit === weight ? "active" : ""}
                  aria-pressed={unit === weight}
                  onClick={() => setWeight(unit)}
                >
                  {WEIGHT_UNIT_LABEL[unit]}
                </button>
              ))}
            </div>
          </div>
          <div>
            <div className={styles.unitLabel}>
              门幅默认单位<span className={styles.k}>widthUnit</span>
            </div>
            <div className="segmented" role="group" aria-label="门幅默认单位">
              {WIDTH_UNITS.map((unit) => (
                <button
                  key={unit}
                  type="button"
                  className={unit === width ? "active" : ""}
                  aria-pressed={unit === width}
                  onClick={() => setWidth(unit)}
                >
                  {WIDTH_UNIT_LABEL[unit]}
                </button>
              ))}
            </div>
          </div>
        </div>

        <div className={styles.conv}>
          <span>折算示例</span>
          <b>220 g/m²</b>
          <span className={styles.sep}>=</span>
          <b>6.49 oz/yd²</b>
          <span className={styles.sep}>·</span>
          <b>150 cm</b>
          <span className={styles.sep}>=</span>
          <b>59.06 in</b>
          <span className={styles.sep}>·</span>
          <span>仅派生，不改写原始录入</span>
        </div>

        <div className="wx-notice blue" style={{ marginTop: 9 }}>
          <span>筛选与比较统一折算 g/m² 与 cm，原始数值与单位保留。</span>
        </div>

        <div className={styles.scope}>
          <div className={styles.scopeRow}>
            <span className={styles.k}>新建样品</span>
            <span className={styles.v}>下拉默认选中 {WEIGHT_UNIT_LABEL[weight]} 与 {WIDTH_UNIT_LABEL[width]}</span>
          </div>
          <div className={styles.scopeRow}>
            <span className={styles.k}>编辑样品</span>
            <span className={styles.v}>沿用该样品已保存的数值与单位</span>
          </div>
          <div className={styles.scopeRow}>
            <span className={styles.k}>CSV 导入</span>
            <span className={styles.v}>无单位列时按默认单位解析</span>
          </div>
        </div>
      </div>
      <div className="wx-card-foot">
        <button
          type="button"
          className="wx-btn primary small"
          disabled={save.isPending}
          onClick={() => {
            setFeedback(null);
            save.mutate();
          }}
        >
          {save.isPending ? "保存中…" : "保存默认单位"}
        </button>
        {feedback ? (
          <span className={styles.hint} role="status">
            {feedback}
          </span>
        ) : (
          <span>字段与选项不可自定义；单位与导入是租户可配置边界。</span>
        )}
      </div>
    </section>
  );
}

type CreditsState = {
  period: string;
  creditsIncluded: number | null;
  creditsUsed: number;
  percent: number;
  state: "OK" | "WARN" | "PAUSED";
};

/** 用量与订阅：老板只读（账单由平台侧维护，本期不做自助）。 */
function BillingSection() {
  const api = useApi();
  const [data, setData] = useState<CreditsState | null>(null);

  useEffect(() => {
    let cancelled = false;
    api
      .creditsUsage()
      .then((usage) => {
        if (!cancelled) setData(usage);
      })
      .catch(() => {
        // 拿不到就显示占位，不影响其它分栏。
      });
    return () => {
      cancelled = true;
    };
  }, [api]);

  const percent = Math.max(0, Math.min(100, data?.percent ?? 0));
  const danger = data?.state === "PAUSED" || data?.state === "WARN";

  return (
    <>
      <section className="wx-card">
        <div className="wx-card-head">
          <h2>本月 AI 额度（credits）</h2>
          <span className="sub">{data?.period ?? "—"}</span>
          <span className="right">
            <span className={`wx-tag ${danger ? "amber" : ""}`}>
              {danger ? "额度预警" : "只读 · billing.view"}
            </span>
          </span>
        </div>
        <div className="wx-card-body" style={{ paddingTop: 4 }}>
          <div className={styles.useRow}>
            <div className={styles.useTop}>
              <span className={styles.k}>意图额度</span>
              <span className={styles.v}>
                {data ? data.creditsUsed.toLocaleString() : "—"}
                <em>
                  {" / "}
                  {data
                    ? data.creditsIncluded === null
                      ? "不限"
                      : data.creditsIncluded.toLocaleString()
                    : "—"}{" "}
                  credits
                </em>
              </span>
            </div>
            <div className="wx-progress">
              <i className={danger ? "danger" : ""} style={{ width: `${percent}%` }} />
            </div>
            <div className={`${styles.sub} ${danger ? styles.subDanger : ""}`}>
              {data?.state === "PAUSED"
                ? "额度已用完：智能体暂停，你仍可以查看、审批和导出。"
                : data?.state === "WARN"
                  ? "已用超过 80%：建议提前充值或升级套餐。"
                  : "1 credit ≈ 1,000 tokens。额度每月 1 日重置，不结转。"}
            </div>
          </div>
          <div className={styles.useRow}>
            <div className={styles.useTop}>
              <span className={styles.k}>订阅</span>
              <span className={styles.v}>平台维护</span>
            </div>
            <div className={`${styles.sub} ${styles.subAmber}`}>
              套餐、席位与价格由平台维护，租户侧不能自助改套餐或改价。
            </div>
          </div>
        </div>
      </section>
      <section className="wx-card">
        <div className="wx-card-head"><h2>变更订阅</h2></div>
        <div className="wx-card-body">
          <p className={styles.hint}>
            需要变更请
            {SUPPORT_EMAIL ? (
              <SupportMailto className="text-indigo-600 underline" label="联系对接人" />
            ) : (
              <span>联系你的对接人或平台管理员</span>
            )}
            。
          </p>
        </div>
      </section>
    </>
  );
}

/**
 * 字段选项（s-014 左/右列）：字段键从 schema 常量读取，选项与引用数来自实时接口；
 * 增删改与合并仍交给 FieldOptionsManager，设置页不复制第二套治理逻辑。
 */
function FieldsTab({ canEdit }: { canEdit: boolean }) {
  const [fieldKey, setFieldKey] = useState<(typeof FIELD_KEYS)[number]>("sample.category");
  const [search, setSearch] = useState("");
  const [manage, setManage] = useState(false);
  const { options, loading, error, reload } = useFieldOptions(fieldKey, true);
  const visible = options.filter((option) =>
    `${option.label} ${option.code}`.toLowerCase().includes(search.trim().toLowerCase()),
  );
  const activeCount = options.filter((option) => option.active).length;

  return (
    <div className={`wx-content ${styles.contentFld}`}>
      <section className={`wx-card ${styles.dictCard}`}>
        <div className="wx-card-head">
          <h2>业务选项字典</h2>
          <span className="sub">{FIELD_KEYS.length}</span>
          <span className="right">字段键固定</span>
        </div>
        <div className={styles.dictList}>
          {FIELD_KEYS.map((key) => (
            <button
              type="button"
              key={key}
              className={`${styles.dictRow} ${key === fieldKey ? styles.dictRowSel : ""}`}
              onClick={() => {
                setFieldKey(key);
                setSearch("");
              }}
            >
              <span className={styles.drMain}>
                <b>{FIELD_LABEL[key]}</b>
                <span>{key}</span>
              </span>
              <span className={styles.drMeta}>
                <span className={styles.n}>{key === fieldKey ? options.length : "—"}</span>
                <span className={`wx-tag ${key === fieldKey ? "blue" : ""}`}>
                  {key === fieldKey ? "当前" : "切换"}
                </span>
              </span>
            </button>
          ))}
        </div>
        <div className={styles.dictNote}>
          <div className="wx-notice blue">
            <span>可新增、改名、排序、软删除、恢复、合并；不能新增业务字段。</span>
          </div>
        </div>
      </section>

      <div className="wx-col">
        <section className="wx-card">
          <div className="wx-card-head">
            <h2>{FIELD_LABEL[fieldKey]}</h2>
            <span className="sub">{fieldKey}</span>
            <span className="right">
              {activeCount} 启用 · {options.length - activeCount} 停用 · 文本存原文
            </span>
          </div>
          <div className={styles.toolbar}>
            <input
              className={`wx-input ${styles.toolbarSearch}`}
              value={search}
              placeholder="搜索选项名称"
              aria-label="搜索选项"
              onChange={(event) => setSearch(event.target.value)}
            />
            <span className={styles.hint}>排序手工维护，提交全量顺序</span>
            <button
              type="button"
              className="wx-btn small primary"
              disabled={!canEdit}
              onClick={() => setManage(true)}
            >
              新增选项
            </button>
          </div>
          {loading ? (
            <div className="wx-card-body">
              <Spinner label="正在读取字段选项…" />
            </div>
          ) : error ? (
            <div className="wx-empty">
              <b>选项读取失败</b>
              <p>{error}</p>
            </div>
          ) : visible.length === 0 ? (
            <div className="wx-empty">
              <b>没有匹配的选项</b>
              <p>换个关键字，或新增一个选项。</p>
            </div>
          ) : (
            <table className={`wx-table ${styles.optT}`}>
              <thead>
                <tr>
                  <th>名称</th>
                  <th>排序</th>
                  <th className="t-right">引用数</th>
                  <th>状态</th>
                  <th className="t-right">操作</th>
                </tr>
              </thead>
              <tbody>
                {visible.map((option) => (
                  <tr key={option.id}>
                    <td className="t-strong">{option.label}</td>
                    <td className="t-num">{option.sortOrder}</td>
                    <td className="t-right t-num">{option.usage}</td>
                    <td>
                      <span className={`wx-badge ${option.active ? "ok" : "neutral"}`}>
                        {option.active ? "启用" : "已停用"}
                      </span>
                    </td>
                    <td className="t-actions">
                      <div className={styles.ops}>
                        <button
                          type="button"
                          className={styles.opBtn}
                          disabled={!canEdit}
                          onClick={() => setManage(true)}
                        >
                          管理
                        </button>
                      </div>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
          <div className="wx-card-foot">
            <span>归一化：NFKC → 去首尾空白 → 折叠空白 → 拉丁小写；只做精确匹配。</span>
            <span className="u-right">文本字段存原文</span>
          </div>
        </section>
      </div>

      {manage ? (
        <FieldOptionsManager
          fieldKey={fieldKey}
          onClose={() => setManage(false)}
          onChanged={() => void reload()}
        />
      ) : null}
    </div>
  );
}

/**
 * 审计日志（独立分栏，WAN-446）。
 *
 * 独占整宽：挤在 510px 窄列里时操作文案被截断、红色「高风险」徽标被裁掉（WAN-435 F-28）。
 */
function AuditSection() {
  return (
    <section className="wx-card">
      <div className="wx-card-head">
        <h2>审计日志</h2>
        <span className="sub">只追加 · 不可修改</span>
        <span className="right">范围由服务端决定</span>
      </div>
      <div className={`wx-card-body ${styles.auditBody}`} style={{ paddingTop: 6 }}>
        <AuditLogView />
      </div>
    </section>
  );
}

/** 数据导入：格式说明与模板下载沿用业务页，模板串读取真实编号规则。 */
function DataImportCard() {
  const api = useApi();
  const rules = useQuery({
    queryKey: ["settings", "code-rules"],
    queryFn: () => api.codeRules(),
    staleTime: 60_000,
  });
  const templateFor = (entity: string) =>
    rules.data?.rules.find((rule) => rule.entityType === entity)?.template ?? "—";

  return (
    <section className="wx-card">
      <div className="wx-card-head">
        <h2>数据导入</h2>
        <span className="sub">客户 / 样品 CSV</span>
        <span className="right">单批 ≤ 200 行 · 整批原子</span>
      </div>
      <div className="wx-card-body">
        <div className={styles.impRow}>
          <span className="wx-tag blue">客户</span>
          <div className={styles.impMain}>
            <b>客户 CSV</b>
            <span>
              模板 <span className="wx-mono">{templateFor("customer")}</span>
            </span>
          </div>
          <Link href="/panorama/customers?import=1" className="wx-btn tiny secondary">
            导入
          </Link>
        </div>
        <div className={styles.impRow}>
          <span className="wx-tag green">样品</span>
          <div className={styles.impMain}>
            <b>样品 CSV</b>
            <span>
              模板 <span className="wx-mono">{templateFor("sample")}</span>
            </span>
          </div>
          <Link href="/panorama/samples?import=1" className="wx-btn tiny secondary">
            导入
          </Link>
        </div>
        <div className={styles.batch}>
          <div className={styles.batchTop}>
            <span className="wx-badge draft">导入规则</span>
            <span className="wx-mono">整批原子</span>
          </div>
          <div className={styles.batchNums}>
            <span>
              任一行失败 → <b className={styles.bad}>0 行落库</b>
            </span>
          </div>
        </div>
      </div>
      <div className="wx-card-foot">
        <span>回执逐行给出成功或失败码；修正失败行后整批重导。</span>
      </div>
    </section>
  );
}
