/**
 * バッジプレビュー（デザイン仕様書「バッジプレビュー（新規追加）」）。
 * 発行フォームの上に置き、入力に合わせて即時更新する。両テーマとも紺で固定（.badge-preview）。
 * 値は data-pv で識別でき、更新時はこのブロックだけを差し替える（入力欄のフォーカスを奪わない）。
 */
import { esc } from "./ui";
import { t } from "./i18n";

export type PreviewModel = {
  eventName: string;
  category: string;
  description: string;
  /** 1 人に発行のときの受取人（入力そのまま） */
  recipient: string;
  /** まとめて発行のときの有効な人数（1 人に発行のときは null） */
  recipientCount: number | null;
  /** 表示用の有効期限（YYYY-MM-DD／期限なし／—） */
  expiration: string;
  issuer: string | null;
};

/** プレビュー用の短いアドレス（先頭 6＋末尾 5。例: 0x03c2…92bf3） */
export const pvShort = (a: string): string => (/^0x[0-9a-fA-F]{40}$/.test(a.trim()) ? `${a.trim().slice(0, 6)}…${a.trim().slice(-5)}` : "");

/** 有効期限（秒）→ プレビュー用の短い日付。0 は期限なし、null は未確定（—）。日付は閲覧者のローカル日付。 */
export function previewExpiry(sec: bigint | null): string {
  if (sec === 0n) return t("preview.noExpiry");
  if (sec === null) return "—";
  const d = new Date(Number(sec) * 1000);
  const p = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`;
}

export function renderBadgePreview(m: PreviewModel): string {
  const v = (key: string, val: string, empty: string) => `data-pv="${key}" data-empty="${val ? "false" : "true"}">${esc(val || empty)}`;
  const rcpt = m.recipientCount !== null ? (m.recipientCount ? t("preview.recipients", { n: m.recipientCount }) : "—") : pvShort(m.recipient) || "0x…";
  return `<section class="badge-preview" aria-label="${esc(t("preview.aria"))}" data-preview><div class="bp-inner">` +
    `<div class="bp-top"><span class="bp-coin" aria-hidden="true">42</span><span class="bp-kicker" aria-hidden="true">${esc(t("preview.kicker"))}</span><span class="bp-cat" lang="" ${v("category", m.category, t("preview.categoryEmpty"))}</span></div>` +
    `<p class="bp-title" lang="" ${v("event", m.eventName, t("preview.eventEmpty"))}</p>` +
    `<p class="bp-desc" lang="" ${v("desc", m.description, t("preview.descEmpty"))}</p>` +
    `<dl class="bp-meta">` +
    `<div><dt>${esc(t("preview.recipient"))}</dt><dd class="mono" data-pv="recipient" title="${esc(m.recipient)}">${esc(rcpt)}</dd></div>` +
    `<div><dt>${esc(t("preview.expiration"))}</dt><dd class="mono" data-pv="expiration">${esc(m.expiration)}</dd></div>` +
    `<div><dt>${esc(t("preview.issuer"))}</dt><dd class="mono" data-pv="issuer">${esc(m.issuer ? pvShort(m.issuer) : t("preview.notConnected"))}</dd></div>` +
    `</dl></div></section>`;
}
