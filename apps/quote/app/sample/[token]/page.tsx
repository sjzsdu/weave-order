import type { Metadata } from "next";
import { fetchSampleCard } from "@/src/sample-api";
import { SampleCardClient } from "./sample-client";
import styles from "./sample.module.css";

/**
 * 样卡扫码页（`/s/sample/<token>`）。
 *
 * 页面只说两件事：这是哪个样品、找谁。没有客户、价格、成本、报价单号；
 * 不写 Cookie、不埋点、不加载第三方资源，因此线下扫码也不会把客户信息留在手机上。
 */
export const dynamic = "force-dynamic";

export const metadata: Metadata = {
  title: "样卡 · Sample Card",
  robots: { index: false, follow: false },
};

function PhoneShell({
  badge,
  badgeClass,
  children,
}: {
  badge: string;
  badgeClass?: string;
  children: React.ReactNode;
}) {
  return (
    <main className={styles.canvas}>
      <div className={styles.phone}>
        <div className={styles.brandbar}>
          <span className={styles.mark}>织</span>
          <span className={styles.nm}>
            织序<i>·</i>公开样卡
          </span>
          <span className={`${styles.badge}${badgeClass ? ` ${badgeClass}` : ""}`}>{badge}</span>
        </div>
        {children}
      </div>
    </main>
  );
}

export default async function SampleCardPage({ params }: { params: Promise<{ token: string }> }) {
  const { token } = await params;
  // 样卡 token 是紧凑 base64url（含长度前缀 + 12 字节 HMAC），没有 "." 分隔符。
  const valid = /^[A-Za-z0-9_-]{40,120}$/.test(token);
  const result = valid
    ? await fetchSampleCard(token)
    : { ok: false as const, message: "链接无效，请扫描样卡上的二维码" };

  if (!result.ok) {
    return (
      <PhoneShell badge="链接已失效" badgeClass={styles.badgeNeutral}>
        <div className={styles.empty}>
          <div className={styles.expiredWrap}>
            <span className={styles.expiredIcon} aria-hidden="true">
              <svg
                width="20"
                height="20"
                viewBox="0 0 16 16"
                fill="none"
                stroke="currentColor"
                strokeWidth="1.5"
              >
                <path d="M5.2 7.2V5.6a2.8 2.8 0 0 1 5.6 0v1.6" />
                <rect x="3.4" y="7.2" width="9.2" height="6.4" rx="1.4" />
                <path d="M8 9.4v1.8" />
              </svg>
            </span>
            <b>链接已失效，请联系业务员重新获取</b>
            <p>{result.message}</p>
            <div className={styles.emptyContact}>
              <span>业务员</span>
              <span>请通过原销售渠道联系</span>
            </div>
          </div>
        </div>
        <div className={styles.bottom}>
          <span className={styles.primaryBlock} aria-disabled="true">
            请联系业务员
          </span>
          <div className={styles.bottomHint}>织序 · 公开样卡 · 无需登录</div>
        </div>
      </PhoneShell>
    );
  }

  return (
    <PhoneShell badge="在售" badgeClass={styles.badgeOk}>
      <SampleCardClient data={result.data} />
    </PhoneShell>
  );
}
