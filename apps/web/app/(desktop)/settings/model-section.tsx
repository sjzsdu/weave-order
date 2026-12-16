"use client";

/**
 * 小织模型（租户自助）。
 *
 * 产品结论：平台给一套默认模型，租户可以**逐字段覆盖**——包括用自己的网关地址与
 * 自己的 Key，用量也就记在自己的账号上。这里的边界必须写清：
 *
 * - 读接口返回生效配置、每个字段来自哪一层（平台默认 / 本租户）与 Key 的末 4 位；
 * - Key 只写不读：输入框永远是空的，想换就重新填，想回退就「清除自带 Key」；
 * - 保存后一定可以在页面上「测试连接」，不靠模型调用来验证配置对不对。
 */

import { useEffect, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Spinner } from "@weave-order/ui";
import { useApi } from "@/providers";
import styles from "./settings.module.css";

const SOURCE_LABEL: Record<string, string> = {
  TENANT: "本租户",
  GLOBAL: "平台默认",
  ENV: "平台默认",
};

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : "操作失败，请稍后重试";
}

function tokens(value: number): string {
  return value.toLocaleString("zh-CN");
}

export function ModelSection({ canEdit }: { canEdit: boolean }) {
  const api = useApi();
  const queryClient = useQueryClient();
  const settingsQuery = useQuery({
    queryKey: ["settings", "llm"],
    queryFn: () => api.llmSettings(),
    staleTime: 30_000,
  });

  const [baseUrl, setBaseUrl] = useState("");
  const [defaultModel, setDefaultModel] = useState("");
  const [reasoningModel, setReasoningModel] = useState("");
  const [allowlist, setAllowlist] = useState("");
  const [apiKey, setApiKey] = useState("");
  const [clearKey, setClearKey] = useState(false);
  const [feedback, setFeedback] = useState<string | null>(null);
  const [testResult, setTestResult] = useState<{ ok: boolean; message: string } | null>(null);

  const data = settingsQuery.data;
  useEffect(() => {
    if (!data) return;
    setBaseUrl(data.resolved.baseUrl);
    setDefaultModel(data.resolved.defaultModel);
    setReasoningModel(data.resolved.reasoningModel);
    setAllowlist(data.resolved.modelAllowlist.join(", "));
    setApiKey("");
    setClearKey(false);
  }, [data]);

  const save = useMutation({
    mutationFn: () => {
      const models = allowlist
        .split(/[,，\s]+/)
        .map((item) => item.trim())
        .filter(Boolean);
      const key = apiKey.trim();
      return api.updateLlmSettings({
        baseUrl: baseUrl.trim() ? baseUrl.trim() : null,
        defaultModel: defaultModel.trim(),
        reasoningModel: reasoningModel.trim(),
        modelAllowlist: models,
        ...(key ? { apiKey: key } : {}),
        ...(clearKey ? { apiKey: null } : {}),
      });
    },
    onSuccess: (next) => {
      setFeedback(
        next.apiKey.source === "TENANT"
          ? "已保存：小织将使用本公司的模型 Key"
          : "已保存：小织将跟随平台默认模型",
      );
      setApiKey("");
      setClearKey(false);
      setTestResult(null);
      void queryClient.invalidateQueries({ queryKey: ["settings", "llm"] });
    },
    onError: (error) => setFeedback(messageOf(error)),
  });

  const test = useMutation({
    mutationFn: () => api.testLlmSettings(),
    onSuccess: (result) => setTestResult({ ok: result.ok, message: result.message }),
    onError: (error) => setTestResult({ ok: false, message: messageOf(error) }),
  });

  if (settingsQuery.isLoading) return <Spinner label="读取模型配置…" />;
  if (settingsQuery.isError || !data) {
    return (
      <section className="wx-card">
        <div className="wx-card-head">
          <h2>小织模型</h2>
        </div>
        <div className="wx-card-body">
          <p className="text-xs text-vermilion-600">
            模型配置读取失败：{messageOf(settingsQuery.error)}。刷新页面重试一次。
          </p>
          <button
            type="button"
            className="wx-btn secondary"
            onClick={() => void settingsQuery.refetch()}
          >
            重新读取
          </button>
        </div>
      </section>
    );
  }

  const { resolved, usage, apiKey: keyInfo } = data;
  const source = (field: string) => SOURCE_LABEL[resolved.sources[field] ?? "GLOBAL"] ?? "平台默认";

  return (
    <div className="wx-col">
      <section className="wx-card">
        <div className="wx-card-head">
          <h2>当前生效配置</h2>
          <span className="sub">
            {data.hasTenantOverride ? "含本公司自定义" : "完全跟随平台默认"}
          </span>
          <span className="right">
            <span className="wx-tag">{resolved.provider}</span>
          </span>
        </div>
        <div className="wx-card-body">
          <div className={styles.scope}>
            <div className={styles.scopeRow}>
              <span className={styles.k}>日常模型</span>
              <span className={styles.v}>
                <span className="wx-mono">{resolved.defaultModel || "未配置"}</span>
                <span className="wx-tag blue">{source("defaultModel")}</span>
              </span>
            </div>
            <div className={styles.scopeRow}>
              <span className={styles.k}>复杂任务模型</span>
              <span className={styles.v}>
                <span className="wx-mono">{resolved.reasoningModel || "未配置"}</span>
                <span className="wx-tag blue">{source("reasoningModel")}</span>
              </span>
            </div>
            <div className={styles.scopeRow}>
              <span className={styles.k}>网关地址</span>
              <span className={styles.v}>
                <span className="wx-mono">{resolved.baseUrl || "跟随平台"}</span>
                <span className="wx-tag blue">{source("baseUrl")}</span>
              </span>
            </div>
            <div className={styles.scopeRow}>
              <span className={styles.k}>Key</span>
              <span className={styles.v}>
                <span className="wx-mono">
                  {keyInfo.source === "TENANT" ? `••••${keyInfo.hint ?? ""}` : "平台统一 Key"}
                </span>
                <span className={`wx-tag ${keyInfo.source === "TENANT" ? "green" : ""}`}>
                  {keyInfo.source === "TENANT" ? "本租户" : "平台默认"}
                </span>
              </span>
            </div>
            <div className={styles.scopeRow}>
              <span className={styles.k}>可用模型</span>
              <span className={styles.v}>
                {resolved.modelAllowlist.length === 0
                  ? "未配置白名单（模型调用会被拒绝）"
                  : resolved.modelAllowlist.join(" · ")}
              </span>
            </div>
          </div>
          <div className="wx-notice blue" style={{ marginTop: 9 }}>
            <span>
              模型只能从白名单里选；额度按 token 计量（1 credit ≈ 1,000 tokens），用完自动暂停智能体。
            </span>
          </div>
        </div>
      </section>

      <section className="wx-card">
        <div className="wx-card-head">
          <h2>自定义模型服务</h2>
          <span className="sub">留空 = 跟随平台默认</span>
          <span className="right">改动写审计</span>
        </div>
        <div className="wx-card-body">
          {!canEdit ? (
            <p className="text-xs text-amber-600">
              当前角色只有查看权限；修改模型配置需要老板或经理。
            </p>
          ) : null}
          <div className={styles.unitGrid}>
            <label className="wx-field">
              网关地址（含 /v1）
              <input
                className="wx-input mono"
                value={baseUrl}
                maxLength={512}
                disabled={!canEdit}
                placeholder={resolved.baseUrl || "https://gateway.example.com/v1"}
                onChange={(event) => {
                  setBaseUrl(event.target.value);
                  setFeedback(null);
                }}
              />
            </label>
            <label className="wx-field">
              日常模型
              <input
                className="wx-input mono"
                value={defaultModel}
                maxLength={128}
                disabled={!canEdit}
                placeholder="例如 qwen-plus"
                onChange={(event) => {
                  setDefaultModel(event.target.value);
                  setFeedback(null);
                }}
              />
            </label>
            <label className="wx-field">
              复杂任务模型
              <input
                className="wx-input mono"
                value={reasoningModel}
                maxLength={128}
                disabled={!canEdit}
                placeholder="例如 qwen-max"
                onChange={(event) => {
                  setReasoningModel(event.target.value);
                  setFeedback(null);
                }}
              />
            </label>
            <label className="wx-field">
              模型白名单（逗号分隔）
              <input
                className="wx-input mono"
                value={allowlist}
                disabled={!canEdit}
                placeholder="qwen-plus, qwen-max"
                onChange={(event) => {
                  setAllowlist(event.target.value);
                  setFeedback(null);
                }}
              />
            </label>
            <label className="wx-field">
              自定义 Key（只写不读）
              <input
                className="wx-input mono"
                type="password"
                value={apiKey}
                autoComplete="new-password"
                disabled={!canEdit || clearKey}
                placeholder={
                  keyInfo.source === "TENANT"
                    ? `已保存 ••••${keyInfo.hint ?? ""}，重新填写可替换`
                    : "留空表示继续使用平台 Key"
                }
                onChange={(event) => {
                  setApiKey(event.target.value);
                  setFeedback(null);
                }}
              />
            </label>
            <div className="wx-field">
              自带 Key 状态
              <div className="flex flex-wrap items-center gap-2">
                <span className={`wx-tag ${keyInfo.source === "TENANT" ? "green" : ""}`}>
                  {keyInfo.source === "TENANT" ? "已配置本租户 Key" : "使用平台 Key"}
                </span>
                {keyInfo.source === "TENANT" ? (
                  <label className="flex items-center gap-1 text-xs text-ink-400">
                    <input
                      type="checkbox"
                      checked={clearKey}
                      disabled={!canEdit}
                      onChange={(event) => {
                        setClearKey(event.target.checked);
                        setFeedback(null);
                      }}
                    />
                    保存时清除
                  </label>
                ) : null}
              </div>
              <span className="text-xs text-ink-400">
                Key 加密存储，只回末 4 位；保存后无法再查看完整内容。
              </span>
            </div>
          </div>
        </div>
        <div className="wx-card-foot">
          <button
            type="button"
            className="wx-btn primary small"
            disabled={!canEdit || save.isPending}
            onClick={() => {
              setFeedback(null);
              save.mutate();
            }}
          >
            {save.isPending ? "保存中…" : "保存模型配置"}
          </button>
          <button
            type="button"
            className="wx-btn secondary small"
            disabled={!canEdit || test.isPending}
            onClick={() => {
              setTestResult(null);
              test.mutate();
            }}
          >
            {test.isPending ? "测试中…" : "测试连接"}
          </button>
          {feedback ? (
            <span className={styles.hint} role="status">
              {feedback}
            </span>
          ) : null}
          {testResult ? (
            <span
              className={styles.hint}
              role="status"
              style={{ color: testResult.ok ? undefined : "var(--vermilion-600, #c0392b)" }}
            >
              {testResult.message}
            </span>
          ) : null}
        </div>
      </section>

      <section className="wx-card">
        <div className="wx-card-head">
          <h2>本月用量（按模型）</h2>
          <span className="sub">{usage.period}</span>
          <span className="right">
            输入 {tokens(usage.totalPromptTokens)} · 输出 {tokens(usage.totalCompletionTokens)}
          </span>
        </div>
        {usage.byModel.length === 0 ? (
          <div className="wx-empty">
            <b>本月还没有模型调用</b>
            <p>问小织一句话、识别一张名片或生成一次报价后，这里会出现按模型的用量。</p>
          </div>
        ) : (
          <table className="wx-table">
            <thead>
              <tr>
                <th>模型</th>
                <th className="t-right">调用次数</th>
                <th className="t-right">输入 tokens</th>
                <th className="t-right">输出 tokens</th>
              </tr>
            </thead>
            <tbody>
              {usage.byModel.map((row) => (
                <tr key={row.model}>
                  <td className="t-strong wx-mono">{row.model}</td>
                  <td className="t-right t-num">{tokens(row.requestCount)}</td>
                  <td className="t-right t-num">{tokens(row.promptTokens)}</td>
                  <td className="t-right t-num">{tokens(row.completionTokens)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
        <div className="wx-card-foot">
          <span>用量在调用成功或失败后都会记账；计费以平台账单为准，这里只是技术口径。</span>
        </div>
      </section>
    </div>
  );
}
