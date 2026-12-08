/**
 * 多言語対応のランタイム（下書き）。アプリでは src/i18n.ts に置く想定。
 *  - 言語: ja / en / es
 *  - 初期言語: localStorage → navigator.languages → "ja"
 *  - 辞書は静的 import（3言語とも小さいため遅延読み込みしない。初回描画のちらつきを避ける）
 */
import { ja, type Messages } from "./locales/ja";
import { en } from "./locales/en";
import { es } from "./locales/es";

export const LANGS = ["ja", "en", "es"] as const;
export type Lang = (typeof LANGS)[number];

const DICTS: Record<Lang, Messages> = { ja, en, es };

/** Intl に渡すロケール。スペイン語は地域差の少ない中立形として es-419 を使う。 */
const INTL_LOCALE: Record<Lang, string> = { ja: "ja-JP", en: "en-US", es: "es-419" };

export const STORAGE_KEY = "eas42.lang";
const DEFAULT_LANG: Lang = "ja";

const isLang = (v: unknown): v is Lang => typeof v === "string" && (LANGS as readonly string[]).includes(v);

/** localStorage → navigator.languages（先頭から "ja"/"en"/"es" に前方一致するもの）→ "ja" */
export function detectLang(): Lang {
  try {
    const saved = localStorage.getItem(STORAGE_KEY);
    if (isLang(saved)) return saved;
  } catch {
    /* プライベートモード等で localStorage が使えない場合は無視 */
  }
  const prefs = typeof navigator !== "undefined" ? [...(navigator.languages ?? []), navigator.language] : [];
  for (const p of prefs) {
    const base = (p ?? "").toLowerCase().split("-")[0];
    if (isLang(base)) return base;
  }
  return DEFAULT_LANG;
}

let current: Lang = detectLang();
const listeners = new Set<(lang: Lang) => void>();

export const getLang = (): Lang => current;
export const getMessages = (): Messages => DICTS[current];

/** <html lang> と <title>/<meta description> を現在の言語に合わせる。 */
export function applyDocumentLang(): void {
  if (typeof document === "undefined") return; // テスト（Node）用
  document.documentElement.lang = current;
  const m = getMessages();
  document.title = m.meta.title;
  document.querySelector('meta[name="description"]')?.setAttribute("content", m.meta.description);
}

/** 言語を切り替える。persist=true のときだけ localStorage に保存（ユーザーが明示的に選んだ場合）。 */
export function setLang(next: Lang, persist = true): void {
  if (!isLang(next) || next === current) return;
  current = next;
  if (persist) {
    try {
      localStorage.setItem(STORAGE_KEY, next);
    } catch {
      /* ignore */
    }
  }
  applyDocumentLang();
  listeners.forEach((fn) => fn(current));
}

export function onLangChange(fn: (lang: Lang) => void): () => void {
  listeners.add(fn);
  return () => listeners.delete(fn);
}

// ---------------------------------------------------------------- t()

type Vars = Record<string, string | number | bigint>;

function lookup(dict: unknown, key: string): unknown {
  return key.split(".").reduce<unknown>((o, k) => (o && typeof o === "object" ? (o as Record<string, unknown>)[k] : undefined), dict);
}

const escHtml = (s: string) =>
  s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");

function interpolate(tpl: string, vars?: Vars): string {
  if (!vars) return tpl;
  return tpl.replace(/\{(\w+)(:html)?\}/g, (whole, name: string, html?: string) => {
    if (!(name in vars)) return whole;
    const v = String(vars[name]);
    return html ? v : escHtml(v);
  });
}

/**
 * キー（"issue.eventLabel" のようなドット区切り）で現在言語の文言を返す。
 * 欠落時は ja にフォールバックし、それも無ければキー自身を返す（画面が空白にならない）。
 */
export function t(key: string, vars?: Vars): string {
  let v = lookup(DICTS[current], key);
  if (typeof v !== "string" && current !== "ja") {
    v = lookup(ja, key);
    if ((import.meta as unknown as { env?: { DEV?: boolean } }).env?.DEV) console.warn(`[i18n] missing "${key}" in ${current}`);
  }
  if (typeof v !== "string") {
    if ((import.meta as unknown as { env?: { DEV?: boolean } }).env?.DEV) console.warn(`[i18n] unknown key "${key}"`);
    return key;
  }
  return interpolate(v, vars);
}

/** 複数形。Intl.PluralRules の結果（one/other）に対応するキーを選ぶ。ja は常に other。 */
export function tp(base: string, n: number, vars?: Vars): string {
  const cat = new Intl.PluralRules(INTL_LOCALE[current]).select(n);
  const key = lookup(DICTS[current], `${base}.${cat}`) !== undefined ? `${base}.${cat}` : `${base}.other`;
  return t(key, { n, ...vars });
}

// ---------------------------------------------------------------- 日時（常に JST、末尾に "JST"）

const TZ = "Asia/Tokyo";
const TZ_LABEL = "JST"; // 3言語共通。Intl の short 名は en/es で "GMT+9" になるため使わない。

/**
 * Unix 秒 → 各言語の日時 + " JST"。0 は "—"。
 *  ja: 2026/12/08 12:36 JST（従来どおり）
 *  en: Dec 8, 2026, 12:36 JST
 *  es: 8 dic 2026, 12:36 JST
 * 月名を使うのは 12/08 と 08/12 の取り違えを防ぐため。
 */
export function fmtTime(ts: bigint | number): string {
  if (ts === 0n || ts === 0) return t("common.none");
  const lang = current;
  const parts = new Intl.DateTimeFormat(INTL_LOCALE[lang], {
    timeZone: TZ,
    year: "numeric",
    month: lang === "ja" ? "2-digit" : "short",
    day: lang === "ja" ? "2-digit" : "numeric",
    hour: "2-digit",
    minute: "2-digit",
    hourCycle: "h23",
  }).formatToParts(new Date(Number(ts) * 1000));
  const g = (type: string) => parts.find((p) => p.type === type)?.value ?? "";
  const hm = `${g("hour")}:${g("minute")}`;
  const date =
    lang === "ja"
      ? `${g("year")}/${g("month")}/${g("day")} ${hm}`
      : lang === "en"
        ? `${g("month")} ${g("day")}, ${g("year")}, ${hm}`
        : `${g("day")} ${g("month")} ${g("year")}, ${hm}`;
  return `${date} ${TZ_LABEL}`;
}

// ---------------------------------------------------------------- 言語スイッチャー

/**
 * ヘッダー用。ネイティブの radio を使うので、Tab で入り、←→↑↓ で選択が移る（追加のキー処理は不要）。
 * 各ラベルに lang 属性を付け、スクリーンリーダーがその言語の発音で読むようにする。国旗は使わない。
 */
export function renderLangSwitcher(): string {
  const label = t("lang.groupLabel");
  const items = LANGS.map(
    (l) => `<label lang="${l}"><input class="sr-only" type="radio" name="lang" id="lang-${l}" value="${l}" data-lang="${l}" ${
      l === current ? "checked" : ""
    }><span>${ja.lang.name[l]}</span></label>`,
  ).join("");
  return `<fieldset class="lang-switch" aria-label="${escHtml(label)}">${items}</fieldset>`;
}
