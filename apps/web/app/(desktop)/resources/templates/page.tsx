"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useEffect, useMemo, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import type { PrintTemplate } from "@weave-order/schema";
import { PrintDocumentKindLabel } from "@weave-order/schema";
import { Spinner } from "@weave-order/ui";
import { useCan } from "@/can";
import { useApi } from "@/providers";
import { useMounted } from "@/use-mounted";
import { TemplatePreviewModal } from "@/print-template-preview";
import styles from "./templates.module.css";

const KIND_MARK: Record<PrintTemplate["kind"], string> = {
  PICKING_LIST: "拣",
  DELIVERY_NOTE: "发",
  PACKING_LIST: "装",
  BOX_LABEL: "唛",
  SAMPLE_LABEL: "样",
  SHELF_LABEL: "架",
  TEST_LABEL: "测",
};

const SCOPE_LABEL: Record<PrintTemplate["scope"], string> = {
  SYSTEM: "系统内置",
  COMPANY: "公司发布",
  DOCUMENT_TYPE: "单据类型覆盖",
};

const FORMAT_LABEL: Record<PrintTemplate["format"], string> = {
  HTML: "A4",
  ZPL: "80×50（ZPL）",
  TSPL: "80×50（TSPL）",
};

/** 系统样卡模板 key 与格式一一对应；复制时按 key 取默认版式。 */
const SAMPLE_SOURCE: Record<PrintTemplate["format"], string> = {
  HTML: "system/sample-card/classic-a4",
  ZPL: "system/sample-card/zpl-80x50",
  TSPL: "system/sample-card/tspl-80x50",
};

function errorText(error: unknown): string {
  if (error instanceof Error && error.message) return error.message;
  return "操作失败，请稍后重试";
}

/**
 * P1-6：给「复制」起一个不撞唯一约束的默认名。
 * 后端按 tenant + kind + name 唯一校验，默认「我的样卡版式」一提交必被拒。
 */
function suggestCopyName(existing: PrintTemplate[]): string {
  const used = new Set(
    existing.filter((t) => !t.isSystem && t.kind === "SAMPLE_LABEL").map((t) => t.name.trim()),
  );
  const base = "我的样卡版式";
  if (!used.has(base)) return base;
  for (let i = 2; ; i++) {
    const candidate = `${base} ${i}`;
    if (!used.has(candidate)) return candidate;
  }
}

/**
 * 模板资源（WAN-196 建立，P0c 接入编辑器）。
 *
 * 系统模板只读；业务员复制一份自成草稿，编辑、发布版本、试打都在这里进入。
 * 目前可视化编辑只覆盖实体样卡（P0c 范围），其它单据继续走文本模板发布。
 */
export default function TemplateResourcesPage() {
  const mounted = useMounted();
  if (!mounted) return <div className="p-6 text-sm text-ink-400">正在连接织序…</div>;
  return <TemplateResourcesContent />;
}

function TemplateResourcesContent() {
  const api = useApi();
  const router = useRouter();
  const queryClient = useQueryClient();
  const [name, setName] = useState("我的样卡版式");
  // HTML 版式会进渲染宿主，能力表只给了 OWNER；没有能力时不给这个选项。
  const canHtmlTemplate = useCan("print.template.publish.html");
  const [format, setFormat] = useState<PrintTemplate["format"]>("HTML");
  // 能力是异步取回的：确认没有权限后把默认值让给标签，而不是留一个不存在的选项。
  useEffect(() => {
    if (!canHtmlTemplate) setFormat((current) => (current === "HTML" ? "ZPL" : current));
  }, [canHtmlTemplate]);
  const [feedback, setFeedback] = useState<string | null>(null);
  const [nameTouched, setNameTouched] = useState(false);
  const [previewId, setPreviewId] = useState<string | null>(null);
  const [previewTitle, setPreviewTitle] = useState("");
  const [search, setSearch] = useState("");
  const [kindFilter, setKindFilter] = useState<PrintTemplate["kind"] | "ALL">("ALL");

  const templates = useQuery({
    queryKey: ["print", "templates"],
    queryFn: () => api.printTemplates(),
  });

  // P1-6：模板列表回来后，若用户还没改过名字，给一个不撞名的默认名。
  useEffect(() => {
    if (nameTouched || !templates.data) return;
    setName(suggestCopyName(templates.data.templates));
  }, [templates.data, nameTouched]);

  const trimmedName = name.trim();
  const nameTaken =
    !!trimmedName &&
    (templates.data?.templates ?? []).some(
      (t) => !t.isSystem && t.kind === "SAMPLE_LABEL" && t.name.trim() === trimmedName,
    );

  // P1-6：打印按「类别 + 格式」取模板，因此「当前生效」也按格式分别判定：
  // 同格式有公司已发布模板就用最新那份，没有才回落到系统模板。
  const companyEffectiveByFormat = new Set<PrintTemplate["format"]>();
  const effectiveCompanyIds = new Set<string>();
  for (const template of templates.data?.templates ?? []) {
    if (template.isSystem || template.kind !== "SAMPLE_LABEL" || !template.activeVersion) {
      continue;
    }
    if (companyEffectiveByFormat.has(template.format)) continue;
    companyEffectiveByFormat.add(template.format);
    effectiveCompanyIds.add(template.id);
  }
  const isEffective = (template: PrintTemplate) =>
    effectiveCompanyIds.has(template.id) ||
    (template.isSystem &&
      template.kind === "SAMPLE_LABEL" &&
      !companyEffectiveByFormat.has(template.format));

  const copy = useMutation({
    mutationFn: () =>
      api.copyPrintTemplate({
        sourceTemplateId: SAMPLE_SOURCE[format],
        kind: "SAMPLE_LABEL",
        format,
        name: name.trim(),
      }),
    onSuccess: (detail) => {
      void queryClient.invalidateQueries({ queryKey: ["print", "templates"] });
      router.push(`/resources/templates/${detail.template.id}`);
    },
    onError: (error) => setFeedback(errorText(error)),
  });

  const templateLabel = (template: PrintTemplate) =>
    `${template.name}${template.variant ? ` · ${template.variant}` : ""}`;
  const editable = (template: PrintTemplate) =>
    !template.isSystem && template.kind === "SAMPLE_LABEL";

  const allTemplates = templates.data?.templates ?? [];
  const systemCount = allTemplates.filter((template) => template.isSystem).length;
  const companyCount = allTemplates.length - systemCount;
  const filtered = useMemo(() => {
    const keyword = search.trim().toLowerCase();
    return allTemplates.filter((template) => {
      if (kindFilter !== "ALL" && template.kind !== kindFilter) return false;
      if (!keyword) return true;
      return `${template.name} ${template.variant ?? ""} ${PrintDocumentKindLabel[template.kind]}`
        .toLowerCase()
        .includes(keyword);
    });
  }, [allTemplates, kindFilter, search]);

  return (
    <div className={styles.page}>
      <div className="wx-pagehead">
        <div className="wx-ph-left">
          <div className="wx-eyebrow">资源 · 模板</div>
          <div className="wx-title-row">
            <h1>模板</h1>
            {templates.data ? (
              <span className="wx-badge info">
                系统 {systemCount} · 公司 {companyCount}
              </span>
            ) : null}
          </div>
          <div className="wx-ph-meta">
            <span>数据范围 全部</span>
            <span className="sep">·</span>
            <span>系统模板随版本内置</span>
            <span className="sep">·</span>
            <span>公司覆盖发布</span>
          </div>
        </div>
        <div className="wx-ph-actions">
          <Link href="/resources" className="wx-btn ghost">
            回到概览
          </Link>
        </div>
      </div>

      <section className="wx-card">
        <div className="wx-card-head">
          <h2>复制系统样卡开始编辑</h2>
          <span className="right">复制出来的是草稿 · 发布前正式打印仍用系统样卡</span>
        </div>
        <div className="wx-card-body">
          <form
            className={styles.formRow}
            onSubmit={(event) => {
              event.preventDefault();
              if (!name.trim()) {
                setFeedback("先给模板起个名字");
                return;
              }
              // P1-6：重名即时拦截，不等到提交后被后端唯一校验打回。
              if (nameTaken) {
                setFeedback("已存在同名模板，换个名字再复制");
                return;
              }
              setFeedback(null);
              copy.mutate();
            }}
          >
            <label className={`wx-field ${styles.formName}`}>
              模板名称
              <input
                className={`wx-input ${nameTaken ? styles.invalid : ""}`}
                value={name}
                onChange={(event) => {
                  setName(event.target.value);
                  setNameTouched(true);
                }}
                maxLength={128}
              />
              {nameTaken ? <span className="wx-faint">已存在同名模板</span> : null}
            </label>
            <label className="wx-field">
              类别
              <input
                className="wx-input"
                value={PrintDocumentKindLabel.SAMPLE_LABEL}
                readOnly
                aria-readonly="true"
                title="类别由打印入口决定：样卡只能在样品打印时使用，不能改"
              />
            </label>
            <label className="wx-field">
              版面
              <select
                className="wx-input"
                value={format}
                onChange={(event) => setFormat(event.target.value as PrintTemplate["format"])}
              >
                {canHtmlTemplate ? <option value="HTML">A4 样卡（HTML / PDF）</option> : null}
                <option value="ZPL">80×50mm 标签（ZPL）</option>
                <option value="TSPL">80×50mm 标签（TSPL）</option>
              </select>
            </label>
            <button type="submit" className="wx-btn primary" disabled={copy.isPending || nameTaken}>
              {copy.isPending ? "正在复制…" : "复制并编辑"}
            </button>
          </form>
          {feedback ? <div className={styles.feedback} role="alert">{feedback}</div> : null}
        </div>
      </section>

      {templates.isLoading ? <Spinner label="正在读取模板…" /> : null}
      {templates.isError ? (
        <section className="wx-card">
          <div className="wx-empty">
            <b>模板暂时不可用</b>
            <p>{templates.error instanceof Error ? templates.error.message : "请稍后重试"}</p>
          </div>
        </section>
      ) : null}

      {templates.data ? (
        <section className="wx-card">
          <div className="wx-card-head">
            <h2>模板库</h2>
            <span className="sub">{allTemplates.length}</span>
            <span className="right">按用途与来源浏览</span>
          </div>
          <div className={styles.toolbar}>
            <input
              className={`wx-input ${styles.search}`}
              value={search}
              placeholder="搜索模板名称、用途"
              aria-label="搜索模板"
              onChange={(event) => setSearch(event.target.value)}
            />
            <select
              className={`wx-input ${styles.kindSelect}`}
              value={kindFilter}
              aria-label="按用途筛选"
              onChange={(event) => setKindFilter(event.target.value as PrintTemplate["kind"] | "ALL")}
            >
              <option value="ALL">全部用途</option>
              {Object.entries(PrintDocumentKindLabel).map(([kind, label]) => (
                <option key={kind} value={kind}>
                  {label}
                </option>
              ))}
            </select>
            <span className={styles.toolbarHint}>
              显示 {filtered.length} / {allTemplates.length}
            </span>
          </div>

          {filtered.length === 0 ? (
            <div className={`wx-empty ${styles.empty}`}>
              <b>{allTemplates.length === 0 ? "还没有模板" : "没有匹配的模板"}</b>
              <p>
                {allTemplates.length === 0
                  ? "系统模板会随版本内置，公司覆盖发布后出现在这里。"
                  : "换个关键字或用途再试试。"}
              </p>
            </div>
          ) : (
            <div className={styles.grid}>
              {filtered.map((template) => (
                <article className={styles.card} key={template.id}>
                  <div className={styles.preview}>
                    <div className={styles.previewMark}>
                      <i>{KIND_MARK[template.kind] ?? "样"}</i>
                      <div style={{ fontSize: 11.5, fontWeight: 600 }}>
                        {templateLabel(template)}
                      </div>
                      {isEffective(template) ? (
                        <span className="wx-tag green" style={{ marginLeft: "auto" }}>
                          当前生效
                        </span>
                      ) : null}
                    </div>
                    <div className={`${styles.line} ${styles.line60}`} />
                    <div className={`${styles.line} ${styles.line40}`} />
                    <div className={`${styles.line} ${styles.line80}`} />
                    <div className={styles.cardMeta}>
                      版面 {template.activeVersion?.pageSize ?? FORMAT_LABEL[template.format]} ·{" "}
                      {template.format}
                    </div>
                  </div>

                  <div className={styles.cardHead}>
                    <span className="wx-tag">类别 · {PrintDocumentKindLabel[template.kind]}</span>
                    <span className="wx-tag blue">
                      {SCOPE_LABEL[template.scope] ?? template.scope}
                    </span>
                    {template.hasDraft ? <span className="wx-tag amber">草稿</span> : null}
                  </div>
                  <div className={styles.cardMeta}>
                    版本 {template.activeVersion?.version ?? "—"} / {template.versionCount}
                  </div>

                  <div className={styles.cardFoot}>
                    <button
                      type="button"
                      className="wx-link-btn"
                      onClick={() => {
                        setPreviewId(template.id);
                        setPreviewTitle(templateLabel(template));
                      }}
                    >
                      查看版式
                    </button>
                    {editable(template) ? (
                      <Link href={`/resources/templates/${template.id}`} className="wx-link-btn">
                        {template.hasDraft ? "继续编辑" : "编辑版式"}
                      </Link>
                    ) : null}
                  </div>
                </article>
              ))}
            </div>
          )}
        </section>
      ) : null}

      <TemplatePreviewModal
        templateId={previewId}
        title={previewTitle}
        onClose={() => setPreviewId(null)}
      />
    </div>
  );
}
