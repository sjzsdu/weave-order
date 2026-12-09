"use client";

import Link from "next/link";
import { useState } from "react";
import { acceptQuote, askQuestion, type ClientErrorCode, type QuotePageData } from "@/src/api";
import { dict, nextLang } from "@/src/i18n";
import type { Lang } from "@/src/i18n";
import {
  formatDate,
  formatDateTime,
  formatMoney,
  formatQuantity,
  lineLabel,
} from "@/src/lib";
import styles from "./quote.module.css";

const WATERMARK_COUNT = 18;

type ViewState = "valid" | "confirmed" | "expired";

function localError(code: ClientErrorCode, lang: Lang): string {
  const zh = lang !== "en";
  switch (code) {
    case "UPSTREAM":
      return zh ? "服务正在恢复，请稍后重试。" : "The service is recovering. Please try again shortly.";
    case "PHONE_TAIL_REQUIRED":
      return zh ? "请填写手机尾号后 4 位。" : "Please enter the last 4 digits.";
    case "PHONE_TAIL_MISMATCH":
      return zh ? "手机尾号不匹配，请核对后重试。" : "Those digits do not match. Please try again.";
    case "EXPIRED":
      return zh ? "这条报价已过期。" : "This quotation has expired.";
    case "REVOKED":
      return zh ? "这条链接已被撤回。" : "This link has been withdrawn.";
    case "PDF_DISABLED":
      return zh ? "该报价未开放 PDF 下载。" : "PDF download is disabled for this quotation.";
    default:
      return zh ? "操作失败，请稍后重试。" : "Something went wrong. Please try again.";
  }
}

export function QuoteClient({
  token,
  data,
  initialLang,
}: {
  token: string;
  data: QuotePageData;
  initialLang: Lang;
}) {
  const [lang, setLang] = useState<Lang>(initialLang);
  const [acceptedAt, setAcceptedAt] = useState<string | null>(data.acceptedAt);
  const [acceptOpen, setAcceptOpen] = useState(false);
  const [phoneTail, setPhoneTail] = useState("");
  const [acceptBusy, setAcceptBusy] = useState(false);
  const [acceptError, setAcceptError] = useState<string | null>(null);
  const [askOpen, setAskOpen] = useState(false);
  const [message, setMessage] = useState("");
  const [lineIndex, setLineIndex] = useState<string>("all");
  const [askBusy, setAskBusy] = useState(false);
  const [askError, setAskError] = useState<string | null>(null);
  const [askDone, setAskDone] = useState(false);
  const [contactOpen, setContactOpen] = useState(false);

  const t = dict(lang);
  const view = data.view;
  const expiryMs = new Date(view.expiresAt).getTime();
  const expired = Number.isFinite(expiryMs) && expiryMs < Date.now();
  const state: ViewState = acceptedAt ? "confirmed" : expired || data.remainingDays <= 0 ? "expired" : "valid";
  const watermark = `${view.customerName} · ${view.quoteNumber}`;
  const taxAmount = Math.max(0, view.totalAmount - view.subtotalAmount);
  const taxRate =
    view.subtotalAmount > 0 ? Math.round((taxAmount / view.subtotalAmount) * 100) : 0;

  async function submitAccept(event: React.FormEvent) {
    event.preventDefault();
    setAcceptError(null);
    if (data.requirePhoneTail && !/^\d{4}$/.test(phoneTail)) {
      setAcceptError(localError("PHONE_TAIL_REQUIRED", lang));
      return;
    }
    setAcceptBusy(true);
    const result = await acceptQuote(token, data.requirePhoneTail ? phoneTail : undefined);
    setAcceptBusy(false);
    if (result.ok) {
      setAcceptedAt(result.data.acceptedAt);
      setAcceptOpen(false);
      return;
    }
    setAcceptError(localError(result.error.code, lang));
  }

  async function submitQuestion(event: React.FormEvent) {
    event.preventDefault();
    setAskError(null);
    setAskDone(false);
    if (message.trim().length === 0) {
      setAskError(lang === "en" ? "Please write a message." : "请先写下你的问题。");
      return;
    }
    setAskBusy(true);
    const result = await askQuestion(
      token,
      message.trim(),
      lineIndex === "all" ? null : Number(lineIndex),
    );
    setAskBusy(false);
    if (result.ok) {
      setMessage("");
      setAskDone(true);
      return;
    }
    setAskError(localError(result.error.code, lang));
  }

  function toggleLang() {
    const next = nextLang(lang);
    setLang(next);
    if (typeof window !== "undefined") {
      const url = new URL(window.location.href);
      url.searchParams.set("lang", next);
      window.history.replaceState(null, "", url);
      document.documentElement.lang = next === "en" ? "en" : "zh-CN";
    }
  }

  return (
    <main className={styles.page}>
      <div className={styles.watermark} aria-hidden="true">
        {Array.from({ length: WATERMARK_COUNT }, (_, index) => (
          <span key={index}>{watermark}</span>
        ))}
      </div>

      <header className={styles.sitebar}>
        <span className={styles.sellerMark}>{view.tenantName.slice(0, 1)}</span>
        <div>
          <div className={styles.sellerName}>{view.tenantName}</div>
          <div className={styles.sellerSub}>WEAVE ORDER · QUOTATION</div>
        </div>
        <span className={styles.mid}>{t.customerView}</span>
        <div className={styles.right}>
          <button type="button" className={styles.langButton} onClick={toggleLang}>
            {t.language}
          </button>
          {view.allowPdf ? (
            <Link
              className={styles.printButton}
              href={`/${token}/print?lang=${lang}`}
              target="_blank"
              rel="noreferrer"
            >
              {t.print}
            </Link>
          ) : (
            <button type="button" className={styles.printButton} disabled>
              {t.print}
            </button>
          )}
        </div>
      </header>

      <div className={styles.sheetWrap}>
        <article className={styles.sheet} aria-label={`${view.quoteNumber} ${t.brand}`}>
          <div className={styles.docHead}>
            <div>
              <div className={styles.docTitle}>
                {t.brand}
                <span>QUOTATION</span>
              </div>
              <div className={styles.docSub}>
                {view.customerName} · {t.quoteSubtitle}
              </div>
            </div>
            <div className={styles.docStatus}>
              <span className={styles.statusPill} data-state={state}>
                {state === "confirmed" ? t.confirmed : state === "expired" ? t.expired : t.valid}
              </span>
              <div className={styles.meta}>
                {t.quoteNo} <span className={styles.mono}>{view.quoteNumber}</span>
                <br />
                {state === "confirmed" && acceptedAt ? (
                  <>
                    {t.accepted} <span className={styles.mono}>{formatDateTime(acceptedAt, lang)}</span>
                  </>
                ) : (
                  <>
                    {t.validUntil} <span className={styles.mono}>{formatDate(view.expiresAt, lang)}</span>
                  </>
                )}
              </div>
            </div>
          </div>

          <section className={styles.parties}>
            <div className={styles.party}>
              <div className={styles.partyK}>{t.supplier}</div>
              <div className={styles.partyN}>{view.tenantName}</div>
              <div className={styles.partyL}>{t.supplierNote}</div>
            </div>
            <div className={styles.party}>
              <div className={styles.partyK}>{t.customer}</div>
              <div className={styles.partyN}>{view.customerName}</div>
              <div className={styles.partyL}>{t.customerNote}</div>
            </div>
            <div className={styles.party}>
              <div className={styles.partyK}>{t.salesperson}</div>
              <div className={styles.partyN}>{data.salesContact?.name || t.salesperson}</div>
              <div className={styles.partyL}>
                {t.validityDays(data.remainingDays)}
                <br />
                {t.validUntil} <span className={styles.mono}>{formatDate(view.expiresAt, lang)}</span>
              </div>
            </div>
          </section>

          <section className={styles.lines}>
            <div className={styles.tableWrap}>
              <table className={styles.table} aria-label={t.lineItem}>
                <thead>
                  <tr>
                    <th>{t.lineItem}</th>
                    <th>{t.color}</th>
                    <th className={styles.num}>{t.qty}</th>
                    <th className={styles.num}>{t.unitPrice}</th>
                    <th className={styles.num}>{t.lineTotal}</th>
                  </tr>
                </thead>
                <tbody>
                  {view.lines.map((line, index) => (
                    <tr key={`${line.description}-${index}`}>
                      <td data-label={t.lineItem}>
                        <b>{line.description}</b>
                      </td>
                      <td data-label={t.color}>—</td>
                      <td className={`${styles.num} ${styles.mono}`} data-label={t.qty}>
                        {formatQuantity(line.quantity, line.unit, lang)}
                      </td>
                      <td className={`${styles.num} ${styles.mono}`} data-label={t.unitPrice}>
                        {formatMoney(line.unitPriceAmount, view.currency, lang)}
                      </td>
                      <td className={`${styles.num} ${styles.mono}`} data-label={t.lineTotal}>
                        {formatMoney(line.lineTotalAmount, view.currency, lang)}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            <div className={styles.totals}>
              <div className={styles.totalsBox}>
                <div className={styles.row}>
                  <span>{t.subtotal}</span>
                  <b>{formatMoney(view.subtotalAmount, view.currency, lang)}</b>
                </div>
                {taxAmount > 0 && (
                  <div className={styles.row}>
                    <span>
                      {t.tax}
                      {taxRate > 0 ? ` ${taxRate}%` : ""}
                    </span>
                    <b>{formatMoney(taxAmount, view.currency, lang)}</b>
                  </div>
                )}
                <div className={`${styles.row} ${styles.grand}`}>
                  <span>{t.total}</span>
                  <b>{formatMoney(view.totalAmount, view.currency, lang)}</b>
                </div>
              </div>
            </div>
          </section>

          <section className={styles.terms}>
            <div>
              <div className={styles.termK}>{t.termsTitle}</div>
              <p className={styles.termP}>{data.terms ?? t.termsFallback}</p>
            </div>
            <div>
              <div className={styles.termK}>{t.noteTitle}</div>
              <p className={styles.termP}>{t.offerNote}</p>
            </div>
          </section>

          <section className={styles.signature} aria-label={t.confirmed}>
            <div>
              <div className={styles.sigK}>{t.confirmAccept}</div>
              <div className={styles.sigLine}></div>
              <div className={styles.sigHint}>{t.customer}</div>
            </div>
            <div>
              <div className={styles.sigK}>{t.supplier}</div>
              <div className={styles.stamp}>{view.tenantName} · 业务专用章</div>
              <div className={styles.sigHint}>{t.offerNote}</div>
            </div>
          </section>

          <div className={styles.banner} data-state={state} role="status">
            {state === "valid" && (
              <>
                <span>{t.bannerValidHead}</span>
                <b>{formatDate(view.expiresAt, lang)}</b>
                <span>{t.bannerValidTail}</span>
              </>
            )}
            {state === "confirmed" && acceptedAt && (
              <>
                <span>{t.bannerConfirmedHead}</span>
                <b>{formatDateTime(acceptedAt, lang)}</b>
                <span>{t.bannerConfirmedTail}</span>
              </>
            )}
            {state === "expired" && (
              <>
                <span>{t.bannerExpiredHead}</span>
                <b>{formatDate(view.expiresAt, lang)}</b>
                <span>{t.bannerExpiredTail}</span>
              </>
            )}
          </div>

          <div className={styles.actions}>
            <span className={styles.actionNote}>{t.acceptNote}</span>
            <span className={styles.spacer}></span>
            {state === "valid" && (
              <>
                <button type="button" className={styles.secondary} onClick={() => setAskOpen(true)}>
                  {t.askTitle}
                </button>
                <button type="button" className={styles.primary} onClick={() => setAcceptOpen(true)}>
                  {t.accept}
                </button>
              </>
            )}
            {state === "confirmed" && (
              <>
                {view.allowPdf && (
                  <Link
                    className={styles.secondary}
                    href={`/${token}/print?lang=${lang}`}
                    target="_blank"
                    rel="noreferrer"
                  >
                    {t.downloadPdf}
                  </Link>
                )}
                <button type="button" className={styles.primary} onClick={() => setContactOpen(true)}>
                  {t.contactSales}
                </button>
              </>
            )}
            {state === "expired" && (
              <>
                {view.allowPdf && (
                  <Link
                    className={styles.secondary}
                    href={`/${token}/print?lang=${lang}`}
                    target="_blank"
                    rel="noreferrer"
                  >
                    {t.downloadPdf}
                  </Link>
                )}
                <button type="button" className={styles.primary} onClick={() => setContactOpen(true)}>
                  {t.recontact}
                </button>
              </>
            )}
          </div>

          <footer className={styles.foot}>
            <span>{t.generatedNote}</span>
            <span className={styles.mono}>
              {view.quoteNumber} · {formatDate(view.expiresAt, lang)}
            </span>
          </footer>
        </article>
      </div>

      {acceptOpen && (
        <div
          className={styles.modalBackdrop}
          onClick={(event) => {
            if (event.target === event.currentTarget && !acceptBusy) setAcceptOpen(false);
          }}
        >
          <form className={styles.modal} onSubmit={(event) => void submitAccept(event)}>
            <div className={styles.modalHead}>
              <h3>{t.acceptTitle}</h3>
              <button
                type="button"
                className={styles.modalClose}
                aria-label={t.cancel}
                onClick={() => setAcceptOpen(false)}
                disabled={acceptBusy}
              >
                ×
              </button>
            </div>
            {data.requirePhoneTail && (
              <div className={styles.field}>
                <label htmlFor="phone-tail">{t.phoneTail}</label>
                <input
                  id="phone-tail"
                  inputMode="numeric"
                  autoComplete="off"
                  maxLength={4}
                  pattern="\d{4}"
                  placeholder={t.phoneTailPlaceholder}
                  aria-required="true"
                  value={phoneTail}
                  onChange={(event) => setPhoneTail(event.target.value.replace(/\D/g, ""))}
                />
                <span className={styles.hint}>{t.phoneTailHint}</span>
              </div>
            )}
            {acceptError && (
              <p className={styles.formError} role="alert">
                {acceptError}
              </p>
            )}
            <p>{t.acceptNote}</p>
            <div className={styles.modalActions}>
              <button
                type="button"
                className={styles.secondary}
                onClick={() => setAcceptOpen(false)}
                disabled={acceptBusy}
              >
                {t.cancel}
              </button>
              <button type="submit" className={styles.primary} disabled={acceptBusy}>
                {acceptBusy ? t.accepting : t.confirmAccept}
              </button>
            </div>
          </form>
        </div>
      )}

      {askOpen && (
        <div
          className={styles.modalBackdrop}
          onClick={(event) => {
            if (event.target === event.currentTarget && !askBusy) setAskOpen(false);
          }}
        >
          <form className={styles.modal} onSubmit={(event) => void submitQuestion(event)}>
            <div className={styles.modalHead}>
              <h3>{t.askTitle}</h3>
              <button
                type="button"
                className={styles.modalClose}
                aria-label={t.cancel}
                onClick={() => setAskOpen(false)}
                disabled={askBusy}
              >
                ×
              </button>
            </div>
            <p>{t.askHint}</p>
            <div className={styles.field}>
              <label htmlFor="ask-line">{t.askLine}</label>
              <select
                id="ask-line"
                value={lineIndex}
                onChange={(event) => setLineIndex(event.target.value)}
              >
                <option value="all">{t.askAll}</option>
                {view.lines.map((line, index) => (
                  <option value={index} key={`${line.description}-option-${index}`}>
                    {lineLabel(index, lang)} · {line.description}
                  </option>
                ))}
              </select>
            </div>
            <div className={styles.field}>
              <label htmlFor="ask-message">{t.askTitle}</label>
              <textarea
                id="ask-message"
                value={message}
                maxLength={1000}
                placeholder={t.askPlaceholder}
                onChange={(event) => setMessage(event.target.value)}
              />
            </div>
            {askError && (
              <p className={styles.formError} role="alert">
                {askError}
              </p>
            )}
            {askDone && (
              <p className={styles.success} role="status">
                {t.askDone}
              </p>
            )}
            <div className={styles.modalActions}>
              <button
                type="button"
                className={styles.secondary}
                onClick={() => setAskOpen(false)}
                disabled={askBusy}
              >
                {t.cancel}
              </button>
              <button type="submit" className={styles.primary} disabled={askBusy}>
                {askBusy ? t.asking : t.askSubmit}
              </button>
            </div>
          </form>
        </div>
      )}

      {contactOpen && (
        <div
          className={styles.modalBackdrop}
          onClick={(event) => {
            if (event.target === event.currentTarget) setContactOpen(false);
          }}
        >
          <div className={styles.modal}>
            <div className={styles.modalHead}>
              <h3>{t.contactSales}</h3>
              <button
                type="button"
                className={styles.modalClose}
                aria-label={t.cancel}
                onClick={() => setContactOpen(false)}
              >
                ×
              </button>
            </div>
            {data.salesContact ? (
              <div className={styles.salesPanel}>
                <div>
                  <div className={styles.salesName}>{data.salesContact.name}</div>
                  {data.salesContact.phoneMasked && (
                    <div className={styles.salesPhone}>{data.salesContact.phoneMasked}</div>
                  )}
                </div>
                {data.salesContact.wechatQrUrl && (
                  <img
                    src={data.salesContact.wechatQrUrl}
                    alt={t.wechatQr}
                    width={84}
                    height={84}
                    onError={(event) => {
                      event.currentTarget.style.display = "none";
                    }}
                  />
                )}
              </div>
            ) : (
              <p>{t.contactFallback}</p>
            )}
            <div className={styles.modalActions}>
              <button
                type="button"
                className={styles.secondary}
                onClick={() => setContactOpen(false)}
              >
                {t.cancel}
              </button>
            </div>
          </div>
        </div>
      )}
    </main>
  );
}
