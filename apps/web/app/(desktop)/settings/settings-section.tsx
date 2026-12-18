"use client";

import Link from "next/link";
import { useEffect, useState } from "react";
import type { Capability, Currency, MemberRole, WeightUnit, WidthUnit } from "@weave-order/schema";
import {
  FIELD_KEYS,
  WEIGHT_UNITS,
  WEIGHT_UNIT_LABEL,
  WIDTH_UNITS,
  WIDTH_UNIT_LABEL,
  memberRoleLabel,
} from "@weave-order/schema";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Spinner } from "@weave-order/ui";
import { formatMoney } from "@weave-order/ui";
import { useApi } from "@/providers";
import { SupportContact } from "@/support";
import { ApiErrorNotice } from "@/api-error-notice";
import {
  FIELD_LABEL,
  FieldOptionsManager,
  useFieldOptions,
} from "@/field-options-manager";
import { AuditLogView } from "@/audit-log";
import { useMeasureUnits } from "@/measure-units";
import { CodeRulesSection } from "./code-rules-section";
import { ModelSection } from "./model-section";
import { MembersSection } from "./members-section";
import { PermissionsSection } from "./permissions-section";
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

const CURRENCY_LABEL: Record<string, string> = {
  CNY: "人民币（CNY）",
  USD: "美元（USD）",
  EUR: "欧元（EUR）",
  HKD: "港币（HKD）",
};

/** 一行「标签 + 值」：设置页所有只读信息都按这个节奏排。 */
function Field({ label, value, hint }: { label: string; value: React.ReactNode; hint?: string }) {
  return (
    <div className={styles.fieldRow}>
      <dt className={styles.fieldLabel}>{label}</dt>
      <dd className={styles.fieldValue}>{value}</dd>
      {hint ? <p className={styles.fieldHint}>{hint}</p> : null}
    </div>
  );
}

/** 保存结果只有两种颜色：成功绿、失败红，失败必须与成功视觉可分（WAN-450）。 */
type Feedback = { kind: "ok" | "error"; text: string };

function SaveFeedback({ feedback }: { feedback: Feedback | null }) {
  if (!feedback) return null;
  return (
    <span
      className={`wx-notice ${feedback.kind === "ok" ? "green" : "red"} ${styles.saveNote}`}
      role="status"
    >
      <span>{feedback.text}</span>
    </span>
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
  return (
    <div className="grid gap-6">
      <div className="grid gap-6 xl:grid-cols-2">
        <section className="wx-card">
          <div className="wx-card-head">
            <h2>组织资料</h2>
            <span className="right">
              <span className={`wx-badge ${tenant.status === "ACTIVE" ? "ok" : "neutral"}`}>
                {STATUS_LABEL[tenant.status] ?? "状态未知"}
              </span>
            </span>
          </div>
          <div className="wx-card-body">
            <dl>
              <Field label="组织名称" value={tenant.name} />
              <Field label="品牌抬头" value={tenant.brand ?? "—"} hint="用于报价页与打印单证抬头" />
              <Field
                label="公司标识"
                value={<span className="wx-mono">{tenant.slug}</span>}
                hint="和技术支持沟通时提供这一串即可"
              />
              <Field
                label="计费币种"
                value={CURRENCY_LABEL[tenant.currency] ?? tenant.currency}
                hint="报价、订单与账单都按这个币种计算"
              />
            </dl>
          </div>
        </section>

        <section className="wx-card">
          <div className="wx-card-head">
            <h2>我的角色与数据范围</h2>
          </div>
          <div className="wx-card-body">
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
              />
              <Field
                label="登录方式"
                value="公司统一账号"
                hint="不保存密码；忘记密码在统一登录页重置"
              />
            </dl>
          </div>
        </section>
      </div>

      <section className="wx-card">
        <div className="wx-card-head">
          <h2>登录与安全</h2>
          <span className="right">由平台统一维护</span>
        </div>
        <div className="wx-card-body">
          <dl>
            <Field label="身份提供方" value="公司统一账号（单点登录）" />
            <Field
              label="账号归属"
              value="一个公司一个独立空间"
              hint="不会看到其他公司的任何数据"
            />
            <Field label="会话" value="登录一次即可使用" hint="换电脑或清空浏览器后需要重新登录" />
          </dl>
        </div>
        <div className="wx-card-foot">
          <span>公司资料由平台管理员维护，改动都有记录。</span>
        </div>
      </section>

      <p className={styles.footNote}>
        成员邀请与权限在「成员与权限」分栏调整。需要改公司名、抬头或增加账号数，
        <SupportContact className={styles.footLink} label="写信给我们" />。
      </p>
    </div>
  );
}

/** 打印与外设：打印是全局抽屉，不占一级入口，这里只放使用说明与排障入口。 */
function PrintSection() {
  return (
    <div className="grid gap-6">
      <section className="wx-card">
        <div className="wx-card-head">
          <h2>打印与外设</h2>
          <span className="right">顶栏「打印」随时可开</span>
        </div>
        <div className="wx-card-body">
          <p className={styles.sectionNote}>
            打印面板在任意页面都能打开，不单独占一个窗口。寄样标签、报价单与对账单都在那里发起。
          </p>
          <dl>
            <Field label="标签机" value="即插即用，打印面板选择设备即可" />
            <Field label="扫码枪" value="按键盘输入处理，不需要额外驱动" />
            <Field label="电子秤" value="串口/USB 接入后在寄样与出库流程可用" />
            <Field
              label="故障排查"
              value={<SupportContact className={styles.footLink} label="联系技术支持" />}
              hint="带上设备型号与打印面板里的错误提示"
            />
          </dl>
        </div>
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
  const [feedback, setFeedback] = useState<Feedback | null>(null);

  useEffect(() => {
    if (!contactQuery.data) return;
    setName(contactQuery.data.name);
    setPhone(contactQuery.data.phone);
  }, [contactQuery.data]);

  const save = useMutation({
    mutationFn: () => api.updateSalesContact({ name, phone }),
    onSuccess: () => {
      setFeedback({ kind: "ok", text: "已保存：下次打印的样卡与二维码页会使用新联系方式" });
      void queryClient.invalidateQueries({ queryKey: ["settings", "sales-contact"] });
    },
    onError: (error) => {
      setFeedback({
        kind: "error",
        text: error instanceof Error ? error.message : "保存失败，请稍后重试",
      });
    },
  });

  return (
    <section className="wx-card">
      <div className="wx-card-head">
        <h2>业务员联系方式</h2>
        <span className="right">样卡与报价页共用</span>
      </div>
      <div className="wx-card-body">
        <p className={styles.sectionNote}>
          样卡背面、二维码扫码页与客户报价页共用这份名片。留空也能保存，但打印样卡前必须先填电话。
        </p>
        {contactQuery.isPending ? (
          <div className={styles.stateBox}>
            <Spinner label="读取联系方式…" />
          </div>
        ) : contactQuery.isError ? (
          <ApiErrorNotice
            error={contactQuery.error}
            fallbackTitle="联系方式暂时读不出来"
            onRetry={() => void contactQuery.refetch()}
            retrying={contactQuery.isFetching}
          />
        ) : (
          <div className={`${styles.pairGrid} mt-3`}>
            <label className="wx-field">
              姓名
              <input
                value={name}
                onChange={(event) => setName(event.target.value)}
                maxLength={40}
                className="wx-input"
                placeholder="例如：孙巨中"
              />
            </label>
            <label className="wx-field">
              电话
              <input
                value={phone}
                onChange={(event) => setPhone(event.target.value)}
                maxLength={32}
                inputMode="tel"
                className="wx-input"
                placeholder="例如：13800000000"
              />
            </label>
          </div>
        )}
      </div>
      <div className="wx-card-foot">
        <button
          type="button"
          className="wx-btn primary small"
          disabled={save.isPending || contactQuery.isPending || contactQuery.isError}
          onClick={() => {
            setFeedback(null);
            save.mutate();
          }}
        >
          {save.isPending ? "保存中…" : "保存联系方式"}
        </button>
        <SaveFeedback feedback={feedback} />
        <span className="u-right">谁改的都有记录</span>
      </div>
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
  const [feedback, setFeedback] = useState<Feedback | null>(null);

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
      setFeedback({ kind: "ok", text: `已保存：之后新建的会话保留 ${data.retentionDays} 天` });
      void queryClient.invalidateQueries({ queryKey: ["settings", "agent-session"] });
    },
    onError: (error) => {
      setFeedback({
        kind: "error",
        text: error instanceof Error ? error.message : "保存失败，请稍后重试",
      });
    },
  });

  return (
    <section className="wx-card">
      <div className="wx-card-head">
        <h2>小织与会话</h2>
        <span className="right">只影响之后新建的会话</span>
      </div>
      <div className="wx-card-body">
        <p className={styles.sectionNote}>
          会话正文与附件按保留天数清理，工具调用与确认卡的摘要保留。
        </p>
        {settingsQuery.isPending ? (
          <div className={styles.stateBox}>
            <Spinner label="读取会话设置…" />
          </div>
        ) : settingsQuery.isError ? (
          <ApiErrorNotice
            error={settingsQuery.error}
            fallbackTitle="会话设置暂时读不出来"
            onRetry={() => void settingsQuery.refetch()}
            retrying={settingsQuery.isFetching}
          />
        ) : (
          <label className="wx-field" style={{ maxWidth: 220 }}>
            会话保留天数
            <input
              type="number"
              min={30}
              max={365}
              value={days}
              onChange={(event) => setDays(event.target.value)}
              className="wx-input"
            />
          </label>
        )}
      </div>
      <div className="wx-card-foot">
        <button
          type="button"
          className="wx-btn primary small"
          disabled={save.isPending || settingsQuery.isPending || settingsQuery.isError}
          onClick={() => {
            setFeedback(null);
            save.mutate();
          }}
        >
          {save.isPending ? "保存中…" : "保存保留天数"}
        </button>
        <SaveFeedback feedback={feedback} />
      </div>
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
      <section className="wx-card">
        <div className="wx-card-head">
          <h2>输入与识别</h2>
          <span className="right">识别只是预填，关键字段必须人工确认</span>
        </div>
        <div className="wx-card-body">
          <p className={styles.sectionNote}>
            一段话或一张照片进来，系统先给理解卡；识别结果要由人确认后才算数。
          </p>
          <dl>
            <Field label="可预填" value="联系人、职务、手机/固话、邮箱、地址、成分" />
            <Field
              label="必须人工录入"
              value="克重、门幅、批号、主营、品名"
              hint="标签上经常没有这些信息，模型容易编；系统宁可留空也不猜。"
            />
            <Field label="出处" value="每个字段都记录来自名片、标签、历史还是人工" />
            <Field label="识别失败" value="保留原件可回看，未识别字段高亮为待补，不假装成功" />
          </dl>
        </div>
      </section>
      <section className="wx-card">
        <div className="wx-card-head">
          <h2>从一句话开始</h2>
          <span className="right">新建客户、样品或报价</span>
        </div>
        <div className="wx-card-body">
          <p className={styles.sectionNote}>
            新建客户、样品或报价都可以从同一个输入框开始；工作台会提示下一步要补什么。
          </p>
          <div className={styles.btnRow}>
            <Link href="/workbench" className="wx-btn primary small">
              去工作台
            </Link>
            <Link href="/resources" className="wx-btn secondary small">
              去资源
            </Link>
          </div>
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
  const [feedback, setFeedback] = useState<Feedback | null>(null);

  useEffect(() => {
    setWeight(defaults.weight);
    setWidth(defaults.width);
  }, [defaults.weight, defaults.width]);

  const save = useMutation({
    mutationFn: () => api.updateMeasureUnits({ weight, width }),
    onSuccess: (saved) => {
      setFeedback({
        kind: "ok",
        text: `已保存：之后新建样品的克重按 ${WEIGHT_UNIT_LABEL[saved.weight]}、门幅按 ${WIDTH_UNIT_LABEL[saved.width]} 录入`,
      });
      void queryClient.invalidateQueries({ queryKey: ["settings", "measure-units"] });
    },
    onError: (error) => {
      setFeedback({
        kind: "error",
        text: error instanceof Error ? error.message : "保存失败，请稍后重试",
      });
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
            <div className={styles.unitLabel}>克重默认单位</div>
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
            <div className={styles.unitLabel}>门幅默认单位</div>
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
            <span className={styles.v}>
              下拉默认选中 {WEIGHT_UNIT_LABEL[weight]} 与 {WIDTH_UNIT_LABEL[width]}
            </span>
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
        <SaveFeedback feedback={feedback} />
        <span className="u-right">改了只影响之后新建的样品，历史样品不变</span>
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
  const usage = useQuery({
    queryKey: ["settings", "credits-usage"],
    queryFn: () => api.creditsUsage(),
    staleTime: 60_000,
  });
  const data: CreditsState | undefined = usage.data;

  if (usage.isPending) {
    return (
      <section className="wx-card">
        <div className="wx-card-head">
          <h2>本月 AI 用量</h2>
        </div>
        <div className={`wx-card-body ${styles.stateBox}`}>
          <Spinner label="读取本月用量…" />
        </div>
      </section>
    );
  }
  if (usage.isError || !data) {
    return (
      <section className="wx-card">
        <div className="wx-card-head">
          <h2>本月 AI 用量</h2>
        </div>
        <div className="wx-card-body">
          <ApiErrorNotice
            error={usage.error}
            fallbackTitle="本月用量暂时读不出来"
            onRetry={() => void usage.refetch()}
            retrying={usage.isFetching}
          />
        </div>
      </section>
    );
  }

  const percent = Math.max(0, Math.min(100, data.percent));
  const danger = data.state === "PAUSED" || data.state === "WARN";

  return (
    <>
      <section className="wx-card">
        <div className="wx-card-head">
          <h2>本月 AI 用量</h2>
          <span className="sub">{data.period}</span>
          <span className="right">
            <span className={`wx-tag ${danger ? "amber" : ""}`}>
              {danger ? "额度预警" : "只读"}
            </span>
          </span>
        </div>
        <div className="wx-card-body" style={{ paddingTop: 4 }}>
          <div className={styles.useRow}>
            <div className={styles.useTop}>
              <span className={styles.k}>本月已用</span>
              <span className={styles.v}>
                {data.creditsUsed.toLocaleString()}
                <em>
                  {" / 套餐内 "}
                  {data.creditsIncluded === null
                    ? "不限"
                    : data.creditsIncluded.toLocaleString()}
                </em>
              </span>
            </div>
            <div className="wx-progress">
              <i className={danger ? "danger" : ""} style={{ width: `${percent}%` }} />
            </div>
            <div className={`${styles.sub} ${danger ? styles.subDanger : ""}`}>
              {data.state === "PAUSED"
                ? "额度已用完：智能体暂停，你仍可以查看、审批和导出。"
                : data.state === "WARN"
                  ? "已用超过 80%：建议提前充值或升级套餐。"
                  : "额度每月 1 日重置，不结转。"}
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
          <p className={styles.sectionNote}>
            需要变更订阅请
            <SupportContact label="联系对接人" />。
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
  const { options, loading, error, cause, reload } = useFieldOptions(fieldKey, true);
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
          <span className="right">字段清单由系统维护</span>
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
                <span title={key}>{key}</span>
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
            <span>可新增、改名、排序、软删除、恢复、合并；业务字段本身不可新增。</span>
          </div>
        </div>
      </section>

      <div className="wx-col">
        <section className="wx-card">
          <div className="wx-card-head">
            <h2>{FIELD_LABEL[fieldKey]}</h2>
            <span className="sub">{fieldKey}</span>
            <span className="right">
              {activeCount} 启用 · {options.length - activeCount} 停用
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
            <span className={styles.hint}>调整顺序后整批保存</span>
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
            <div className={`wx-card-body ${styles.stateBox}`}>
              <Spinner label="读取字段选项…" />
            </div>
          ) : error ? (
            <div className="wx-card-body">
              <ApiErrorNotice
                error={cause}
                fallbackTitle="选项读取失败"
                onRetry={() => void reload()}
                retrying={loading}
              />
            </div>
          ) : visible.length === 0 ? (
            <div className="wx-empty">
              <b>没有匹配的选项</b>
              <p>换个关键字，或新增一个选项。</p>
            </div>
          ) : (
            <div className={styles.scrollX}>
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
            </div>
          )}
          <div className="wx-card-foot">
            <span>重名选项按忽略大小写与多余空格自动合并。</span>
            <span className="u-right">选项改名或停用不影响历史记录</span>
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
        <span className="right">范围按你的角色显示</span>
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
        <span className="right">单批 ≤ 200 行</span>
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
            <span>要么全部成功，要么全部不生效</span>
          </div>
          <div className={styles.batchNums}>
            <span>
              任一行失败，<b className={styles.bad}>整批不导入</b>
            </span>
          </div>
        </div>
      </div>
      <div className="wx-card-foot">
        <span>导入结果逐行给出原因；修正失败行后整批重导。</span>
      </div>
    </section>
  );
}
