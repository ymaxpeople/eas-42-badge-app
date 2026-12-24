/**
 * HTML エスケープの共通関数。ui.ts の esc()、i18n.ts・cert.ts の escHtml() はすべてこれを使う。
 * & < > " ' の 5 文字をエスケープするので、ダブルクォート・シングルクォートどちらの属性値にも使える。
 */
export function escapeHtml(s: unknown): string {
  return String(s ?? "").replace(
    /[&<>"']/g,
    (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]!,
  );
}
