import "./style.css";
import { formatEther, getAddress, isAddress, type Address, type Hex, type PublicClient, type WalletClient } from "viem";
import {
  BADGE_SCHEMA_STRING,
  BADGE_SCHEMA_UID,
  EAS_ADDRESS,
  EIP712_PROXY_ADDRESS,
  EXPLORER_URL,
  SCHEMA_REGISTRY_ADDRESS,
  TESTNET_CHAIN_ID,
  txUrl,
} from "./chain";
import { easAbi, proxyAbi, schemaRegistryAbi } from "./abi";
import { connectWallet, currentChainId, ensureChain, getProvider, signTypedDataV4, watchWallet, type EthereumProvider } from "./wallet";
import { assertExpectedBadgeSchema, encodeBadgeData, type BadgeData } from "./schema";
import {
  ZERO_BYTES32,
  buildPayload,
  buildRevokePayload,
  computeProxyRevokeTypeHash,
  hashProxyAttest,
  hashProxyRevoke,
  proxyAttestTypedData,
  proxyRevokeTypedData,
  recoverProxyAttestSigner,
  recoverProxyRevokeSigner,
  type ProxyAttestMessage,
  type ProxyDomain,
  type ProxyRevokeMessage,
} from "./eip712";
import { MIN_EXPIRY_MARGIN_SEC, expiryInputFromPreset, parseExpiration, type ExpiryErrorCode, type ExpiryPreset } from "./expiry";
import { AppError } from "./errors";
import { applyDocumentLang, fmtTime, onLangChange, renderLangSwitcher, setLang, t, tp, type Lang } from "./i18n";
import { readProxyDomain } from "./proxyDomain";
import { loadBadges, makePublicClient, type Badge } from "./badges";
import {
  classifyError,
  countByStatus,
  esc,
  expiryMessageHtml,
  flowSteps,
  friendlyError,
  ICON_SPRITE,
  icon,
  link,
  renderAddress,
  renderBadgeCard,
  renderDeadlineSelect,
  renderErrorNotice,
  renderExpiryField,
  renderField,
  renderModeSelect,
  renderNotice,
  renderTxProgress,
  renderWalletStatus,
  short,
} from "./ui";

const publicClient: PublicClient = makePublicClient();

// ================================================================ 状態
// 進行・結果の UI は render()（innerHTML 全置換）や言語切り替えで作り直されるため、
// 「HTML 文字列」ではなく「データ（モデル）」を state に持ち、描画のたびに t() で文言を引く。
// （HTML 文字列を保存すると、言語を切り替えてもその部分だけ元の言語のまま残ってしまう。）

type FilterKey = "all" | "valid" | "expired" | "revoked";
type FieldKey = "event" | "category" | "recipient" | "vaddr" | "exp";
type FieldErr = { key: string; vars?: Record<string, string | number> };

/** 署名モードの完了パネルのデータ（署名データ本体は payloads に key で保持）。 */
type SignedModel = {
  kind: "issue" | "revoke";
  key: string;
  deadline: bigint;
  signer: Address;
  digest: Hex;
  recipient?: Address;
  expirationTime?: bigint;
  targetName?: string;
  targetUid?: Hex;
};

type IssueOut =
  | { kind: "progress"; flow: "issue-direct" | "issue-signed"; active: number; error: boolean; txHash?: Hex; err?: unknown }
  | { kind: "issued"; recipient: Address; expirationTime: bigint; issuer: Address; txHash: Hex; uid: Hex | null; gasUsed: bigint; fee: bigint }
  | { kind: "signed"; signed: SignedModel };

type ViewNotice = { kind: "revoked-direct"; txHash: Hex; uid: Hex; gasUsed: bigint; fee: bigint };

type RevokeModel =
  | { uid: Hex; phase: "confirm" }
  | { uid: Hex; phase: "progress" | "error"; flow: "revoke-direct" | "revoke-signed"; active: number; txHash?: Hex; err?: unknown }
  | { uid: Hex; phase: "done"; signed: SignedModel };

type ConnectError = { kind: "switch-cancelled" } | { kind: "error"; err: unknown };
type ViewSource = { kind: "blockscout" } | { kind: "rpc"; reason?: string };

const state = {
  account: null as Address | null,
  walletClient: null as WalletClient | null,
  provider: null as EthereumProvider | null,
  walletChainId: null as number | null,
  connecting: false,
  connectError: null as ConnectError | null,
  balance: null as bigint | null,
  modeTouched: false,
  tab: (location.hash.startsWith("#/view") ? "view" : "issue") as "issue" | "view",
  mode: "A" as "A" | "B",
  proxyDomain: null as ProxyDomain | null,
  schemaOk: null as boolean | null,
  schemaText: null as string | null,
  deadlineDays: 3,
  techOpen: false,
  /** フィールドエラーは文言ではなくキー（辞書）で持つ。 */
  fieldErrors: {} as Partial<Record<FieldKey, FieldErr>>,
  fieldWarn: { recipient: false },
  issue: {
    ack: false,
    preset: "none" as ExpiryPreset,
    custom: "",
    busy: false,
    out: null as IssueOut | null,
  },
  view: {
    address: "",
    searching: false,
    searched: false,
    badges: [] as Badge[],
    error: null as unknown,
    source: null as ViewSource | null,
    filter: "all" as FilterKey,
    notice: null as ViewNotice | null,
  },
  rv: null as RevokeModel | null,
};

const issueForm = { eventName: "", category: "", description: "", recipient: "" };
const payloads = new Map<string, { json: string; filename: string }>();

const app = document.getElementById("app")!;
const modalRoot = document.getElementById("modal-root")!;
const $ = <T extends HTMLElement = HTMLElement>(id: string) => document.getElementById(id) as T | null;
const nowSec = () => Math.floor(Date.now() / 1000);

// ================================================================ 全体の描画

function hasProvider(): boolean {
  return getProvider() !== null;
}
function wrongNetwork(): boolean {
  return !!state.account && state.walletChainId !== null && state.walletChainId !== TESTNET_CHAIN_ID;
}

function renderBanners(): string {
  const out: string[] = [];
  if (state.schemaOk === false) {
    out.push(renderNotice("danger", t("banner.schemaMismatchTitle"), `<span class="hint">（${esc(state.schemaText)}）</span>`));
  }
  if (!hasProvider()) {
    out.push(renderNotice("info", t("banner.noWalletTitle"), `${esc(t("banner.noWalletBody"))}<br>${link("https://metamask.io/download/", t("banner.getWallet"))}`));
  }
  const ce = state.connectError;
  if (ce) {
    const body = ce.kind === "switch-cancelled" ? t("banner.switchCancelled") : friendlyError(ce.err).body;
    out.push(renderNotice("danger", t("banner.connectFailedTitle"), esc(body)));
  }
  if (wrongNetwork()) {
    out.push(
      renderNotice(
        "danger",
        t("banner.wrongNetworkTitle", { chainId: state.walletChainId ?? "" }),
        `${esc(t("banner.wrongNetworkBody"))}<br><button class="btn small danger" type="button" data-action="switch-network">${esc(t("banner.switchNetwork"))}</button>`,
        `id="wrongnet"`,
      ),
    );
  }
  return out.join("");
}

function viewSourceText(): string {
  const s = state.view.source;
  if (!s) return t("tech.sourceNone");
  // 取得元は技術的な識別子なので翻訳しない
  return s.kind === "blockscout" ? "Blockscout API + RPC (latest blocks)" : `RPC eth_getLogs (10000-block chunks)${s.reason ? ` / Blockscout failed: ${s.reason}` : ""}`;
}

function renderTech(): string {
  const pd = state.proxyDomain;
  return `<details class="tech" id="tech" style="margin-top:var(--sp-6)" ${state.techOpen ? "open" : ""}>
    <summary>${esc(t("tech.summary"))}</summary>
    <div class="body"><dl class="kv">
      <dt>${esc(t("tech.network"))}</dt><dd>${esc(t("tech.networkValue", { chainId: TESTNET_CHAIN_ID }))} ／ ${link(EXPLORER_URL, t("tech.explorer"))}</dd>
      <dt>EAS</dt><dd>${renderAddress(EAS_ADDRESS, { full: true })}</dd>
      <dt>EIP712Proxy</dt><dd>${renderAddress(EIP712_PROXY_ADDRESS, { full: true })}</dd>
      <dt>SchemaRegistry</dt><dd>${renderAddress(SCHEMA_REGISTRY_ADDRESS, { full: true })}</dd>
      <dt>${esc(t("tech.schema"))}</dt><dd class="mono">${esc(BADGE_SCHEMA_STRING)}</dd>
      <dt>${esc(t("tech.schemaUid"))}</dt><dd class="mono">${BADGE_SCHEMA_UID}</dd>
      <dt>${esc(t("tech.schemaCheck"))}</dt><dd>${
        state.schemaOk === null
          ? esc(t("tech.checking"))
          : state.schemaOk
            ? `<span class="status status--valid">${icon("i-check")}${esc(t("tech.schemaMatch"))}</span>`
            : `<span class="status status--revoked">${icon("i-ban")}${esc(t("tech.schemaMismatch", { schema: state.schemaText ?? "" }))}</span>`
      }</dd>
      <dt>${esc(t("tech.domain"))}</dt><dd class="mono" id="domain-info">${
        pd ? `name="${esc(pd.name)}", version="${esc(pd.version)}", chainId=${pd.chainId}, verifyingContract=${esc(pd.verifyingContract)}` : esc(t("tech.loading"))
      }</dd>
      <dt>${esc(t("tech.source"))}</dt><dd id="view-source">${esc(viewSourceText())}</dd>
    </dl></div></details>`;
}

function render(focusId?: string) {
  // 全置換の前に、入力中の値を state に退避する（フォームの文字が消えないように）
  readIssueForm();
  if ($("v-address")) state.view.address = fieldVal("v-address");
  app.innerHTML = `
    <div class="env-banner">${icon("i-info")}${esc(t("env.banner"))}</div>
    <div class="app">
      <header class="top">
        <div class="brand">
          <img class="mark" src="./favicon.svg" alt="" />
          <div>
            <h1>${esc(t("header.title"))}</h1>
            <p class="sub">${esc(t("header.sub"))}</p>
          </div>
        </div>
        <div class="header-actions">
          ${renderLangSwitcher()}
          <div class="wallet-box" id="wallet">${renderWallet()}</div>
        </div>
      </header>
      <div id="banners">${renderBanners()}</div>
      <nav class="tabs" role="tablist" aria-label="${esc(t("tabs.label"))}">
        <button class="tab" type="button" role="tab" id="tab-issue" aria-selected="${state.tab === "issue"}" aria-controls="main" tabindex="${state.tab === "issue" ? 0 : -1}" data-tab="issue">${esc(t("tabs.issue"))}</button>
        <button class="tab" type="button" role="tab" id="tab-view" aria-selected="${state.tab === "view"}" aria-controls="main" tabindex="${state.tab === "view" ? 0 : -1}" data-tab="view">${esc(t("tabs.view"))}</button>
      </nav>
      <main id="main" role="tabpanel" aria-labelledby="tab-${state.tab}">${state.tab === "issue" ? renderIssue() : renderView()}</main>
      ${renderTech()}
      <footer class="footer">${esc(t("footer.localOnly"))}</footer>
    </div>`;
  if (state.tab === "issue") syncIssue();
  else syncView();
  if (focusId) $(focusId)?.focus();
}

function renderWallet(): string {
  return renderWalletStatus({
    hasProvider: hasProvider(),
    account: state.account,
    walletChainId: state.walletChainId,
    expectedChainId: TESTNET_CHAIN_ID,
    busy: state.connecting,
  });
}

/** ヘッダー（ウォレット）とバナーだけを更新する（フォームの入力・フォーカス・言語スイッチャーは触らない）。 */
function renderChrome() {
  const w = $("wallet");
  if (w) w.innerHTML = renderWallet();
  const b = $("banners");
  if (b) b.innerHTML = renderBanners();
}

// ================================================================ 発行

function fieldVal(id: string): string {
  return ($(id) as HTMLInputElement | HTMLTextAreaElement | null)?.value ?? "";
}

function readIssueForm() {
  if ($("f-event")) {
    issueForm.eventName = fieldVal("f-event");
    issueForm.category = fieldVal("f-category");
    issueForm.description = fieldVal("f-desc");
    issueForm.recipient = fieldVal("f-recipient");
  }
  if ($("f-exp")) state.issue.custom = fieldVal("f-exp");
}

const EXPIRY_ERR_KEY: Record<ExpiryErrorCode, string> = {
  format: "expiry.errFormat",
  invalid: "expiry.errInvalid",
  unparsable: "expiry.errUnparsable",
  past: "expiry.errPast",
  tooSoon: "expiry.errTooSoon",
};
const expiryErr = (code: ExpiryErrorCode): FieldErr => ({ key: EXPIRY_ERR_KEY[code], vars: code === "tooSoon" ? { sec: MIN_EXPIRY_MARGIN_SEC } : undefined });

function expiryMessage(): { kind: "info" | "error"; html: string } {
  const { preset, custom } = state.issue;
  if (preset === "none") return { kind: "info", html: esc(t("expiry.msgNone")) };
  if (preset === "custom" && custom.trim() === "") {
    return state.fieldErrors.exp ? { kind: "error", html: esc(t(state.fieldErrors.exp.key, state.fieldErrors.exp.vars)) } : { kind: "info", html: esc(t("expiry.msgChoose")) };
  }
  const r = parseExpiration(expiryInputFromPreset(preset, custom), nowSec());
  if (!r.ok) {
    const e = expiryErr(r.code);
    return { kind: "error", html: esc(t(e.key, e.vars)) };
  }
  // msgWillExpire は辞書側に <strong> を含む（{time} は自動エスケープ）
  return { kind: "info", html: t("expiry.msgWillExpire", { time: fmtTime(r.expirationTime) }) };
}

function updateExpMsg() {
  const el = $("exp-msg");
  if (!el) return;
  const m = expiryMessage();
  el.innerHTML = expiryMessageHtml(m);
  el.closest(".field")?.setAttribute("data-invalid", m.kind === "error" ? "true" : "false");
}

/** 各フィールドの通常時の補足文（言語に追従する。警告中は警告文）。 */
function fieldHint(name: string): string {
  switch (name) {
    case "event": return t("issue.eventHint");
    case "category": return t("issue.categoryHint");
    case "recipient": return state.fieldWarn.recipient ? `⚠ ${t("issue.errAddressChecksum")}` : t("issue.recipientHint");
    default: return "";
  }
}
const fieldInvalid = (name: FieldKey): string | undefined => {
  const e = state.fieldErrors[name];
  return e ? t(e.key, e.vars) : undefined;
};

function renderIssue(): string {
  const f = issueForm;
  const input = (id: string, extra: string, value: string) => `<input id="${id}" type="text" ${extra} value="${esc(value)}" />`;
  return `
    <section class="card" aria-labelledby="h-issue">
      <h2 class="step-h" id="h-issue"><span class="num" aria-hidden="true">1</span>${esc(t("issue.step1"))}</h2>
      <div class="grid">
        ${renderField({ id: "f-event", field: "event", label: t("issue.eventLabel"), required: true, hint: fieldHint("event"), invalid: fieldInvalid("event"), counter: { max: 200, value: f.eventName.length }, control: input("f-event", `maxlength="200" placeholder="${esc(t("issue.eventPlaceholder"))}"`, f.eventName) })}
        ${renderField({ id: "f-category", field: "category", label: t("issue.categoryLabel"), required: true, hint: fieldHint("category"), invalid: fieldInvalid("category"), control: `<input id="f-category" type="text" maxlength="100" list="cats" value="${esc(f.category)}" placeholder="${esc(t("issue.categoryPlaceholder"))}" /><datalist id="cats"><option value="attendance"><option value="staff"><option value="speaker"><option value="volunteer"><option value="contributor"></datalist>` })}
        ${renderField({ id: "f-desc", field: "desc", label: t("issue.descLabel"), optional: true, counter: { max: 1000, value: f.description.length }, full: true, control: `<textarea id="f-desc" maxlength="1000" placeholder="${esc(t("issue.descPlaceholder"))}">${esc(f.description)}</textarea>` })}
        ${renderField({ id: "f-recipient", field: "recipient", label: t("issue.recipientLabel"), required: true, hint: fieldHint("recipient"), invalid: fieldInvalid("recipient"), full: true, control: input("f-recipient", `class="mono" placeholder="0x…" autocomplete="off" spellcheck="false"`, f.recipient) })}
        ${renderExpiryField({ preset: state.issue.preset, custom: state.issue.custom, message: expiryMessage() })}
      </div>
      <div class="notice notice--warn" role="note">${icon("i-warn")}<div><strong>${esc(t("issue.publicTitle"))}</strong>${esc(t("issue.publicBody"))}</div></div>
      <div class="field"><label style="display:flex;gap:10px;align-items:flex-start;font-weight:400"><input type="checkbox" id="chk-ack" style="width:22px;height:22px;accent-color:var(--gold);flex:none;margin:0" ${state.issue.ack ? "checked" : ""}> ${esc(t("issue.ackLabel"))}</label></div>

      <h2 class="step-h"><span class="num" aria-hidden="true">2</span>${esc(t("issue.step2"))}</h2>
      ${renderModeSelect({ name: "mode", value: state.mode, balance: state.balance })}
      ${state.mode === "B" ? renderDeadlineSelect({ id: "sel-deadline", days: state.deadlineDays }) : ""}

      <h2 class="step-h"><span class="num" aria-hidden="true">3</span>${esc(t("issue.step3"))}</h2>
      <div class="actions sticky">
        <button class="btn primary" type="button" id="${state.mode === "A" ? "btn-attest" : "btn-sign"}" data-run-issue></button>
        <span class="hint" id="why"></span>
      </div>
      <div id="issue-result" aria-live="polite">${renderIssueOut(state.issue.out)}</div>
    </section>`;
}

function issueAction(): { label: string; disabled: boolean; reason: string; busy: boolean } {
  const signed = state.mode === "B";
  const verb = t(signed ? "issue.actionSigned" : "issue.actionDirect");
  if (state.issue.busy) return { label: t("issue.actionBusy"), disabled: true, reason: "", busy: true };
  if (!hasProvider()) return { label: t("issue.actionNoWallet"), disabled: true, reason: t("issue.reasonNoWallet"), busy: false };
  if (state.schemaOk === false) return { label: verb, disabled: true, reason: t("issue.reasonSchemaStopped"), busy: false };
  let label = verb;
  if (!state.account) label = t(signed ? "issue.actionConnectSigned" : "issue.actionConnectDirect");
  else if (wrongNetwork()) label = t(signed ? "issue.actionSwitchSigned" : "issue.actionSwitchDirect");
  if (!state.issue.ack) return { label, disabled: true, reason: t("issue.ackRequiredHint"), busy: false };
  return { label, disabled: false, reason: "", busy: false };
}

function syncIssue() {
  const btn = document.querySelector<HTMLButtonElement>("[data-run-issue]");
  if (!btn) return;
  const a = issueAction();
  btn.disabled = a.disabled;
  btn.innerHTML = `${a.busy ? `<span class="spin" aria-hidden="true"></span>` : ""}${esc(a.label)}`;
  btn.setAttribute("aria-busy", String(a.busy));
  if (a.reason) btn.setAttribute("aria-describedby", "why");
  else btn.removeAttribute("aria-describedby");
  const why = $("why");
  if (why) why.textContent = a.reason;
}

function setIssueOut(out: IssueOut | null) {
  state.issue.out = out;
  const el = $("issue-result");
  if (el) el.innerHTML = renderIssueOut(out);
}

const txLinkHtml = (hash: Hex) => link(txUrl(hash), short(hash));

function expirySummary(exp: bigint): string {
  return exp === 0n ? t("expiry.summaryNone") : fmtTime(exp);
}

/** 発行結果のモデル → HTML。文言は描画時に t() で引く（言語切り替えに追従）。 */
function renderIssueOut(out: IssueOut | null): string {
  if (!out) return "";
  if (out.kind === "progress") {
    return renderTxProgress(flowSteps(out.flow, out.active, out.error, out.txHash ? txLinkHtml(out.txHash) : undefined)) + (out.err ? renderErrorNotice(out.err) : "");
  }
  if (out.kind === "signed") return renderSignedPanel(out.signed);
  return `
      <div class="notice notice--ok" role="status" data-result="attest-direct">
        ${icon("i-check", "big")}
        <div><strong>${esc(t("result.issuedTitle"))}</strong>
          <dl class="kv" style="margin:8px 0">
            <dt>${esc(t("result.recipient"))}</dt><dd>${renderAddress(out.recipient)}</dd>
            <dt>${esc(t("result.expiration"))}</dt><dd data-out="expiration">${esc(expirySummary(out.expirationTime))}</dd>
            <dt>${esc(t("result.issuer"))}</dt><dd>${renderAddress(out.issuer)}</dd>
          </dl>
          <div class="actions" style="margin-top:8px">
            <button class="btn primary" type="button" data-action="view-recipient" data-addr="${out.recipient}">${esc(t("result.viewThisBadge"))}</button>
            <button class="btn" type="button" data-action="issue-again">${esc(t("result.issueAnother"))}</button>
          </div>
          <details class="tech"><summary>${esc(t("result.techTxUidGas"))}</summary><div class="body"><dl class="kv">
            <dt>${esc(t("result.transaction"))}</dt><dd class="mono" data-out="tx">${link(txUrl(out.txHash), out.txHash)}</dd>
            <dt>${esc(t("result.uid"))}</dt><dd class="mono" data-out="uid">${out.uid ?? esc(t("result.uidMissing"))}</dd>
            <dt>${esc(t("result.gasFee"))}</dt><dd data-out="fee">${out.gasUsed} gas ／ ${formatEther(out.fee)} TEST42</dd>
          </dl></div></details>
        </div>
      </div>`;
}

/** 署名モードの完了パネル（発行・取り消しで共用）。オンチェーン由来の値（イベント名・UID・アドレス）は翻訳しない。 */
function renderSignedPanel(m: SignedModel): string {
  const issue = m.kind === "issue";
  const json = payloads.get(m.key)?.json ?? "";
  const summaryHtml = issue
    ? `${t("signed.summaryRecipient", { recipient: renderAddress(m.recipient!) })} · ${esc(t("signed.summaryExpiration", { expiration: expirySummary(m.expirationTime ?? 0n) }))}`
    : esc(t("signed.summaryTarget", { name: m.targetName ?? m.targetUid ?? "" }));
  const techKv = `<dt>${esc(t(issue ? "signed.signerIssue" : "signed.signerRevoke"))}</dt><dd class="mono">${esc(m.signer)}${esc(t("signed.recoveredMatch"))}</dd>
          ${issue ? "" : `<dt>${esc(t("result.targetUid"))}</dt><dd class="mono">${m.targetUid}</dd>`}
          <dt>${esc(t("signed.signatureDeadline"))}</dt><dd>${esc(fmtTime(m.deadline))} (deadline=${m.deadline})</dd>
          <dt>EIP-712 digest</dt><dd class="mono">${m.digest}</dd>`;
  return `
    <div data-result="${issue ? "attest-signed" : "revoke-signed"}">
      <div class="result-hero">${icon("i-info", "big info")}<div><h3>${esc(t(issue ? "signed.titleIssue" : "signed.titleRevoke"))}</h3>
        <p class="hint" style="margin:0">${esc(t("signed.lead"))}</p></div></div>
      <p class="hint" style="margin:8px 0 0">${summaryHtml}</p>
      <ol style="margin:var(--sp-4) 0 0;padding-left:1.4em;font-size:var(--fs-sm)">
        <li>${esc(t("signed.step1"))}</li>
        <li>${esc(t("signed.step2"))}</li>
        <li>${esc(t(issue ? "signed.step3Issue" : "signed.step3Revoke"))}</li>
      </ol>
      ${renderNotice("info", t("signed.deadlineTitle", { time: fmtTime(m.deadline) }), esc(t("signed.deadlineBody")))}
      <div class="actions">
        <button class="btn primary" type="button" data-download="${m.key}">${esc(t("signed.download"))}</button>
        <button class="btn" type="button" data-copy="${m.key}">${esc(t("common.copy"))}</button>
      </div>
      <details class="tech"><summary>${esc(t("signed.techSummary"))}</summary><div class="body">
        <p class="hint">${t("signed.operatorNote")}</p>
        <dl class="kv" style="margin-bottom:8px">${techKv}</dl>
        <pre class="json" data-payload-json="${m.key}">${esc(json)}</pre>
      </div></details>
    </div>`;
}

type FieldName = "event" | "category" | "recipient" | "exp";
/** フィールドのエラー表示を state（コード）と DOM の両方に反映する。err=null で解除。 */
function applyField(name: FieldKey, err: FieldErr | null) {
  if (err) state.fieldErrors[name] = err;
  else delete state.fieldErrors[name];
  const el = document.querySelector<HTMLElement>(`.field[data-field="${name}"]`);
  if (!el) return;
  el.setAttribute("data-invalid", err ? "true" : "false");
  const m = el.querySelector(".field-msg .msg");
  if (m) m.textContent = err ? `✕ ${t(err.key, err.vars)}` : fieldHint(name);
  const input = el.querySelector("input,textarea");
  if (input) {
    if (err) input.setAttribute("aria-invalid", "true");
    else input.removeAttribute("aria-invalid");
  }
}

function validateIssue(f: BadgeData & { recipient: string }): {
  errors: Partial<Record<FieldName, FieldErr>>;
  recipient?: Address;
  expirationTime?: bigint;
} {
  const errors: Partial<Record<FieldName, FieldErr>> = {};
  if (!f.eventName.trim()) errors.event = { key: "issue.errEventRequired" };
  if (!f.category.trim()) errors.category = { key: "issue.errCategoryRequired" };
  if (!isAddress(f.recipient.trim(), { strict: false })) errors.recipient = { key: "issue.errAddressInvalid" };
  let expirationTime: bigint | undefined;
  const { preset, custom } = state.issue;
  if (preset === "custom" && custom.trim() === "") errors.exp = { key: "expiry.errCustomEmpty" };
  else {
    const r = parseExpiration(expiryInputFromPreset(preset, custom), nowSec());
    if (!r.ok) errors.exp = expiryErr(r.code);
    else expirationTime = r.expirationTime;
  }
  return { errors, recipient: errors.recipient ? undefined : getAddress(f.recipient.trim()), expirationTime };
}

/** 入力を読み取り、検証し、エラーは該当フィールドに出す。通れば値を返す。 */
function collectIssue(): { f: BadgeData; recipient: Address; expirationTime: bigint } | null {
  readIssueForm();
  const f = { eventName: issueForm.eventName, category: issueForm.category, description: issueForm.description, recipient: issueForm.recipient };
  const v = validateIssue(f);
  applyField("event", v.errors.event ?? null);
  applyField("category", v.errors.category ?? null);
  applyField("recipient", v.errors.recipient ?? null);
  if (v.errors.exp) state.fieldErrors.exp = v.errors.exp;
  else delete state.fieldErrors.exp;
  updateExpMsg();
  const order: [FieldName, string][] = [["event", "f-event"], ["category", "f-category"], ["recipient", "f-recipient"], ["exp", state.issue.preset === "custom" ? "f-exp" : "exp-" + state.issue.preset]];
  const first = order.find(([k]) => v.errors[k]);
  if (first) {
    $(first[1])?.focus();
    return null;
  }
  return {
    f: { eventName: f.eventName.trim(), category: f.category.trim(), description: f.description.trim() },
    recipient: v.recipient!,
    expirationTime: v.expirationTime!,
  };
}

async function refreshBalance(autoMode = true) {
  if (!state.account) {
    state.balance = null;
    return;
  }
  try {
    state.balance = await publicClient.getBalance({ address: state.account });
  } catch {
    state.balance = null;
  }
  // 残高 0 なら署名モードを自動選択（ユーザーが手で選んだ後は上書きしない）
  if (autoMode && state.balance === 0n && !state.modeTouched) state.mode = "B";
}

let watching: EthereumProvider | null = null;
async function doConnect() {
  state.connecting = true;
  state.connectError = null;
  renderChrome();
  try {
    const r = await connectWallet();
    state.account = r.address;
    state.walletClient = r.walletClient;
    state.provider = r.provider;
    state.walletChainId = await currentChainId(r.provider);
    await refreshBalance();
    if (watching !== r.provider) {
      watching = r.provider;
      watchWallet(r.provider, {
        accounts: (accounts) => {
          state.account = accounts[0] ? (accounts[0] as Address) : null;
          if (!state.account) {
            state.walletClient = null;
            state.balance = null;
          }
          void refreshBalance().then(() => render());
        },
        chain: (hex) => {
          state.walletChainId = Number.parseInt(hex, 16);
          render();
        },
      });
    }
  } catch (err) {
    state.connectError = { kind: "error", err };
  } finally {
    state.connecting = false;
    render();
  }
}

async function requireWallet(): Promise<{ account: Address; walletClient: WalletClient; provider: EthereumProvider }> {
  if (!state.account || !state.walletClient || !state.provider) await doConnect();
  if (!state.account || !state.walletClient || !state.provider) throw new AppError("not-connected", "ウォレットが接続されていません。");
  await ensureChain(state.provider);
  state.walletChainId = await currentChainId(state.provider);
  renderChrome();
  const cid = await publicClient.getChainId();
  if (cid !== TESTNET_CHAIN_ID) throw new AppError("wrong-network", `RPC の chainId が ${cid} です（想定 ${TESTNET_CHAIN_ID}）。`);
  return { account: state.account, walletClient: state.walletClient, provider: state.provider };
}

async function checkSchemaOnchain(): Promise<void> {
  const rec = await publicClient.readContract({ address: SCHEMA_REGISTRY_ADDRESS, abi: schemaRegistryAbi, functionName: "getSchema", args: [BADGE_SCHEMA_UID] });
  state.schemaText = rec.schema;
  try {
    assertExpectedBadgeSchema(rec.schema);
    state.schemaOk = true;
  } catch {
    state.schemaOk = false;
    throw new AppError("schema-mismatch", `オンチェーンのスキーマが想定と異なるため中止します: "${rec.schema}"`);
  }
}

const ATTESTED_TOPIC0 = "0x8bf46bf4cfd674fa735a3d63ec1c9ad4153f033c290341f3a588b75685141b35";
function extractEventUid(logs: readonly { address: string; topics: readonly Hex[]; data: Hex }[], topic0: string): Hex | null {
  for (const l of logs) if (l.address.toLowerCase() === EAS_ADDRESS.toLowerCase() && l.topics[0] === topic0) return l.data;
  return null;
}

async function runDirectAttest() {
  const v = collectIssue();
  if (!v) return;
  state.issue.busy = true;
  syncIssue();
  let idx = 0;
  let tx: Hex | undefined;
  const show = (i: number, error = false, err?: unknown) => {
    idx = i;
    setIssueOut({ kind: "progress", flow: "issue-direct", active: i, error, txHash: tx, err });
  };
  show(0);
  try {
    const { account, walletClient } = await requireWallet();
    await checkSchemaOnchain();
    await refreshBalance(false);
    if (state.balance === 0n) throw new AppError("insufficient-funds", "insufficient funds: このウォレットのガス代（TEST42）が 0 です。");
    const data = encodeBadgeData(v.f);
    const request = { schema: BADGE_SCHEMA_UID, data: { recipient: v.recipient, expirationTime: v.expirationTime, revocable: true, refUID: ZERO_BYTES32, data, value: 0n } } as const;
    const { request: simReq } = await publicClient.simulateContract({ account, address: EAS_ADDRESS, abi: easAbi, functionName: "attest", args: [request] });
    show(1);
    const hash = await walletClient.writeContract(simReq);
    tx = hash;
    show(2);
    const receipt = await publicClient.waitForTransactionReceipt({ hash });
    show(3);
    if (receipt.status !== "success") throw new AppError("tx-failed", `トランザクションが失敗しました: ${hash}`);
    const uid = extractEventUid(receipt.logs, ATTESTED_TOPIC0);
    const fee = receipt.gasUsed * receipt.effectiveGasPrice;
    state.issue.ack = false; // 連続発行でも毎回確認する
    const ack = $("chk-ack") as HTMLInputElement | null;
    if (ack) ack.checked = false;
    setIssueOut({ kind: "issued", recipient: v.recipient, expirationTime: v.expirationTime, issuer: account, txHash: hash, uid, gasUsed: receipt.gasUsed, fee });
    void refreshBalance();
  } catch (err) {
    show(idx, true, err);
  } finally {
    state.issue.busy = false;
    syncIssue();
  }
}

async function runSignDelegated() {
  const v = collectIssue();
  if (!v) return;
  state.issue.busy = true;
  syncIssue();
  let idx = 0;
  const show = (i: number, error = false, err?: unknown) => {
    idx = i;
    setIssueOut({ kind: "progress", flow: "issue-signed", active: i, error, err });
  };
  show(0);
  try {
    const { account, provider } = await requireWallet();
    await checkSchemaOnchain();
    const pd = await readProxyDomain(publicClient);
    state.proxyDomain = pd.domain;
    if (!pd.typeHashMatches) throw new Error("EIP712Proxy の Attest typehash が想定と一致しません。");
    if (pd.domain.chainId !== TESTNET_CHAIN_ID) throw new AppError("wrong-network", `proxy ドメインの chainId が ${pd.domain.chainId} です。`);
    const block = await publicClient.getBlock();
    const deadline = block.timestamp + BigInt(state.deadlineDays) * 86_400n;
    const message: ProxyAttestMessage = {
      attester: account,
      schema: BADGE_SCHEMA_UID,
      recipient: v.recipient,
      expirationTime: v.expirationTime,
      revocable: true,
      refUID: ZERO_BYTES32,
      data: encodeBadgeData(v.f),
      value: 0n,
      deadline,
    };
    const typed = proxyAttestTypedData(pd.domain, message);
    show(1);
    const signature = await signTypedDataV4(provider, account, typed);
    const recovered = await recoverProxyAttestSigner(pd.domain, message, signature);
    if (recovered.toLowerCase() !== account.toLowerCase()) throw new Error(`署名の復元アドレス ${recovered} が接続ウォレット ${account} と一致しません。`);
    show(2);
    const payload = buildPayload({ domain: pd.domain, message, signature, badge: v.f });
    const json = JSON.stringify(payload, null, 2);
    payloads.set("issue", { json, filename: `eas-badge-payload-${Date.now()}.json` });
    state.issue.ack = false;
    const ack = $("chk-ack") as HTMLInputElement | null;
    if (ack) ack.checked = false;
    setIssueOut({
      kind: "signed",
      signed: { kind: "issue", key: "issue", deadline, signer: account, digest: hashProxyAttest(pd.domain, message), recipient: v.recipient, expirationTime: v.expirationTime },
    });
  } catch (err) {
    show(idx, true, err);
  } finally {
    state.issue.busy = false;
    syncIssue();
  }
}

async function runIssue() {
  if (state.issue.busy) return;
  if (!state.account || !state.walletClient) {
    // 押すと接続→続行
    if (!hasProvider()) return;
    const before = state.mode;
    await doConnect();
    if (!state.account) return;
    if (state.mode !== before) return; // 残高 0 で署名モードに自動切替した場合は、おすすめを見てもらってから実行する
  }
  if (wrongNetwork() && state.provider) {
    try {
      await ensureChain(state.provider);
      state.walletChainId = await currentChainId(state.provider);
      render();
    } catch {
      /* requireWallet 側でエラー表示 */
    }
  }
  if (state.mode === "A") await runDirectAttest();
  else await runSignDelegated();
}


// ================================================================ 閲覧

function renderView(): string {
  return `
    <section class="card" aria-labelledby="h-view">
      <h2 id="h-view">${esc(t("view.title"))}</h2>
      <p class="lead">${esc(t("view.lead"))}</p>
      ${renderField({ id: "v-address", field: "vaddr", label: t("view.addressLabel"), full: true, invalid: fieldInvalid("vaddr"), control: `<input id="v-address" type="text" class="mono" value="${esc(state.view.address)}" placeholder="0x…" autocomplete="off" spellcheck="false" />` })}
      <div class="actions">
        <button class="btn primary" type="button" id="btn-search">${esc(t("view.search"))}</button>
        ${state.account ? `<button class="btn ghost" type="button" id="btn-self">${esc(t("view.useMyAddress"))}</button>` : ""}
      </div>
      <div id="view-result" aria-live="polite">${renderViewResult()}</div>
    </section>`;
}

function renderViewNotice(n: ViewNotice | null): string {
  if (!n) return "";
  return renderNotice(
    "ok",
    t("result.revokedTitle"),
    `Tx: ${txLinkHtml(n.txHash)}
        <details class="tech"><summary>${esc(t("result.techTxUidGas"))}</summary><div class="body"><dl class="kv">
          <dt>${esc(t("result.transaction"))}</dt><dd class="mono" data-out="tx">${link(txUrl(n.txHash), n.txHash)}</dd>
          <dt>${esc(t("result.targetUid"))}</dt><dd class="mono" data-out="uid">${n.uid}</dd>
          <dt>${esc(t("result.gasFee"))}</dt><dd data-out="fee">${n.gasUsed} gas ／ ${formatEther(n.fee)} TEST42</dd>
        </dl></div></details>`,
    `data-result="revoke-direct"`,
  );
}

function renderViewResult(): string {
  const v = state.view;
  const h = renderViewNotice(v.notice);
  if (v.searching) {
    return `${h}<div class="badge-list" aria-busy="true"><div class="skeleton"></div><div class="skeleton"></div><div class="skeleton"></div></div>`;
  }
  if (v.error) {
    return `${h}${renderErrorNotice(v.error)}<div class="actions"><button class="btn" type="button" data-action="retry-search">${esc(t("view.retry"))}</button></div>`;
  }
  if (!v.searched) return h;
  if (v.badges.length === 0) {
    return `${h}${renderNotice("info", t("view.notFoundTitle"), esc(t("view.notFoundBody")))}`;
  }
  const c = countByStatus(v.badges);
  const keys: [FilterKey, string][] = [["all", t("view.filterAll")], ["valid", t("status.valid")], ["expired", t("status.expired")], ["revoked", t("status.revoked")]];
  const shown = v.filter === "all" ? v.badges : v.badges.filter((b) => b.status === v.filter);
  const connectHint =
    !state.account && v.badges.some((b) => b.status !== "revoked" && b.revocable)
      ? `<p class="hint">${esc(t("view.connectToRevokeHint"))} <button class="btn small ghost" type="button" data-action="connect">${esc(t("wallet.connect"))}</button></p>`
      : "";
  return `${h}
    <p class="lead" style="margin:var(--sp-5) 0 0" data-count="${c.all}">${esc(tp("view.summary", c.all, { valid: c.valid, expired: c.expired, revoked: c.revoked }))}</p>
    <div class="filters" role="group" aria-label="${esc(t("view.filterLabel"))}">${keys
      .map(([k, l]) => `<button type="button" data-filter="${k}" aria-pressed="${v.filter === k}">${esc(l)}<span class="n">${c[k]}</span></button>`)
      .join("")}</div>
    ${connectHint}
    ${shown.length === 0 ? `<p class="hint">${esc(t("view.noneInFilter"))}</p>` : `<div class="badge-list">${shown.map((b) => renderBadgeCard(b, { account: state.account })).join("")}</div>`}`;
}

function updateView() {
  const el = $("view-result");
  if (el) el.innerHTML = renderViewResult();
  syncView();
}

function syncView() {
  const btn = $("btn-search") as HTMLButtonElement | null;
  if (btn) {
    btn.disabled = state.view.searching;
    btn.innerHTML = state.view.searching ? `<span class="spin" aria-hidden="true"></span>${esc(t("view.searching"))}` : esc(t("view.search"));
  }
  const src = $("view-source");
  if (src) src.textContent = viewSourceText();
}

async function doSearch(keepNotice = false) {
  const v = state.view;
  v.address = fieldVal("v-address").trim() || v.address;
  if (!keepNotice) v.notice = null;
  if (!isAddress(v.address, { strict: false })) {
    applyField("vaddr", { key: "issue.errAddressInvalid" });
    $("v-address")?.focus();
    return;
  }
  applyField("vaddr", null);
  const addr = getAddress(v.address);
  v.searching = true;
  v.error = null;
  updateView();
  try {
    const { badges, source, fallbackReason } = await loadBadges(addr, publicClient);
    v.badges = badges;
    v.searched = true;
    v.source = source === "blockscout" ? { kind: "blockscout" } : { kind: "rpc", reason: fallbackReason || undefined };
    history.replaceState(null, "", `#/view/${addr}`);
  } catch (err) {
    v.badges = [];
    v.searched = false;
    v.error = err;
  }
  v.searching = false;
  updateView();
}

// ---------------------------------------------------------------- 取り消し（ダイアログ）
// ダイアログの中身も state.rv（モデル）から描画する。言語を切り替えても paintRevoke() で作り直せる。

const dlgFrame = (body: string, foot: string) =>
  `<div class="modal-head"><h2 id="dlg-t">${esc(t("revoke.progressTitle"))}</h2></div><div class="modal-body">${body}</div><div class="modal-foot">${foot}</div>`;
const closeBtn = () => `<button class="btn" type="button" id="btn-revoke-close">${esc(t("common.close"))}</button>`;

function revokeTargetBadge(uid: Hex): Badge | undefined {
  return state.view.badges.find((b) => b.uid === uid);
}

function confirmHtml(b: Badge): string {
  const signed = b.delegatedViaProxy;
  const zeroGas = !signed && state.balance === 0n;
  const d = b.data;
  return `
    <div class="modal-head"><h2 id="dlg-t">${esc(t("revoke.dialogTitle"))}</h2></div>
    <div class="modal-body">
      <div class="target-box"><strong lang="">${esc(d?.eventName ?? t("card.undecodable"))}</strong>${d ? `<span lang="">（${esc(d.category)}）</span>` : ""}<br><span class="hint">${esc(t("revoke.targetRecipient", { recipient: short(b.recipient) }))} ／ ${esc(t("revoke.targetIssued", { time: fmtTime(b.time) }))}</span></div>
      ${renderNotice("danger", t("revoke.irreversibleTitle"), esc(t("revoke.irreversibleBody")))}
      <p class="hint" id="rv-method">${t(signed ? "revoke.howSigned" : "revoke.howDirect")}</p>
      ${zeroGas ? `<p class="hint">${esc(t("revoke.zeroGasHint"))}</p>` : ""}
      ${signed ? renderDeadlineSelect({ id: "sel-deadline-r", days: state.deadlineDays }) : ""}
    </div>
    <div class="modal-foot">
      <button class="btn" type="button" autofocus id="btn-revoke-cancel">${esc(t("common.cancel"))}</button>
      <button class="btn danger-solid" type="button" id="btn-revoke-exec">${esc(t("revoke.execute"))}</button>
    </div>`;
}

function revokeDialogHtml(rv: RevokeModel): string {
  if (rv.phase === "confirm") {
    const b = revokeTargetBadge(rv.uid);
    return b ? confirmHtml(b) : "";
  }
  if (rv.phase === "done") return dlgFrame(renderSignedPanel(rv.signed), closeBtn());
  const body = renderTxProgress(flowSteps(rv.flow, rv.active, rv.phase === "error", rv.txHash ? txLinkHtml(rv.txHash) : undefined)) + (rv.err ? renderErrorNotice(rv.err) : "");
  return dlgFrame(body, rv.phase === "error" ? closeBtn() : "");
}

function paintRevoke() {
  const rv = state.rv;
  const inner = $("dlg-inner");
  if (!rv || !inner) return;
  inner.innerHTML = revokeDialogHtml(rv);
}

function openRevoke(uid: Hex) {
  const b = revokeTargetBadge(uid);
  if (!b) return;
  state.rv = { uid, phase: "confirm" };
  modalRoot.innerHTML = `<dialog class="modal" id="dlg-revoke" aria-labelledby="dlg-t"><div id="dlg-inner"></div></dialog>`;
  const dlg = $("dlg-revoke") as HTMLDialogElement;
  dlg.addEventListener("cancel", (e) => {
    if (state.rv?.phase === "progress") e.preventDefault(); // 処理中は閉じさせない
  });
  dlg.addEventListener("close", () => {
    const u = state.rv?.uid;
    modalRoot.innerHTML = "";
    state.rv = null;
    const back = (u && document.querySelector<HTMLElement>(`[data-revoke-open="${u}"]`)) || $("v-address");
    back?.focus();
  });
  paintRevoke();
  dlg.showModal();
}

function closeRevoke() {
  ($("dlg-revoke") as HTMLDialogElement | null)?.close();
}

function setRevoke(rv: RevokeModel, focusId?: string) {
  if (!state.rv) return;
  state.rv = rv;
  paintRevoke();
  if (focusId) $(focusId)?.focus();
}

async function runRevoke() {
  const rv = state.rv;
  if (!rv) return;
  const b = revokeTargetBadge(rv.uid);
  if (!b) return;
  const uid = rv.uid;
  const signed = b.delegatedViaProxy;
  const flow: "revoke-direct" | "revoke-signed" = signed ? "revoke-signed" : "revoke-direct";
  const sel = $("sel-deadline-r") as HTMLSelectElement | null;
  if (sel) state.deadlineDays = Number(sel.value) || state.deadlineDays;
  let idx = 0;
  let tx: Hex | undefined;
  const show = (i: number, error = false, err?: unknown) => {
    idx = i;
    setRevoke({ uid, phase: error ? "error" : "progress", flow, active: i, txHash: tx, err });
  };
  show(0);
  try {
    const { account, walletClient, provider } = await requireWallet();
    await checkSchemaOnchain();
    const att = await publicClient.readContract({ address: EAS_ADDRESS, abi: easAbi, functionName: "getAttestation", args: [uid] });
    if (att.revocationTime !== 0n) throw new AppError("already-revoked", "すでに取り消し済みです。");
    if (!signed) {
      // ---- 直接取り消し（EAS.revoke）
      if (att.attester.toLowerCase() !== account.toLowerCase()) {
        throw new AppError("not-issuer", `この UID の発行者（EAS 上の attester）は ${att.attester} です。接続中のウォレット ${account} では取り消せません。`);
      }
      await refreshBalance(false);
      if (state.balance === 0n) throw new AppError("insufficient-funds", "insufficient funds: このウォレットのガス代（TEST42）が 0 です。");
      const { request } = await publicClient.simulateContract({ account, address: EAS_ADDRESS, abi: easAbi, functionName: "revoke", args: [{ schema: BADGE_SCHEMA_UID, data: { uid, value: 0n } }] });
      show(1);
      const hash = await walletClient.writeContract(request);
      tx = hash;
      show(2);
      const receipt = await publicClient.waitForTransactionReceipt({ hash });
      show(3);
      if (receipt.status !== "success") throw new AppError("tx-failed", `トランザクションが失敗しました: ${hash}`);
      const fee = receipt.gasUsed * receipt.effectiveGasPrice;
      state.view.notice = { kind: "revoked-direct", txHash: hash, uid, gasUsed: receipt.gasUsed, fee };
      closeRevoke();
      void refreshBalance();
      await doSearch(true);
      return;
    }
    // ---- 署名のみの取り消し（EIP712Proxy.revokeByDelegation を運営が送信）
    const pd = await readProxyDomain(publicClient);
    state.proxyDomain = pd.domain;
    const revokeHash = await publicClient.readContract({ address: EIP712_PROXY_ADDRESS, abi: proxyAbi, functionName: "getRevokeTypeHash" });
    if (revokeHash.toLowerCase() !== computeProxyRevokeTypeHash().toLowerCase()) throw new Error("EIP712Proxy の Revoke typehash が想定と一致しません。");
    const original = await publicClient.readContract({ address: EIP712_PROXY_ADDRESS, abi: proxyAbi, functionName: "getAttester", args: [uid] });
    if (original.toLowerCase() !== account.toLowerCase()) throw new AppError("not-issuer", `元の発行者は ${original} です。接続中のウォレット ${account} では署名しても取り消せません。`);
    const block = await publicClient.getBlock();
    const deadline = block.timestamp + BigInt(state.deadlineDays) * 86_400n;
    const message: ProxyRevokeMessage = { revoker: account, schema: BADGE_SCHEMA_UID, uid, value: 0n, deadline };
    const typed = proxyRevokeTypedData(pd.domain, message);
    show(1);
    const signature = await signTypedDataV4(provider, account, typed);
    const recovered = await recoverProxyRevokeSigner(pd.domain, message, signature);
    if (recovered.toLowerCase() !== account.toLowerCase()) throw new Error(`署名の復元アドレス ${recovered} が接続ウォレット ${account} と一致しません。`);
    show(2);
    const payload = buildRevokePayload({ domain: pd.domain, message, signature });
    const json = JSON.stringify(payload, null, 2);
    const key = `revoke-${uid}`;
    payloads.set(key, { json, filename: `eas-badge-revoke-${uid.slice(2, 10)}-${Date.now()}.json` });
    setRevoke(
      { uid, phase: "done", signed: { kind: "revoke", key, deadline, signer: account, digest: hashProxyRevoke(pd.domain, message), targetName: b.data?.eventName, targetUid: uid } },
      "btn-revoke-close",
    );
  } catch (err) {
    show(idx, true, err);
    $("btn-revoke-close")?.focus();
    if (err instanceof AppError && err.code === "already-revoked") void doSearch(true);
  }
}

// ================================================================ 共通操作（イベント委譲）

async function copyText(text: string): Promise<boolean> {
  try {
    await navigator.clipboard.writeText(text);
    return true;
  } catch {
    try {
      const ta = document.createElement("textarea");
      ta.value = text;
      ta.style.position = "fixed";
      ta.style.opacity = "0";
      document.body.appendChild(ta);
      ta.select();
      const ok = document.execCommand("copy");
      ta.remove();
      return ok;
    } catch {
      return false;
    }
  }
}

/** スクリーンリーダー向けの通知（#sr-live）。数秒で消す。 */
function announce(msg: string, ms = 2000) {
  const live = $("sr-live");
  if (!live) return;
  live.textContent = msg;
  setTimeout(() => {
    if (live.textContent === msg) live.textContent = "";
  }, ms);
}

function flashCopied(btn: HTMLElement, ok: boolean) {
  const prev = btn.innerHTML;
  if (btn.classList.contains("copy-btn")) btn.innerHTML = icon("i-check");
  else btn.textContent = ok ? t("common.copied") : t("common.copyFailed");
  announce(ok ? t("common.copied") : t("common.copyFailedShort"));
  setTimeout(() => {
    btn.innerHTML = prev;
  }, 2000);
}

function selectTab(tabName: "issue" | "view") {
  readIssueForm();
  if ($("v-address")) state.view.address = fieldVal("v-address");
  state.tab = tabName;
  history.replaceState(null, "", tabName === "view" ? "#/view" : "#/issue");
  render();
}

document.addEventListener("click", (ev) => {
  const target = ev.target as HTMLElement;
  const closest = <T extends HTMLElement = HTMLElement>(sel: string) => target.closest<T>(sel);

  const tab = closest("[data-tab]");
  if (tab) return selectTab(tab.dataset.tab === "view" ? "view" : "issue");

  if (closest("#btn-connect")) return void doConnect();

  const cp = closest("[data-copy-text]");
  if (cp) return void copyText(cp.dataset.copyText ?? "").then((ok) => flashCopied(cp, ok));

  const pcopy = closest("[data-copy]");
  if (pcopy) {
    const p = payloads.get(pcopy.dataset.copy ?? "");
    if (p) void copyText(p.json).then((ok) => {
      flashCopied(pcopy, ok);
      if (!ok) {
        const pre = document.querySelector<HTMLElement>(`[data-payload-json="${pcopy.dataset.copy}"]`);
        pre?.closest("details")?.setAttribute("open", "");
        if (pre) window.getSelection()?.selectAllChildren(pre);
      }
    });
    return;
  }
  const pdl = closest("[data-download]");
  if (pdl) {
    const p = payloads.get(pdl.dataset.download ?? "");
    if (p) {
      const a = document.createElement("a");
      a.href = URL.createObjectURL(new Blob([p.json], { type: "application/json" }));
      a.download = p.filename;
      a.click();
      URL.revokeObjectURL(a.href);
    }
    return;
  }

  if (closest("[data-run-issue]")) return void runIssue();
  if (closest("#btn-search")) return void doSearch();
  if (closest("#btn-self") && state.account) {
    state.view.address = state.account;
    const i = $("v-address") as HTMLInputElement | null;
    if (i) i.value = state.account;
    return void doSearch();
  }
  const flt = closest("[data-filter]");
  if (flt) {
    state.view.filter = (flt.dataset.filter as FilterKey) ?? "all";
    updateView();
    document.querySelector<HTMLElement>(`[data-filter="${state.view.filter}"]`)?.focus();
    return;
  }
  const open = closest("[data-revoke-open]");
  if (open) return openRevoke(open.dataset.revokeOpen as Hex);
  if (closest("#btn-revoke-cancel") || closest("#btn-revoke-close")) return closeRevoke();
  if (closest("#btn-revoke-exec")) return void runRevoke();

  const act = closest("[data-action]");
  if (act) {
    switch (act.dataset.action) {
      case "switch-mode":
        state.mode = "B";
        state.modeTouched = true;
        readIssueForm();
        return render("mode-b");
      case "switch-network":
        if (state.provider) {
          void ensureChain(state.provider)
            .then(async () => {
              state.walletChainId = await currentChainId(state.provider!);
              state.connectError = null;
              render();
            })
            .catch((e) => {
              state.connectError = classifyError(e) === "wallet-rejected" ? { kind: "switch-cancelled" } : { kind: "error", err: e };
              renderChrome();
            });
        }
        return;
      case "connect":
        return void doConnect();
      case "retry-search":
        return void doSearch();
      case "view-recipient": {
        state.view.address = act.dataset.addr ?? "";
        state.view.notice = null;
        state.view.searched = false;
        state.tab = "view";
        history.replaceState(null, "", "#/view");
        render();
        return void doSearch();
      }
      case "issue-again":
        issueForm.recipient = "";
        setIssueOut(null);
        render("f-recipient");
        return;
    }
  }
});

document.addEventListener("change", (ev) => {
  const el = ev.target as HTMLInputElement;
  if (el.name === "lang") {
    // 言語の切り替え。ユーザーが選んだときだけ localStorage に保存する（persist=true）。
    setLang(el.value as Lang, true);
    return;
  }
  if (el.name === "mode") {
    readIssueForm();
    state.mode = el.value === "B" ? "B" : "A";
    state.modeTouched = true;
    return render(el.id);
  }
  if (el.name === "exp") {
    readIssueForm();
    state.issue.preset = el.value as ExpiryPreset;
    delete state.fieldErrors.exp;
    return render(el.id);
  }
  if (el.id === "chk-ack") {
    state.issue.ack = el.checked;
    return syncIssue();
  }
  if (el.id === "sel-deadline" || el.id === "sel-deadline-r") state.deadlineDays = Number(el.value) || 3;
});

document.addEventListener("input", (ev) => {
  const el = ev.target as HTMLInputElement;
  if (el.id === "f-event" || el.id === "f-desc") {
    const c = document.querySelector(`[data-counter-for="${el.id}"]`);
    if (c) c.textContent = `${el.value.length}/${el.id === "f-event" ? 200 : 1000}`;
  }
  if (el.id === "f-exp") {
    state.issue.custom = el.value;
    delete state.fieldErrors.exp;
    updateExpMsg();
  }
  if (el.id === "v-address") state.view.address = el.value;
});

// 検証は blur 時と実行時（入力中に赤くしない）
document.addEventListener("focusout", (ev) => {
  const el = ev.target as HTMLInputElement;
  if (el.id === "f-event") applyField("event", el.value.trim() ? null : { key: "issue.errEventRequired" });
  else if (el.id === "f-category") applyField("category", el.value.trim() ? null : { key: "issue.errCategoryRequired" });
  else if (el.id === "f-recipient") {
    const v = el.value.trim();
    if (!v) return;
    if (!isAddress(v, { strict: false })) {
      state.fieldWarn.recipient = false;
      applyField("recipient", { key: "issue.errAddressInvalid" });
    } else {
      const mixed = v !== v.toLowerCase() && v.slice(2) !== v.slice(2).toUpperCase();
      state.fieldWarn.recipient = mixed && !isAddress(v, { strict: true });
      applyField("recipient", null);
    }
  }
});

document.addEventListener("keydown", (ev) => {
  const el = ev.target as HTMLElement;
  if (el.id === "v-address" && (ev as KeyboardEvent).key === "Enter") return void doSearch();
  if (el.matches?.("[data-tab]")) {
    const k = (ev as KeyboardEvent).key;
    if (k === "ArrowLeft" || k === "ArrowRight") {
      selectTab(state.tab === "issue" ? "view" : "issue");
      $(`tab-${state.tab}`)?.focus();
    }
  }
});

// <details> の開閉は bubble しないので capture で拾う（技術情報の開閉を render() 後も保つ）
document.addEventListener(
  "toggle",
  (ev) => {
    const el = ev.target as HTMLElement;
    if (el.id === "tech") state.techOpen = (el as HTMLDetailsElement).open;
  },
  true,
);

function routeFromHash() {
  const h = location.hash;
  const tabName = h.startsWith("#/view") ? "view" : "issue";
  const m = h.match(/^#\/view\/(0x[0-9a-fA-F]{40})$/);
  return { tab: tabName as "issue" | "view", addr: m ? m[1] : null };
}

window.addEventListener("hashchange", () => {
  const r = routeFromHash();
  if (r.tab !== state.tab) {
    state.tab = r.tab;
    render();
  }
});

// ================================================================ 言語の切り替え
// 全体を描画し直す（結果パネルもモデルから作り直すので、すべて新しい言語になる）。
// フォーカスは選んだラジオに戻す（矢印キーで続けて切り替えられるように）。

onLangChange((lang) => {
  render(`lang-${lang}`);
  if (state.rv) {
    paintRevoke();
    const dlg = $("dlg-revoke") as HTMLDialogElement | null;
    if (dlg) dlg.setAttribute("aria-labelledby", "dlg-t");
  }
  // 技術情報は render() に含まれる。#sr-live には新しい言語で通知する
  announce(t("lang.changed"));
});

// 他のタブで言語が変わったとき（保存されたときだけ発火）
window.addEventListener("storage", (ev) => {
  if (ev.key === "eas42.lang" && (ev.newValue === "ja" || ev.newValue === "en" || ev.newValue === "es")) setLang(ev.newValue, false);
});

// ================================================================ 起動

applyDocumentLang();
document.body.insertAdjacentHTML("afterbegin", ICON_SPRITE);

(async () => {
  const r = routeFromHash();
  if (r.addr) state.view.address = r.addr;
  render();
  if (r.tab === "view" && r.addr) void doSearch();
  try {
    await checkSchemaOnchain();
  } catch {
    /* schemaOk=false */
  }
  try {
    state.proxyDomain = (await readProxyDomain(publicClient)).domain;
  } catch {
    /* ignore */
  }
  const p = getProvider();
  if (p) {
    try {
      const accounts = (await p.request({ method: "eth_accounts" })) as string[];
      if (accounts?.length) {
        // 既に許可済みなら表示だけ更新（接続要求はしない）。walletClient は接続時に作る。
        state.provider = p;
        state.account = accounts[0] as Address;
        state.walletChainId = await currentChainId(p);
        await refreshBalance();
      }
    } catch {
      /* ignore */
    }
  }
  renderChrome();
  const tech = $("tech");
  if (tech) tech.outerHTML = renderTech();
  if (state.tab === "issue") syncIssue();
  const mode = $("mode-a");
  if (mode && state.tab === "issue") {
    // 残高 0 での署名モード自動選択はフォーム側にも反映する
    const wantB = state.mode === "B";
    if (wantB !== !!($("mode-b") as HTMLInputElement | null)?.checked) {
      readIssueForm();
      render();
    }
  }
})();
