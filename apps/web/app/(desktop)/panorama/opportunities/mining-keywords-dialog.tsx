"use client";

import { useEffect, useRef, useState } from "react";
import type { KeyboardEvent as ReactKeyboardEvent } from "react";
import { OPPORTUNITY_MINING_KEYWORD_LIMIT } from "@weave-order/schema";
import styles from "./opportunities.module.css";

/**
 * 挖掘关键词配置面板（s-020 商机挖掘闭环第一环）。
 *
 * 第一次点「开始挖掘」时还没有关键词：先在这里说清楚去哪找线索，
 * 保存后再发起这一轮挖掘。页头「挖掘范围」是同一个面板的再修改入口。
 *
 * 校验全在行内（至少 1 个、最多 10 个），不弹层：填错就地改，不打断思路。
 */
export function MiningKeywordsDialog({
  initialKeywords,
  busy,
  canConfigure,
  onCancel,
  onSubmit,
}: {
  initialKeywords: string[];
  busy: boolean;
  /** 无 `opportunity.convert` 的人只能看，不能改：保存按钮禁用。 */
  canConfigure: boolean;
  onCancel: () => void;
  onSubmit: (keywords: string[]) => void;
}) {
  const [chips, setChips] = useState<string[]>(initialKeywords);
  const [draft, setDraft] = useState("");
  const [error, setError] = useState<string | null>(null);
  const inputRef = useRef<HTMLInputElement>(null);

  // 打开时焦点落在输入框：用户可以直接敲第一个关键词。
  useEffect(() => {
    inputRef.current?.focus();
  }, []);

  // Esc 等同取消：不保存，直接关掉。
  useEffect(() => {
    function onKeyDown(event: KeyboardEvent) {
      if (event.key === "Escape") onCancel();
    }
    document.addEventListener("keydown", onKeyDown);
    return () => document.removeEventListener("keydown", onKeyDown);
  }, [onCancel]);

  function addChip(raw: string) {
    const value = raw.trim();
    if (!value) return;
    // 同一个词重复录入只留一个：页头不该显示「3 个关键词」其实只有 2 个。
    if (chips.includes(value)) {
      setDraft("");
      setError(null);
      return;
    }
    if (chips.length >= OPPORTUNITY_MINING_KEYWORD_LIMIT) {
      setError(`挖掘关键词最多 ${OPPORTUNITY_MINING_KEYWORD_LIMIT} 个`);
      return;
    }
    setChips([...chips, value]);
    setDraft("");
    setError(null);
  }

  function removeChip(value: string) {
    setChips(chips.filter((item) => item !== value));
    setError(null);
  }

  function handleKeyDown(event: ReactKeyboardEvent<HTMLInputElement>) {
    // 中文输入法组字期间的回车不能被当成「提交关键词」。
    if (event.nativeEvent.isComposing) return;
    if (event.key === "Enter" || event.key === "," || event.key === "，") {
      event.preventDefault();
      addChip(draft);
      return;
    }
    // 输入框空了按退格：删掉最后一个词，和常见的多值输入一致。
    if (event.key === "Backspace" && !draft && chips.length > 0) {
      setChips(chips.slice(0, -1));
      setError(null);
    }
  }

  function handleSubmit() {
    // 没按回车就点保存：把输入框里还打着的词一起收进来，别让人白敲。
    const typed = draft.trim();
    const next = [...new Set(typed ? [...chips, typed] : chips)];
    if (next.length === 0) {
      setError("至少填写 1 个挖掘关键词");
      return;
    }
    if (next.length > OPPORTUNITY_MINING_KEYWORD_LIMIT) {
      setError(`挖掘关键词最多 ${OPPORTUNITY_MINING_KEYWORD_LIMIT} 个`);
      return;
    }
    onSubmit(next);
  }

  return (
    <div
      className={styles.confirm}
      role="dialog"
      aria-modal="true"
      aria-label="配置挖掘关键词"
      onClick={busy ? undefined : onCancel}
    >
      <div className={styles.confirmCard} onClick={(event) => event.stopPropagation()}>
        <h2 className={styles.confirmTitle}>先告诉小织去哪找线索</h2>
        <p className={styles.confirmText}>
          按关键词搜索公开渠道，找到的公司会进入「待筛选」。回车或逗号分隔，可随时再改。
        </p>
        <div className={styles.chipBox}>
          {chips.map((chip) => (
            <span key={chip} className={styles.chip} aria-label={`关键词 ${chip}`}>
              <span className={styles.chipText}>{chip}</span>
              <button
                type="button"
                className={styles.chipRemove}
                aria-label={`关键词 ${chip}，可删除`}
                disabled={busy}
                onClick={() => removeChip(chip)}
              >
                ×
              </button>
            </span>
          ))}
          <input
            ref={inputRef}
            className={styles.chipInput}
            value={draft}
            placeholder="如：针织面料、越南采购商"
            aria-label="挖掘关键词"
            disabled={busy}
            onChange={(event) => setDraft(event.target.value)}
            onKeyDown={handleKeyDown}
          />
        </div>
        {error ? (
          <p className={styles.chipError} role="alert">
            {error}
          </p>
        ) : null}
        <div className={styles.confirmActions}>
          <button
            type="button"
            className="wx-btn secondary small"
            disabled={busy}
            onClick={onCancel}
          >
            取消
          </button>
          <button
            type="button"
            className="wx-btn primary small"
            disabled={busy || !canConfigure}
            onClick={handleSubmit}
          >
            {busy ? "保存中…" : "保存并开始挖掘"}
          </button>
        </div>
      </div>
    </div>
  );
}
