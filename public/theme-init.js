// 初回描画前に保存済みテーマ（localStorage "42badge-theme"）を <html data-theme> に反映する（ちらつき防止）。
// CSP（script-src 'self'）のため、index.html のインラインスクリプトから外部ファイルに移した。
(function () {
  var t;
  try {
    t = localStorage.getItem("42badge-theme");
  } catch (e) {}
  t = t === "dark" ? "dark" : "light";
  document.documentElement.dataset.theme = t;
  document.addEventListener("DOMContentLoaded", function () {
    var m = document.querySelector('meta[name="theme-color"]');
    if (m) m.setAttribute("content", t === "dark" ? "#14161B" : "#F6F3EC");
  });
})();
