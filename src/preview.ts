/**
 * バッジプレビュー（発行フォームの上部に表示）。
 * 案A の証明書カード（src/cert.ts）と同一の見た目にそろえ、入力に合わせて即時更新する。
 * 値は data-pv で識別でき、更新時はこのブロックだけを差し替える（入力欄のフォーカスを奪わない）。
 */
import { t } from "./i18n";
import { renderCertificateCard } from "./cert";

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
  const rcpt =
    m.recipientCount !== null
      ? m.recipientCount
        ? t("preview.recipients", { n: m.recipientCount })
        : "—"
      : pvShort(m.recipient) || "0x…";
  const card = renderCertificateCard({
    kind: "preview",
    eventName: m.eventName || t("preview.eventEmpty"),
    category: m.category || t("preview.categoryEmpty"),
    certNo: "PREVIEW",
    recipient: m.recipient || "0x…",
    recipientTitle: m.recipient,
    issuedDate: m.expiration,
    status: "preview",
    previewAttrs: {
      eventEmpty: !m.eventName,
      categoryEmpty: !m.category,
      recipientLabel: rcpt,
      expirationLabel: m.expiration,
    },
  });
  return `<section class="badge-preview" aria-label="${t("preview.aria")}" data-preview>${card}</section>`;
}
