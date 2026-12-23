/**
 * 多言語対応のランタイム（4言語: ja / en / es / zh-CN）。
 *  - 初期言語: localStorage → navigator.languages → "ja"
 *  - 中国語（zh / zh-CN / zh-Hans など）は "zh-CN" に割り当てる
 *  - 辞書は静的 import（初回描画のちらつきを避ける）
 *  - 中国語用 Web フォント（Noto Sans SC / Noto Serif SC）は zh-CN 表示時のみ動的に読み込む
 */
import { ja, type Messages } from "./locales/ja";
import { en } from "./locales/en";
import { es } from "./locales/es";
import { zhCN } from "./locales/zh-CN";
import { IS_MAINNET, type NetworkName } from "./chain";

export const LANGS = ["ja", "en", "es", "zh-CN"] as const;
export type Lang = (typeof LANGS)[number];

const DICTS: Record<Lang, Messages> = { ja, en, es, "zh-CN": zhCN };

/** Intl に渡すロケール。スペイン語は地域差の少ない中立形として es-419 を使う。 */
const INTL_LOCALE: Record<Lang, string> = { ja: "ja-JP", en: "en-US", es: "es-419", "zh-CN": "zh-CN" };

export const STORAGE_KEY = "eas42.lang";
const DEFAULT_LANG: Lang = "ja";

const ZH_FONT_LINK_ID = "font-zh-sc";
const ZH_FONT_URL =
  "https://fonts.googleapis.com/css2?family=Noto+Sans+SC:wght@400;500;600;700&family=Noto+Serif+SC:wght@500;600;700&display=swap";

export const isLang = (v: unknown): v is Lang => typeof v === "string" && (LANGS as readonly string[]).includes(v);

function matchLangTag(tag: string | undefined): Lang | null {
  if (!tag) return null;
  const lower = tag.trim().toLowerCase();
  if (lower === "zh" || lower.startsWith("zh-")) return "zh-CN";
  const base = lower.split("-")[0];
  if (isLang(base)) return base;
  return null;
}

/** localStorage → navigator.languages（先頭から ja/en/es/zh に一致するもの）→ "ja" */
export function detectLang(): Lang {
  try {
    const saved = localStorage.getItem(STORAGE_KEY);
    if (isLang(saved)) return saved;
    if (saved && saved.toLowerCase() === "zh") return "zh-CN";
  } catch {
    /* プライベートモード等で localStorage が使えない場合は無視 */
  }
  const prefs = typeof navigator !== "undefined" ? [...(navigator.languages ?? []), navigator.language] : [];
  for (const p of prefs) {
    const m = matchLangTag(p);
    if (m) return m;
  }
  return DEFAULT_LANG;
}

let current: Lang = detectLang();
const listeners = new Set<(lang: Lang) => void>();

export const getLang = (): Lang => current;
export const getMessages = (): Messages => DICTS[current];

function ensureZhFonts(): void {
  if (typeof document === "undefined" || !document.head) return;
  if (document.getElementById(ZH_FONT_LINK_ID)) return;
  const link = document.createElement("link");
  link.id = ZH_FONT_LINK_ID;
  link.rel = "stylesheet";
  link.href = ZH_FONT_URL;
  document.head.appendChild(link);
}

/** <html lang> と <title>/<meta description> を現在の言語に合わせる。 */
export function applyDocumentLang(): void {
  if (typeof document === "undefined") return; // テスト（Node）用
  document.documentElement.lang = current;
  if (current === "zh-CN") ensureZhFonts();
  document.title = t("meta.title");
  document.querySelector('meta[name="description"]')?.setAttribute("content", t("meta.description"));
}

/** 言語を切り替える。persist=true はスイッチャー操作時のみ（起動時の自動判定では保存しない）。 */
export function setLang(next: Lang, persist = true): void {
  if (!isLang(next)) return;
  if (persist) {
    try {
      localStorage.setItem(STORAGE_KEY, next);
    } catch {
      /* ignore */
    }
  }
  const changed = next !== current;
  current = next;
  applyDocumentLang();
  if (changed) for (const fn of listeners) fn(next);
}

export function onLangChange(fn: (lang: Lang) => void): () => void {
  listeners.add(fn);
  return () => listeners.delete(fn);
}

// ---- 文字列の取得と差し込み ----

function escHtml(s: string): string {
  return s.replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]!);
}

function lookup(dict: unknown, key: string): unknown {
  let cur: unknown = dict;
  for (const part of key.split(".")) {
    if (cur && typeof cur === "object" && part in cur) cur = (cur as Record<string, unknown>)[part];
    else return undefined;
  }
  return cur;
}

function interpolate(tmpl: string, vars?: Record<string, string | number>): string {
  if (!vars) return tmpl;
  return tmpl.replace(/\{(\w+)(:html)?\}/g, (m, k: string, raw?: string) => {
    if (!(k in vars)) return m;
    const v = String(vars[k]);
    return raw ? v : escHtml(v);
  });
}

// ---- Phase C: メインネット表示への言い換え ----
//
// 辞書（4 言語）はテストネット時代の文言をそのまま持ち、接続先がメインネットのときだけ
// 「テストネット」「TEST42」などをメインネット向けに言い換える。テストネット用ビルド
// （VITE_NETWORK=testnet）では辞書の文言をそのまま使う。

const MAINNET_BANNER: Record<Lang, string> = {
  ja: ja.techPool.mainnetBanner,
  en: en.techPool.mainnetBanner,
  es: es.techPool.mainnetBanner,
  "zh-CN": zhCN.techPool.mainnetBanner,
};

const MAINNET_FOOTER: Record<Lang, string> = {
  ja: "42 Chain メインネット（chainId 421018）",
  en: "42 Chain Mainnet (chainId 421018)",
  es: "Red principal de 42 Chain (chainId 421018)",
  "zh-CN": "42 Chain 主网（chainId 421018）",
};

const MAINNET_MOCK_NOTE: Record<Lang, string> = {
  ja: "公式アドレスではない模擬アドレス",
  en: "Mock address (not an official address)",
  es: "Dirección simulada (no oficial)",
  "zh-CN": "模拟地址（非官方地址）",
};

type Rewrite = [RegExp, string];
const MAINNET_REWRITES: Record<Lang, Rewrite[]> = {
  ja: [
    [/テストネット/g, "メインネット"],
    [/TEST42/g, "42"],
  ],
  en: [
    [/Testnet/g, "Mainnet"],
    [/testnet/g, "mainnet"],
    [/TEST42/g, "42"],
  ],
  es: [
    [/Red de pruebas/g, "Red principal"],
    [/red de pruebas/g, "red principal"],
    [/TEST42/g, "42"],
  ],
  "zh-CN": [
    [/测试网/g, "主网"],
    [/TEST42/g, "42"],
  ],
};

/** 辞書の文字列を、指定ネットワーク向けの表示に変換する。 */
export function localizeForNetwork(key: string, value: string, lang: Lang, network: NetworkName): string {
  if (network !== "mainnet") return value;
  if (key === "env.banner") return MAINNET_BANNER[lang];
  if (key === "footer.localOnly") return MAINNET_FOOTER[lang];
  if (key === "give.mockTargetNote") return MAINNET_MOCK_NOTE[lang];
  let out = value;
  for (const [re, rep] of MAINNET_REWRITES[lang]) out = out.replace(re, rep);
  return out;
}

/** ドット区切りのキー（例: "view.notFoundTitle"）から現在の言語の文字列を取得する。 */
export function t(key: string, vars?: Record<string, string | number>): string {
  const own = lookup(DICTS[current], key);
  const v = own ?? lookup(DICTS[DEFAULT_LANG], key);
  if (typeof v !== "string") return key;
  const lang = typeof own === "string" ? current : DEFAULT_LANG;
  return interpolate(localizeForNetwork(key, v, lang, IS_MAINNET ? "mainnet" : "testnet"), vars);
}

/** 複数形対応（one / other）。例: tp("view.summary", n, { valid, expired, revoked })。n は自動で {n} に入る。 */
export function tp(key: string, n: number, vars?: Record<string, string | number>): string {
  const rule = new Intl.PluralRules(INTL_LOCALE[current]).select(n);
  const form = rule === "one" ? "one" : "other";
  return t(`${key}.${form}`, { n, ...vars });
}

// ---- 日時の整形 ----

const TZ = "Asia/Tokyo";
const TZ_LABEL = "JST";

/**
 * Unix 秒 → 各言語の日時 + " JST"。0 は "—"。
 *  ja / zh-CN: 2026/12/08 12:36 JST
 *  en: Dec 8, 2026, 12:36 JST
 *  es: 8 dic 2026, 12:36 JST
 */
export function fmtTime(ts: bigint | number): string {
  if (ts === 0n || ts === 0) return t("common.none");
  const lang = current;
  const numericMonth = lang === "ja" || lang === "zh-CN";
  const parts = new Intl.DateTimeFormat(INTL_LOCALE[lang], {
    timeZone: TZ,
    year: "numeric",
    month: numericMonth ? "2-digit" : "short",
    day: numericMonth ? "2-digit" : "numeric",
    hour: "2-digit",
    minute: "2-digit",
    hourCycle: "h23",
  }).formatToParts(new Date(Number(ts) * 1000));
  const g = (type: string) => parts.find((p) => p.type === type)?.value ?? "";
  const hm = `${g("hour")}:${g("minute")}`;
  const date = numericMonth
    ? `${g("year")}/${g("month")}/${g("day")} ${hm}`
    : lang === "en"
      ? `${g("month")} ${g("day")}, ${g("year")}, ${hm}`
      : `${g("day")} ${g("month")} ${g("year")}, ${hm}`;
  return `${date} ${TZ_LABEL}`;
}

/** Unix 秒 → 証明書カード用の短い日付（YYYY-MM-DD、言語によらず同じ数字表記）。 */
export function fmtShortDate(sec: bigint): string {
  if (sec === 0n) return "—";
  const d = new Date(Number(sec) * 1000);
  const p = (n: number) => String(n).padStart(2, "0");
  if (current === "ja") {
    const jst = new Date(d.getTime() + 9 * 3600 * 1000);
    return `${jst.getUTCFullYear()}-${p(jst.getUTCMonth() + 1)}-${p(jst.getUTCDate())}`;
  }
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`;
}

// ---- フッターの 4 言語スイッチャー ----

/**
 * フッターの 4 言語切り替え（日本語 / EN / ES / 中文）。
 * ラジオボタン＋ラベルで作り、キーボードは Tab で入り ←→ で切り替えられる。
 * 各ボタンに lang="..." を付けて、読み上げソフトが正しい言語で読むようにする。
 */
export function renderLangSwitcher(): string {
  const names = getMessages().lang.name;
  const items = LANGS.map((l) => {
    const checked = l === current ? " checked" : "";
    return `<label lang="${l}"><input class="sr-only" type="radio" name="lang" id="lang-${l}" value="${l}" data-lang="${l}"${checked}><span>${escHtml(names[l])}</span></label>`;
  }).join("");
  return `<fieldset class="lang-switch" aria-label="${escHtml(t("lang.groupLabel"))}">${items}</fieldset>`;
}
