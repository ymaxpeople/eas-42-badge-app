/**
 * 端末内ミュート（この端末で非表示）の永続化ヘルパー。
 * localStorage キーは設計書 5.2 に準拠し "eas42.mutedBadges" を使用する。
 * localStorage が使えない環境ではメモリ内フォールバックを使う。
 */
export const MUTED_BADGES_KEY = "eas42.mutedBadges";

const memoryFallback = new Set<string>();

function normalizeUid(uid: string): string {
  return uid.trim().toLowerCase();
}

function getStorage(): Storage | null {
  try {
    if (typeof window !== "undefined" && window.localStorage) {
      return window.localStorage;
    }
  } catch {
    /* private mode / blocked storage */
  }
  return null;
}

export function readMutedBadges(): string[] {
  const ls = getStorage();
  if (!ls) return [...memoryFallback];
  try {
    const raw = ls.getItem(MUTED_BADGES_KEY);
    if (!raw) return [...memoryFallback];
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return [...new Set(parsed.filter((x): x is string => typeof x === "string").map(normalizeUid))];
  } catch {
    return [...memoryFallback];
  }
}

function writeMutedBadges(uids: string[]): boolean {
  const normalized = [...new Set(uids.map(normalizeUid))];
  memoryFallback.clear();
  for (const u of normalized) memoryFallback.add(u);
  const ls = getStorage();
  if (!ls) return false;
  try {
    ls.setItem(MUTED_BADGES_KEY, JSON.stringify(normalized));
    return true;
  } catch {
    return false;
  }
}

export function muteBadge(uid: string): { persisted: boolean; muted: string[] } {
  const list = readMutedBadges();
  const key = normalizeUid(uid);
  if (!list.includes(key)) list.push(key);
  const persisted = writeMutedBadges(list);
  return { persisted, muted: list };
}

export function unmuteBadge(uid: string): { persisted: boolean; muted: string[] } {
  const key = normalizeUid(uid);
  const list = readMutedBadges().filter((u) => u !== key);
  const persisted = writeMutedBadges(list);
  return { persisted, muted: list };
}

export function isBadgeMuted(uid: string, mutedList?: readonly string[]): boolean {
  const list = mutedList ?? readMutedBadges();
  return list.includes(normalizeUid(uid));
}

export function partitionMutedBadges<T extends { uid: string }>(
  items: readonly T[],
  mutedList?: readonly string[],
): { visible: T[]; muted: T[] } {
  const set = new Set((mutedList ?? readMutedBadges()).map(normalizeUid));
  const visible: T[] = [];
  const muted: T[] = [];
  for (const item of items) {
    if (set.has(normalizeUid(item.uid))) muted.push(item);
    else visible.push(item);
  }
  return { visible, muted };
}
