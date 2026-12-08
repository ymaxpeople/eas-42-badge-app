/**
 * 有効期限の入力処理と、バッジの状態（有効 / 期限切れ / 取り消し済み）の判定。
 */

/** 期限として受け付ける最短の余裕（秒）。EAS は tx 時点のブロック時刻より未来であることを要求する。 */
export const MIN_EXPIRY_MARGIN_SEC = 60;

/** 画面はこのコードから辞書の文言を引く（error は日本語のまま残す: ログ・既存テスト・CLI 用）。 */
export type ExpiryErrorCode = "format" | "invalid" | "unparsable" | "past" | "tooSoon";

export type ExpiryParse =
  | { ok: true; expirationTime: bigint }
  | { ok: false; error: string; code: ExpiryErrorCode };

/**
 * `<input type="datetime-local">` の値（"YYYY-MM-DDTHH:mm"、ブラウザのローカル時刻）を Unix 秒にする。
 * 空文字は「期限なし」（0）。過去、または近すぎる日時は拒否する。
 * `tzOffsetMinutes` を渡すと、その UTC からのオフセット（JST なら 540）で解釈する（テスト・CLI 用）。
 */
export function parseExpiration(input: string, nowSec: number, tzOffsetMinutes?: number): ExpiryParse {
  const v = input.trim();
  if (v === "") return { ok: true, expirationTime: 0n };
  const m = v.match(/^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})(?::(\d{2}))?$/);
  if (!m) return { ok: false, error: "有効期限の形式が正しくありません。", code: "format" };
  const [, y, mo, d, h, mi, s] = m;
  // 範囲チェック（Date は 13 月や 99 時を繰り上げてしまうため）
  const dim = new Date(Date.UTC(Number(y), Number(mo), 0)).getUTCDate();
  if (Number(mo) < 1 || Number(mo) > 12 || Number(d) < 1 || Number(d) > dim || Number(h) > 23 || Number(mi) > 59 || Number(s ?? 0) > 59) {
    return { ok: false, error: "有効期限の日時が正しくありません。", code: "invalid" };
  }
  let ms: number;
  if (tzOffsetMinutes === undefined) {
    ms = new Date(Number(y), Number(mo) - 1, Number(d), Number(h), Number(mi), Number(s ?? 0)).getTime();
  } else {
    ms = Date.UTC(Number(y), Number(mo) - 1, Number(d), Number(h), Number(mi), Number(s ?? 0)) - tzOffsetMinutes * 60_000;
  }
  if (!Number.isFinite(ms)) return { ok: false, error: "有効期限の日時を解釈できません。", code: "unparsable" };
  const sec = Math.floor(ms / 1000);
  if (sec <= nowSec) return { ok: false, error: "有効期限が過去です。未来の日時を指定してください（空欄なら期限なし）。", code: "past" };
  if (sec < nowSec + MIN_EXPIRY_MARGIN_SEC) {
    return { ok: false, error: `有効期限は今から ${MIN_EXPIRY_MARGIN_SEC} 秒より先にしてください（送信・承認に時間がかかるため）。`, code: "tooSoon" };
  }
  return { ok: true, expirationTime: BigInt(sec) };
}

export type BadgeStatus = "valid" | "expired" | "revoked";

export const STATUS_LABEL: Record<BadgeStatus, string> = {
  valid: "有効",
  expired: "期限切れ",
  revoked: "取り消し済み",
};

/** 取り消し済みを最優先、次に期限切れ、それ以外は有効。 */
export function badgeStatus(
  a: { revocationTime: bigint; expirationTime: bigint },
  nowSec: number | bigint,
): BadgeStatus {
  if (a.revocationTime !== 0n) return "revoked";
  if (a.expirationTime !== 0n && a.expirationTime <= BigInt(nowSec)) return "expired";
  return "valid";
}

// ---------------------------------------------------------------- プリセット

export type ExpiryPreset = "none" | "1m" | "3m" | "1y" | "custom";

const pad2 = (n: number) => String(n).padStart(2, "0");

/** Date をローカル時刻の "YYYY-MM-DDTHH:mm"（datetime-local の値）にする。 */
export function toLocalInput(d: Date): string {
  return `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())}T${pad2(d.getHours())}:${pad2(d.getMinutes())}`;
}

/**
 * プリセットを「送信時の現在時刻」からの datetime-local 値にする（古いタブでの期限ずれ防止）。
 * 月末をまたぐ場合は繰り上げず、移動先の月の末日に丸める（1/31 + 1か月 → 2/28 or 2/29）。
 * none は "" （期限なし）、custom は入力値をそのまま返す。
 */
export function expiryInputFromPreset(p: ExpiryPreset, custom: string, now: Date = new Date()): string {
  if (p === "none") return "";
  if (p === "custom") return custom;
  const months = p === "1y" ? 12 : p === "1m" ? 1 : 3;
  const total = now.getFullYear() * 12 + now.getMonth() + months;
  const y = Math.floor(total / 12);
  const m = total % 12;
  const dim = new Date(y, m + 1, 0).getDate();
  const d = new Date(y, m, Math.min(now.getDate(), dim), now.getHours(), now.getMinutes(), 0, 0);
  return toLocalInput(d);
}
