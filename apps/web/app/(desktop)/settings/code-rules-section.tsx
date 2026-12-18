"use client";

/**
 * 业务编号规则设置（桌面端）。
 *
 * 这里只调 apps/api 的 BFF：admin 控制台只能访问 platform-api，
 * 拿不到租户业务库，所以编号规则的设置页放在 web，不放 admin。
 *
 * 预览与保存共用 packages/schema 的同一套模板解析函数（服务端也用同一份），
 * 前端不自己写正则判断合法性，避免「预览说没问题、保存却拒绝」。
 */

import { useEffect, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import {
  CODE_ENTITY_LABEL,
  CODE_ENTITY_TYPES,
} from "@weave-order/schema";
import type { CodeEntityType, CodeRule, CodeRuleListResponse } from "@weave-order/schema";
import { Spinner } from "@weave-order/ui";
import { ApiErrorNotice } from "@/api-error-notice";
import styles from "./settings.module.css";
import { useApi } from "@/providers";

type PresetOption = CodeRuleListResponse["presets"][number];

const UNCONFIGURED_ID = "00000000-0000-0000-0000-000000000000";

/** 逐实体的兼容性提示，避免用户改规则后对历史单据产生误解。 */
const ENTITY_HINT: Partial<Record<CodeEntityType, string>> = {
  quote: "历史报价编号外观不变，新报价才使用这里的规则。",
  sample: "样品编号会进样卡二维码；改码后旧二维码失效，需要重打。",
  sample_shipment: "历史寄样单没有编号，不回填。",
};

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : "操作失败，请稍后重试";
}

export function CodeRulesSection({ canEdit }: { canEdit: boolean }) {
  const api = useApi();
  const rules = useQuery({
    queryKey: ["settings", "code-rules"],
    queryFn: () => api.codeRules(),
    staleTime: 60_000,
  });

  if (rules.isLoading) return <Spinner label="读取编号规则…" />;
  if (rules.isError || !rules.data) {
    return (
      <section className="wx-card">
        <div className="wx-card-head"><h2>业务编号</h2></div>
        <div className="wx-card-body">
          <ApiErrorNotice
            error={rules.error}
            fallbackTitle="编号规则读取失败"
            onRetry={() => void rules.refetch()}
            retrying={rules.isFetching}
          />
        </div>
      </section>
    );
  }

  const byEntity = new Map(rules.data.rules.map((rule) => [rule.entityType, rule]));

  return (
    <div className="wx-col">
      <section className="wx-card">
        <div className="wx-card-head"><h2>业务编号</h2><span className="right">只影响新记录</span></div>
        <div className="wx-card-body">
        <p className="text-xs text-ink-400">
          五类单据各自独立配置。系统推荐的模板可以直接一键套用，也可以自己写模板串。
          保存后只影响<strong className="font-medium text-ink-700">之后新建</strong>的记录，
          已经写出的编号不会变。
        </p>
        {/* 公共说明只保留这一条；占位符细节收进折叠帮助，不再拉开每张卡的高度。 */}
        <details className="mt-2 text-xs text-ink-400">
          <summary className="cursor-pointer select-none">可用占位符与长度限制</summary>
          <p className="mt-1">
            <code className="rounded bg-paper px-1 py-0.5 font-mono">
              {"{PREFIX} {YY} {MM} {DD} {YYYY} {YYMMDD} {YYYYMM} {YYYYMMDD} {SEQ:4}"}
            </code>
            。{"{SEQ:n}"} 只能出现一次；样品编号还要塞进二维码，上限 32 字节。
          </p>
        </details>
        {!canEdit ? (
          <div className="wx-notice amber" style={{ marginTop: 8 }}>
            <span>编号规则需要经理或老板修改；需要变更请联系公司管理员。</span>
          </div>
        ) : null}
        </div>
      </section>

      {CODE_ENTITY_TYPES.map((entityType) => (
        <CodeRuleCard
          key={entityType}
          entityType={entityType}
          rule={byEntity.get(entityType)}
          presets={rules.data.presets}
          canEdit={canEdit}
        />
      ))}
    </div>
  );
}

function CodeRuleCard({
  entityType,
  rule,
  presets,
  canEdit,
}: {
  entityType: CodeEntityType;
  rule: CodeRule | undefined;
  presets: PresetOption[];
  canEdit: boolean;
}) {
  const api = useApi();
  const queryClient = useQueryClient();
  const savedTemplate = rule?.template ?? "";
  const savedPresetKey = rule?.presetKey ?? null;
  const [template, setTemplate] = useState(savedTemplate);
  const [presetKey, setPresetKey] = useState<string | null>(savedPresetKey);
  const [feedback, setFeedback] = useState<{ kind: "ok" | "error"; text: string } | null>(null);

  useEffect(() => {
    setTemplate(savedTemplate);
    setPresetKey(savedPresetKey);
  }, [savedTemplate, savedPresetKey]);

  const preview = useQuery({
    queryKey: ["settings", "code-preview", entityType, template],
    queryFn: () => api.previewCodeRule(entityType, template),
    enabled: template.length > 0,
    staleTime: 30_000,
  });

  const save = useMutation({
    mutationFn: () => api.saveCodeRule({ entityType, template, presetKey }),
    onSuccess: (saved) => {
      setFeedback({ kind: "ok", text: `已保存：${saved.template}` });
      void queryClient.invalidateQueries({ queryKey: ["settings", "code-rules"] });
    },
    onError: (error) => setFeedback({ kind: "error", text: messageOf(error) }),
  });

  const reset = useMutation({
    mutationFn: () => api.resetCodeRule(entityType),
    onSuccess: (saved) => {
      setTemplate(saved.template);
      setPresetKey(saved.presetKey);
      setFeedback({ kind: "ok", text: `已恢复默认：${saved.template}` });
      void queryClient.invalidateQueries({ queryKey: ["settings", "code-rules"] });
    },
    onError: (error) => setFeedback({ kind: "error", text: messageOf(error) }),
  });

  const dirty =
    template !== savedTemplate || presetKey !== savedPresetKey;
  const configured = Boolean(rule && rule.id !== UNCONFIGURED_ID);
  const customized = presetKey === null;
  const result = preview.data;

  return (
    <article className="wx-card">
      <div className="wx-card-head">
        <h2>{CODE_ENTITY_LABEL[entityType]}</h2>
        {/* 徽标与下拉同一套口径：选着系统推荐就是「默认模板」，自己写模板串才是「已自定义」。 */}
        <span className={`wx-badge ${customized ? "ok" : "neutral"}`}>
          {customized ? "已自定义" : "默认模板"}
        </span>
      </div>
      <div className="wx-card-body">

      {ENTITY_HINT[entityType] ? (
        <p className={styles.sectionNote}>{ENTITY_HINT[entityType]}</p>
      ) : null}

      {canEdit ? (
        <div className={styles.unitGrid}>
          <label className="wx-field">
            系统推荐
            <select
              className="wx-input"
              aria-label={`${CODE_ENTITY_LABEL[entityType]} · 推荐模板`}
              value={presetKey ?? "custom"}
              onChange={(event) => {
                const key = event.target.value === "custom" ? null : event.target.value;
                setPresetKey(key);
                const preset = presets.find((item) => item.key === key);
                const presetTemplate = preset?.templates[entityType];
                if (presetTemplate) setTemplate(presetTemplate);
                setFeedback(null);
              }}
            >
              <option value="custom">自定义</option>
              {presets.map((preset) => (
                <option key={preset.key} value={preset.key}>
                  {preset.name}
                </option>
              ))}
            </select>
          </label>

          <label className="wx-field">
            模板串
            <input
              className="wx-input mono"
              aria-label={`${CODE_ENTITY_LABEL[entityType]} · 模板串`}
              value={template}
              maxLength={128}
              onChange={(event) => {
                const value = event.target.value;
                setTemplate(value);
                // 恢复成已保存的模板时，下拉也回到保存时的预设（F-34）：
                // 否则 presetKey 残留为 null，改回原值后「保存规则」仍可点。
                setPresetKey(value === savedTemplate ? savedPresetKey : null);
                setFeedback(null);
              }}
            />
          </label>
        </div>
      ) : (
        <div className={styles.scopeRow}>
          <span className={styles.k}>当前模板</span>
          <code className="wx-mono">{savedTemplate || "未配置"}</code>
        </div>
      )}

      {/* 预览走 .conv 的内联 flex 流：示例编号与容量信息同一行，错误整行堆在下方。 */}
      <div className={styles.conv} aria-live="polite">
        {preview.isFetching ? (
          <span className={styles.note}>正在生成示例…</span>
        ) : result ? (
          <>
            {result.examples.map((example) => (
              <code key={example.seq} className="wx-mono">
                {example.code}
              </code>
            ))}
            <span className={styles.note}>
              分桶 {result.bucket || "（空）"} · 容量预算 {result.budgetBytes} / 上限 {result.maxBytes} 字节
            </span>
            {result.errors.length > 0 ? (
              <div style={{ flexBasis: "100%" }}>
                {result.errors.map((issue) => (
                  <p key={issue.code} className={styles.bad}>
                    {issue.message}
                  </p>
                ))}
              </div>
            ) : null}
          </>
        ) : (
          <span className={styles.note}>输入模板后显示示例。</span>
        )}
      </div>

      </div>
      {canEdit ? (
        <div className="wx-card-foot">
          <button
            type="button"
            className="wx-btn primary"
            disabled={!dirty || !result?.valid || save.isPending || reset.isPending}
            onClick={() => {
              setFeedback(null);
              save.mutate();
            }}
          >
            {save.isPending ? "保存中…" : "保存规则"}
          </button>
          {configured ? (
            <button
              type="button"
              className="wx-btn secondary"
              disabled={reset.isPending || save.isPending}
              onClick={() => {
                setFeedback(null);
                reset.mutate();
              }}
            >
              {reset.isPending ? "恢复中…" : "恢复默认"}
            </button>
          ) : null}
          {feedback ? (
            <span
              className={`wx-notice ${feedback.kind === "ok" ? "green" : "red"} ${styles.saveNote}`}
              role="status"
            >
              <span>{feedback.text}</span>
            </span>
          ) : null}
        </div>
      ) : null}
    </article>
  );
}
