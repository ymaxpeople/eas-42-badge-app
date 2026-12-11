/**
 * 表示テーマ（明るい／暗い）。デザイン仕様書「テーマ切り替え」。
 * <html data-theme="light|dark"> を差し替えるだけ（全色は CSS 変数経由）。選択は localStorage に保存し、初回は light。
 * 初回描画前の決定は index.html の <head> の小さなスクリプトで行う（ちらつき防止）。
 */
import { esc } from "./ui";
import { t } from "./i18n";

export const THEME_KEY = "42badge-theme";
export type Theme = "light" | "dark";
const THEME_COLOR: Record<Theme, string> = { light: "#eef3fb", dark: "#0b0b10" };

export function getTheme(): Theme {
  return typeof document !== "undefined" && document.documentElement.dataset.theme === "dark" ? "dark" : "light";
}

export function applyTheme(next: Theme, persist = true): void {
  document.documentElement.dataset.theme = next;
  if (persist) {
    try {
      localStorage.setItem(THEME_KEY, next);
    } catch {
      /* プライベートモード等では保存しない */
    }
  }
  document.querySelector('meta[name="theme-color"]')?.setAttribute("content", THEME_COLOR[next]);
}

/** ラジオ式のセグメント（言語スイッチャーと同じ作り。Tab で入り ←→ で切り替わる）。 */
export function renderThemeSwitch(): string {
  const cur = getTheme();
  const item = (v: Theme) =>
    `<label><input class="sr-only" type="radio" name="theme" id="theme-${v}" value="${v}"${cur === v ? " checked" : ""}><span>${esc(t(`theme.${v}`))}</span></label>`;
  return `<fieldset class="theme-switch" aria-label="${esc(t("theme.label"))}">${item("light")}${item("dark")}</fieldset>`;
}
