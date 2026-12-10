"use client";

import { useState } from "react";
import type { PublicSampleCard } from "@weave-order/schema";
import styles from "./sample.module.css";

/**
 * 公开样卡正文。只渲染 `PublicSampleCard` 白名单字段：
 * 编号、品名、成分、颜色、克重、品类、业务员联系方式，没有价格与客户信息。
 */
export function SampleCardClient({ data }: { data: PublicSampleCard }) {
  const [toast, setToast] = useState<string | null>(null);
  const { sampleCode, sample, salesperson } = data;
  const meta = [sample.category, sample.color, sample.weight].filter(
    (item): item is string => Boolean(item),
  );
  const tel = salesperson.phone ? salesperson.phone.replace(/[^\d+]/g, "") : "";

  async function copyPhone() {
    if (!salesperson.phone) return;
    try {
      await navigator.clipboard.writeText(salesperson.phone);
      setToast("已复制业务员电话");
    } catch {
      setToast(`业务员电话：${salesperson.phone}`);
    }
    window.setTimeout(() => setToast(null), 2400);
  }

  return (
    <>
      <div className={styles.scroll}>
        <div className={styles.stack}>
        <div className={styles.hero}>
          {sample.imageUrl && (
            <img className={styles.heroImg} src={sample.imageUrl} alt={sample.name} />
          )}
          <span className={styles.weaveLabel}>{sample.category || "PUBLIC SAMPLE"}</span>
          <span className={styles.codeChip}>
            <svg
              width="11"
              height="11"
              viewBox="0 0 16 16"
              fill="none"
              stroke="currentColor"
              strokeWidth="1.5"
              aria-hidden="true"
            >
              <rect x="2.4" y="2.4" width="4.4" height="4.4" rx="1" />
              <rect x="9.2" y="2.4" width="4.4" height="4.4" rx="1" />
              <rect x="2.4" y="9.2" width="4.4" height="4.4" rx="1" />
              <path d="M9.2 9.2h4.4v4.4H9.2z" />
            </svg>
            {sampleCode}
          </span>
        </div>

        <div className={styles.titleBlock}>
          <div className={styles.code}>{sampleCode}</div>
          <div className={styles.titleName}>{sample.name}</div>
          {meta.length > 0 && (
            <div className={styles.meta}>
              {meta.map((item, index) => (
                <span key={`${item}-${index}`}>
                  {index > 0 && <span className={styles.sep}>· </span>}
                  {item}
                </span>
              ))}
            </div>
          )}
        </div>

        <section className={styles.card}>
          <div className={styles.cardHead}>
            <h2>规格</h2>
            <span className={styles.cardSub}>样卡字段</span>
          </div>
          <div className={styles.cardBody}>
            <div className={styles.specRow}>
              <span className={styles.specK}>成分</span>
              <span className={styles.specV}>{sample.composition || "—"}</span>
            </div>
            <div className={styles.specRow}>
              <span className={styles.specK}>颜色</span>
              <span className={styles.specV}>{sample.color || "—"}</span>
            </div>
            <div className={styles.specRow}>
              <span className={styles.specK}>克重</span>
              <span className={styles.specV}>{sample.weight || "—"}</span>
            </div>
            <div className={styles.specRow}>
              <span className={styles.specK}>品类</span>
              <span className={styles.specV}>{sample.category || "—"}</span>
            </div>
          </div>
        </section>

        <section className={styles.card}>
          <div className={styles.cardHead}>
            <h2>业务员</h2>
            <span className={styles.cardSub}>扫码页名片</span>
          </div>
          <div className={styles.cardBody}>
            <div className={styles.seller}>
              <div className={styles.avatar}>{salesperson.name.slice(0, 1) || "织"}</div>
              <div className={styles.who}>
                <b>{salesperson.name || "您的业务员"}</b>
                <span>{salesperson.phone || "请通过常用方式联系"}</span>
              </div>
              <div className={styles.acts}>
                {tel ? (
                  <a className={styles.mini} href={`tel:${tel}`}>
                    电话
                  </a>
                ) : (
                  <button className={styles.mini} type="button" disabled>
                    电话
                  </button>
                )}
                {salesperson.phone ? (
                  <button className={styles.mini} type="button" onClick={() => void copyPhone()}>
                    微信
                  </button>
                ) : (
                  <button className={styles.mini} type="button" disabled>
                    微信
                  </button>
                )}
              </div>
            </div>
          </div>
        </section>

        <div className={styles.note}>
          <svg
            width="13"
            height="13"
            viewBox="0 0 16 16"
            fill="none"
            stroke="currentColor"
            strokeWidth="1.4"
            aria-hidden="true"
          >
            <circle cx="8" cy="8" r="6.2" />
            <path d="M8 7.2v3.6M8 5.2v.2" />
          </svg>
          <span>本页不含价格、成本、客户与库存；持链接即可查看。</span>
        </div>
        </div>
      </div>

      <div className={styles.bottom}>
        {tel ? (
          <a className={styles.primaryBlock} href={`tel:${tel}`}>
            联系业务员
          </a>
        ) : (
          <span className={styles.primaryBlock} aria-disabled="true">
            请联系业务员
          </span>
        )}
        <div className={styles.bottomHint}>织序 · 公开样卡 · 无需登录</div>
      </div>

      <div
        className={`${styles.toast}${toast ? ` ${styles.toastShow}` : ""}`}
        role="status"
        aria-live="polite"
      >
        {toast}
      </div>
    </>
  );
}
