/**
 * 案A「静謐な証明書・ギャラリー型」バッジカード。
 * ホームの見本カード、発行画面のプレビュー、確認・ホームの一覧で共通の見た目にそろえる。
 *  - 比率: 1.586:1（名刺比率）、角丸 10px
 *  - 外周: 金 #C9A85A 1.2px + 内側 7px/11px の二重枠
 *  - 厚み: 下エッジ 3px (#0C1426) + 接地の影 5px (rgba(5,8,15,0.35))
 *  - 3層構造: 上部（発行元／分類・テストネット）、中央（円形紋章シール＋イベント名＋検証番号）、下部（受取人・発行日・状態）
 */
import { fmtShortDate, t } from "./i18n";
import type { BadgeStatus } from "./expiry";

function escHtml(s: string): string {
  return s.replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]!);
}

/** 検証番号風の UID 短縮表記（例: 0xf263…f3c）。 */
export function shortUid(uid: string): string {
  const s = uid.trim();
  if (/^0x[0-9a-fA-F]{10,}$/.test(s)) return `${s.slice(0, 6)}…${s.slice(-3)}`;
  return s;
}

/** カード用の短いアドレス表記（例: 0x03c2…92bf）。 */
export function certShortAddr(a: string): string {
  const s = a.trim();
  if (/^0x[0-9a-fA-F]{40}$/.test(s)) return `${s.slice(0, 6)}…${s.slice(-4)}`;
  return s || "0x…";
}

/** 長いイベント名（英語・スペイン語など）を省略せず収めるためのサイズクラス。 */
function titleSizeClass(title: string): string {
  const len = title.trim().length;
  if (len > 30) return " cert-title--xs";
  if (len > 18) return " cert-title--sm";
  return "";
}

/** 幾何学的な線だけで描く円形紋章シール（金の円2本＋目盛り8本＋見出し書体の 42）。 */
const EMBLEM_SVG = `<svg class="cert-seal" viewBox="0 0 64 64" aria-hidden="true">
  <circle cx="32" cy="32" r="29" fill="none" stroke="currentColor" stroke-width="1.2"/>
  <circle cx="32" cy="32" r="23.5" fill="none" stroke="currentColor" stroke-width="0.7" opacity="0.68"/>
  <g stroke="currentColor" stroke-width="1.1" stroke-linecap="round" opacity="0.82">
    <line x1="32" y1="0.8" x2="32" y2="4.4"/>
    <line x1="32" y1="59.6" x2="32" y2="63.2"/>
    <line x1="0.8" y1="32" x2="4.4" y2="32"/>
    <line x1="59.6" y1="32" x2="63.2" y2="32"/>
    <line x1="10" y1="10" x2="12.5" y2="12.5"/>
    <line x1="51.5" y1="51.5" x2="54" y2="54"/>
    <line x1="54" y1="10" x2="51.5" y2="12.5"/>
    <line x1="12.5" y1="51.5" x2="10" y2="54"/>
  </g>
  <text x="32" y="38.5" text-anchor="middle" class="cert-seal-num">42</text>
</svg>`;

/** カードの状態表示。オンチェーンの BadgeStatus に加え、署名済み・送信待ち（pending）と発行前プレビュー（preview）を持つ。 */
export type CertStatus = BadgeStatus | "pending" | "preview";

export type CertCardModel = {
  kind: "issued" | "sample" | "preview";
  eventName: string;
  category: string;
  /** 検証番号欄に表示する文字列（例: "0xf263…f3c" / "SAMPLE-0001" / "PREVIEW"） */
  certNo: string;
  recipient: string;
  recipientTitle?: string;
  issuedDate: string;
  status: CertStatus;
  /** プレビュー更新用の data-pv 属性を付けるかどうか */
  previewAttrs?: {
    eventEmpty: boolean;
    categoryEmpty: boolean;
    recipientLabel: string;
    expirationLabel: string;
  };
};

export function renderCertificateCard(m: CertCardModel): string {
  const pv = m.previewAttrs;
  const tagText = m.kind === "sample" ? t("cert.sample") : m.kind === "preview" ? t("cert.preview") : "";
  const statusLabel = t(`status.${m.status}`);
  const catAttr = pv ? ` data-pv="category" data-empty="${pv.categoryEmpty ? "true" : "false"}"` : "";
  const evtAttr = pv ? ` data-pv="event" data-empty="${pv.eventEmpty ? "true" : "false"}"` : "";
  const rcptAttr = pv ? ` data-pv="recipient"` : "";
  const dateAttr = pv ? ` data-pv="expiration"` : "";
  const dateLabel = pv ? t("preview.expiration") : t("cert.issuedDate");
  const dateValue = pv ? pv.expirationLabel : m.issuedDate;
  const rcptValue = pv ? pv.recipientLabel : certShortAddr(m.recipient);
  const titleCls = `cert-title${titleSizeClass(m.eventName)}`;

  return `<div class="cert-wrap" data-cert-kind="${m.kind}">
    <div class="cert-card">
      <div class="cert-top">
        <span class="cert-brand">${escHtml(t("cert.brand"))}</span>
        <span class="cert-top-right"><span class="cert-cat" lang=""${catAttr}>${escHtml(m.category)}</span><span class="cert-dot" aria-hidden="true">·</span><span class="cert-net">${escHtml(t("cert.testnet"))}</span></span>
      </div>
      <div class="cert-mid">
        ${EMBLEM_SVG}
        <div class="cert-main">
          ${tagText ? `<span class="cert-tag">${escHtml(tagText)}</span>` : ""}
          <p class="${titleCls}" lang=""${evtAttr}>${escHtml(m.eventName)}</p>
          <p class="cert-no mono">No. ${escHtml(m.certNo)}</p>
        </div>
      </div>
      <dl class="cert-foot">
        <div>
          <dt>${escHtml(t("cert.recipient"))}</dt>
          <dd class="mono"${rcptAttr}${m.recipientTitle ? ` title="${escHtml(m.recipientTitle)}"` : ""}>${escHtml(rcptValue)}</dd>
        </div>
        <div>
          <dt>${escHtml(dateLabel)}</dt>
          <dd class="mono"${dateAttr}>${escHtml(dateValue)}</dd>
        </div>
        <div>
          <dt>${escHtml(t("cert.status"))}</dt>
          <dd class="cert-status cert-status--${m.status}" data-cert-status="${m.status}">${escHtml(statusLabel)}</dd>
        </div>
      </dl>
    </div>
  </div>`;
}

/** ホーム画面用の見本カード（必ず「サンプル」と明記し、実在しない架空番号を使う）。 */
export function renderSampleCertificateCard(): string {
  return renderCertificateCard({
    kind: "sample",
    eventName: t("cert.sampleEvent"),
    category: t("cert.sampleCategory"),
    certNo: "SAMPLE-0001",
    recipient: "0x03c2000000000000000000000000000000092bf3",
    issuedDate: "2026-12-22",
    status: "valid",
  });
}

/** バッジカードと同じ比率（1.586:1）・角丸（10px）の読み込み中スケルトン。 */
export function renderCertSkeleton(count = 2): string {
  const items = Array.from({ length: count }, () => `<div class="cert-skeleton" aria-hidden="true"></div>`).join("");
  return `<div class="cert-loading" role="status" aria-busy="true" aria-live="polite">
    <p class="hint cert-loading-msg">${escHtml(t("home.loadingBadges"))}</p>
    <div class="badge-list">${items}</div>
  </div>`;
}

export { fmtShortDate };
