import { describe, expect, it } from "vitest";
import { MIN_EXPIRY_MARGIN_SEC, STATUS_LABEL, badgeStatus, parseExpiration } from "../src/expiry";

const JST = 540; // UTC+9
// 2026-12-08 12:00:00 JST = 2026-12-08 03:00:00 UTC
const NOW = Date.UTC(2026, 11, 8, 3, 0, 0) / 1000;

describe("parseExpiration（有効期限の入力）", () => {
  it("空欄は期限なし（0）", () => {
    expect(parseExpiration("", NOW, JST)).toEqual({ ok: true, expirationTime: 0n });
    expect(parseExpiration("   ", NOW, JST)).toEqual({ ok: true, expirationTime: 0n });
  });

  it("未来の日時は JST として Unix 秒に変換される", () => {
    const r = parseExpiration("2026-12-08T12:30", NOW, JST);
    expect(r).toEqual({ ok: true, expirationTime: BigInt(NOW + 30 * 60) });
  });

  it("秒つきの形式も受け付ける", () => {
    expect(parseExpiration("2026-12-08T12:30:15", NOW, JST)).toEqual({ ok: true, expirationTime: BigInt(NOW + 30 * 60 + 15) });
  });

  it("過去は拒否", () => {
    const r = parseExpiration("2026-12-08T11:59", NOW, JST);
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.error).toMatch(/過去/);
  });

  it("ちょうど今も拒否", () => {
    expect(parseExpiration("2026-12-08T12:00", NOW, JST).ok).toBe(false);
  });

  it(`今から ${MIN_EXPIRY_MARGIN_SEC} 秒未満は拒否、以上は許可`, () => {
    expect(parseExpiration("2026-12-08T12:00:30", NOW, JST).ok).toBe(false);
    expect(parseExpiration("2026-12-08T12:01:00", NOW, JST).ok).toBe(true);
    expect(parseExpiration("2026-12-08T12:01:00", NOW - 1, JST).ok).toBe(true);
  });

  it("不正な形式は拒否", () => {
    expect(parseExpiration("tomorrow", NOW, JST).ok).toBe(false);
    expect(parseExpiration("2026-12-08", NOW, JST).ok).toBe(false);
    expect(parseExpiration("2026-13-40T99:99", NOW, JST).ok).toBe(false);
  });

  it("タイムゾーンのオフセットで結果が変わる（UTC として解釈すると 9 時間先）", () => {
    const jst = parseExpiration("2026-12-08T13:00", NOW, JST);
    const utc = parseExpiration("2026-12-08T13:00", NOW, 0);
    expect(jst.ok && utc.ok).toBe(true);
    if (jst.ok && utc.ok) expect(utc.expirationTime - jst.expirationTime).toBe(9n * 3600n);
  });
});

describe("badgeStatus（有効 / 期限切れ / 取り消し済み）", () => {
  it("期限なし・未取り消しは有効", () => {
    expect(badgeStatus({ revocationTime: 0n, expirationTime: 0n }, NOW)).toBe("valid");
  });
  it("期限前は有効、期限ちょうど以降は期限切れ（EAS は expirationTime <= now を期限切れとみなす）", () => {
    const exp = BigInt(NOW + 100);
    expect(badgeStatus({ revocationTime: 0n, expirationTime: exp }, NOW)).toBe("valid");
    expect(badgeStatus({ revocationTime: 0n, expirationTime: exp }, NOW + 99)).toBe("valid");
    expect(badgeStatus({ revocationTime: 0n, expirationTime: exp }, NOW + 100)).toBe("expired");
    expect(badgeStatus({ revocationTime: 0n, expirationTime: exp }, BigInt(NOW + 500))).toBe("expired");
  });
  it("取り消し済みは期限より優先される", () => {
    expect(badgeStatus({ revocationTime: 5n, expirationTime: 0n }, NOW)).toBe("revoked");
    expect(badgeStatus({ revocationTime: 5n, expirationTime: 10n }, NOW)).toBe("revoked");
  });
  it("表示ラベル", () => {
    expect(STATUS_LABEL).toEqual({ valid: "有効", expired: "期限切れ", revoked: "取り消し済み" });
  });
});
