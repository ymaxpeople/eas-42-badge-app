/**
 * 画面部品（HTML 文字列を返す関数）。DOM・state には触れない。ユーザー入力・オンチェーンの値は必ず esc() を通す。
 * 文言は辞書（src/locales/*.ts）から t() で引く。オンチェーンの値（イベント名・カテゴリ・説明）、アドレス、UID、Tx は翻訳しない。
 * 見た目は src/style.css（CSS 変数）側で決まる。マークアップの構造とクラス名はここに集約している。
 */
import { escapeHtml } from "./escape";
import { addressUrl, GAS_FISH_SCHEMA_STRING, IS_MAINNET, NATIVE_SYMBOL, txUrl } from "./chain";
import { formatTokenAmount, POOL_PARAMS, type ByteCountStatus, type PoolState } from "./pool";
import { GAS_FISH_MAINNET_ADDRESSES, gasFishTargetLabel, TARGET_BURNS, TARGET_INTERNAL } from "./gasFish";
import type { Badge } from "./badges";
import { formatEther, type Hex } from "viem";
import type { BadgeStatus, ExpiryPreset } from "./expiry";
import { AppError, type AppErrorCode } from "./errors";
import { fmtShortDate, fmtTime, t, tp } from "./i18n";
import { renderCertificateCard, shortUid } from "./cert";
import type { BulkParse, BulkRow, RowErrorCode } from "./bulk";

export { fmtTime };

// ---------------------------------------------------------------- 基本

/** HTML エスケープ（& < > " ' の 5 文字）。実体は src/escape.ts の escapeHtml。 */
export function esc(s: unknown): string {
  return escapeHtml(s);
}

export { escapeHtml };

export function short(addr: string): string {
  return addr.length > 12 ? `${addr.slice(0, 6)}…${addr.slice(-4)}` : addr;
}

export function link(href: string, text: string): string {
  return `<a href="${esc(href)}" target="_blank" rel="noopener noreferrer">${esc(text)}</a>`;
}

export type IconId = "i-check" | "i-clock" | "i-ban" | "i-warn" | "i-info" | "i-copy" | "i-ext";
export const icon = (id: IconId, extra = "") => `<svg class="icon ${extra}" aria-hidden="true"><use href="#${id}"/></svg>`;

/** SVG スプライト（<symbol>）。main.ts が起動時に body 先頭へ差し込む。 */
export const ICON_SPRITE = `<svg width="0" height="0" style="position:absolute" aria-hidden="true" focusable="false">
  <symbol id="i-check" viewBox="0 0 24 24"><circle cx="12" cy="12" r="10"/><path d="m8 12.5 3 3 5-6"/></symbol>
  <symbol id="i-clock" viewBox="0 0 24 24"><circle cx="12" cy="12" r="10"/><path d="M12 7v5l3 2"/></symbol>
  <symbol id="i-ban" viewBox="0 0 24 24"><circle cx="12" cy="12" r="10"/><path d="m5 5 14 14"/></symbol>
  <symbol id="i-warn" viewBox="0 0 24 24"><path d="M12 3 2 20h20L12 3Z"/><path d="M12 10v4M12 17.5v.01"/></symbol>
  <symbol id="i-info" viewBox="0 0 24 24"><circle cx="12" cy="12" r="10"/><path d="M12 11v6M12 7.5v.01"/></symbol>
  <symbol id="i-copy" viewBox="0 0 24 24"><rect x="9" y="9" width="11" height="11" rx="2"/><path d="M5 15V6a2 2 0 0 1 2-2h8"/></symbol>
  <symbol id="i-ext" viewBox="0 0 24 24"><path d="M14 4h6v6M20 4l-9 9M18 14v5a1 1 0 0 1-1 1H5a1 1 0 0 1-1-1V7a1 1 0 0 1 1-1h5"/></symbol>
</svg>`;

export type NoticeKind = "ok" | "info" | "warn" | "danger";
const NOTICE_ICON: Record<NoticeKind, IconId> = { ok: "i-check", info: "i-info", warn: "i-warn", danger: "i-warn" };

/** 色＋アイコン＋文言のお知らせ。danger は role=alert、それ以外は role=status。title は文字列（エスケープされる）、bodyHtml は組み立て済みの安全な HTML。 */
export function renderNotice(kind: NoticeKind, title: string, bodyHtml = "", attrs = ""): string {
  return `<div class="notice notice--${kind}" role="${kind === "danger" ? "alert" : "status"}" ${attrs}>${icon(NOTICE_ICON[kind])}<div><strong>${esc(title)}</strong>${bodyHtml}</div></div>`;
}

// ---------------------------------------------------------------- エラー（コード方式）

/** viem・ウォレット由来のエラーの生メッセージ（英語）。「エラーの詳細」に出す。翻訳しない。 */
export function errMsg(err: unknown): string {
  const e = err as { shortMessage?: string; details?: string; message?: string; code?: number };
  return e?.shortMessage ?? e?.message ?? String(err);
}

/**
 * エラーを AppErrorCode に分類する。
 *  1. 自分で投げた AppError はそのコード（文言には依存しない）
 *  2. ウォレットの 4001（拒否）
 *  3. viem・ウォレット由来の英語メッセージ（英語パターンのみ）
 *  4. それ以外は unknown
 */
export function classifyError(err: unknown): AppErrorCode {
  if (err instanceof AppError) return err.code;
  const e = err as { code?: number };
  if (e?.code === 4001) return "wallet-rejected";
  const raw = errMsg(err);
  if (/user rejected|rejected the request|user denied|denied transaction/i.test(raw)) return "wallet-rejected";
  if (/insufficient funds|gas required exceeds|exceeds balance/i.test(raw)) return "insufficient-funds";
  if (/DeadlineNotInFuture|DeadlineExpired/i.test(raw)) return "deadline-expired";
  if (/DeadlineTooFar/i.test(raw)) return "deadline-too-far";
  if (/DailyBudgetExhausted/i.test(raw)) return "daily-budget-exhausted";
  if (/DataTooLong/i.test(raw)) return "data-too-long";
  if (/SchemaNotAllowed|ValueNotAllowed/i.test(raw)) return "schema-not-allowed";
  if (/PoolBalanceInsufficient/i.test(raw)) return "pool-balance-insufficient";
  if (/ReimbursementTransferFailed/i.test(raw)) return "reimbursement-failed";
  if (/DonationBelowMinimum/i.test(raw)) return "donation-below-min";
  if (/AmountBelowMinimum/i.test(raw)) return "give-below-min";
  if (/InvalidTarget/i.test(raw)) return "invalid-target";
  if (/DirectTransferNotAllowed/i.test(raw)) return "direct-transfer-not-allowed";
  if (/ForwardFailed|ContributionCountOverflow|reverted|execution reverted/i.test(raw)) return "tx-failed";
  if (/network|fetch|timeout|ECONN|HTTP request failed/i.test(raw)) return "network";
  return "unknown";
}

export type FriendlyError = {
  code: AppErrorCode;
  title: string;
  body: string;
  raw: string;
  action?: "switch-mode" | "switch-network" | "retry";
};

/** 生のエラーを「何が起きたか＋どうすればよいか」に変換する（表示文言は辞書から引く。raw は翻訳しない）。 */
export function friendlyError(err: unknown): FriendlyError {
  const code = classifyError(err);
  const raw = errMsg(err);
  const vars = err instanceof AppError ? err.vars : undefined;
  const pair = (tk: string, bk: string, action?: FriendlyError["action"]) => ({ code, title: t(tk), body: t(bk, vars), raw, action });
  const single = (bk: string) => ({ code, title: t("error.genericTitle"), body: t(bk, vars), raw, action: undefined });
  switch (code) {
    case "wallet-rejected": return pair("error.rejectedTitle", "error.rejectedBody", "retry");
    case "insufficient-funds": return pair("error.insufficientTitle", "error.insufficientBody", "switch-mode");
    case "already-revoked": return pair("error.alreadyRevokedTitle", "error.alreadyRevokedBody");
    case "not-issuer": return pair("error.notIssuerTitle", "error.notIssuerBody");
    case "wrong-network": return pair("error.wrongNetworkTitle", "error.wrongNetworkBody", "switch-network");
    case "schema-mismatch": return pair("error.schemaTitle", "error.schemaBody");
    case "tx-failed": return pair("error.txFailedTitle", "error.txFailedBody");
    case "network": return pair("error.networkTitle", "error.networkBody", "retry");
    case "not-connected": return single("error.notConnected");
    case "wallet-not-found": return single("error.walletNotFound");
    case "accounts-rejected": return single("error.accountsRejected");
    case "switch-failed": return { ...single("error.switchFailed"), action: "switch-network" };
    case "bulk-resume-wallet-mismatch": return pair("error.resumeWalletMismatchTitle", "error.resumeWalletMismatchBody");
    case "deadline-expired": return pair("error.deadlineExpiredTitle", "error.deadlineExpiredBody", "retry");
    case "deadline-too-far": return pair("error.deadlineTooFarTitle", "error.deadlineTooFarBody", "retry");
    case "daily-budget-exhausted": return pair("error.dailyBudgetTitle", "error.dailyBudgetBody");
    case "data-too-long": return pair("error.dataTooLongTitle", "error.dataTooLongBody");
    case "schema-not-allowed": return pair("error.schemaNotAllowedTitle", "error.schemaNotAllowedBody");
    case "pool-balance-insufficient": return pair("error.poolLowBalanceTitle", "error.poolLowBalanceBody");
    case "reimbursement-failed": return pair("error.reimbursementFailedTitle", "error.reimbursementFailedBody", "retry");
    case "donation-below-min": return { code, title: t("error.donationBelowMinTitle"), body: t("error.donationBelowMinBody", { unit: NATIVE_SYMBOL }), raw };
    case "give-below-min": return { code, title: t("error.giveBelowMinTitle"), body: t("error.giveBelowMinBody", { min: vars?.min ?? "0.1", unit: vars?.unit ?? NATIVE_SYMBOL }), raw };
    case "invalid-target": return pair("error.invalidTargetTitle", "error.invalidTargetBody");
    case "direct-transfer-not-allowed": return pair("error.directTransferTitle", "error.directTransferBody");
    default: return pair("error.genericTitle", "error.genericBody");
  }
}

export function renderErrorNotice(err: unknown, opts: { allowSwitchMode?: boolean; context?: "donate" | "give" } = {}): string {
  const f = friendlyError(err);
  const allowSwitch = opts.allowSwitchMode !== false;
  let title = f.title;
  let body = f.body;
  if (opts.context === "donate" && f.code === "insufficient-funds") {
    body = t("error.insufficientBodyDonate");
  } else if (opts.context === "give") {
    if (f.code === "insufficient-funds") {
      title = t("error.insufficientTitleGive");
      body = t("error.insufficientBodyGive", { unit: NATIVE_SYMBOL });
    } else if (f.code === "wallet-rejected") {
      body = t("error.rejectedBodyGive");
    } else if (f.code === "tx-failed") {
      body = t("error.txFailedBodyGive");
    } else if (f.code === "network") {
      body = t("error.networkBodyGive");
    } else if (f.code === "direct-transfer-not-allowed") {
      body = t("error.directTransferBodyGive");
    } else if (f.code === "unknown") {
      body = t("error.genericBodyGive");
    }
  }
  const action =
    f.action === "switch-mode" && !allowSwitch
      ? ""
      : f.action === "switch-mode"
      ? `<br><button class="btn small" type="button" data-action="switch-mode">${esc(t("error.switchToSigned"))}</button>`
      : f.action === "switch-network"
        ? `<br><button class="btn small danger" type="button" data-action="switch-network">${esc(t("banner.switchNetwork"))}</button>`
        : "";
  return renderNotice(
    "danger",
    title,
    `${esc(body)}${f.code === "insufficient-funds" && !IS_MAINNET ? `<br>${esc(t("error.insufficientFaucet"))}` : ""}${action}<details class="tech"><summary>${esc(t("tech.errorDetail"))}</summary><div class="body"><pre class="json">${esc(f.raw)}</pre></div></details>`,
    `data-error="true" data-error-code="${f.code}"`,
  );
}

// ---------------------------------------------------------------- 状態バッジ

const STATUS_ICON: Record<BadgeStatus, IconId> = { valid: "i-check", expired: "i-clock", revoked: "i-ban" };

export const renderStatusBadge = (s: BadgeStatus) =>
  `<span class="status status--${s}" data-status="${s}">${icon(STATUS_ICON[s])}${esc(t(`status.${s}`))}</span>`;

// ---------------------------------------------------------------- アドレス

export function renderCopyButton(text: string, label?: string): string {
  return `<button class="copy-btn" type="button" data-copy-text="${esc(text)}" aria-label="${esc(label ?? t("wallet.copyAddress"))}">${icon("i-copy")}</button>`;
}

export function renderAddress(addr: string, opts: { explorer?: boolean; copy?: boolean; full?: boolean; label?: string } = {}): string {
  const { explorer = true, copy = true, full = false, label } = opts;
  const text = full ? addr : short(addr);
  const body = explorer
    ? `<a class="mono" href="${esc(addressUrl(addr as `0x${string}`))}" target="_blank" rel="noopener noreferrer" title="${esc(addr)}">${esc(text)}</a>`
    : `<span class="mono" title="${esc(addr)}">${esc(text)}</span>`;
  return `${body}${copy ? ` ${renderCopyButton(addr, label)}` : ""}`;
}

// ---------------------------------------------------------------- フォーム部品（文言は呼び出し側が t() で渡す）

export function renderField(p: {
  id: string;
  field: string;
  label: string;
  control: string;
  required?: boolean;
  optional?: boolean;
  hint?: string;
  counter?: { max: number; value: number };
  invalid?: string;
  full?: boolean;
}): string {
  const tag = p.required ? `<span class="req">${esc(t("common.required"))}</span>` : p.optional ? `<span class="opt">${esc(t("common.optional"))}</span>` : "";
  const msg = p.invalid ? `${icon("i-warn")}<span class="msg">${esc(p.invalid)}</span>` : `<span class="msg">${esc(p.hint ?? "")}</span>`;
  const counter = p.counter ? `<span class="counter" data-counter-for="${p.id}">${p.counter.value}/${p.counter.max}</span>` : "";
  return `<div class="field${p.full ? " full" : ""}" data-field="${p.field}" data-invalid="${p.invalid ? "true" : "false"}" data-hint="${esc(p.hint ?? "")}">
    <label for="${p.id}">${esc(p.label)}${tag}</label>
    ${p.control}
    <div class="field-msg" id="m-${p.id}">${msg}${counter}</div>
  </div>`;
}

const EXP_PRESETS: { v: ExpiryPreset; key: string }[] = [
  { v: "none", key: "expiry.presetNone" },
  { v: "1m", key: "expiry.preset1m" },
  { v: "3m", key: "expiry.preset3m" },
  { v: "1y", key: "expiry.preset1y" },
  { v: "custom", key: "expiry.presetCustom" },
];

/** message.html は組み立て済みの安全な HTML（<strong>{time}</strong> を含み得る）。 */
export function expiryMessageHtml(m: { kind: "info" | "error"; html: string }): string {
  return `${icon(m.kind === "error" ? "i-warn" : "i-info", "mt")}<span class="msg">${m.html}</span>`;
}

export function renderExpiryField(p: { preset: ExpiryPreset; custom: string; message: { kind: "info" | "error"; html: string } }): string {
  const segs = EXP_PRESETS.map(
    (o) =>
      `<label><input class="sr-only" type="radio" name="exp" id="exp-${o.v}" value="${o.v}" data-exp="${o.v}" ${p.preset === o.v ? "checked" : ""}>${esc(t(o.key))}</label>`,
  ).join("");
  const custom =
    p.preset === "custom"
      ? `<div class="field" style="margin-top:8px"><label for="f-exp">${esc(t("expiry.customLabel"))}</label><input id="f-exp" type="datetime-local" value="${esc(p.custom)}" /></div>`
      : "";
  return `<div class="field full" data-field="exp" data-invalid="${p.message.kind === "error" ? "true" : "false"}">
    <span class="label" id="l-exp">${esc(t("expiry.label"))}<span class="opt">${esc(t("common.optional"))}</span></span>
    <div class="seg" role="radiogroup" aria-labelledby="l-exp">${segs}</div>
    ${custom}
    <div class="field-msg" id="exp-msg" aria-live="polite">${expiryMessageHtml(p.message)}</div>
  </div>`;
}

/** 発行方法のラジオカード。取り消しの方法は発行方法で決まる（EAS の仕様）ため、選択肢にはしない（ダイアログの説明文で示す）。bulk=まとめて発行のときは文言を差し替える。 */
export function renderModeSelect(p: {
  name: "mode";
  value: "A" | "P" | "B" | "S";
  balance: bigint | null;
  bulk?: boolean;
  pool?: { enabled: boolean; disabled: boolean; reason?: string };
  /** セルフ中継（寄付プール経由で自分で送信し、即時払い戻し）の選択肢。 */
  selfRelay?: { enabled: boolean; disabled: boolean; reason?: string };
}): string {
  const id = (v: "a" | "p" | "b") => `${p.name}-${v}`;
  const zero = p.balance === 0n;
  const k = (single: string, bulk: string) => t(p.bulk ? bulk : single);
  const poolOption = p.pool?.enabled
    ? `<label class="mode${p.pool.disabled ? " mode--disabled" : ""}"${zero && !p.pool.disabled ? ` data-recommended="true" data-recommended-label="${esc(t("common.recommended"))}"` : ""}>
      <input type="radio" name="${p.name}" id="${id("p")}" value="P" data-mode="P" ${p.value === "P" ? "checked" : ""}${p.pool.disabled ? " disabled" : ""}>
      <h3>${esc(t("pool.modePoolTitle"))}</h3><p>${esc(t("pool.modePoolDesc"))}</p>
      <span class="tags"><span class="tag tag--free">${esc(t("pool.tagPoolFree"))}</span></span>
      ${p.pool.disabled && p.pool.reason ? `<p class="mode-reason">${esc(p.pool.reason)}</p>` : ""}
    </label>`
    : "";
  const selfOption = p.selfRelay?.enabled
    ? `<label class="mode${p.selfRelay.disabled ? " mode--disabled" : ""}">
      <input type="radio" name="${p.name}" id="${p.name}-s" value="S" data-mode="S" ${p.value === "S" ? "checked" : ""}${p.selfRelay.disabled ? " disabled" : ""}>
      <h3>${esc(t("pool.selfTitle"))}</h3><p>${esc(t("pool.selfDesc"))}</p>
      <span class="tags"><span class="tag tag--free">${esc(t("pool.selfTag"))}</span></span>
      ${p.selfRelay.disabled && p.selfRelay.reason ? `<p class="mode-reason">${esc(p.selfRelay.reason)}</p>` : ""}
    </label>`
    : "";
  return `<fieldset class="mode-group${p.pool?.enabled ? " mode-group--3" : ""}" aria-label="${esc(t("mode.groupIssue"))}">
    <label class="mode"><input type="radio" name="${p.name}" id="${id("a")}" value="A" data-mode="A" ${p.value === "A" ? "checked" : ""}>
      <h3>${esc(k("mode.issueDirectTitle", "bulk.directTitle"))}</h3><p>${esc(k("mode.issueDirectDesc", "bulk.directDesc"))}</p>
      <span class="tags"><span class="tag tag--need">${esc(t("mode.tagGasNeeded"))}</span></span></label>
    ${poolOption}
    ${selfOption}
    <label class="mode" ${zero && (!p.pool?.enabled || p.pool.disabled) ? `data-recommended="true" data-recommended-label="${esc(t("common.recommended"))}"` : ""}><input type="radio" name="${p.name}" id="${id("b")}" value="B" data-mode="B" ${p.value === "B" ? "checked" : ""}>
      <h3>${esc(k("mode.issueSignedTitle", "bulk.signedTitle"))}</h3><p>${esc(k("mode.issueSignedDesc", "bulk.signedDesc"))}</p>
      <span class="tags"><span class="tag tag--free">${esc(t("mode.tagGasFree"))}</span><span class="tag tag--wait">${esc(t("mode.tagOperatorWait"))}</span></span></label>
  </fieldset>
  ${zero && p.value === "A" ? `<p class="hint" id="zero-hint">${esc(t("mode.zeroBalanceHint"))}</p>` : ""}`;
}

export function renderDeadlineSelect(p: { id: string; days: number }): string {
  return `<div class="field" style="margin-top:12px;max-width:280px"><label for="${p.id}">${esc(t("mode.deadlineLabel"))}</label>
    <select id="${p.id}">${[1, 3, 7].map((d) => `<option value="${d}" ${p.days === d ? "selected" : ""}>${esc(tp("mode.deadlineOption", d))}</option>`).join("")}</select>
    <div class="field-msg"><span class="msg">${esc(t("mode.deadlineHint"))}</span></div></div>`;
}

// ---------------------------------------------------------------- ウォレット

export function renderWalletStatus(p: { hasProvider: boolean; account: string | null; walletChainId: number | null; expectedChainId: number; busy: boolean }): string {
  if (p.busy) return `<span class="pill"><span class="spin" aria-hidden="true"></span>${esc(t("wallet.connecting"))}</span>`;
  if (!p.hasProvider) return `<span class="pill">${esc(t("wallet.notDetected"))}</span>`;
  if (!p.account) return `<button class="btn small primary" type="button" id="btn-connect">${esc(t("wallet.connect"))}</button>`;
  const wrong = p.walletChainId !== null && p.walletChainId !== p.expectedChainId;
  const pill = wrong
    ? `<span class="pill bad">${icon("i-warn")}${esc(t("wallet.wrongNetwork"))}</span>`
    : `<span class="pill ok" title="${esc(p.account)}"><span class="dot"></span><span class="mono">${esc(short(p.account))}</span></span>`;
  return `${pill}${renderCopyButton(p.account, t("wallet.copyConnected"))}<button class="btn small ghost" type="button" id="btn-connect">${esc(t("wallet.switch"))}</button>`;
}

// ---------------------------------------------------------------- Tx 進行

export type StepState = "pending" | "active" | "done" | "error";
/** label は文字列（エスケープされる）、subHtml は組み立て済みの安全な HTML（Tx リンクなど）。 */
export type Step = { label: string; subHtml?: string; state: StepState };

export function renderTxProgress(steps: Step[]): string {
  return `<div class="progress" role="status" aria-live="polite"><ol class="steps">${steps
    .map((s) => `<li data-state="${s.state}"><span>${esc(s.label)}${s.subHtml ? `<span class="sub">${s.subHtml}</span>` : ""}</span></li>`)
    .join("")}</ol></div>`;
}

/** labels を上から並べ、activeIndex を実行中、それ以前を完了にする。error=true なら activeIndex をエラーにする。 */
export function makeSteps(labels: { label: string; subHtml?: string }[], activeIndex: number, error = false): Step[] {
  return labels.map((l, i) => ({
    label: l.label,
    subHtml: l.subHtml,
    state: i < activeIndex ? "done" : i === activeIndex ? (error ? "error" : "active") : "pending",
  }));
}

export type Flow = "issue-direct" | "issue-signed" | "issue-self-relay" | "revoke-direct" | "revoke-signed" | "bulk-direct" | "bulk-signed";

/** フローごとのステップ表（文言は t()）。txHtml は 3 番目のステップに出す Tx リンク。 */
export function flowSteps(flow: Flow, active: number, error: boolean, txHtml?: string, progress?: { done: number; total: number }): Step[] {
  const approve = { label: t("steps.approveWallet"), subHtml: esc(t("steps.approveWalletSub")) };
  const sign = { label: t("steps.signWallet"), subHtml: esc(t("steps.signWalletSub")) };
  const L: { label: string; subHtml?: string }[] =
    flow === "bulk-signed"
      ? [{ label: t("steps.checkContent") }, { label: t("bulk.signStep", { done: progress?.done ?? 0, total: progress?.total ?? 0 }), subHtml: esc(t("bulk.signStepSub")) }, { label: t("steps.buildPayload") }]
      : flow === "issue-self-relay"
        ? [{ label: t("steps.checkContent") }, sign, approve, { label: t("steps.confirming"), subHtml: txHtml }]
      : flow === "issue-direct" || flow === "bulk-direct"
      ? [{ label: t("steps.checkContent") }, approve, { label: t("steps.sending"), subHtml: txHtml }, { label: t("steps.confirming") }]
      : flow === "issue-signed"
        ? [{ label: t("steps.checkContent") }, sign, { label: t("steps.buildPayload") }]
        : flow === "revoke-direct"
          ? [{ label: t("steps.checkLatest") }, approve, { label: t("steps.sendingShort"), subHtml: txHtml }, { label: t("steps.confirmingShort") }]
          : [{ label: t("steps.checkLatest") }, sign, { label: t("steps.buildPayload") }];
  return makeSteps(L, active, error);
}

// ---------------------------------------------------------------- バッジカード

export function canRevoke(b: Badge, account: string | null): boolean {
  return b.status !== "revoked" && b.revocable && !!account && account.toLowerCase() === b.issuer.toLowerCase();
}

/** 署名済み・送信待ちのカード用。オンチェーン未反映なので「有効期限なし」等の有効性を示す表現は使わず、設定した期限だけを中立に示す。 */
function pendingStateLine(b: Badge): string {
  const expiry = b.expirationTime === 0n ? t("card.pendingExpiryNone") : t("card.pendingExpiryAt", { time: fmtTime(b.expirationTime) });
  return `${icon("i-clock")}${esc(t("card.pendingSignedAt", { time: fmtTime(b.time) }))} · ${esc(expiry)}`;
}

function stateLine(b: Badge): string {
  if (b.status === "revoked") return `${icon("i-ban")}${esc(t("card.stateRevoked", { time: fmtTime(b.revocationTime) }))}`;
  if (b.status === "expired") return `${icon("i-clock")}${esc(t("card.stateExpired", { time: fmtTime(b.expirationTime) }))}`;
  return b.expirationTime === 0n
    ? `${icon("i-info")}${esc(t("card.stateNoExpiry"))}`
    : `${icon("i-info")}${esc(t("card.stateValidUntil", { time: fmtTime(b.expirationTime) }))}`;
}

/** バッジ本文（イベント名・カテゴリ・説明）はオンチェーンの値なので翻訳しない。 */
export function renderBadgeCard(
  b: Badge,
  ctx: {
    account: string | null;
    pendingSignature?: boolean;
    pendingRelay?: boolean;
    allowMute?: boolean;
    muted?: boolean;
    gasFishTargets?: { burns?: string; internal?: string };
  },
): string {
  const isSupporter = b.badgeType === "supporter" && !!b.supporter;
  const isGasFish = b.badgeType === "gasfish" && !!b.gasfish;
  const sup = b.supporter;
  const gf = b.gasfish;
  const d = b.data;
  const gfTargetLabel = gf ? (gasFishTargetLabel(gf.targetId) ?? t("gasfish.unknownTarget", { n: gf.targetId })) : "";
  const gfDestAddr = gf
    ? gf.targetId === TARGET_BURNS
      ? ctx.gasFishTargets?.burns ?? GAS_FISH_MAINNET_ADDRESSES[TARGET_BURNS]
      : gf.targetId === TARGET_INTERNAL
        ? ctx.gasFishTargets?.internal ?? GAS_FISH_MAINNET_ADDRESSES[TARGET_INTERNAL]
        : null
    : null;
  const title = isSupporter ? t("supporter.title") : isGasFish ? t("gasfish.title") : d ? d.eventName : t("card.undecodable");
  const isZeroUid = /^0x0+$/.test(b.uid);
  const revokeBtn =
    !ctx.pendingSignature && !isSupporter && !isGasFish && canRevoke(b, ctx.account)
      ? `<button class="btn small danger" type="button" data-revoke-open="${b.uid}" data-revoke-kind="${b.delegatedViaProxy ? "signed" : "direct"}" ${
          b.delegatedViaProxy ? `data-revoke-sign="${b.uid}"` : `data-revoke-direct="${b.uid}"`
        }>${esc(t("card.revokeButton"))}</button>`
      : "";
  const pending = !!ctx.pendingSignature;
  const exHref = b.txHash ? txUrl(b.txHash) : addressUrl(b.recipient);
  const certHtml = renderCertificateCard({
    kind: "issued",
    badgeType: isSupporter ? "supporter" : isGasFish ? "gasfish" : "event",
    supporterTier: sup?.tier,
    gasFishTag: isGasFish ? gfTargetLabel : undefined,
    eventName: title,
    category: isSupporter ? t("supporter.typeLabel") : isGasFish ? t("gasfish.typeLabel") : d ? d.category : "",
    certNo: isZeroUid ? "LOCAL" : shortUid(b.uid),
    recipient: b.recipient,
    recipientTitle: b.recipient,
    issuedDate: fmtShortDate(b.time),
    status: pending ? "pending" : isSupporter || isGasFish ? "valid" : b.status,
  });
  const supporterLine =
    isSupporter && sup
      ? `<div class="badge-supporter-line">
          <span>${esc(t("supporter.cardLine", {
            amount: formatTokenAmount(sup.amountWei),
            unit: NATIVE_SYMBOL,
            n: sup.donationCount,
            cumulative: formatTokenAmount(sup.cumulativeWei),
          }))}</span>
          <span class="badge-nonrevocable">${esc(t("supporter.nonRevocable"))}</span>
        </div>`
      : "";
  const gasFishLine =
    isGasFish && gf
      ? `<div class="badge-supporter-line">
          <span>${esc(t("gasfish.cardLine", {
            amount: formatTokenAmount(gf.amountWei),
            unit: NATIVE_SYMBOL,
            n: gf.contributionCount,
            cumulative: formatTokenAmount(gf.cumulativeWei),
          }))}</span>
          <span class="badge-nonrevocable">${esc(t("gasfish.nonRevocable"))}</span>
        </div>`
      : "";
  const muteAction =
    ctx.allowMute && !pending && !isZeroUid
      ? ctx.muted
        ? `<span class="tag tag--muted">${esc(t("mute.mutedBadge"))}</span><button class="btn small ghost" type="button" data-unmute-uid="${b.uid}">${esc(t("mute.unmute"))}</button>`
        : `<button class="btn small ghost" type="button" data-mute-uid="${b.uid}">${esc(t("mute.hide"))}</button>`
      : "";
  const pendingNoteText = ctx.pendingRelay ? t("pool.pendingRelayNote") : t("card.pendingChainNote");

  const isSpecial = isSupporter || isGasFish;
  return `
    <article class="badge-card${isSupporter ? " badge-card--supporter" : isGasFish ? " badge-card--gasfish" : ""}" data-uid="${b.uid}" data-badge-type="${isSupporter ? "supporter" : isGasFish ? "gasfish" : "event"}" data-badge-status="${pending ? "pending" : b.status}"${pending ? ' data-pending-signature="true"' : ""}${ctx.muted ? ' data-muted="true"' : ""}>
      ${certHtml}
      <div class="badge-below">
        ${pending ? `<p class="badge-pending-note">${icon("i-clock")}${esc(t("home.issuedPendingTag"))}</p>` : ""}
        ${supporterLine}
        ${gasFishLine}
        ${!isSpecial && d && d.description ? `<p class="badge-desc" lang="">${esc(d.description)}</p>` : ""}
        ${isSpecial ? "" : `<p class="badge-state-line">${pending ? pendingStateLine(b) : stateLine(b)}</p>`}
        ${pending ? `<p class="badge-pending-chain-note" data-pending-note>${icon("i-info")}<span>${esc(pendingNoteText)}</span></p>` : ""}
        <div class="badge-foot">
          ${pending ? "" : `<a class="btn small" href="${esc(exHref)}" target="_blank" rel="noopener noreferrer">${esc(t("card.viewOnExplorer"))}${icon("i-ext")}</a>`}
          <span class="spacer"></span>
          ${muteAction}
          ${revokeBtn}
        </div>
        <details class="tech"><summary>${esc(t("card.techSummary"))}</summary><div class="body">
          <dl class="kv">
            ${isZeroUid ? "" : `<dt>${esc(t("card.uid"))}</dt><dd class="mono">${b.uid}</dd>`}
            ${b.txHash ? `<dt>${esc(t("card.issueTx"))}</dt><dd class="mono">${link(txUrl(b.txHash), b.txHash)}</dd>` : ""}
            <dt>${esc(t("card.recipient"))}</dt><dd class="mono">${esc(b.recipient)}</dd>
            <dt>${esc(t("card.issuer"))}</dt><dd>${isSupporter ? `<span>${esc(t("supporter.issuerLabel"))}</span><br>` : isGasFish ? `<span>${esc(t("gasfish.issuerLabel"))}</span><br>` : ""}${renderAddress(b.issuer, { label: t("card.copyIssuer") })}</dd>
            ${isGasFish ? `<dt>${esc(t("give.targetAddressLabel"))}</dt><dd><span>${esc(gfTargetLabel)}</span>${gfDestAddr ? `<br>${renderAddress(gfDestAddr, { full: true })}` : ""}</dd><dt>${esc(t("techGasFish.schema"))}</dt><dd class="mono">${esc(GAS_FISH_SCHEMA_STRING)}</dd><dt>${esc(t("card.statusLabel"))}</dt><dd>${esc(t("gasfish.nonRevocable"))} (revocable=false)</dd>` : ""}
            ${isSupporter ? `<dt>${esc(t("techPool.supporterSchema"))}</dt><dd>${esc(t("supporter.schemaLabel"))}</dd><dt>${esc(t("card.statusLabel"))}</dt><dd>${esc(t("supporter.nonRevocable"))} (revocable=false)</dd>` : ""}
            <dt>${esc(t("card.issuedAt"))}</dt><dd>${esc(fmtTime(b.time))}</dd>
            ${isGasFish ? `<dt>${esc(t("techGasFish.noteLabel"))}</dt><dd>${esc(t("give.unofficialLabel"))}</dd>` : ""}
            ${isSpecial ? "" : `<dt>${esc(t("card.delivery"))}</dt><dd>${esc(t(b.delegatedViaProxy ? "card.deliverySigned" : "card.deliveryDirect"))}</dd>`}
            ${b.revocationTime !== 0n ? `<dt>${esc(t("card.revokedAt"))}</dt><dd>${esc(fmtTime(b.revocationTime))}</dd>` : ""}
            ${isSpecial ? "" : `<dt>${esc(t("card.statusLabel"))}</dt><dd>${pending ? "pending" : b.status}${b.revocable ? "" : " (revocable=false)"}</dd>`}
            ${!isSpecial && !d ? `<dt>${esc(t("card.rawData"))}</dt><dd class="mono">${esc(b.rawData)}</dd>` : ""}
          </dl></div></details>
      </div>
    </article>`;
}

export function countByStatus(badges: Pick<Badge, "status">[]): Record<BadgeStatus | "all", number> {
  const c = { all: badges.length, valid: 0, expired: 0, revoked: 0 };
  for (const b of badges) c[b.status]++;
  return c;
}

// ---------------------------------------------------------------- まとめて発行（bulk）

/** 「1 人に発行 / まとめて発行」の切り替え（既存の seg ＝ ラジオ式のセグメントを再利用）。 */
export function renderRecipientModeSeg(mode: "single" | "bulk"): string {
  const item = (v: "single" | "bulk", key: string) =>
    `<label><input class="sr-only" type="radio" name="rcpt" id="rcpt-${v}" value="${v}" data-rcpt="${v}" ${mode === v ? "checked" : ""}>${esc(t(key))}</label>`;
  return `<div class="field full" data-field="rcpt">
    <span class="label" id="l-rcpt">${esc(t("bulk.recipientModeLabel"))}</span>
    <div class="seg" role="radiogroup" aria-labelledby="l-rcpt">${item("single", "bulk.modeSingle")}${item("bulk", "bulk.modeBulk")}</div>
  </div>`;
}

const ROW_ERR_KEY: Record<RowErrorCode, string> = {
  format: "bulk.errFormat",
  checksum: "bulk.errChecksum",
  zero: "bulk.errZero",
  duplicate: "bulk.errDuplicate",
  "no-address": "bulk.errNoAddress",
};
export const rowErrorText = (r: BulkRow): string =>
  r.error ? t(ROW_ERR_KEY[r.error.code], r.error.code === "duplicate" ? { first: r.error.firstLine ?? "" } : undefined) : "";

/**
 * 入力上の行番号（r.line。空行・CSV のヘッダー行も数える）と、表の No.（rows の中の 1 始まりの連番）の対応。
 * 両者が違う行のエラー文には「（表の No.N）」を足して、どの行のことか迷わないようにする（レビュー P2-1）。
 */
export const tableNoByLine = (p: BulkParse): Map<number, number> => new Map(p.rows.map((r, i) => [r.line, i + 1]));

/** エラー文。入力の行番号と表の No. が違うときだけ「（表の No.N）」を添える。 */
export function rowErrorTextWithTableNo(r: BulkRow, tableNo: Map<number, number>): string {
  let text = rowErrorText(r);
  if (!r.error) return text;
  const no = tableNo.get(r.line);
  if (no !== undefined && no !== r.line) text += t("bulk.rowTableNo", { no });
  return text;
}

const MAX_ROWS_SHOWN = 60;
const MAX_ERRORS_SHOWN = 20;
const clip = (s: string, n = 48) => (s.length > n ? `${s.slice(0, n)}…` : s);

/** 件数の要約・バッチ全体のエラー・行ごとのエラー・確認用の一覧。入力のたびにここだけ差し替える（#bulk-feedback）。 */
export function renderBulkFeedback(p: BulkParse, max: number): string {
  if (p.rows.length === 0) return `<p class="hint" id="bulk-summary" data-bulk-total="0">${esc(t("bulk.summaryEmpty"))}</p><p class="hint">${esc(t("bulk.limitCurrent", { max }))}</p>`;
  const errs = p.rows.filter((r) => r.error);
  const tableNo = tableNoByLine(p);
  const batchMsg =
    p.batchError === "tooMany"
      ? renderNotice("danger", t("bulk.batchTooMany", { n: p.valid.length, max }), "", `data-bulk-error="tooMany"`)
      : "";
  const errList = errs.length
    ? renderNotice(
        "danger",
        t("bulk.errorsTitle"),
        `<ul class="bulk-errors">${errs
          .slice(0, MAX_ERRORS_SHOWN)
          .map((r) => `<li data-bulk-error-line="${r.line}"><strong>${esc(t("bulk.rowLine", { line: r.line }))}</strong> <span class="mono">${esc(clip(r.raw))}</span> — ${esc(rowErrorTextWithTableNo(r, tableNo))}</li>`)
          .join("")}${errs.length > MAX_ERRORS_SHOWN ? `<li>${esc(t("bulk.errorsMore", { n: errs.length - MAX_ERRORS_SHOWN }))}</li>` : ""}</ul>`,
        `data-bulk-error="rows"`,
      )
    : "";
  const shown = p.rows.slice(0, MAX_ROWS_SHOWN);
  const table = `<div class="bulk-table-wrap"><table class="bulk-table" aria-label="${esc(t("bulk.tableLabel"))}">
    <thead><tr><th scope="col">${esc(t("bulk.colNo"))}</th><th scope="col">${esc(t("bulk.colAddress"))}</th><th scope="col">${esc(t("bulk.colStatus"))}</th></tr></thead>
    <tbody>${shown
      .map((r, i) =>
        r.error
          ? `<tr data-row-status="error"><td>${i + 1}</td><td class="mono">${esc(clip(r.address ?? r.raw))}</td><td><span class="status status--revoked">${icon("i-ban")}${esc(t("bulk.rowError"))}</span></td></tr>`
          : `<tr data-row-status="ok"><td>${i + 1}</td><td class="mono" title="${esc(r.address ?? "")}">${esc(r.address ?? "")}</td><td><span class="status status--valid">${icon("i-check")}${esc(t("bulk.rowOk"))}</span></td></tr>`,
      )
      .join("")}</tbody></table></div>${p.rows.length > MAX_ROWS_SHOWN ? `<p class="hint">… +${p.rows.length - MAX_ROWS_SHOWN}</p>` : ""}`;
  return `<p class="lead" id="bulk-summary" data-bulk-total="${p.counts.total}" data-bulk-ok="${p.counts.ok}" data-bulk-errors="${p.counts.error}" style="margin:var(--sp-3) 0">${esc(t("bulk.summary", { total: p.counts.total, ok: p.counts.ok, error: p.counts.error }))}</p>
    <p class="hint">${esc(t("bulk.limitCurrent", { max }))}</p>${batchMsg}${errList}${table}`;
}

export type BulkResultModel = {
  txHash: Hex;
  rows: { recipient: string; uid: string | null; status: "issued" | "missing" }[];
  gasUsed?: bigint;
  feeWei?: bigint;
};

/** 発行結果（受取人ごとの UID・Blockscout へのリンク）。CSV ダウンロードのボタン付き。 */
export function renderBulkResult(m: BulkResultModel, extraTech = ""): string {
  const n = m.rows.filter((r) => r.status === "issued").length;
  return `<div class="notice notice--ok" role="status" data-result="bulk-issued" data-bulk-issued="${n}">
    ${icon("i-check", "big")}
    <div><strong>${esc(t("bulk.resultTitle", { n }))}</strong>
      <p class="hint" style="margin:6px 0 0">${esc(t("bulk.resultNote"))}</p>
      <div class="bulk-table-wrap"><table class="bulk-table" aria-label="${esc(t("bulk.resultTitle", { n }))}">
        <thead><tr><th scope="col">${esc(t("bulk.colNo"))}</th><th scope="col">${esc(t("bulk.colAddress"))}</th><th scope="col">${esc(t("bulk.colUid"))}</th><th scope="col">${esc(t("bulk.colStatus"))}</th></tr></thead>
        <tbody>${m.rows
          .map(
            (r, i) => `<tr data-row-status="${r.status}" data-recipient="${esc(r.recipient)}"><td>${i + 1}</td>
          <td>${renderAddress(r.recipient)}</td>
          <td class="mono" data-out="uid">${r.uid ? `<span class="uid" title="${esc(r.uid)}">${esc(r.uid)}</span> ${renderCopyButton(r.uid, t("common.copy"))}` : esc(t("common.none"))}</td>
          <td>${
            r.status === "issued"
              ? `<span class="status status--valid">${icon("i-check")}${esc(t("bulk.rowIssued"))}</span>`
              : `<span class="status status--revoked">${icon("i-ban")}${esc(t("bulk.rowMissing"))}</span>`
          }</td></tr>`,
          )
          .join("")}</tbody></table></div>
      <div class="actions" style="margin-top:8px">
        <button class="btn primary" type="button" data-bulk-csv>${esc(t("bulk.csvDownload"))}</button>
        <a class="btn" href="${esc(txUrl(m.txHash))}" target="_blank" rel="noopener noreferrer">${esc(t("bulk.viewTx"))}${icon("i-ext")}</a>
        <button class="btn" type="button" data-action="bulk-restart">${esc(t("bulk.issueNew"))}</button>
      </div>
      <details class="tech"><summary>${esc(t("bulk.resultTech"))}</summary><div class="body"><dl class="kv">
        <dt>${esc(t("result.transaction"))}</dt><dd class="mono" data-out="tx">${link(txUrl(m.txHash), m.txHash)}</dd>
        ${m.gasUsed !== undefined ? `<dt>${esc(t("bulk.gasTotal"))}</dt><dd data-out="fee">${m.gasUsed} gas${m.feeWei !== undefined ? ` ／ ${formatEther(m.feeWei)} ${NATIVE_SYMBOL}` : ""}</dd>` : ""}
        ${extraTech}
      </dl></div></details>
    </div>
  </div>`;
}

/** 運営が送信したあとの結果確認フォーム（署名完了パネルの下に出す）。 */
export function renderBulkCheck(p: { tx: string; busy: boolean; error?: { key: string; vars?: Record<string, string | number> } }): string {
  return `<div class="notice notice--info" role="group" data-bulk-check>${icon("i-info")}<div>
    <strong>${esc(t("bulk.checkTitle"))}</strong>
    <p class="hint" style="margin:6px 0 8px">${esc(t("bulk.checkLead"))}</p>
    <div class="field" data-field="batchtx" data-invalid="${p.error ? "true" : "false"}">
      <label for="f-batch-tx">${esc(t("bulk.txLabel"))}</label>
      <input id="f-batch-tx" type="text" class="mono" value="${esc(p.tx)}" placeholder="${esc(t("bulk.txPlaceholder"))}" autocomplete="off" spellcheck="false" />
      <div class="field-msg" id="m-f-batch-tx">${p.error ? `${icon("i-warn")}<span class="msg">${esc(t(p.error.key, p.error.vars))}</span>` : ""}</div>
    </div>
    <div class="actions"><button class="btn" type="button" id="btn-batch-check" ${p.busy ? "disabled" : ""}>${p.busy ? `<span class="spin" aria-hidden="true"></span>${esc(t("bulk.checking"))}` : esc(t("bulk.checkButton"))}</button></div>
  </div></div>`;
}


// ---------------------------------------------------------------- Phase A: 無料枠ステータス＆バイト数カウンター

export function renderPoolStatusBanner(poolState: PoolState, opts?: { showDonateLink?: boolean }): string {
  const unit = NATIVE_SYMBOL;
  const donateLink = opts?.showDonateLink
    ? ` <a class="inline-link" href="#/donate">${esc(t("pool.donateLinkHint"))}</a>`
    : "";
  switch (poolState.availability) {
    case "loading":
      return `<div class="pool-banner pool-banner--loading" data-pool-status="loading" role="status" aria-live="polite">
        <span class="spin" aria-hidden="true"></span>
        <span>${esc(t("pool.loading"))}</span>
      </div>`;
    case "available": {
      const st = poolState.status!;
      const remain = formatTokenAmount(st.remainingTodayWei);
      const budget = formatTokenAmount(st.budgetWei);
      const cap = formatTokenAmount(POOL_PARAMS.maxReimbursementPerTxWei);
      const warn = poolState.lowWarning ? `<p class="pool-banner-sub pool-banner-sub--warn">${icon("i-warn")}${esc(t("pool.lowWarning"))}</p>` : "";
      return `<div class="pool-banner pool-banner--ok" data-pool-status="available" role="status">
        <div class="pool-banner-head">${icon("i-check")}<strong>${esc(t("pool.available"))}</strong></div>
        <p class="pool-banner-sub">${esc(t("pool.remaining", { remain, budget, unit }))} ・ ${esc(t("pool.perTxCap", { cap, unit }))}</p>
        ${warn}
      </div>`;
    }
    case "daily-limit":
      return `<div class="pool-banner pool-banner--warn" data-pool-status="daily-limit" role="status">
        <div class="pool-banner-head">${icon("i-warn")}<strong>${esc(t("pool.dailyLimit"))}</strong></div>
        ${donateLink ? `<p class="pool-banner-sub">${donateLink}</p>` : ""}
      </div>`;
    case "low-balance":
      return `<div class="pool-banner pool-banner--warn" data-pool-status="low-balance" role="status">
        <div class="pool-banner-head">${icon("i-warn")}<strong>${esc(t("pool.lowBalance"))}</strong></div>
        ${donateLink ? `<p class="pool-banner-sub">${donateLink}</p>` : ""}
      </div>`;
    case "error":
      return `<div class="pool-banner pool-banner--neutral" data-pool-status="error" role="status">
        <div class="pool-banner-head">${icon("i-info")}<strong>${esc(t("pool.loadFailed"))}</strong></div>
      </div>`;
  }
}

export function renderByteCounter(st: ByteCountStatus, directMode: boolean): string {
  const cls =
    st.level === "over"
      ? "byte-counter byte-counter--over"
      : st.level === "warn"
        ? "byte-counter byte-counter--warn"
        : "byte-counter";
  const msg =
    st.level === "over"
      ? t("pool.bytesOver", { over: st.overBy })
      : st.level === "warn"
        ? t("pool.bytesWarn", { bytes: st.bytes, rest: st.remaining })
        : t("pool.bytes", { bytes: st.bytes });
  const hint = directMode ? t("pool.bytesDirectNote") : t("pool.bytesHint");
  return `<div class="${cls}" id="byte-counter" data-bytes="${st.bytes}" data-byte-level="${st.level}">
    <p class="byte-counter-main" aria-live="polite">${st.level === "over" ? icon("i-warn") : ""}${esc(msg)}</p>
    <p class="hint">${esc(hint)}</p>
  </div>`;
}

// ---------------------------------------------------------------- Phase A レビュー修正: 発行ボタン（CTA）のラベルキーと無料枠のバイト上限ガード

export type IssueMode = "A" | "P" | "B" | "S";

/**
 * 発行ボタンのラベルに使う辞書キー。
 * mode B（署名して運営に依頼）と mode P（署名して寄付プールの無料枠で送信）はどちらも署名系だが、P は無料枠用の文言を使う。
 */
export function issueActionKeys(mode: IssueMode): { single: string; bulk: string; connect: string; switchNet: string } {
  if (mode === "S") {
    return { single: "pool.selfAction", bulk: "pool.selfAction", connect: "issue.actionConnectDirect", switchNet: "issue.actionSwitchDirect" };
  }
  if (mode === "P") {
    return { single: "issue.actionPool", bulk: "bulk.actionPool", connect: "issue.actionConnectPool", switchNet: "issue.actionSwitchPool" };
  }
  if (mode === "B") {
    return { single: "issue.actionSigned", bulk: "bulk.actionSigned", connect: "issue.actionConnectSigned", switchNet: "issue.actionSwitchSigned" };
  }
  return { single: "issue.actionDirect", bulk: "bulk.actionDirect", connect: "issue.actionConnectDirect", switchNet: "issue.actionSwitchDirect" };
}

/** 無料枠（mode P）で data が 1,024 バイトを超えるときは、署名前にボタンを無効にして理由を返す。それ以外は null。 */
export function poolByteLimitBlock(mode: IssueMode, bytes: Pick<ByteCountStatus, "level">): { disabled: true; reason: string } | null {
  if ((mode === "P" || mode === "S") && bytes.level === "over") return { disabled: true, reason: t("pool.bytesOverAction") };
  return null;
}
