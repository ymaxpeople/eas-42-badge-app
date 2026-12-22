/**
 * この端末で発行・署名したバッジのローカル履歴（localStorage）。
 * 直接発行分はオンチェーン（EAS Attested ログの attester）から取得できるが、
 * 肩代わり発行（EIP712Proxy 経由）は EAS 上の attester が Proxy アドレスになるため、
 * 端末内の履歴で補完し、オンチェーン取得分と重複排除して統合する。
 */
import type { Address, Hex } from "viem";
import type { Badge } from "./badges";
import { badgeStatus } from "./expiry";

export const ISSUED_HISTORY_KEY = "eas42.issuedHistory";
const MAX_RECORDS = 100;

export type IssuedHistoryRecord = {
  uid?: Hex;
  issuer: Address;
  recipient: Address;
  eventName: string;
  category: string;
  description: string;
  time: number;
  expirationTime: number;
  delegatedViaProxy: boolean;
  txHash?: Hex;
  pendingSignature?: boolean;
};

function readAll(): IssuedHistoryRecord[] {
  try {
    const raw = localStorage.getItem(ISSUED_HISTORY_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? (parsed as IssuedHistoryRecord[]) : [];
  } catch {
    return [];
  }
}

function writeAll(records: IssuedHistoryRecord[]): void {
  try {
    localStorage.setItem(ISSUED_HISTORY_KEY, JSON.stringify(records.slice(0, MAX_RECORDS)));
  } catch {
    /* プライベートモードや容量超過時は保存しない */
  }
}

export function recordIssuedBadge(rec: IssuedHistoryRecord): void {
  const all = readAll();
  const keyOf = (r: IssuedHistoryRecord) =>
    r.uid ? `uid:${r.uid.toLowerCase()}` : `local:${r.issuer.toLowerCase()}:${r.recipient.toLowerCase()}:${r.eventName}:${r.time}`;
  const k = keyOf(rec);
  const filtered = all.filter((r) => keyOf(r) !== k);
  filtered.unshift(rec);
  writeAll(filtered);
}

export function readIssuedHistory(issuer: Address): IssuedHistoryRecord[] {
  const lower = issuer.toLowerCase();
  return readAll().filter((r) => r.issuer.toLowerCase() === lower);
}

const ZERO_UID = ("0x" + "00".repeat(32)) as Hex;

export type IssuedBadgeItem = {
  badge: Badge;
  source: "onchain" | "local";
  pendingSignature?: boolean;
};

/** オンチェーンの直接発行分と端末内履歴を統合・重複排除し、新しい順に並べる。 */
export function mergeIssuedBadges(
  onchain: Badge[],
  localRecords: IssuedHistoryRecord[],
  nowSecOverride?: number,
): IssuedBadgeItem[] {
  const now = BigInt(nowSecOverride ?? Math.floor(Date.now() / 1000));
  const out: IssuedBadgeItem[] = [];
  const seenUids = new Set<string>();
  const seenKeys = new Set<string>();

  for (const b of onchain) {
    seenUids.add(b.uid.toLowerCase());
    if (b.data) {
      seenKeys.add(`${b.recipient.toLowerCase()}:${b.data.eventName}:${b.time}`);
    }
    out.push({ badge: b, source: "onchain" });
  }

  for (const r of localRecords) {
    if (r.uid && seenUids.has(r.uid.toLowerCase())) continue;
    const fuzzy = `${r.recipient.toLowerCase()}:${r.eventName}:${r.time}`;
    if (seenKeys.has(fuzzy)) continue;
    if (r.uid) seenUids.add(r.uid.toLowerCase());
    seenKeys.add(fuzzy);

    const exp = BigInt(r.expirationTime);
    const status = badgeStatus({ expirationTime: exp, revocationTime: 0n }, now);
    const badge: Badge = {
      uid: r.uid ?? ZERO_UID,
      recipient: r.recipient,
      easAttester: r.issuer,
      issuer: r.issuer,
      delegatedViaProxy: r.delegatedViaProxy,
      time: BigInt(r.time),
      expirationTime: exp,
      revocationTime: 0n,
      revoked: false,
      expired: status === "expired",
      status,
      revocable: true,
      refUID: ZERO_UID,
      data: { eventName: r.eventName, category: r.category, description: r.description },
      rawData: "0x",
      txHash: r.txHash ?? null,
      blockNumber: null,
    };
    out.push({ badge, source: "local", pendingSignature: r.pendingSignature });
  }

  out.sort((a, b) => (a.badge.time === b.badge.time ? 0 : a.badge.time > b.badge.time ? -1 : 1));
  return out;
}
