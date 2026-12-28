import "./style.css";
import { decodeEventLog, formatEther, getAddress, isAddress, zeroHash, type Address, type Hex, type PublicClient, type WalletClient } from "viem";
import {
  BADGE_SCHEMA_STRING,
  BADGE_SCHEMA_UID,
  EAS_ADDRESS,
  EIP712_PROXY_ADDRESS,
  EXPLORER_URL,
  NATIVE_SYMBOL,
  IS_MAINNET,
  OWNERLESS_POOL_ADDRESS,
  SCHEMA_REGISTRY_ADDRESS,
  GAS_FISH_SCHEMA_STRING,
  SUPPORTER_SCHEMA_STRING,
  SUPPORTER_SCHEMA_UID,
  CHAIN_ID,
  addressUrl,
  getGasFishRelayAddress,
  getGasFishSchemaUid,
  setRuntimeGasFishOverride,
  appChain,
  txUrl,
} from "./chain";
import {
  DEFAULT_GAS_FISH_MIN_WEI,
  DEFAULT_GAS_FISH_PRESET,
  GAS_FISH_PRESETS,
  GAS_FISH_TARGET_LABELS,
  OWNERLESS_GAS_FISH_RELAY_ABI,
  TARGET_BURNS,
  TARGET_INTERNAL,
  decodeGasFishContributedLog,
  fetchContributorStats,
  fetchGasFishConfig,
  gasFishTargetLabel,
  isMainnetOfficialTargetAddress,
  parseGasFishInput,
  parseRouteFromHash,
  parseTabAttr,
  tabToHash,
  type AppTab,
  type GasFishContractConfig,
  type GasFishTargetId,
} from "./gasFish";
import { easAbi, proxyAbi, schemaRegistryAbi } from "./abi";
import { connectWallet, currentChainId, ensureChain, getProvider, signTypedDataV4, watchWallet, type EthereumProvider } from "./wallet";
import { assertExpectedBadgeSchema, encodeBadgeData, type BadgeData } from "./schema";
import {
  ZERO_BYTES32,
  buildBatchPayload,
  buildPayload,
  buildRevokePayload,
  computeProxyRevokeTypeHash,
  hashProxyAttest,
  hashProxyRevoke,
  proxyAttestTypedData,
  proxyRevokeTypedData,
  recoverProxyAttestSigner,
  splitSignature,
  recoverProxyRevokeSigner,
  type ProxyAttestMessage,
  type ProxyDomain,
  type ProxyRevokeMessage,
} from "./eip712";
import { buildResultsCsv, CSV_BOM, extractAttestedUids, maxBatchFor, parseBulkInput, type BulkParse } from "./bulk";
import { MIN_EXPIRY_MARGIN_SEC, expiryInputFromPreset, parseExpiration, type ExpiryErrorCode, type ExpiryPreset } from "./expiry";
import { AppError } from "./errors";
import { applyDocumentLang, fmtShortDate, fmtTime, isLang, onLangChange, renderLangSwitcher, setLang, t, tp, type Lang } from "./i18n";
import { applyTheme, renderThemeSwitch, type Theme } from "./theme";
import { previewExpiry, renderBadgePreview, type PreviewModel } from "./preview";
import { readProxyDomain } from "./proxyDomain";
import { loadBadges, loadIssuedBadges, makePublicClient, type Badge, type PartialBadgeKind } from "./badges";
import { renderCertSkeleton, renderCertificateCard, renderSampleCertificateCard, shortUid } from "./cert";
import { muteBadge, partitionMutedBadges, readMutedBadges, unmuteBadge } from "./mute";
import {
  classifyPoolAvailability,
  DEFAULT_DONATION_PRESET,
  DONATION_PRESETS,
  evaluateBadgeByteCount,
  fetchDonorStats,
  fetchPoolStatus,
  formatJstDateTime,
  formatJstHHMM,
  formatTokenAmount,
  nextTierDelta,
  OWNERLESS_POOL_ABI,
  parseDonationInput,
  POOL_PARAMS,
  relayGasLimitWithHeadroom,
  type PoolState,
} from "./pool";
import {
  evaluateSelfRelayEligibility,
  netCostWei,
  parseAttestationRelayed,
  planSelfRelayFees,
  selfRelayDeadline,
  SELF_RELAY_POOL_ABI,
  type SelfRelayBlockReason,
} from "./selfRelay";
import { mergeIssuedBadges, readIssuedHistory, recordIssuedBadge, type IssuedBadgeItem } from "./history";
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
  renderCopyButton,
  renderBadgeCard,
  renderBulkCheck,
  renderBulkFeedback,
  renderBulkResult,
  renderRecipientModeSeg,
  type BulkResultModel,
  renderDeadlineSelect,
  renderErrorNotice,
  issueActionKeys,
  poolByteLimitBlock,
  renderExpiryField,
  renderField,
  renderModeSelect,
  renderByteCounter,
  renderNotice,
  renderPoolStatusBanner,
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
  kind: "issue" | "revoke" | "bulk";
  key: string;
  deadline: bigint;
  signer: Address;
  digest?: Hex;
  /** bulk: 署名した件数 */
  count?: number;
  recipient?: Address;
  expirationTime?: bigint;
  targetName?: string;
  targetUid?: Hex;
  viaPool?: boolean;
  signedAtSec?: number;
  timedOut?: boolean;
  expired?: boolean;
  badgeData?: BadgeData;
  relayedConfirmed?: { uid: Hex; txHash: Hex; confirmedAtSec: number };
};

type DonateOut =
  | { kind: "signing" }
  | { kind: "submitted"; txHash: Hex }
  | {
      kind: "confirmed";
      txHash: Hex;
      uid: Hex;
      amountWei: bigint;
      tier: number;
      donationCount: number;
      cumulativeWei: bigint;
      gasFeeWei: bigint;
      confirmedAtSec: number;
      donor: Address;
    }
  | { kind: "error"; err: unknown };

type GiveOut =
  | { kind: "signing" }
  | { kind: "submitted"; txHash: Hex }
  | {
      kind: "confirmed";
      txHash: Hex;
      uid: Hex;
      targetId: GasFishTargetId;
      amountWei: bigint;
      contributionCount: number | null;
      cumulativeWei: bigint | null;
      gasFeeWei: bigint;
      confirmedAtSec: number;
      contributor: Address;
    }
  | { kind: "error"; err: unknown };

/** まとめて発行の途中経過（署名の再開に使う）。署名はウォレットで 1 件ずつ行い、完了分をここに溜める。 */
type BulkSession = {
  recipients: Address[];
  badge: BadgeData;
  expirationTime: bigint;
  deadline: bigint;
  domain: ProxyDomain;
  attester: Address;
  items: { message: ProxyAttestMessage; signature: Hex }[];
  /** 署名を始めたときの、有効期限の入力（プリセットと日時）。中断中の表示を署名済みの内容に戻すのに使う。 */
  expiryInput: { preset: ExpiryPreset; custom: string };
};

type BulkIssued = { model: BulkResultModel; badge: BadgeData; expirationTime: bigint; issuer?: Address };

type IssueOut =
  | { kind: "progress"; flow: "issue-direct" | "issue-signed" | "issue-self-relay" | "bulk-direct" | "bulk-signed"; active: number; error: boolean; txHash?: Hex; err?: unknown; sign?: { done: number; total: number }; resumable?: boolean }
  | { kind: "bulk-issued"; result: BulkIssued }
  | { kind: "bulk-signed"; signed: SignedModel }
  | { kind: "issued"; recipient: Address; expirationTime: bigint; issuer: Address; txHash: Hex; uid: Hex | null; gasUsed: bigint; fee: bigint }
  | {
      kind: "self-relayed";
      recipient: Address;
      expirationTime: bigint;
      issuer: Address;
      txHash: Hex;
      uid: Hex | null;
      gasUsed: bigint;
      fee: bigint;
      reimbursedWei: bigint | null;
    }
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
  balanceState: "idle" as "idle" | "loading" | "ok" | "error",
  modeTouched: false,
  tab: parseRouteFromHash(location.hash).tab as AppTab,
  mode: "A" as "A" | "P" | "B" | "S",
  poolDeadlineSec: POOL_PARAMS.defaultDeadlineWindowSec as number,
  pool: { availability: "loading" } as PoolState,
  donate: {
    preset: DEFAULT_DONATION_PRESET as "0.01" | "0.1" | "1" | "custom",
    custom: "",
    gasFee: null as bigint | null,
    busy: false,
    donorCount: 0,
    donorCumulativeWei: 0n,
    out: null as DonateOut | null,
  },
  give: {
    targetId: TARGET_BURNS as GasFishTargetId,
    preset: DEFAULT_GAS_FISH_PRESET as "0.1" | "1" | "5" | "custom",
    custom: "",
    configState: "loading" as "loading" | "ok" | "unavailable" | "error",
    config: null as GasFishContractConfig | null,
    gasState: "idle" as "idle" | "estimating" | "ok" | "error",
    gasFee: null as bigint | null,
    statsState: "idle" as "idle" | "loading" | "ok" | "error",
    contributorCount: 0,
    contributorCumulativeWei: 0n,
    busy: false,
    out: null as GiveOut | null,
  },
  mute: {
    uids: readMutedBadges(),
    showList: false,
    toast: null as { uid: string; persisted: boolean } | null,
  },
  proxyDomain: null as ProxyDomain | null,
  schemaOk: null as boolean | null,
  schemaText: null as string | null,
  deadlineDays: 3,
  techOpen: false,
  /** フィールドエラーは文言ではなくキー（辞書）で持つ。 */
  fieldErrors: {} as Partial<Record<FieldKey, FieldErr>>,
  fieldWarn: { recipient: false },
  /** 受取人の指定方法（1 人 / まとめて） */
  rcpt: "single" as "single" | "bulk",
  bulk: {
    text: "",
    fileMsg: null as null | FieldErr,
    session: null as BulkSession | null,
    result: null as BulkIssued | null,
    check: { tx: "", busy: false, error: undefined as FieldErr | undefined },
  },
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
    partial: [] as PartialBadgeKind[],
    filter: "all" as FilterKey,
    notice: null as ViewNotice | null,
  },
  home: {
    searchAddr: "",
    searchErr: null as string | null,
    loadedFor: null as Address | null,
    received: {
      loading: false,
      loaded: false,
      badges: [] as Badge[],
      error: null as unknown,
      partial: [] as PartialBadgeKind[],
    },
    issued: { loading: false, loaded: false, items: [] as IssuedBadgeItem[], error: null as unknown },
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
  return !!state.account && state.walletChainId !== null && state.walletChainId !== CHAIN_ID;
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
        `${esc(t("techPool.wrongNetworkIds", { current: state.walletChainId ?? "?", expected: CHAIN_ID }))}<br><button class="btn small danger" type="button" data-action="switch-network">${esc(t("banner.switchNetwork"))}</button>`,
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
      <dt>${esc(t("tech.network"))}</dt><dd>${esc(t("tech.networkValue", { chainId: CHAIN_ID }))} ／ ${link(EXPLORER_URL, t("tech.explorer"))}</dd>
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
      <dt>${esc(t("techPool.poolV1"))}</dt><dd>${renderAddress(OWNERLESS_POOL_ADDRESS, { full: true })} ／ ${link(addressUrl(OWNERLESS_POOL_ADDRESS), t("tech.explorer"))}</dd>
      <dt>${esc(t("techPool.poolBalance"))}</dt><dd id="tech-pool-balance">${
        state.pool.availability === "loading"
          ? esc(t("tech.loading"))
          : state.pool.availability === "error" || !state.pool.status
            ? esc(t("techPool.loadFailed"))
            : esc(`${formatTokenAmount(state.pool.status.balanceWei)} ${NATIVE_SYMBOL}`)
      }</dd>
      <dt>${esc(t("techPool.poolDailySpent"))}</dt><dd id="tech-pool-daily">${
        state.pool.availability === "loading"
          ? esc(t("tech.loading"))
          : state.pool.availability === "error" || !state.pool.status
            ? esc(t("techPool.loadFailed"))
            : esc(t("techPool.poolDailyValue", {
                spent: formatTokenAmount(state.pool.status.spentTodayWei),
                budget: formatTokenAmount(state.pool.status.budgetWei),
                unit: NATIVE_SYMBOL,
              }))
      }</dd>
      <dt>${esc(t("techPool.supporterSchemaUid"))}</dt><dd class="mono">${SUPPORTER_SCHEMA_UID}</dd>
      <dt>${esc(t("techPool.supporterSchema"))}</dt><dd class="mono">${esc(SUPPORTER_SCHEMA_STRING)}</dd>
      <dt>${esc(t("techPool.poolParams"))}</dt><dd>${esc(t("techPool.poolParamsValue", { unit: NATIVE_SYMBOL }))}</dd>
      ${renderTechGasFishRows()}
      <dt>${esc(t("tech.source"))}</dt><dd id="view-source">${esc(viewSourceText())}</dd>
    </dl></div></details>`;
}

function render(focusId?: string) {
  // 全置換の前に、入力中の値を state に退避する（フォームの文字が消えないように）
  readIssueForm();
  if ($("v-address")) state.view.address = fieldVal("v-address");
  if ($("home-address")) state.home.searchAddr = fieldVal("home-address");
  const navBtn = (id: AppTab, labelKey: string) =>
    `<button class="nav-item" type="button" id="tab-${id}" data-tab="${id}"${state.tab === id ? ' aria-current="page"' : ""}>${esc(t(labelKey))}</button>`;
  app.innerHTML = `
    <div class="env-banner${IS_MAINNET ? " env-banner--mainnet" : ""}">${icon("i-info")}${esc(t("env.banner"))}</div>
    <div class="app">
      <header class="top">
        <div class="brand">
          <a href="#/" class="brand-link" data-tab="home"><h1>${esc(t("header.title"))}</h1></a>
        </div>
        <div class="header-actions">
          <div class="wallet-box" id="wallet">${renderWallet()}</div>
          ${renderThemeSwitch()}
        </div>
      </header>
      <nav class="nav-bar" aria-label="${esc(t("tabs.label"))}">
        ${navBtn("home", "tabs.home")}
        ${navBtn("issue", "tabs.issue")}
        ${navBtn("view", "tabs.view")}
        ${navBtn("donate", "tabs.donate")}
        ${navBtn("give", "tabs.give")}
      </nav>
      <div id="banners">${renderBanners()}</div>
      <main id="main">${state.tab === "home" ? renderHome() : state.tab === "issue" ? renderIssue() : state.tab === "donate" ? renderDonate() : state.tab === "give" ? renderGive() : renderView()}</main>
      ${renderTech()}
      <footer class="footer">${renderLangSwitcher()}<p>${esc(t("footer.localOnly"))}</p></footer>
    </div>`;
  if (state.tab === "issue") {
    syncBulkLock(); // syncIssue() も内部で呼ぶ
    scheduleFeeEstimate(50);
  }
  else if (state.tab === "view") syncView();
  else if (state.tab === "donate") void estimateDonateGas();
  else if (state.tab === "give") void ensureGiveLoaded();
  if (focusId) $(focusId)?.focus();
}

// ================================================================ ホーム

/** 一部のバッジ種別（サポーター / Gas FISH）のログを取得できなかったときの、操作を妨げない警告。 */
function renderPartialWarning(partial: readonly PartialBadgeKind[], scope: "home" | "view", retryAction: string, retryLabel: string): string {
  if (partial.length === 0) return "";
  return (
    renderNotice("warn", t(`${scope}.partialTitle`), esc(t(`${scope}.partialBody`)), `data-partial-failure="${partial.join(",")}"`) +
    `<div class="actions"><button class="btn small" type="button" data-action="${retryAction}">${esc(retryLabel)}</button></div>`
  );
}

function renderHomeReceived(): string {
  const r = state.home.received;
  if (r.loading) return renderCertSkeleton(2);
  if (r.error) {
    return `${renderNotice("danger", t("home.receivedError"), esc(friendlyError(r.error).body))}<div class="actions"><button class="btn" type="button" data-action="retry-home-received">${esc(t("home.receivedRetry"))}</button></div>`;
  }
  const partialHtml = r.loaded ? renderPartialWarning(r.partial, "home", "retry-home-received", t("home.receivedRetry")) : "";
  if (!r.loaded || r.badges.length === 0) {
    // 一部取得できなかったときは「まだありません」と断言せず、警告だけを出す
    if (partialHtml) return partialHtml;
    return `<div class="empty-box"><p class="hint">${esc(t("home.receivedEmpty"))}</p><div class="actions"><a class="btn small primary" href="#/issue" data-tab="issue">${esc(t("home.receivedEmptyIssue"))}</a><button class="btn small" type="button" data-tab="view">${esc(t("home.receivedEmptyAction"))}</button></div></div>`;
  }
  const { visible, muted } = partitionMutedBadges(r.badges, state.mute.uids);
  return `${partialHtml}${renderMuteToast()}<div class="badge-list">${visible.map((b) => renderBadgeCard(b, { account: state.account, allowMute: true, gasFishTargets: currentGasFishTargets() })).join("")}</div>${renderMutedSection(muted)}`;
}

function renderHomeIssued(): string {
  const s = state.home.issued;
  if (s.loading) return renderCertSkeleton(2);
  if (s.error) {
    return `${renderNotice("danger", t("home.issuedError"), esc(friendlyError(s.error).body))}<div class="actions"><button class="btn" type="button" data-action="retry-home-issued">${esc(t("home.issuedRetry"))}</button></div>`;
  }
  if (!s.loaded || s.items.length === 0) {
    return `<div class="empty-box"><p class="hint">${esc(t("home.issuedEmpty"))}</p><div class="actions"><button class="btn small" type="button" data-tab="issue">${esc(t("home.issuedEmptyAction"))}</button></div></div>`;
  }
  return `<div class="badge-list">${s.items.map((it) => renderBadgeCard(it.badge, { account: state.account, pendingSignature: it.pendingSignature })).join("")}</div>`;
}

function renderHome(): string {
  if (!state.account) {
    const err = state.home.searchErr;
    return `
      <section class="home-hero">
        <h2 class="home-title">${esc(t("home.heroTitle"))}</h2>
        <p class="home-lead">${esc(t("home.heroLead"))}</p>
      </section>
      <section class="home-sec" aria-labelledby="h-home-search">
        <div class="field full" data-field="home-addr" data-invalid="${err ? "true" : "false"}">
          <label id="h-home-search" for="home-address">${esc(t("home.searchLabel"))}</label>
          <div class="home-search-row">
            <input id="home-address" type="text" class="mono" value="${esc(state.home.searchAddr)}" placeholder="${esc(t("home.searchPlaceholder"))}" autocomplete="off" spellcheck="false" />
            <button class="btn primary" type="button" id="btn-home-search">${esc(t("home.searchButton"))}</button>
          </div>
          <div class="field-msg" id="m-home-address">${err ? `${icon("i-warn")}<span class="msg">${esc(err)}</span>` : ""}</div>
        </div>
      </section>
      <section class="home-sec" aria-labelledby="h-home-sample">
        <h3 class="sec-h" id="h-home-sample">${esc(t("home.sampleSectionTitle"))}</h3>
        ${renderSampleCertificateCard()}
        <p class="hint home-sample-cap">${esc(t("home.sampleCaption"))}</p>
      </section>
      <section class="home-sec home-cta" aria-labelledby="h-home-issue">
        <h3 class="sec-h" id="h-home-issue">${esc(t("home.issueCtaTitle"))}</h3>
        <p class="hint">${esc(t("home.issueCtaLead"))}</p>
        <div class="actions">
          <button class="btn primary" type="button" data-action="connect-to-issue">${esc(t("home.issueCtaButton"))}</button>
        </div>
        <p class="home-donate-hint">${esc(t("home.donateLead"))} <a href="#/donate" data-tab="donate">${esc(t("home.donateLink"))}</a></p>
        <p class="home-donate-hint">${esc(t("home.giveLead"))} <a href="#/give" data-tab="give">${esc(t("home.giveLink"))}</a></p>
      </section>`;
  }
  const connStatus = wrongNetwork()
    ? ""
    : `<div class="home-conn"><span class="dot" aria-hidden="true"></span><span>${esc(t("wallet.connectedStatus", { addr: short(state.account), network: t("wallet.networkName") }))}</span></div>`;
  return `
    <section class="home-sec">
      ${connStatus}
      <div class="home-actions">
        <button class="btn primary" type="button" data-tab="issue">${esc(t("home.actionIssue"))}</button>
        <button class="btn" type="button" data-tab="view">${esc(t("home.actionView"))}</button>
        <button class="btn" type="button" data-tab="donate" id="btn-home-donate">${esc(t("home.donateBtn"))}</button>
        <button class="btn" type="button" data-tab="give" id="btn-home-give">${esc(t("home.giveBtn"))}</button>
      </div>
      <div class="home-support-hints">
        <p>${formatBoldLead(t("home.donateHintShort"))}</p>
        <p>${formatBoldLead(t("home.giveHintShort"))}</p>
      </div>
    </section>
    <section class="home-sec" aria-labelledby="h-home-received">
      <h2 class="sec-h" id="h-home-received">${esc(t("home.receivedTitle"))}</h2>
      <div id="home-received">${renderHomeReceived()}</div>
    </section>
    <section class="home-sec" aria-labelledby="h-home-issued">
      <h2 class="sec-h" id="h-home-issued">${esc(t("home.issuedTitle"))}</h2>
      <p class="hint" style="margin:0 0 10px">${esc(t("home.issuedLead"))}</p>
      <div id="home-issued">${renderHomeIssued()}</div>
    </section>`;
}

function updateHomeSections() {
  const rec = $("home-received");
  if (rec) rec.innerHTML = renderHomeReceived();
  const iss = $("home-issued");
  if (iss) iss.innerHTML = renderHomeIssued();
}

async function loadHomeReceived() {
  const account = state.account;
  if (!account) return;
  state.home.received = { loading: true, loaded: false, badges: [], error: null, partial: [] };
  updateHomeSections();
  try {
    const res = await loadBadges(account, publicClient);
    if (state.account?.toLowerCase() !== account.toLowerCase()) return;
    state.home.received = { loading: false, loaded: true, badges: res.badges, error: null, partial: res.partialFailures };
  } catch (err) {
    if (state.account?.toLowerCase() !== account.toLowerCase()) return;
    state.home.received = { loading: false, loaded: false, badges: [], error: err, partial: [] };
  }
  updateHomeSections();
}

async function loadHomeIssued() {
  const account = state.account;
  if (!account) return;
  state.home.issued = { loading: true, loaded: false, items: [], error: null };
  updateHomeSections();
  try {
    const res = await loadIssuedBadges(account, publicClient);
    if (state.account?.toLowerCase() !== account.toLowerCase()) return;
    const merged = mergeIssuedBadges(res.badges, readIssuedHistory(account));
    state.home.issued = { loading: false, loaded: true, items: merged, error: null };
  } catch (err) {
    if (state.account?.toLowerCase() !== account.toLowerCase()) return;
    state.home.issued = { loading: false, loaded: false, items: [], error: err };
  }
  updateHomeSections();
}

function ensureHomeLoaded() {
  if (!state.account) {
    state.home.loadedFor = null;
    return;
  }
  if (state.home.loadedFor?.toLowerCase() === state.account.toLowerCase()) return;
  state.home.loadedFor = state.account;
  void loadHomeReceived();
  void loadHomeIssued();
}

function doHomeSearch() {
  const raw = ($("home-address") ? fieldVal("home-address") : state.home.searchAddr).trim();
  state.home.searchAddr = raw;
  if (!isAddress(raw, { strict: false })) {
    state.home.searchErr = t("issue.errAddressInvalid");
    render("home-address");
    return;
  }
  state.home.searchErr = null;
  const addr = getAddress(raw);
  state.view.address = addr;
  state.tab = "view";
  history.replaceState(null, "", `#/view/${addr}`);
  render();
  void doSearch();
}

function renderWallet(): string {
  return renderWalletStatus({
    hasProvider: hasProvider(),
    account: state.account,
    walletChainId: state.walletChainId,
    expectedChainId: CHAIN_ID,
    busy: state.connecting,
  });
}

/** ヘッダー（ウォレット）とバナーだけを更新する（フォームの入力・フォーカス・言語スイッチャーは触らない）。 */
function renderChrome() {
  const w = $("wallet");
  if (w) w.innerHTML = renderWallet();
  const b = $("banners");
  if (b) b.innerHTML = renderBanners();
  updatePreview(); // 発行者（接続中のアカウント）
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

/**
 * 署名のみ（まとめて発行）が途中で中断され、「続きから署名する」ができる状態か（レビュー P1-1）。
 * この間は入力欄を無効にして、署名済みの内容（state.bulk.session）と画面の内容がずれないようにする。
 */
function bulkLocked(): boolean {
  const o = state.issue.out;
  return state.rcpt === "bulk" && !!state.bulk.session && o?.kind === "progress" && !!o.resumable;
}
/** 入力欄を無効にする属性（ロック中のみ）。 */
const lockAttr = () => (bulkLocked() ? " disabled" : "");

function renderIssue(): string {
  const locked = bulkLocked();
  // ロック中は、署名セッションに保存された内容を表示する（画面の入力が署名済みの内容と食い違わないように）
  const f = locked
    ? { eventName: state.bulk.session!.badge.eventName, category: state.bulk.session!.badge.category, description: state.bulk.session!.badge.description, recipient: issueForm.recipient }
    : issueForm;
  const input = (id: string, extra: string, value: string) => `<input id="${id}" type="text" ${extra}${lockAttr()} value="${esc(value)}" />`;
  return `
    ${renderBadgePreview(previewModel())}
    <section class="card" aria-labelledby="h-issue">
      <h2 class="step-h" id="h-issue"><span class="num" aria-hidden="true">1</span>${esc(t("issue.step1"))}</h2>
      <div id="bulk-lock-slot">${renderBulkLockNotice()}</div>
      <div class="grid">
        ${renderField({ id: "f-event", field: "event", label: t("issue.eventLabel"), required: true, hint: fieldHint("event"), invalid: fieldInvalid("event"), counter: { max: 200, value: f.eventName.length }, control: input("f-event", `maxlength="200" placeholder="${esc(t("issue.eventPlaceholder"))}"`, f.eventName) })}
        ${renderField({ id: "f-category", field: "category", label: t("issue.categoryLabel"), required: true, hint: fieldHint("category"), invalid: fieldInvalid("category"), control: `<input id="f-category" type="text" maxlength="100" list="cats" value="${esc(f.category)}" placeholder="${esc(t("issue.categoryPlaceholder"))}" /><datalist id="cats"><option value="attendance"><option value="staff"><option value="speaker"><option value="volunteer"><option value="contributor"></datalist>` })}
        ${renderField({ id: "f-desc", field: "desc", label: t("issue.descLabel"), optional: true, counter: { max: 1000, value: f.description.length }, full: true, control: `<textarea id="f-desc" maxlength="1000"${lockAttr()} placeholder="${esc(t("issue.descPlaceholder"))}">${esc(f.description)}</textarea>` })}
        ${renderRecipientModeSeg(state.rcpt)}
        ${state.rcpt === "single" ? renderField({ id: "f-recipient", field: "recipient", label: t("issue.recipientLabel"), required: true, hint: fieldHint("recipient"), invalid: fieldInvalid("recipient"), full: true, control: input("f-recipient", `class="mono" placeholder="0x…" autocomplete="off" spellcheck="false"`, f.recipient) }) : renderBulkField()}
        ${renderExpiryField({ preset: locked ? state.bulk.session!.expiryInput.preset : state.issue.preset, custom: locked ? state.bulk.session!.expiryInput.custom : state.issue.custom, message: expiryMessage() })}
      </div>
      ${renderByteCounter(evaluateBadgeByteCount({ eventName: f.eventName, category: f.category, description: f.description }), state.mode === "A")}
      <div class="notice notice--warn" role="note">${icon("i-warn")}<div><strong>${esc(t("issue.publicTitle"))}</strong>${esc(t("issue.publicBody"))}</div></div>
      <div class="field"><label style="display:flex;gap:10px;align-items:flex-start;font-weight:400"><input type="checkbox" id="chk-ack" style="width:22px;height:22px;accent-color:var(--gold);flex:none;margin:0" ${state.issue.ack ? "checked" : ""}> ${esc(t("issue.ackLabel"))}</label></div>

      <h2 class="step-h"><span class="num" aria-hidden="true">2</span>${esc(t("issue.step2"))}</h2>
      <div id="pool-status-slot">${renderPoolStatusBanner(state.pool, { showDonateLink: true })}</div>
      ${renderModeSelect({
        name: "mode",
        value: state.mode,
        balance: state.balance,
        bulk: state.rcpt === "bulk",
        pool: {
          enabled: true,
          disabled: state.pool.availability !== "available",
          reason: poolUnavailableReason(),
        },
        selfRelay: (() => {
          const e = selfRelayEligibilityNow();
          return { enabled: true, disabled: !e.ok, reason: e.ok ? undefined : selfRelayBlockText(e.reason) };
        })(),
      })}
      ${state.mode === "S" ? renderSelfRelayNote() : ""}
      ${state.rcpt === "bulk" ? `<div id="bulk-mode-notice">${renderBulkModeNotice()}</div>` : ""}
      ${state.mode === "P" ? renderPoolDeadlineSelect() : ""}
      ${state.mode === "B" ? renderDeadlineSelect({ id: "sel-deadline", days: state.deadlineDays }) : ""}

      ${renderPreSubmit()}
      <div class="actions sticky">
        <button class="btn primary" type="button" id="${state.mode === "A" ? "btn-attest" : "btn-sign"}" data-run-issue></button>
        <span class="hint" id="why"></span>
      </div>
      <div id="issue-result" aria-live="polite">${renderIssueOut(state.issue.out)}</div>
    </section>`;
}

/**
 * 直接送信（モード A）のガス代見込み。入力がそろうと eth_estimateGas（simulateContract 経由）と eth_gasPrice から
 * 「ガス使用量 × ガス価格」を計算して表示する。見積もれないときは「見積もれませんでした」。
 */
type FeeEstimate = { key: string; status: "loading" | "ok" | "unavailable"; fee?: bigint };
let feeEstimate: FeeEstimate | null = null;
let feeEstimateTimer: number | undefined;
let feeEstimateSeq = 0;

type EstimatePlan =
  | { kind: "none" }
  | { kind: "incomplete" }
  | { kind: "ready"; key: string; run: (account: Address) => Promise<bigint> };

function estimatePlan(): EstimatePlan {
  if (state.tab !== "issue" || state.mode !== "A") return { kind: "none" };
  if (!state.account || wrongNetwork()) return { kind: "none" };
  const f = { eventName: issueForm.eventName, category: issueForm.category, description: issueForm.description, recipient: issueForm.recipient };
  if (!f.eventName.trim() || !f.category.trim()) return { kind: "incomplete" };
  const { preset, custom } = state.issue;
  if (preset === "custom" && custom.trim() === "") return { kind: "incomplete" };
  const ex = parseExpiration(expiryInputFromPreset(preset, custom), nowSec());
  if (!ex.ok) return { kind: "incomplete" };
  const expirationTime = ex.expirationTime;
  const data = encodeBadgeData({ eventName: f.eventName.trim(), category: f.category.trim(), description: f.description.trim() });
  const acct = state.account;
  if (state.rcpt === "bulk") {
    const bp = bulkParse();
    if (bp.valid.length === 0 || bp.batchError) return { kind: "incomplete" };
    const recipients = bp.valid;
    const request = { schema: BADGE_SCHEMA_UID, data: recipients.map((recipient) => ({ recipient, expirationTime, revocable: true, refUID: ZERO_BYTES32, data, value: 0n })) } as const;
    return {
      kind: "ready",
      key: JSON.stringify(["bulk", acct, data, expirationTime.toString(), recipients]),
      run: (account) => publicClient.estimateContractGas({ account, address: EAS_ADDRESS, abi: easAbi, functionName: "multiAttest", args: [[request]] }),
    };
  }
  if (!isAddress(f.recipient.trim(), { strict: false })) return { kind: "incomplete" };
  const recipient = getAddress(f.recipient.trim());
  const request = { schema: BADGE_SCHEMA_UID, data: { recipient, expirationTime, revocable: true, refUID: ZERO_BYTES32, data, value: 0n } } as const;
  return {
    kind: "ready",
    key: JSON.stringify(["single", acct, data, expirationTime.toString(), recipient]),
    run: async (account) => {
      return publicClient.estimateContractGas({ account, address: EAS_ADDRESS, abi: easAbi, functionName: "attest", args: [request] });
    },
  };
}

function presubmitEstimateState(): string {
  if (!state.account) return "pending";
  const plan = estimatePlan();
  if (plan.kind !== "ready") return plan.kind === "incomplete" ? "pending" : "unavailable";
  if (feeEstimate?.key === plan.key) return feeEstimate.status;
  return "loading";
}

function presubmitEstimateText(): string {
  if (!state.account) return t("presubmit.estimatePending");
  const st = presubmitEstimateState();
  if (st === "pending") return t("presubmit.estimatePending");
  if (st === "loading") return t("presubmit.estimateLoading");
  if (st === "ok" && feeEstimate?.fee !== undefined) return t("presubmit.estimate", { fee: formatEther(feeEstimate.fee) });
  return t("presubmit.estimateUnavailable");
}

function updatePresubmitEstimateDom() {
  const li = document.getElementById("presubmit-est");
  if (!li) return;
  li.textContent = presubmitEstimateText();
  li.dataset.estimate = presubmitEstimateState();
}

/** 入力変更後に少し待ってから見積もる（連続入力で RPC を叩きすぎない）。 */
function scheduleFeeEstimate(delay = 400) {
  if (state.tab !== "issue" || state.mode !== "A") return;
  window.clearTimeout(feeEstimateTimer);
  feeEstimateTimer = window.setTimeout(() => void runFeeEstimate(), delay);
}

async function runFeeEstimate() {
  readIssueForm();
  const plan = estimatePlan();
  if (plan.kind !== "ready" || !state.account) {
    updatePresubmitEstimateDom();
    return;
  }
  if (feeEstimate?.key === plan.key && feeEstimate.status !== "loading") {
    updatePresubmitEstimateDom();
    return;
  }
  const seq = ++feeEstimateSeq;
  feeEstimate = { key: plan.key, status: "loading" };
  updatePresubmitEstimateDom();
  try {
    const account = state.account;
    const [gas, gasPrice] = await Promise.all([plan.run(account), publicClient.getGasPrice()]);
    if (seq !== feeEstimateSeq) return;
    feeEstimate = gas > 0n && gasPrice > 0n ? { key: plan.key, status: "ok", fee: gas * gasPrice } : { key: plan.key, status: "unavailable" };
  } catch {
    if (seq !== feeEstimateSeq) return;
    feeEstimate = { key: plan.key, status: "unavailable" };
  }
  updatePresubmitEstimateDom();
}

/** 実行前の手数料・負担・失敗時挙動の事前表示（設計書 5.3）。 */
function renderPreSubmit(): string {
  const pool = state.mode === "P";
  const selfRelay = state.mode === "S";
  const signed = state.mode === "B" || pool;
  const bulk = state.rcpt === "bulk";
  const bp = bulk ? bulkParse() : null;
  const bn = bp?.valid.length ?? 0;
  // 無料枠（寄付プール経由・mode P）は「運営が送信」ではなく、誰でもリレイヤーが送信し寄付プールから払い戻される
  const payer = selfRelay ? t("pool.selfReimburseNote") : pool ? t("presubmit.payerPool") : signed ? t("presubmit.payerSigned") : t("presubmit.payerDirect");
  const fail = pool ? t("presubmit.onFailPool") : signed ? t("presubmit.onFailSigned") : t("presubmit.onFailDirect");
  const bulkLine = bulk && bn > 0 ? `<li>${esc(t(signed ? "presubmit.bulkSummarySigned" : "presubmit.bulkSummaryDirect", { n: bn, max: bulkMax() }))}</li>` : "";
  const estLine = signed ? "" : `<li id="presubmit-est" data-estimate="${presubmitEstimateState()}">${esc(presubmitEstimateText())}</li>`;
  return `<div class="presubmit" data-presubmit role="note">
    <p class="presubmit-title">${esc(t("presubmit.title"))}</p>
    <ul>
      <li>${esc(payer)}</li>
      ${estLine}
      ${bulkLine}
      <li>${esc(t("presubmit.noTransfer"))}</li>
      <li>${esc(fail)}</li>
    </ul>
  </div>`;
}

// ================================================================ バッジプレビュー（デザイン仕様書）

/** プレビューに出す有効期限（秒）。0 = 期限なし、null = 未確定・入力エラー。 */
function previewExpirySec(preset: ExpiryPreset, custom: string): bigint | null {
  if (preset === "none") return 0n;
  if (preset === "custom" && custom.trim() === "") return null;
  const r = parseExpiration(expiryInputFromPreset(preset, custom), nowSec());
  return r.ok ? r.expirationTime : null;
}

/** 今の入力（中断ロック中は署名セッションの内容）から、プレビューのモデルを作る。 */
function previewModel(): PreviewModel {
  const sess = bulkLocked() ? state.bulk.session! : null;
  const f = sess ? { ...issueForm, ...sess.badge } : issueForm;
  return {
    eventName: f.eventName.trim(),
    category: f.category.trim(),
    description: f.description.trim(),
    recipient: issueForm.recipient.trim(),
    recipientCount: state.rcpt === "bulk" ? (sess ? sess.recipients.length : bulkParse().valid.length) : null,
    expiration: sess ? previewExpiry(sess.expirationTime) : previewExpiry(previewExpirySec(state.issue.preset, state.issue.custom)),
    issuer: state.account,
  };
}

/** プレビューだけを描き直す（入力欄のフォーカスはそのまま）。 */
function updatePreview() {
  const el = document.querySelector("[data-preview]");
  if (!el) return;
  readIssueForm();
  el.outerHTML = renderBadgePreview(previewModel());
}

function issueAction(): { label: string; disabled: boolean; reason: string; busy: boolean } {
  // mode B（運営へ依頼）と mode P（寄付プール無料枠）はどちらも「署名」系の操作。P は無料枠用のラベルを使う
  const bulk = state.rcpt === "bulk";
  const bp = bulk ? bulkParse() : null;
  const bn = bp?.valid.length ?? 0;
  const keys = issueActionKeys(state.mode);
  const verb = bulk ? (bn > 0 ? t(keys.bulk, { n: bn }) : t("bulk.actionNone")) : t(keys.single);
  const connectKey = keys.connect;
  const switchKey = keys.switchNet;
  if (state.issue.busy) return { label: t("issue.actionBusy"), disabled: true, reason: "", busy: true };
  // 中断中（ロック中）は、下の「続きから署名する」／「最初からやり直す」だけを使う（このボタンで新規に始めると署名済みが消えるため）
  if (bulkLocked()) return { label: verb, disabled: true, reason: t("bulk.lockedActionHint"), busy: false };
  if (!hasProvider()) return { label: t("issue.actionNoWallet"), disabled: true, reason: t("issue.reasonNoWallet"), busy: false };
  if (state.schemaOk === false) return { label: verb, disabled: true, reason: t("issue.reasonSchemaStopped"), busy: false };
  let label = verb;
  if (!state.account) label = t(connectKey);
  else if (wrongNetwork()) label = t(switchKey);
  if (bp && bp.rows.length === 0) return { label, disabled: true, reason: t("bulk.reasonNoRows"), busy: false };
  if (bp && bp.batchError) return { label, disabled: true, reason: t(bp.batchError === "tooMany" ? "bulk.batchTooMany" : "bulk.reasonHasErrors", { n: bn, max: bulkMax() }), busy: false };
  if (!state.issue.ack) return { label, disabled: true, reason: t("issue.ackRequiredHint"), busy: false };
  // 無料枠（mode P）はコントラクトの data 上限 1,024 バイトを超えると拒否されるため、署名前に止める
  {
    const f = bulkLocked()
      ? { eventName: state.bulk.session!.badge.eventName, category: state.bulk.session!.badge.category, description: state.bulk.session!.badge.description }
      : issueForm;
    const block = poolByteLimitBlock(state.mode, evaluateBadgeByteCount(f));
    if (block) return { label, disabled: true, reason: block.reason, busy: false };
  }
  if (state.mode === "S" && state.account && !wrongNetwork()) {
    const e = selfRelayEligibilityNow();
    if (!e.ok) return { label, disabled: true, reason: selfRelayBlockText(e.reason), busy: false };
  }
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
  const wasLocked = bulkLocked();
  state.issue.out = out;
  const el = $("issue-result");
  if (el) el.innerHTML = renderIssueOut(out);
  // ロックに入ったら、入力欄の状態も署名セッションの内容にそろえる（ロックを解除した後も、署名した内容から続けられる）
  if (!wasLocked && bulkLocked()) {
    const sess = state.bulk.session!;
    issueForm.eventName = sess.badge.eventName;
    issueForm.category = sess.badge.category;
    issueForm.description = sess.badge.description;
    state.bulk.text = sess.recipients.join("\n");
    state.issue.preset = sess.expiryInput.preset;
    state.issue.custom = sess.expiryInput.custom;
  }
  // ロックに入る／ロックから抜けるときは、入力欄（ステップ 1）も描き直す
  if (bulkLocked() !== wasLocked && state.tab === "issue") render();
  else syncBulkLock();
}

const txLinkHtml = (hash: Hex) => link(txUrl(hash), short(hash));

function expirySummary(exp: bigint): string {
  return exp === 0n ? t("expiry.summaryNone") : fmtTime(exp);
}

/** 発行結果のモデル → HTML。文言は描画時に t() で引く（言語切り替えに追従）。 */
function renderIssueOut(out: IssueOut | null): string {
  if (!out) return "";
  if (out.kind === "progress") {
    const resume =
      out.resumable && out.sign
        ? `<div class="notice notice--warn" role="status">${icon("i-warn")}<div><strong>${esc(t("bulk.interrupted", { done: out.sign.done, total: out.sign.total }))}</strong><div class="actions" style="margin-top:8px"><button class="btn primary" type="button" data-action="bulk-resume">${esc(t("bulk.resume"))}</button><button class="btn" type="button" data-action="bulk-restart">${esc(t("bulk.restart"))}</button></div></div></div>`
        : "";
    return renderTxProgress(flowSteps(out.flow, out.active, out.error, out.txHash ? txLinkHtml(out.txHash) : undefined, out.sign)) + (out.err ? renderErrorNotice(out.err) : "") + resume;
  }
  if (out.kind === "bulk-signed") return renderSignedPanel(out.signed) + renderBulkCheck({ tx: state.bulk.check.tx, busy: state.bulk.check.busy, error: state.bulk.check.error });
  if (out.kind === "bulk-issued") return renderBulkResult(out.result.model);
  if (out.kind === "signed") return renderSignedPanel(out.signed);
  if (out.kind === "self-relayed") return renderSelfRelayResult(out);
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
            <dt>${esc(t("result.gasFee"))}</dt><dd data-out="fee">${out.gasUsed} gas ／ ${formatEther(out.fee)} ${NATIVE_SYMBOL}</dd>
          </dl></div></details>
        </div>
      </div>`;
}

/** 署名モードの完了パネル（発行・取り消しで共用）。オンチェーン由来の値（イベント名・UID・アドレス）は翻訳しない。 */
function renderSignedPanel(m: SignedModel): string {
  if (m.viaPool) return renderPoolRelayPanel(m);
  const issue = m.kind !== "revoke";
  const bulk = m.kind === "bulk";
  const json = payloads.get(m.key)?.json ?? "";
  const summaryHtml = bulk
    ? esc(t("bulk.signedSummary", { n: m.count ?? 0, expiration: expirySummary(m.expirationTime ?? 0n) }))
    : issue
    ? `${t("signed.summaryRecipient", { recipient: renderAddress(m.recipient!) })} · ${esc(t("signed.summaryExpiration", { expiration: expirySummary(m.expirationTime ?? 0n) }))}`
    : esc(t("signed.summaryTarget", { name: m.targetName ?? m.targetUid ?? "" }));
  const techKv = `<dt>${esc(t(issue ? "signed.signerIssue" : "signed.signerRevoke"))}</dt><dd class="mono">${esc(m.signer)}${esc(t("signed.recoveredMatch"))}</dd>
          ${issue ? "" : `<dt>${esc(t("result.targetUid"))}</dt><dd class="mono">${m.targetUid}</dd>`}
          <dt>${esc(t("signed.signatureDeadline"))}</dt><dd>${esc(fmtTime(m.deadline))} (deadline=${m.deadline})</dd>
          ${m.digest ? `<dt>EIP-712 digest</dt><dd class="mono">${m.digest}</dd>` : ""}`;
  return `
    <div data-result="${bulk ? "bulk-signed" : issue ? "attest-signed" : "revoke-signed"}"${bulk ? ` data-bulk-count="${m.count}"` : ""}>
      <div class="result-hero">${icon("i-info", "big info")}<div><h3>${esc(bulk ? t("bulk.signedHeading", { n: m.count ?? 0 }) : t(issue ? "signed.titleIssue" : "signed.titleRevoke"))}</h3>
        <p class="hint" style="margin:0">${esc(t("signed.lead"))}</p></div></div>
      <p class="hint" style="margin:8px 0 0">${summaryHtml}</p>
      <ol style="margin:var(--sp-4) 0 0;padding-left:1.4em;font-size:var(--fs-sm)">
        <li>${esc(t("signed.step1"))}</li>
        <li>${esc(t("signed.step2"))}</li>
        <li>${esc(bulk ? t("bulk.signedStep3", { n: m.count ?? 0 }) : t(issue ? "signed.step3Issue" : "signed.step3Revoke"))}</li>
      </ol>
      ${renderNotice("info", t("signed.deadlineTitle", { time: fmtTime(m.deadline) }), esc(t("signed.deadlineBody")))}
      <div class="actions">
        <button class="btn primary" type="button" data-download="${m.key}">${esc(t("signed.download"))}</button>
        <button class="btn" type="button" data-copy="${m.key}">${esc(t("common.copy"))}</button>
      </div>
      <details class="tech"><summary>${esc(t("signed.techSummary"))}</summary><div class="body">
        <p class="hint">${t(bulk ? "bulk.operatorNote" : "signed.operatorNote")}</p>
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
    state.balanceState = "idle";
    return;
  }
  state.balanceState = "loading";
  try {
    state.balance = await publicClient.getBalance({ address: state.account });
    state.balanceState = "ok";
  } catch {
    state.balance = null;
    state.balanceState = "error";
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
    if (state.tab === "home" && state.account) ensureHomeLoaded();
    if (state.account) void refreshGasFishStats();
  }
}

async function requireWallet(): Promise<{ account: Address; walletClient: WalletClient; provider: EthereumProvider }> {
  if (!state.account || !state.walletClient || !state.provider) await doConnect();
  if (!state.account || !state.walletClient || !state.provider) throw new AppError("not-connected", "ウォレットが接続されていません。");
  await ensureChain(state.provider);
  state.walletChainId = await currentChainId(state.provider);
  renderChrome();
  const cid = await publicClient.getChainId();
  if (cid !== CHAIN_ID) throw new AppError("wrong-network", `RPC の chainId が ${cid} です（想定 ${CHAIN_ID}）。`);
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
    if (state.balance === 0n) throw new AppError("insufficient-funds", `insufficient funds: このウォレットのガス代（${NATIVE_SYMBOL}）が 0 です。`);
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
    recordIssuedBadge({
      uid: uid ?? undefined,
      issuer: account,
      recipient: v.recipient,
      eventName: v.f.eventName,
      category: v.f.category,
      description: v.f.description,
      time: nowSec(),
      expirationTime: Number(v.expirationTime),
      delegatedViaProxy: false,
      txHash: hash,
    });
    state.home.loadedFor = null;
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
    if (pd.domain.chainId !== CHAIN_ID) throw new AppError("wrong-network", `proxy ドメインの chainId が ${pd.domain.chainId} です。`);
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
    recordIssuedBadge({
      issuer: account,
      recipient: v.recipient,
      eventName: v.f.eventName,
      category: v.f.category,
      description: v.f.description,
      time: nowSec(),
      expirationTime: Number(v.expirationTime),
      delegatedViaProxy: true,
      pendingSignature: true,
    });
    state.home.loadedFor = null;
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


// ================================================================ まとめて発行（bulk）
// 入力（テキスト）→ parseBulkInput → 検証つきの一覧。結果・進行はモデルで持ち、描画時に t() で文言を引く（言語切り替えに追従）。

/** 現在のバッジ内容のデータ長（abi.encode 後のバイト数）。上限件数の計算に使う。 */
function currentDataBytes(): number {
  readIssueForm();
  try {
    const d = encodeBadgeData({ eventName: issueForm.eventName.trim(), category: issueForm.category.trim(), description: issueForm.description.trim() });
    return (d.length - 2) / 2;
  } catch {
    return 0;
  }
}
const bulkMax = () => maxBatchFor(currentDataBytes());
const bulkParse = (): BulkParse => parseBulkInput(state.bulk.text, bulkMax());

/** ロック中の「署名済みの内容」。署名セッションの内容を、表示用のモデルにする。 */
function renderBulkLockNotice(): string {
  if (!bulkLocked()) return "";
  const sess = state.bulk.session!;
  const summary = t("bulk.lockedSummary", {
    event: sess.badge.eventName,
    category: sess.badge.category,
    expiration: expirySummary(sess.expirationTime),
    n: sess.recipients.length,
  });
  return `<div class="notice notice--warn" role="status" data-bulk-locked data-bulk-locked-count="${sess.items.length}">${icon("i-warn")}<div><strong>${esc(t("bulk.lockedTitle", { n: sess.items.length }))}</strong><p style="margin:4px 0 0">${esc(t("bulk.lockedBody"))}</p><p class="hint" style="margin:4px 0 0" data-bulk-locked-summary>${esc(summary)}</p></div></div>`;
}

/** ロック中に無効にする入力欄（ステップ 1・2 の入力すべて）。 */
const BULK_LOCK_IDS = ["f-event", "f-category", "f-desc", "f-bulk", "f-bulk-file", "rcpt-single", "rcpt-bulk", "exp-none", "exp-1m", "exp-3m", "exp-1y", "exp-custom", "f-exp", "mode-a", "mode-b", "sel-deadline"];

/** ロック状態を DOM に反映する（render() の最後と、中断・再開のたびに呼ぶ）。 */
function syncBulkLock() {
  const locked = bulkLocked();
  for (const id of BULK_LOCK_IDS) {
    const el = document.getElementById(id) as HTMLInputElement | null;
    if (el) el.disabled = locked;
  }
  const slot = $("bulk-lock-slot");
  if (slot) slot.innerHTML = renderBulkLockNotice();
  syncIssue();
}

function renderBulkField(): string {
  const locked = bulkLocked();
  // ロック中は、署名セッションの受取人を表示する（state.bulk.text もロック開始時にそろえてある）
  const text = locked ? state.bulk.session!.recipients.join("\n") : state.bulk.text;
  const p = bulkParse();
  const msg = state.bulk.fileMsg ? `<p class="hint" id="bulk-file-msg">${esc(t(state.bulk.fileMsg.key, state.bulk.fileMsg.vars))}</p>` : `<p class="hint" id="bulk-file-msg"></p>`;
  return `<div class="field full" data-field="bulk">
    <label for="f-bulk">${esc(t("bulk.listLabel"))}<span class="req">${esc(t("common.required"))}</span></label>
    <textarea id="f-bulk" class="mono" rows="6" spellcheck="false" autocomplete="off"${locked ? " disabled" : ""} placeholder="${esc(t("bulk.listPlaceholder"))}">${esc(text)}</textarea>
    <div class="field-msg"><span class="msg">${esc(t("bulk.listHint"))}</span></div>
    <div class="actions" style="margin-top:8px">
      <label class="btn small${locked ? " is-disabled" : ""}" for="f-bulk-file"${locked ? ' aria-disabled="true"' : ""}>${esc(t("bulk.fileButton"))}</label>
      <input id="f-bulk-file" class="sr-only" type="file" accept=".csv,.txt,text/csv,text/plain" />
    </div>
    ${msg}
    <div id="bulk-feedback">${renderBulkFeedback(p, bulkMax())}</div>
  </div>`;
}

function renderBulkModeNotice(): string {
  const p = bulkParse();
  const n = p.valid.length;
  if (state.mode === "B") return renderNotice("info", t("bulk.signCountTitle", { n: n || "N" }), esc(t("bulk.signCountBody", { n: n || "N" })), `data-bulk-notice="signed"`);
  return renderNotice("info", t("bulk.directCountTitle"), esc(t("bulk.directCountBody", { n: n || "N" })), `data-bulk-notice="direct"`);
}

/** 入力が変わったとき、一覧・件数・注意書き・実行ボタンだけを更新する（フォーカスを奪わない）。 */
/** 件数の要約 1 行を #sr-live に流す（表全体は読み上げない。レビュー P2-2）。同じ内容は繰り返さない。 */
let lastBulkLive = "";
let bulkLiveTimer: ReturnType<typeof setTimeout> | undefined;
function announceBulkSummary() {
  const p = bulkParse();
  const msg = p.rows.length === 0 ? "" : t("bulk.summary", { total: p.counts.total, ok: p.counts.ok, error: p.counts.error });
  if (msg === lastBulkLive) return;
  lastBulkLive = msg;
  clearTimeout(bulkLiveTimer);
  bulkLiveTimer = setTimeout(() => announce(msg, 4000), 600); // 入力が落ち着いてから 1 回だけ
}

function updateBulkPanel() {
  const fb = $("bulk-feedback");
  if (fb) fb.innerHTML = renderBulkFeedback(bulkParse(), bulkMax());
  announceBulkSummary();
  const n = $("bulk-mode-notice");
  if (n) n.innerHTML = renderBulkModeNotice();
  updatePreview(); // 人数
  syncIssue();
}

function collectBulk(): { f: BadgeData; recipients: Address[]; expirationTime: bigint } | null {
  readIssueForm();
  const f = { eventName: issueForm.eventName, category: issueForm.category, description: issueForm.description, recipient: "0x0000000000000000000000000000000000000001" };
  const v = validateIssue(f); // 受取人はダミー（まとめて発行では一覧側で検証）
  applyField("event", v.errors.event ?? null);
  applyField("category", v.errors.category ?? null);
  if (v.errors.exp) state.fieldErrors.exp = v.errors.exp;
  else delete state.fieldErrors.exp;
  updateExpMsg();
  const first = v.errors.event ? "f-event" : v.errors.category ? "f-category" : v.errors.exp ? (state.issue.preset === "custom" ? "f-exp" : "exp-" + state.issue.preset) : null;
  if (first) {
    $(first)?.focus();
    return null;
  }
  const p = bulkParse();
  if (p.batchError) {
    $("f-bulk")?.focus();
    return null;
  }
  return { f: { eventName: f.eventName.trim(), category: f.category.trim(), description: f.description.trim() }, recipients: p.valid, expirationTime: v.expirationTime! };
}

async function runBulkDirect() {
  const v = collectBulk();
  if (!v) return;
  state.issue.busy = true;
  syncIssue();
  let idx = 0;
  let tx: Hex | undefined;
  const show = (i: number, error = false, err?: unknown) => {
    idx = i;
    setIssueOut({ kind: "progress", flow: "bulk-direct", active: i, error, txHash: tx, err });
  };
  show(0);
  try {
    const { account, walletClient } = await requireWallet();
    await checkSchemaOnchain();
    await refreshBalance(false);
    if (state.balance === 0n) throw new AppError("insufficient-funds", `insufficient funds: このウォレットのガス代（${NATIVE_SYMBOL}）が 0 です。`);
    const data = encodeBadgeData(v.f);
    const request = {
      schema: BADGE_SCHEMA_UID,
      data: v.recipients.map((recipient) => ({ recipient, expirationTime: v.expirationTime, revocable: true, refUID: ZERO_BYTES32, data, value: 0n })),
    } as const;
    const { request: simReq } = await publicClient.simulateContract({ account, address: EAS_ADDRESS, abi: easAbi, functionName: "multiAttest", args: [[request]] });
    show(1);
    const hash = await walletClient.writeContract(simReq);
    tx = hash;
    show(2);
    const receipt = await publicClient.waitForTransactionReceipt({ hash });
    show(3);
    if (receipt.status !== "success") throw new AppError("tx-failed", `トランザクションが失敗しました: ${hash}`);
    const rows = extractAttestedUids(receipt.logs, v.recipients, EAS_ADDRESS).map((r) => ({ recipient: r.recipient, uid: r.uid, status: r.uid ? ("issued" as const) : ("missing" as const) }));
    const result: BulkIssued = {
      model: { txHash: hash, rows, gasUsed: receipt.gasUsed, feeWei: receipt.gasUsed * receipt.effectiveGasPrice },
      badge: v.f,
      expirationTime: v.expirationTime,
      issuer: account,
    };
    state.bulk.result = result;
    state.issue.ack = false;
    const ack = $("chk-ack") as HTMLInputElement | null;
    if (ack) ack.checked = false;
    setIssueOut({ kind: "bulk-issued", result });
    void refreshBalance();
  } catch (err) {
    show(idx, true, err);
  } finally {
    state.issue.busy = false;
    syncIssue();
  }
}

/**
 * 署名のみ（EIP712Proxy.multiAttestByDelegation）。受取人 1 人につき 1 回、同じ形の Attest を署名する（署名は合計 N 回）。
 * 途中で拒否・中断しても、署名済みの分は state.bulk.session に残り、「続きから署名する」で再開できる。
 */
async function runBulkSign(resume = false) {
  let sess = resume ? state.bulk.session : null;
  let v: ReturnType<typeof collectBulk> = null;
  if (!resume) {
    v = collectBulk();
    if (!v) return;
    state.bulk.session = null;
  } else if (!sess) return;
  state.issue.busy = true;
  syncIssue();
  let idx = 0;
  const total = () => sess?.recipients.length ?? v!.recipients.length;
  const show = (i: number, error = false, err?: unknown) => {
    idx = i;
    setIssueOut({ kind: "progress", flow: "bulk-signed", active: i, error, err, sign: { done: sess?.items.length ?? 0, total: total() }, resumable: error && !!sess });
  };
  show(0);
  try {
    const { account, provider } = await requireWallet();
    await checkSchemaOnchain();
    const pd = await readProxyDomain(publicClient);
    state.proxyDomain = pd.domain;
    if (!pd.typeHashMatches) throw new Error("EIP712Proxy の Attest typehash が想定と一致しません。");
    if (pd.domain.chainId !== CHAIN_ID) throw new AppError("wrong-network", `proxy ドメインの chainId が ${pd.domain.chainId} です。`);
    if (!sess) {
      const block = await publicClient.getBlock();
      sess = {
        recipients: v!.recipients,
        badge: v!.f,
        expirationTime: v!.expirationTime,
        deadline: block.timestamp + BigInt(state.deadlineDays) * 86_400n,
        domain: pd.domain,
        attester: account,
        items: [],
        expiryInput: { preset: state.issue.preset, custom: state.issue.custom },
      };
      state.bulk.session = sess;
    } else if (sess.attester.toLowerCase() !== account.toLowerCase()) {
      throw new AppError("bulk-resume-wallet-mismatch", `再開できません: 署名を始めたウォレット ${sess.attester} と、接続中のウォレット ${account} が違います。`, { signer: sess.attester, current: account });
    }
    const data = encodeBadgeData(sess.badge);
    const n = sess.recipients.length;
    while (sess.items.length < n) {
      show(1);
      const recipient = sess.recipients[sess.items.length];
      const message: ProxyAttestMessage = {
        attester: sess.attester,
        schema: BADGE_SCHEMA_UID,
        recipient,
        expirationTime: sess.expirationTime,
        revocable: true,
        refUID: ZERO_BYTES32,
        data,
        value: 0n,
        deadline: sess.deadline,
      };
      const signature = await signTypedDataV4(provider, account, proxyAttestTypedData(sess.domain, message));
      const recovered = await recoverProxyAttestSigner(sess.domain, message, signature);
      if (recovered.toLowerCase() !== account.toLowerCase()) throw new Error(`署名の復元アドレス ${recovered} が接続ウォレット ${account} と一致しません。`);
      sess.items.push({ message, signature });
    }
    show(2);
    const payload = buildBatchPayload({ domain: sess.domain, attester: sess.attester, schema: BADGE_SCHEMA_UID, deadline: sess.deadline, items: sess.items, badge: sess.badge });
    payloads.set("bulk", { json: JSON.stringify(payload, null, 2), filename: `eas-badge-bulk-payload-${n}-${Date.now()}.json` });
    state.issue.ack = false;
    const ack = $("chk-ack") as HTMLInputElement | null;
    if (ack) ack.checked = false;
    state.bulk.check = { tx: "", busy: false, error: undefined };
    setIssueOut({ kind: "bulk-signed", signed: { kind: "bulk", key: "bulk", deadline: sess.deadline, signer: sess.attester, count: n, expirationTime: sess.expirationTime } });
  } catch (err) {
    show(idx, true, err);
  } finally {
    state.issue.busy = false;
    syncIssue();
  }
}

/** 運営が送信したトランザクションのハッシュから、受取人ごとの UID を表示する（読み取りのみ）。 */
async function checkBatchTx() {
  const sess = state.bulk.session;
  const c = state.bulk.check;
  if (!sess || c.busy) return;
  const hash = ($("f-batch-tx") as HTMLInputElement | null)?.value.trim() ?? c.tx.trim();
  c.tx = hash;
  const refresh = () => setIssueOut(state.issue.out);
  if (!/^0x[0-9a-fA-F]{64}$/.test(hash)) {
    c.error = { key: "bulk.errTxFormat" };
    refresh();
    $("f-batch-tx")?.focus();
    return;
  }
  c.busy = true;
  c.error = undefined;
  refresh();
  try {
    let receipt;
    try {
      receipt = await publicClient.getTransactionReceipt({ hash: hash as Hex });
    } catch {
      c.error = { key: "bulk.errTxNotFound" };
      return;
    }
    if (receipt.status !== "success") {
      c.error = { key: "bulk.errTxFailed" };
      return;
    }
    const found = extractAttestedUids(receipt.logs, sess.recipients, EAS_ADDRESS);
    // 発行者（proxy.getAttester）が署名者であることも確認する
    const rows = await Promise.all(
      found.map(async (r) => {
        if (!r.uid) return { recipient: r.recipient, uid: null, status: "missing" as const };
        const who = await publicClient.readContract({ address: EIP712_PROXY_ADDRESS, abi: proxyAbi, functionName: "getAttester", args: [r.uid] });
        return who.toLowerCase() === sess.attester.toLowerCase() ? { recipient: r.recipient, uid: r.uid, status: "issued" as const } : { recipient: r.recipient, uid: null, status: "missing" as const };
      }),
    );
    const missing = rows.filter((r) => r.status === "missing").length;
    if (missing > 0) {
      c.error = { key: "bulk.errTxMismatch", vars: { n: missing } };
      return;
    }
    const result: BulkIssued = {
      model: { txHash: hash as Hex, rows, gasUsed: receipt.gasUsed, feeWei: receipt.gasUsed * receipt.effectiveGasPrice },
      badge: sess.badge,
      expirationTime: sess.expirationTime,
      issuer: sess.attester,
    };
    state.bulk.result = result;
    state.issue.out = { kind: "bulk-issued", result };
  } finally {
    c.busy = false;
    refresh();
  }
}

function downloadBulkCsv() {
  const r = state.bulk.result;
  if (!r) return;
  const csv = buildResultsCsv({
    rows: r.model.rows.map((x) => ({ recipient: x.recipient as Address, uid: (x.uid as Hex | null) ?? null, status: x.status === "issued" ? "issued" : "failed", txHash: r.model.txHash })),
    badge: r.badge,
    expirationTime: r.expirationTime,
    addressUrl: (a) => addressUrl(a),
  });
  const a = document.createElement("a");
  // Excel で開いたときに日本語が文字化けしないよう、ダウンロードするファイルの先頭にだけ UTF-8 BOM を付ける（レビュー P2-5）。
  // 読み込み側（parseBulkInput）は先頭の BOM を取り除くので、このファイルを貼り直しても問題ない。
  a.href = URL.createObjectURL(new Blob([CSV_BOM + csv], { type: "text/csv;charset=utf-8" }));
  a.download = `eas-badge-bulk-result-${r.model.txHash.slice(2, 10)}.csv`;
  a.click();
  URL.revokeObjectURL(a.href);
}

async function loadBulkFile(file: File) {
  if (file.size > 1_000_000) {
    state.bulk.fileMsg = { key: "bulk.fileTooBig" };
  } else {
    try {
      const text = await file.text();
      state.bulk.text = text;
      invalidateStaleSignedPayload();
      state.bulk.fileMsg = { key: "bulk.fileLoaded", vars: { name: file.name, n: text.split(/\r\n|\r|\n/).filter((l) => l.trim()).length } };
      const ta = $("f-bulk") as HTMLTextAreaElement | null;
      if (ta) ta.value = text;
    } catch {
      state.bulk.fileMsg = { key: "bulk.fileReadFailed" };
    }
  }
  const m = $("bulk-file-msg");
  if (m) m.textContent = state.bulk.fileMsg ? t(state.bulk.fileMsg.key, state.bulk.fileMsg.vars) : "";
  updateBulkPanel();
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
  if (state.rcpt === "bulk") {
    if (state.mode === "S") return; // セルフ中継は単件のみ（プールにまとめて発行の関数がない）
    if (state.mode === "A") await runBulkDirect();
    else await runBulkSign();
  } else if (state.mode === "A") await runDirectAttest();
  else if (state.mode === "S") await runSelfRelayAttest();
  else await runSignDelegated();
}


// ================================================================
// セルフ中継: 発行者本人が寄付プールへ委任署名を提出し、同じ tx でガス代の払い戻しを受ける
// ================================================================

function selfRelayEligibilityNow() {
  const status = state.pool.availability === "error" || state.pool.availability === "loading" ? null : state.pool.status ?? null;
  const f = issueForm;
  return evaluateSelfRelayEligibility({
    status,
    dataBytes: evaluateBadgeByteCount({ eventName: f.eventName, category: f.category, description: f.description }).bytes,
    bulk: state.rcpt === "bulk",
    walletBalanceWei: state.balance,
  });
}

function selfRelayBlockText(reason: SelfRelayBlockReason): string {
  switch (reason) {
    case "bulk":
      return t("pool.selfBulkOnly");
    case "pool-empty":
      return t("pool.lowBalance");
    case "daily-exhausted":
      return t("pool.dailyLimit");
    case "data-too-long":
      return t("pool.bytesOverAction");
    case "wallet-empty":
      return t("pool.selfWalletEmpty", { unit: NATIVE_SYMBOL });
    default:
      return state.pool.availability === "loading" ? t("pool.loading") : t("pool.loadFailed");
  }
}

function renderSelfRelayNote(): string {
  const e = selfRelayEligibilityNow();
  const partial = e.ok && e.partialWarning ? renderNotice("warn", t("pool.selfPartial"), "") : "";
  const blocked = !e.ok ? renderNotice("warn", selfRelayBlockText(e.reason), "") : "";
  return `<div id="self-relay-note"><p class="hint">${esc(t("pool.selfNote"))}</p>${partial}${blocked}</div>`;
}

function renderSelfRelayResult(out: Extract<IssueOut, { kind: "self-relayed" }>): string {
  const unit = NATIVE_SYMBOL;
  const reimb = out.reimbursedWei;
  const rows =
    reimb === null
      ? `<dt>${esc(t("pool.selfReimbursed"))}</dt><dd>${esc(t("pool.selfReimburseMissing"))}</dd>`
      : `<dt>${esc(t("pool.selfReimbursed"))}</dt><dd data-out="reimbursed">${esc(formatTokenAmount(reimb, 9))} ${unit}</dd>
            <dt>${esc(t("pool.selfNetCost"))}</dt><dd data-out="net">${esc(formatTokenAmount(netCostWei(out.fee, reimb), 9))} ${unit}</dd>`;
  return `
      <div class="notice notice--ok" role="status" data-result="attest-self-relay">
        ${icon("i-check", "big")}
        <div><strong>${esc(t("pool.selfDoneTitle"))}</strong>
          <dl class="kv" style="margin:8px 0">
            <dt>${esc(t("result.recipient"))}</dt><dd>${renderAddress(out.recipient)}</dd>
            <dt>${esc(t("result.expiration"))}</dt><dd data-out="expiration">${esc(expirySummary(out.expirationTime))}</dd>
            <dt>${esc(t("result.issuer"))}</dt><dd>${renderAddress(out.issuer)}</dd>
            <dt>${esc(t("result.uid"))}</dt><dd class="mono" data-out="uid">${out.uid ?? esc(t("result.uidMissing"))}</dd>
            <dt>${esc(t("result.transaction"))}</dt><dd class="mono" data-out="tx">${link(txUrl(out.txHash), out.txHash)}</dd>
            <dt>${esc(t("pool.selfGasPaid"))}</dt><dd data-out="fee">${out.gasUsed} gas ／ ${esc(formatTokenAmount(out.fee, 9))} ${unit}</dd>
            ${rows}
          </dl>
          <p class="hint">${esc(t("pool.selfReimburseNote"))}</p>
          <div class="actions" style="margin-top:8px">
            <button class="btn primary" type="button" data-action="view-recipient" data-addr="${out.recipient}">${esc(t("result.viewThisBadge"))}</button>
            <button class="btn" type="button" data-action="issue-again">${esc(t("result.issueAnother"))}</button>
          </div>
        </div>
      </div>`;
}

async function readSelfRelayFeePlan() {
  const [block, gasPrice, priority] = await Promise.all([
    publicClient.getBlock(),
    publicClient.getGasPrice(),
    publicClient.estimateMaxPriorityFeePerGas().catch(() => null),
  ]);
  return planSelfRelayFees({
    baseFeePerGas: block.baseFeePerGas ?? null,
    gasPrice,
    networkPriorityFeeWei: priority,
    effectiveGasPriceCapWei: state.pool.status?.effectiveGasPriceCapWei ?? null,
  });
}

async function runSelfRelayAttest() {
  if (state.rcpt === "bulk") return;
  const v = collectIssue();
  if (!v) return;
  state.issue.busy = true;
  syncIssue();
  let idx = 0;
  let tx: Hex | undefined;
  const show = (i: number, error = false, err?: unknown) => {
    idx = i;
    setIssueOut({ kind: "progress", flow: "issue-self-relay", active: i, error, txHash: tx, err });
  };
  show(0);
  try {
    const { account, walletClient, provider } = await requireWallet();
    await checkSchemaOnchain();
    await refreshBalance(false);
    await refreshPoolStatus();
    const bytes = evaluateBadgeByteCount(v.f).bytes;
    const elig = evaluateSelfRelayEligibility({
      status: state.pool.availability === "error" ? null : state.pool.status ?? null,
      dataBytes: bytes,
      bulk: false,
      walletBalanceWei: state.balance,
    });
    if (!elig.ok) throw new AppError("tx-failed", selfRelayBlockText(elig.reason));

    const pd = await readProxyDomain(publicClient);
    state.proxyDomain = pd.domain;
    if (!pd.typeHashMatches) throw new Error("EIP712Proxy の Attest typehash が想定と一致しません。");
    if (pd.domain.chainId !== CHAIN_ID) throw new AppError("wrong-network", `proxy ドメインの chainId が ${pd.domain.chainId} です。`);
    const block = await publicClient.getBlock();
    const deadline = selfRelayDeadline(block.timestamp);
    const data = encodeBadgeData(v.f);
    const message: ProxyAttestMessage = {
      attester: account,
      schema: BADGE_SCHEMA_UID,
      recipient: v.recipient,
      expirationTime: v.expirationTime,
      revocable: true,
      refUID: ZERO_BYTES32,
      data,
      value: 0n,
      deadline,
    };
    show(1);
    const signature = await signTypedDataV4(provider, account, proxyAttestTypedData(pd.domain, message));
    const recovered = await recoverProxyAttestSigner(pd.domain, message, signature);
    if (recovered.toLowerCase() !== account.toLowerCase()) throw new Error(`署名の復元アドレス ${recovered} が接続ウォレット ${account} と一致しません。`);
    const sig = splitSignature(signature);
    const request = {
      schema: BADGE_SCHEMA_UID,
      data: { recipient: v.recipient, expirationTime: v.expirationTime, revocable: true, refUID: ZERO_BYTES32, data, value: 0n },
      signature: { v: sig.v, r: sig.r, s: sig.s },
      attester: account,
      deadline,
    } as const;

    // 送信前にシミュレーションして、プール側の拒否理由をウォレット確認の前に表示する
    await publicClient.simulateContract({
      account,
      address: OWNERLESS_POOL_ADDRESS,
      abi: SELF_RELAY_POOL_ABI,
      functionName: "relayAttestByDelegation",
      args: [request],
    });
    const estimated = await publicClient.estimateContractGas({
      account,
      address: OWNERLESS_POOL_ADDRESS,
      abi: SELF_RELAY_POOL_ABI,
      functionName: "relayAttestByDelegation",
      args: [request],
    });
    const fees = await readSelfRelayFeePlan();
    const gas = relayGasLimitWithHeadroom(estimated);
    if (state.balance !== null && state.balance < gas * fees.maxFeePerGas) {
      throw new AppError("insufficient-funds", `insufficient funds: このウォレットのガス代（${NATIVE_SYMBOL}）が、立て替えに必要な額に足りません。`);
    }
    show(2);
    const hash = await walletClient.writeContract({
      account,
      chain: appChain,
      address: OWNERLESS_POOL_ADDRESS,
      abi: SELF_RELAY_POOL_ABI,
      functionName: "relayAttestByDelegation",
      args: [request],
      gas,
      maxFeePerGas: fees.maxFeePerGas,
      maxPriorityFeePerGas: fees.maxPriorityFeePerGas,
    });
    tx = hash;
    show(3);
    const receipt = await publicClient.waitForTransactionReceipt({ hash });
    if (receipt.status !== "success") throw new AppError("tx-failed", `トランザクションが失敗しました: ${hash}`);
    const relayed = parseAttestationRelayed(receipt.logs, OWNERLESS_POOL_ADDRESS);
    const uid = relayed?.uid ?? extractEventUid(receipt.logs, ATTESTED_TOPIC0);
    const fee = receipt.gasUsed * receipt.effectiveGasPrice;
    state.issue.ack = false;
    const ack = $("chk-ack") as HTMLInputElement | null;
    if (ack) ack.checked = false;
    recordIssuedBadge({
      uid: uid ?? undefined,
      issuer: account,
      recipient: v.recipient,
      eventName: v.f.eventName,
      category: v.f.category,
      description: v.f.description,
      time: nowSec(),
      expirationTime: Number(v.expirationTime),
      delegatedViaProxy: true,
      txHash: hash,
    });
    state.home.loadedFor = null;
    setIssueOut({
      kind: "self-relayed",
      recipient: v.recipient,
      expirationTime: v.expirationTime,
      issuer: account,
      txHash: hash,
      uid,
      gasUsed: receipt.gasUsed,
      fee,
      reimbursedWei: relayed ? relayed.reimbursedWei : null,
    });
    void refreshBalance();
    void refreshPoolStatus();
  } catch (err) {
    show(idx, true, err);
  } finally {
    state.issue.busy = false;
    syncIssue();
  }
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
          <dt>${esc(t("result.gasFee"))}</dt><dd data-out="fee">${n.gasUsed} gas ／ ${formatEther(n.fee)} ${NATIVE_SYMBOL}</dd>
        </dl></div></details>`,
    `data-result="revoke-direct"`,
  );
}

function renderViewResult(): string {
  const v = state.view;
  const h = renderViewNotice(v.notice);
  if (v.searching) {
    return `${h}${renderCertSkeleton(2)}`;
  }
  if (v.error) {
    return `${h}${renderErrorNotice(v.error)}<div class="actions"><button class="btn" type="button" data-action="retry-search">${esc(t("view.retry"))}</button></div>`;
  }
  if (!v.searched) return h;
  const partialHtml = renderPartialWarning(v.partial, "view", "retry-search", t("view.retry"));
  if (v.badges.length === 0) {
    // 一部取得できなかったときは「見つかりませんでした」と断言せず、警告だけを出す
    if (partialHtml) return `${h}${partialHtml}`;
    return `${h}${renderNotice("info", t("view.notFoundTitle"), esc(t("view.notFoundBody")))}`;
  }
  const { visible, muted } = partitionMutedBadges(v.badges, state.mute.uids);
  const c = countByStatus(visible);
  const keys: [FilterKey, string][] = [["all", t("view.filterAll")], ["valid", t("status.valid")], ["expired", t("status.expired")], ["revoked", t("status.revoked")]];
  const shown = v.filter === "all" ? visible : visible.filter((b) => b.status === v.filter);
  const connectHint =
    !state.account && visible.some((b) => b.status !== "revoked" && b.revocable)
      ? `<p class="hint">${esc(t("view.connectToRevokeHint"))} <button class="btn small ghost" type="button" data-action="connect">${esc(t("wallet.connect"))}</button></p>`
      : "";
  const summaryText =
    muted.length > 0
      ? t("mute.summaryWithMuted", { n: v.badges.length, m: muted.length })
      : tp("view.summary", c.all, { valid: c.valid, expired: c.expired, revoked: c.revoked });
  return `${h}
    ${partialHtml}
    ${renderMuteToast()}
    <p class="lead" style="margin:var(--sp-5) 0 0" data-count="${v.badges.length}">${esc(summaryText)}</p>
    <div class="filters" role="group" aria-label="${esc(t("view.filterLabel"))}">${keys
      .map(([k, l]) => `<button type="button" data-filter="${k}" aria-pressed="${v.filter === k}">${esc(l)}<span class="n">${c[k]}</span></button>`)
      .join("")}</div>
    ${connectHint}
    ${shown.length === 0 ? `<p class="hint">${esc(t("view.noneInFilter"))}</p>` : `<div class="badge-list">${shown.map((b) => renderBadgeCard(b, { account: state.account, allowMute: true, gasFishTargets: currentGasFishTargets() })).join("")}</div>`}
    ${renderMutedSection(muted)}`;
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
    const { badges, source, fallbackReason, partialFailures } = await loadBadges(addr, publicClient);
    v.badges = badges;
    v.partial = partialFailures;
    v.searched = true;
    v.source = source === "blockscout" ? { kind: "blockscout" } : { kind: "rpc", reason: fallbackReason || undefined };
    history.replaceState(null, "", `#/view/${addr}`);
  } catch (err) {
    v.badges = [];
    v.partial = [];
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
  const poolAvail = state.pool.availability === "available";
  const selfPayFallback = signed && !poolAvail;
  const zeroGas = (!signed || selfPayFallback) && state.balance === 0n;
  const d = b.data;
  const deadlineEst = formatJstHHMM(nowSec() + state.poolDeadlineSec);
  const feeInfo = signed
    ? poolAvail
      ? `<p class="hint" id="rv-fee">${esc(t("pool.revokeFeeFree"))}<br>${esc(t("pool.deadlineUntil", { time: deadlineEst }))}</p>${renderPoolStatusBanner(state.pool)}`
      : `${renderPoolStatusBanner(state.pool)}<p class="hint" id="rv-fee">${esc(t("pool.revokeFeeSelf", { fee: "0.0011", unit: NATIVE_SYMBOL }))}</p>`
    : `<p class="hint" id="rv-fee">${esc(t("pool.revokeFeeSelf", { fee: "0.0011", unit: NATIVE_SYMBOL }))}</p>`;
  return `
    <div class="modal-head"><h2 id="dlg-t">${esc(t("revoke.dialogTitle"))}</h2></div>
    <div class="modal-body">
      <div class="target-box"><strong lang="">${esc(d?.eventName ?? t("card.undecodable"))}</strong>${d ? `<span lang="">（${esc(d.category)}）</span>` : ""}<br><span class="hint">${esc(t("revoke.targetRecipient", { recipient: short(b.recipient) }))} ／ ${esc(t("revoke.targetIssued", { time: fmtTime(b.time) }))} ／ No. ${esc(shortUid(b.uid))}</span></div>
      ${renderNotice("danger", t("revoke.irreversibleTitle"), esc(t("revoke.irreversibleBody")))}
      ${feeInfo}
      <p class="hint">${esc(t("pool.revokeFailNoOp"))}</p>
      ${zeroGas ? `<p class="hint">${esc(t("revoke.zeroGasHint"))}</p>` : ""}
      ${signed && !selfPayFallback ? renderPoolDeadlineSelect("sel-deadline-r", { kind: "revoke", badge: b }) : ""}
    </div>
    <div class="modal-foot">
      <button class="btn" type="button" autofocus id="btn-revoke-cancel">${esc(t("common.cancel"))}</button>
      <button class="btn danger-solid" type="button" id="btn-revoke-exec">${esc(selfPayFallback ? t("pool.revokeExecuteSelf") : t("revoke.execute"))}</button>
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

/** まとめて発行を最初からやり直す（署名セッション・結果・署名データを消し、入力内容は残す）。 */
function restartBulk() {
  state.bulk.session = null;
  state.bulk.result = null;
  payloads.delete("bulk");
  state.bulk.check = { tx: "", busy: false, error: undefined };
  setIssueOut(null);
  syncIssue();
}

/** 「最初からやり直す」の確認ダイアログ（署名済みがあるときだけ）。既存のモーダル部品（dialog.modal）を使う。 */
/** 確認ダイアログの文言。発行済みの結果から「新しくまとめて発行」を押したときは、やり直しではなく新しい発行の文言にする。 */
function restartConfirmKeys(): { title: string; body: string; ok: string } {
  return state.issue.out?.kind === "bulk-issued"
    ? { title: "bulk.newBatchConfirmTitle", body: "bulk.newBatchConfirmBody", ok: "bulk.newBatchConfirmOk" }
    : { title: "bulk.restartConfirmTitle", body: "bulk.restartConfirmBody", ok: "bulk.restartConfirmOk" };
}

function openRestartConfirm() {
  const n = state.bulk.session?.items.length ?? 0;
  const k = restartConfirmKeys();
  modalRoot.innerHTML = `<dialog class="modal" id="dlg-restart" aria-labelledby="dlg-restart-t"><div id="dlg-inner">
    <div class="modal-head"><h2 id="dlg-restart-t">${esc(t(k.title))}</h2></div>
    <div class="modal-body"><p style="margin:0">${esc(t(k.body, { n }))}</p></div>
    <div class="modal-foot">
      <button class="btn" type="button" autofocus id="btn-restart-cancel">${esc(t("common.cancel"))}</button>
      <button class="btn danger-solid" type="button" id="btn-restart-ok">${esc(t(k.ok))}</button>
    </div>
  </div></dialog>`;
  const dlg = $("dlg-restart") as HTMLDialogElement;
  dlg.addEventListener("close", () => {
    modalRoot.innerHTML = "";
    (document.querySelector<HTMLElement>('[data-action="bulk-restart"]') ?? document.querySelector<HTMLElement>("[data-run-issue]"))?.focus();
  });
  dlg.showModal();
}
function closeRestartConfirm() {
  ($("dlg-restart") as HTMLDialogElement | null)?.close();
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
      if (state.balance === 0n) throw new AppError("insufficient-funds", `insufficient funds: このウォレットのガス代（${NATIVE_SYMBOL}）が 0 です。`);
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

function selectTab(tabName: AppTab) {
  readIssueForm();
  if ($("v-address")) state.view.address = fieldVal("v-address");
  if ($("home-address")) state.home.searchAddr = fieldVal("home-address");
  state.tab = tabName;
  history.replaceState(null, "", tabToHash(tabName));
  render();
  if (tabName === "home" && state.account) ensureHomeLoaded();
}

document.addEventListener("click", (ev) => {
  const target = ev.target as HTMLElement;
  const closest = <T extends HTMLElement = HTMLElement>(sel: string) => target.closest<T>(sel);

  const tab = closest("[data-tab]");
  if (tab) {
    ev.preventDefault();
    return selectTab(parseTabAttr(tab.dataset.tab));
  }
  if (closest("#btn-home-search")) return doHomeSearch();
  if (closest("#btn-donate-submit")) return void runDonate();
  if (closest("#btn-give-submit")) return void runGive();
  if (closest("#btn-give-reload-target")) return void refreshGasFishConfig(true);
  if (closest("#btn-give-send-again")) {
    state.give.out = null;
    render();
    return;
  }
  if (closest("#btn-give-view-list")) {
    if (state.account) {
      state.view.address = state.account;
      state.tab = "view";
      history.replaceState(null, "", `#/view/${state.account}`);
      render();
      void doSearch();
    } else {
      selectTab("view");
    }
    return;
  }
  const muteBtn = closest("[data-mute-uid]");
  if (muteBtn) {
    const uid = muteBtn.dataset.muteUid!;
    const res = muteBadge(uid);
    state.mute.uids = res.muted;
    state.mute.toast = { uid, persisted: res.persisted };
    if (state.tab === "view") updateView();
    else if (state.tab === "home") updateHomeSections();
    return;
  }
  const unmuteBtn = closest("[data-unmute-uid]");
  if (unmuteBtn) {
    const uid = unmuteBtn.dataset.unmuteUid!;
    const res = unmuteBadge(uid);
    state.mute.uids = res.muted;
    if (state.mute.toast?.uid.toLowerCase() === uid.toLowerCase()) state.mute.toast = null;
    if (state.tab === "view") updateView();
    else if (state.tab === "home") updateHomeSections();
    return;
  }
  if (closest("#btn-mute-undo") && state.mute.toast) {
    const res = unmuteBadge(state.mute.toast.uid);
    state.mute.uids = res.muted;
    state.mute.toast = null;
    if (state.tab === "view") updateView();
    else if (state.tab === "home") updateHomeSections();
    return;
  }
  if (closest("#btn-mute-toggle")) {
    state.mute.showList = !state.mute.showList;
    if (state.tab === "view") updateView();
    else if (state.tab === "home") updateHomeSections();
    return;
  }
  if (closest("[data-action='fallback-self-pay']")) {
    state.mode = "A";
    state.modeTouched = true;
    setIssueOut(null);
    return render("btn-attest");
  }
  if (closest("[data-action='fallback-resign']")) {
    setIssueOut(null);
    return void runSignDelegated();
  }
  if (closest("[data-action='fallback-keep-waiting']")) {
    if (state.issue.out?.kind === "signed") {
      state.issue.out.signed.timedOut = false;
      setIssueOut(state.issue.out);
    }
    return;
  }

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
  if (closest("[data-bulk-csv]")) return downloadBulkCsv();
  if (closest("#btn-batch-check")) return void checkBatchTx();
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
  if (closest("#btn-restart-cancel")) return closeRestartConfirm();
  if (closest("#btn-restart-ok")) {
    closeRestartConfirm();
    return restartBulk();
  }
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
      case "bulk-resume":
        return void runBulkSign(true);
      case "bulk-restart":
        // 署名済みがあるときは、破棄してよいか既存のモーダル（dialog.modal）で確認する（レビュー P3-8）
        if ((state.bulk.session?.items.length ?? 0) > 0) return openRestartConfirm();
        return restartBulk();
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
  if (el.name === "theme") {
    // 表示テーマ。<html data-theme> の差し替えだけで、再描画はしない。
    const next: Theme = el.value === "dark" ? "dark" : "light";
    applyTheme(next);
    return;
  }
  if (el.name === "rcpt") {
    readIssueForm();
    state.rcpt = el.value === "bulk" ? "bulk" : "single";
    invalidateStaleSignedPayload();
    return render(el.id);
  }
  if (el.id === "f-bulk-file") {
    const f = el.files?.[0];
    if (f) void loadBulkFile(f);
    return;
  }
  if (el.name === "mode") {
    readIssueForm();
    state.mode = el.value === "B" || el.value === "S" ? el.value : "A";
    state.modeTouched = true;
    invalidateStaleSignedPayload();
    return render(el.id);
  }
  if (el.name === "exp") {
    readIssueForm();
    state.issue.preset = el.value as ExpiryPreset;
    delete state.fieldErrors.exp;
    invalidateStaleSignedPayload();
    return render(el.id);
  }
  if (el.id === "chk-ack") {
    state.issue.ack = el.checked;
    return syncIssue();
  }
  if (el.id === "sel-deadline" || el.id === "sel-deadline-r") {
    state.deadlineDays = Number(el.value) || 3;
    if (el.id === "sel-deadline") invalidateStaleSignedPayload();
  }
});

document.addEventListener("input", (ev) => {
  const el = ev.target as HTMLInputElement;
  if (el.id === "f-bulk") {
    state.bulk.text = el.value;
    state.bulk.fileMsg = null;
    const m = $("bulk-file-msg");
    if (m) m.textContent = "";
    invalidateStaleSignedPayload();
    updateBulkPanel();
  }
  if (el.id === "f-batch-tx") state.bulk.check.tx = el.value;
  if (state.rcpt === "bulk" && (el.id === "f-event" || el.id === "f-category" || el.id === "f-desc")) {
    readIssueForm();
    updateBulkPanel();
  }
  if (el.id === "f-event" || el.id === "f-category" || el.id === "f-desc" || el.id === "f-recipient" || el.id === "f-exp") invalidateStaleSignedPayload();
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
  if (el.id === "f-event" || el.id === "f-category" || el.id === "f-desc" || el.id === "f-recipient" || el.id === "f-exp") updatePreview();
  if (el.id === "f-event" || el.id === "f-category" || el.id === "f-desc" || el.id === "f-recipient" || el.id === "f-exp" || el.id === "f-bulk") scheduleFeeEstimate();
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
  if (el.id === "f-batch-tx" && (ev as KeyboardEvent).key === "Enter") return void checkBatchTx();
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
  return parseRouteFromHash(location.hash);
}

window.addEventListener("hashchange", () => {
  const r = routeFromHash();
  if (r.addr) state.view.address = r.addr;
  if (r.tab !== state.tab || r.addr) {
    state.tab = r.tab;
    render();
    if (r.tab === "view" && r.addr) void doSearch();
    if (r.tab === "home" && state.account) ensureHomeLoaded();
  }
});

// ---------------------------------------------------------------- 入力が変わったら古い署名データを消す（レビュー P3-9）
/**
 * 署名済みパネル（1 人／まとめて）が出ている状態で、発行の入力（内容・相手・期限・方法）が変わったら、
 * その署名データは画面の内容と合わなくなるので、パネルと payload を消す。
 * 途中で中断した署名（ロック中）は入力欄が無効なので、ここには来ない。
 */
function invalidateStaleSignedPayload() {
  const o = state.issue.out;
  if (!o || (o.kind !== "signed" && o.kind !== "bulk-signed")) return;
  if (o.kind === "bulk-signed") {
    state.bulk.session = null;
    state.bulk.check = { tx: "", busy: false, error: undefined };
    payloads.delete("bulk");
  } else payloads.delete("issue");
  setIssueOut(null);
}

// ---------------------------------------------------------------- 署名の消失を防ぐ（レビュー P2-3）
/**
 * まとめて発行の署名が、まだ発行されていない状態で残っているか。
 *  - 署名の途中（ウォレットの署名待ち = busy）
 *  - 署名済みの分がある（中断中・署名完了パネル）で、結果（発行済み）が出ていない
 * 署名はメモリにしか無いので、タブを閉じる・再読み込みすると消える。
 */
function hasUnissuedBulkSignatures(): boolean {
  const sess = state.bulk.session;
  if (!sess) return false;
  const out = state.issue.out;
  if (out?.kind === "bulk-issued") return false;
  if (sess.items.length > 0) return true;
  return state.issue.busy && out?.kind === "progress" && out.flow === "bulk-signed";
}

window.addEventListener("beforeunload", (ev) => {
  if (!hasUnissuedBulkSignatures()) return;
  ev.preventDefault();
  // 文言はブラウザ標準の確認ダイアログになる（独自の文言は表示されない）
  ev.returnValue = t("bulk.leaveWarning");
});

// ================================================================ 言語の切り替え
// 全体を描画し直す（結果パネルもモデルから作り直すので、すべて新しい言語になる）。
// フォーカスは選んだラジオに戻す（矢印キーで続けて切り替えられるように）。

onLangChange((lang) => {
  render(`lang-${lang}`);
  // 「最初からやり直す」の確認ダイアログが開いていれば、その文言も新しい言語にする
  const rd = $("dlg-restart");
  if (rd) {
    const n = state.bulk.session?.items.length ?? 0;
    const set = (sel: string, txt: string) => {
      const e = rd.querySelector(sel);
      if (e) e.textContent = txt;
    };
    const k = restartConfirmKeys();
    set("#dlg-restart-t", t(k.title));
    set(".modal-body p", t(k.body, { n }));
    set("#btn-restart-cancel", t("common.cancel"));
    set("#btn-restart-ok", t(k.ok));
  }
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
  if (ev.key === "eas42.lang" && isLang(ev.newValue)) setLang(ev.newValue, false);
});

// ================================================================ 起動

applyDocumentLang();
document.body.insertAdjacentHTML("afterbegin", ICON_SPRITE);

(async () => {
  const r = routeFromHash();
  state.tab = r.tab;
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
  void refreshPoolStatus();
  void refreshGasFishConfig();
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
  if (state.tab === "home" && state.account) {
    render();
    ensureHomeLoaded();
  } else {
    renderChrome();
  }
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


// ================================================================
// Phase A: 無料枠ステータス・寄付画面・リレイ待ち・端末内ミュート
// ================================================================

function poolUnavailableReason(): string | undefined {
  switch (state.pool.availability) {
    case "daily-limit":
      return t("pool.dailyLimit");
    case "low-balance":
      return t("pool.lowBalance");
    case "error":
      return t("pool.loadFailed");
    case "loading":
      return t("pool.loading");
    default:
      return undefined;
  }
}

async function refreshPoolStatus() {
  try {
    const status = await fetchPoolStatus(publicClient);
    const { availability, lowWarning } = classifyPoolAvailability(status);
    state.pool = { availability, status, lowWarning };
  } catch (err) {
    state.pool = { availability: "error", errorMessage: (err as Error)?.message ?? String(err) };
  }
  const slot = $("pool-status-slot");
  if (slot) slot.innerHTML = renderPoolStatusBanner(state.pool, { showDonateLink: true });
  // 発行方法の選択肢（P / S）はプール状態で有効・無効が変わるため、状態取得後に描き直す
  if (state.tab === "issue" && !state.issue.busy) {
    const group = document.querySelector<HTMLElement>("fieldset.mode-group");
    if (group) {
      const e = selfRelayEligibilityNow();
      const tmp = document.createElement("div");
      tmp.innerHTML = renderModeSelect({
        name: "mode",
        value: state.mode,
        balance: state.balance,
        bulk: state.rcpt === "bulk",
        pool: { enabled: true, disabled: state.pool.availability !== "available", reason: poolUnavailableReason() },
        selfRelay: { enabled: true, disabled: !e.ok, reason: e.ok ? undefined : selfRelayBlockText(e.reason) },
      });
      const next = tmp.querySelector("fieldset.mode-group");
      if (next) group.replaceWith(next);
    }
    const note = $("self-relay-note");
    if (note && state.mode === "S") note.outerHTML = renderSelfRelayNote();
    syncIssue();
  }
  const tech = $("tech");
  if (tech) tech.outerHTML = renderTech();
}

/**
 * プール経由の署名期限選択＋署名内容の人が読める要約。
 * 発行タブ（kind: "issue"）は入力中の issueForm を、取り消しモーダル（kind: "revoke"）は対象バッジだけを参照する
 * （取り消しモーダルに発行タブの古い入力値や発行文言を出さない）。
 */
function renderPoolDeadlineSelect(
  id = "sel-pool-deadline",
  ctx: { kind: "issue" } | { kind: "revoke"; badge: Badge } = { kind: "issue" },
): string {
  const est = formatJstHHMM(nowSec() + state.poolDeadlineSec);
  const mins = Math.round(state.poolDeadlineSec / 60);
  let summary: string;
  if (ctx.kind === "revoke") {
    const b = ctx.badge;
    summary = t("pool.revokeSignHumanSummary", {
      addr: short(b.recipient),
      eventName: b.data?.eventName ?? t("card.undecodable"),
      uid: shortUid(b.uid),
      time: est,
    });
  } else {
    const rcpt = issueForm.recipient.trim() || "0x…";
    const evt = issueForm.eventName.trim() || t("preview.eventPlaceholder");
    summary = t("pool.signHumanSummary", { addr: short(rcpt), eventName: evt, time: est });
  }
  return `<div class="field" style="margin-top:12px">
    <label for="${id}">${esc(t("pool.deadlineLabel"))}</label>
    <select id="${id}" data-pool-deadline>
      <option value="1800" ${state.poolDeadlineSec === 1800 ? "selected" : ""}>${esc(t("pool.deadline30m"))}</option>
      <option value="3600" ${state.poolDeadlineSec === 3600 ? "selected" : ""}>${esc(t("pool.deadline60m"))}</option>
    </select>
    <div class="field-msg"><span class="msg">${esc(t("pool.deadlineRelative", { mm: mins, time: est }))}</span></div>
    <p class="hint" style="margin-top:6px" data-sign-summary="${ctx.kind}">${esc(summary)}</p>
  </div>`;
}

function renderPoolRelayPanel(m: SignedModel): string {
  const json = payloads.get(m.key)?.json ?? "";
  const deadlineSec = Number(m.deadline);
  const remSec = Math.max(0, deadlineSec - nowSec());
  const isExpired = !!m.expired || remSec === 0;
  const remMin = Math.floor(remSec / 60);
  const remS = remSec % 60;
  const jstDeadline = formatJstHHMM(deadlineSec);
  const isRevoke = m.kind === "revoke";

  if (m.relayedConfirmed) {
    const c = m.relayedConfirmed;
    return `<div data-result="relay-confirmed">
      ${renderNotice(
        "ok",
        isRevoke ? t("pool.revokeConfirmed") : t("pool.confirmedTitle"),
        `UID: <span class="mono">${esc(shortUid(c.uid))}</span> ・ Tx: ${txLinkHtml(c.txHash)}<br>${esc(t("donate.doneAt", { time: formatJstDateTime(c.confirmedAtSec) }))}`,
      )}
    </div>`;
  }

  const pendingBadge: Badge = {
    uid: zeroHash,
    recipient: m.recipient ?? (zeroHash.slice(0, 42) as Address),
    easAttester: EIP712_PROXY_ADDRESS,
    issuer: m.signer,
    delegatedViaProxy: true,
    time: BigInt(m.signedAtSec ?? nowSec()),
    expirationTime: m.expirationTime ?? 0n,
    revocationTime: 0n,
    revoked: false,
    expired: false,
    status: "valid",
    revocable: true,
    refUID: zeroHash,
    badgeType: "event",
    data: m.badgeData ?? issueForm,
    rawData: "0x",
    txHash: null,
    blockNumber: 0n,
  };

  let fallbackHtml = "";
  if (isExpired) {
    fallbackHtml = renderNotice(
      "danger",
      t("pool.expired"),
      `<div class="relay-fallback-actions">
        ${state.pool.availability === "available" ? `<button class="btn primary" type="button" data-action="fallback-resign">${esc(t("pool.resign"))}</button>` : ""}
        <button class="btn" type="button" data-action="fallback-self-pay">${esc(t("pool.selfPay"))}</button>
      </div>`,
      `data-relay-fallback="expired"`,
    );
  } else if (state.pool.availability !== "available" && state.pool.availability !== "loading") {
    fallbackHtml = renderNotice(
      "warn",
      t("pool.capWhileWaiting"),
      `<div class="relay-fallback-actions">
        <button class="btn primary" type="button" data-action="fallback-self-pay">${esc(t("pool.selfPay"))}</button>
      </div>`,
      `data-relay-fallback="cap"`,
    );
  } else if (m.timedOut) {
    fallbackHtml = renderNotice(
      "warn",
      t("pool.notRelayed"),
      `<div class="relay-fallback-actions">
        <button class="btn primary" type="button" data-action="fallback-self-pay">${esc(t("pool.selfPay"))}</button>
        <button class="btn" type="button" data-action="fallback-keep-waiting">${esc(t("pool.keepWaiting"))}</button>
      </div>`,
      `data-relay-fallback="timeout"`,
    );
  }

  return `<div data-result="pool-relay-wait">
    <div class="result-hero">${icon("i-clock", "big info")}<div>
      <h3>${esc(isRevoke ? t("signed.titleRevoke") : t("signed.titleIssue"))}</h3>
      <p class="hint" style="margin:0">${esc(t("status.pending"))}</p>
    </div></div>
    <div class="relay-wait-meta">
      <span>${esc(t("pool.deadlineUntil", { time: jstDeadline }))}</span>
      <span aria-live="polite" data-relay-rem-min="${remMin}">${esc(t("pool.remainingTime", { mm: remMin, ss: String(remS).padStart(2, "0") }))}</span>
    </div>
    ${fallbackHtml}
    ${!isRevoke ? renderBadgeCard(pendingBadge, { account: state.account, pendingSignature: true, pendingRelay: true }) : `<p class="badge-pending-chain-note" data-pending-note>${icon("i-info")}<span>${esc(t("pool.pendingRelayNote"))}</span></p>`}
    <div class="actions" style="margin-top:12px">
      <button class="btn" type="button" data-download="${m.key}">${esc(t("signed.download"))}</button>
      <button class="btn ghost" type="button" data-copy="${m.key}">${esc(t("common.copy"))}</button>
    </div>
    ${json ? `<details class="tech"><summary>${esc(t("signed.techSummary"))}</summary><div class="body"><pre class="json" data-payload-json="${m.key}">${esc(json)}</pre></div></details>` : ""}
  </div>`;
}

// ---------------------------------------------------------------- 寄付画面 (#/donate)

function currentDonateRaw(): string {
  return state.donate.preset === "custom" ? state.donate.custom : state.donate.preset;
}

async function estimateDonateGas() {
  const parsed = parseDonationInput(currentDonateRaw());
  if (!parsed.ok) {
    state.donate.gasFee = null;
    return;
  }
  try {
    const gasPrice = await publicClient.getGasPrice();
    let gas = 330_000n;
    if (state.account && !wrongNetwork()) {
      try {
        gas = await publicClient.estimateContractGas({
          account: state.account,
          address: OWNERLESS_POOL_ADDRESS,
          abi: OWNERLESS_POOL_ABI,
          functionName: "donate",
          value: parsed.wei,
        });
      } catch {
        /* 残高不足などでも参考ガス量を使用 */
      }
    }
    state.donate.gasFee = gas * gasPrice;
  } catch {
    state.donate.gasFee = 1_830_000_000_000_000n; // ~0.00183 TEST42 fallback
  }
  const el = $("donate-preconfirm-gas");
  if (el && state.donate.gasFee !== null) {
    el.textContent = t("donate.preconfirmGas", { fee: formatTokenAmount(state.donate.gasFee), unit: NATIVE_SYMBOL });
  }
  const tot = $("donate-preconfirm-total");
  if (tot && state.donate.gasFee !== null && parsed.ok) {
    tot.textContent = t("donate.preconfirmTotal", {
      total: formatTokenAmount(parsed.wei + state.donate.gasFee),
      unit: NATIVE_SYMBOL,
    });
  }
}

function renderDonateOut(out: DonateOut | null): string {
  if (!out) return "";
  if (out.kind === "signing") {
    return renderNotice("info", t("donate.signing"), "", `data-donate-state="signing"`);
  }
  if (out.kind === "submitted") {
    return renderNotice(
      "info",
      t("donate.submitted"),
      `Tx: ${txLinkHtml(out.txHash)}`,
      `data-donate-state="submitted"`,
    );
  }
  if (out.kind === "error") {
    // 寄付画面では「署名モードに切り替える」案内・ボタンを出さない（署名モードは寄付とは無関係）
    return renderErrorNotice(out.err, { allowSwitchMode: false, context: "donate" });
  }
  const issuedBadge: Badge = {
    uid: out.uid,
    recipient: out.donor,
    easAttester: OWNERLESS_POOL_ADDRESS,
    issuer: OWNERLESS_POOL_ADDRESS,
    delegatedViaProxy: false,
    time: BigInt(out.confirmedAtSec),
    expirationTime: 0n,
    revocationTime: 0n,
    revoked: false,
    expired: false,
    status: "valid",
    revocable: false,
    refUID: zeroHash,
    badgeType: "supporter",
    supporter: {
      tier: out.tier,
      amountWei: out.amountWei,
      donationCount: out.donationCount,
      cumulativeWei: out.cumulativeWei,
    },
    data: null,
    rawData: "0x",
    txHash: out.txHash,
    blockNumber: 0n,
  };
  return `<div data-donate-state="confirmed">
    ${renderNotice(
      "ok",
      t("donate.doneTitle"),
      `${esc(t("donate.doneSummary", {
        amount: formatTokenAmount(out.amountWei),
        unit: NATIVE_SYMBOL,
        tier: out.tier,
        count: out.donationCount,
        cumulative: formatTokenAmount(out.cumulativeWei),
      }))}<br>UID: <span class="mono">${esc(shortUid(out.uid))}</span> ・ Tx: ${txLinkHtml(out.txHash)}<br>${esc(t("donate.doneActualGas", { fee: formatTokenAmount(out.gasFeeWei), unit: NATIVE_SYMBOL }))} ・ ${esc(t("donate.doneAt", { time: formatJstDateTime(out.confirmedAtSec) }))}`,
    )}
    <div style="margin-top:14px">${renderBadgeCard(issuedBadge, { account: state.account })}</div>
  </div>`;
}

function renderDonate(): string {
  const unit = NATIVE_SYMBOL;
  const raw = currentDonateRaw();
  const parsed = parseDonationInput(raw);
  const gasFee = state.donate.gasFee ?? 1_830_000_000_000_000n;
  const exceedsBalance =
    parsed.ok && state.account && state.balance !== null && parsed.wei + gasFee > state.balance;

  let inputError = "";
  if (!parsed.ok) {
    if (parsed.reason === "empty") inputError = t("donate.errEmpty");
    else if (parsed.reason === "invalid") inputError = t("donate.errInvalid");
    else inputError = t("donate.errBelowMin", { min: "0.01", unit });
  } else if (exceedsBalance) {
    inputError = t("donate.errExceedsBalance");
  }

  const previewTier = parsed.ok ? parsed.tier : 1;
  const nextDelta = parsed.ok ? nextTierDelta(parsed.wei) : null;
  const previewCard = renderCertificateCard({
    kind: "preview",
    badgeType: "supporter",
    supporterTier: previewTier,
    eventName: t("supporter.title"),
    category: t("supporter.typeLabel"),
    certNo: "PREVIEW",
    recipient: state.account ?? "0x0000000000000000000000000000000000000000",
    issuedDate: fmtShortDate(BigInt(nowSec())),
    status: "preview",
  });

  const connSection = !hasProvider()
    ? renderNotice("info", t("donate.walletNotFound"), link("https://metamask.io/download/", t("donate.walletInstall")))
    : state.connecting
      ? `<p class="hint" role="status"><span class="spin" aria-hidden="true"></span>${esc(t("donate.connecting"))}</p>`
      : !state.account
        ? `<div class="actions" style="margin-top:8px"><p class="hint" style="margin:0">${esc(t("donate.connectNeeded"))}</p><button class="btn primary" type="button" id="btn-connect">${esc(t("wallet.connect"))}</button></div>`
        : wrongNetwork()
          ? ""
          : `<div class="home-conn"><span class="dot" aria-hidden="true"></span><span>${esc(t("wallet.connectedStatus", { addr: short(state.account), network: t(IS_MAINNET ? "techPool.mainnetName" : "techPool.testnetName") }))}${state.balance !== null ? ` ・ ${esc(t("donate.balance", { balance: formatTokenAmount(state.balance), unit }))}` : ""}</span></div>`;

  const canSubmit =
    !!state.account && !wrongNetwork() && parsed.ok && !exceedsBalance && !state.donate.busy;

  return `<section class="card" aria-labelledby="h-donate">
    <h2 id="h-donate">${esc(t("donate.title"))}</h2>
    <p class="lead">${esc(t("donate.lead"))}</p>
    <div class="donate-section">${connSection}</div>

    <div class="donate-section">
      <fieldset class="donate-presets" role="radiogroup" aria-label="${esc(t("donate.amountLabel"))}">
        ${DONATION_PRESETS.map((amt, idx) => `<label class="donate-preset">
          <input class="sr-only" type="radio" name="donate-preset" value="${amt}" data-donate-preset="${amt}" ${state.donate.preset === amt ? "checked" : ""}>
          <span class="donate-preset-amt">${amt} ${unit}</span>
          <span class="donate-preset-tier">${esc(t("supporter.tier", { n: idx + 1 }))}</span>
        </label>`).join("")}
        <label class="donate-preset">
          <input class="sr-only" type="radio" name="donate-preset" value="custom" data-donate-preset="custom" ${state.donate.preset === "custom" ? "checked" : ""}>
          <span class="donate-preset-amt">${esc(t("donate.customOption"))}</span>
          <span class="donate-preset-tier">0.01+ ${unit}</span>
        </label>
      </fieldset>
      ${state.donate.preset === "custom" ? `<div class="donate-custom-row">
        <input id="donate-custom" type="text" inputmode="decimal" class="mono" value="${esc(state.donate.custom)}" placeholder="${esc(t("donate.customPlaceholder"))}" aria-label="${esc(t("donate.customOption"))}" />
        <span class="donate-unit">${unit}</span>
      </div>` : ""}
      ${inputError ? `<p class="field-msg" style="color:var(--danger);margin-top:8px" role="alert">${icon("i-warn")}${esc(inputError)}</p>` : ""}
      <div class="donate-tier-row" aria-live="polite">
        ${parsed.ok ? `<span class="donate-tier-pill">${esc(t("supporter.tier", { n: parsed.tier }))}</span>` : ""}
        ${nextDelta ? `<span class="hint">${esc(t("donate.nextTierHint", { diff: formatTokenAmount(nextDelta.diffWei), unit, next: nextDelta.nextTier }))}</span>` : ""}
      </div>
    </div>

    <div class="donate-section">
      <h3 class="sec-h">${esc(t("donate.previewTitle"))}</h3>
      <div class="donate-preview-wrap">${previewCard}</div>
    </div>

    <div class="donate-section">
      <h3 class="sec-h">${esc(t("donate.preconfirmTitle"))}</h3>
      <ul class="donate-preconfirm">
        <li>${esc(t("donate.preconfirmAmount", { amount: parsed.ok ? formatTokenAmount(parsed.wei) : "—", unit }))}</li>
        <li id="donate-preconfirm-gas">${esc(t("donate.preconfirmGas", { fee: formatTokenAmount(gasFee), unit }))}</li>
        <li id="donate-preconfirm-total">${esc(t("donate.preconfirmTotal", { total: parsed.ok ? formatTokenAmount(parsed.wei + gasFee) : "—", unit }))}</li>
        <li>${esc(t("donate.preconfirmOwnerless"))}</li>
        <li>${esc(t("donate.preconfirmPurpose", { unit }))}</li>
        <li>${esc(t("donate.preconfirmAtomic"))}</li>
        <li>${esc(t("donate.preconfirmRollback"))}</li>
        <li>${esc(t("donate.preconfirmPublic"))}</li>
      </ul>
      ${state.account ? `<div class="actions" style="margin-top:16px">
        <button class="btn primary" type="button" id="btn-donate-submit"${canSubmit ? "" : " disabled"}>${state.donate.busy ? `<span class="spin" aria-hidden="true"></span>` : ""}${esc(t("donate.submit"))}</button>
      </div>` : ""}
    </div>

    <div id="donate-result" aria-live="polite">${renderDonateOut(state.donate.out)}</div>

    <div class="donate-section">
      <p class="donate-direct-warn">${icon("i-warn")} ${esc(t("donate.directTransferWarn"))}</p>
      <p class="hint">${esc(t("donate.poolAddressLabel"))}: ${renderAddress(OWNERLESS_POOL_ADDRESS, { full: true })} ／ ${link(addressUrl(OWNERLESS_POOL_ADDRESS), t("tech.explorer"))}</p>
    </div>
  </section>`;
}

async function runDonate() {
  if (state.donate.busy) return;
  const parsed = parseDonationInput(currentDonateRaw());
  if (!parsed.ok) return;
  try {
    const w = await requireWallet();
    state.donate.busy = true;
    state.donate.out = { kind: "signing" };
    render();
    const txHash = await w.walletClient.writeContract({
      address: OWNERLESS_POOL_ADDRESS,
      abi: OWNERLESS_POOL_ABI,
      functionName: "donate",
      value: parsed.wei,
      account: w.account,
      chain: appChain,
    });
    state.donate.out = { kind: "submitted", txHash };
    render();
    const receipt = await publicClient.waitForTransactionReceipt({ hash: txHash });
    if (receipt.status !== "success") {
      throw new AppError("tx-failed", "donate() transaction reverted");
    }
    let uid: Hex = zeroHash;
    let tier: number = parsed.tier;
    let donationCount = 1;
    let cumulativeWei = parsed.wei;
    for (const log of receipt.logs) {
      if (log.address.toLowerCase() === OWNERLESS_POOL_ADDRESS.toLowerCase()) {
        try {
          const dec = decodeEventLog({ abi: OWNERLESS_POOL_ABI, data: log.data, topics: log.topics });
          if (dec.eventName === "Donated") {
            uid = dec.args.uid;
            tier = Number(dec.args.tier);
            donationCount = Number(dec.args.donationCount);
            cumulativeWei = dec.args.cumulativeWei;
          }
        } catch {
          /* ignore non-matching logs */
        }
      }
    }
    const gasFeeWei = receipt.gasUsed * receipt.effectiveGasPrice;
    state.donate.out = {
      kind: "confirmed",
      txHash,
      uid,
      amountWei: parsed.wei,
      tier,
      donationCount,
      cumulativeWei,
      gasFeeWei,
      confirmedAtSec: nowSec(),
      donor: w.account,
    };
    await refreshBalance();
    void refreshPoolStatus();
    if (state.account) {
      try {
        const ds = await fetchDonorStats(publicClient, state.account);
        state.donate.donorCount = ds.count;
        state.donate.donorCumulativeWei = ds.cumulativeWei;
      } catch {
        /* ignore */
      }
    }
  } catch (err) {
    state.donate.out = { kind: "error", err };
  } finally {
    state.donate.busy = false;
    render();
  }
}


// ---------------------------------------------------------------- Gas FISH 送金連動バッジ (#/give)

function formatBoldLead(text: string): string {
  const idx = text.search(/[：:]/);
  if (idx === -1) return esc(text);
  const head = text.slice(0, idx + 1);
  const rest = text.slice(idx + 1);
  return `<strong>${esc(head)}</strong>${esc(rest)}`;
}

function currentGasFishTargets(): { burns?: string; internal?: string } | undefined {
  if (!state.give.config) return undefined;
  return { burns: state.give.config.burnsAddress, internal: state.give.config.internalAddress };
}

function currentGiveRaw(): string {
  return state.give.preset === "custom" ? state.give.custom : state.give.preset;
}

function currentGiveMinWei(): bigint {
  return state.give.config?.minAmountWei ?? DEFAULT_GAS_FISH_MIN_WEI;
}

function selectedGiveAddress(): Address | null {
  if (!state.give.config) return null;
  return state.give.targetId === TARGET_BURNS
    ? state.give.config.burnsAddress
    : state.give.config.internalAddress;
}

function renderTechGasFishRows(): string {
  const relayAddr = getGasFishRelayAddress();
  const schemaUid = getGasFishSchemaUid();
  const cfg = state.give.config;
  const minDisplay = formatTokenAmount(currentGiveMinWei());
  const addrCell = (id: GasFishTargetId) => {
    if (!relayAddr) return esc(t("techGasFish.unset"));
    if (state.give.configState === "loading") return esc(t("tech.loading"));
    if (state.give.configState !== "ok" || !cfg) return esc(t("techPool.loadFailed"));
    const a = id === TARGET_BURNS ? cfg.burnsAddress : cfg.internalAddress;
    return `${esc(GAS_FISH_TARGET_LABELS[id])}<br>${renderAddress(a, { full: true })}`;
  };
  return `
      <dt>${esc(t("techGasFish.relayContract"))}</dt><dd>${relayAddr ? `${renderAddress(relayAddr, { full: true })} ／ ${link(addressUrl(relayAddr), t("tech.explorer"))}` : esc(t("techGasFish.unset"))}</dd>
      <dt>${esc(t("techGasFish.target0"))}</dt><dd>${addrCell(TARGET_BURNS)}</dd>
      <dt>${esc(t("techGasFish.target1"))}</dt><dd>${addrCell(TARGET_INTERNAL)}</dd>
      <dt>${esc(t("techGasFish.schemaUid"))}</dt><dd class="mono">${schemaUid ? esc(schemaUid) : esc(t("techGasFish.unset"))}</dd>
      <dt>${esc(t("techGasFish.schema"))}</dt><dd class="mono">${esc(GAS_FISH_SCHEMA_STRING)}</dd>
      <dt>${esc(t("techGasFish.settings"))}</dt><dd>${esc(t("techGasFish.settingsValue", { min: minDisplay, unit: NATIVE_SYMBOL }))}</dd>`;
}

async function refreshGasFishConfig(force = false) {
  const relayAddr = getGasFishRelayAddress();
  if (!relayAddr) {
    state.give.configState = "unavailable";
    state.give.config = null;
    if (state.tab === "give" || state.techOpen) render();
    return;
  }
  if (!force && state.give.configState === "ok" && state.give.config) return;
  state.give.configState = "loading";
  if (state.tab === "give") render();
  try {
    const cfg = await fetchGasFishConfig(publicClient, relayAddr);
    if (!cfg) {
      state.give.configState = "unavailable";
      state.give.config = null;
    } else {
      state.give.configState = "ok";
      state.give.config = cfg;
    }
  } catch {
    state.give.configState = "error";
    state.give.config = null;
  }
  if (state.tab === "give" || state.techOpen) render();
}

async function refreshGasFishStats() {
  const relayAddr = getGasFishRelayAddress();
  if (!relayAddr || !state.account) {
    state.give.statsState = "idle";
    return;
  }
  state.give.statsState = "loading";
  try {
    const st = await fetchContributorStats(publicClient, state.account, relayAddr);
    state.give.contributorCount = st.count;
    state.give.contributorCumulativeWei = st.cumulativeWei;
    state.give.statsState = "ok";
  } catch {
    state.give.statsState = "error";
  }
  if (state.tab === "give") render();
}

let giveEstimateSeq = 0;
async function estimateGiveGas() {
  const seq = ++giveEstimateSeq;
  const relayAddr = getGasFishRelayAddress();
  const parsed = parseGasFishInput(currentGiveRaw(), currentGiveMinWei());
  if (!parsed.ok || !relayAddr || state.give.configState !== "ok") {
    state.give.gasState = "idle";
    state.give.gasFee = null;
    updateGivePreconfirmGasDom(parsed);
    return;
  }
  state.give.gasState = "estimating";
  state.give.gasFee = null;
  updateGivePreconfirmGasDom(parsed);
  try {
    const gasPrice = await publicClient.getGasPrice();
    let gas = 340_000n;
    if (state.account && !wrongNetwork()) {
      try {
        gas = await publicClient.estimateContractGas({
          account: state.account,
          address: relayAddr,
          abi: OWNERLESS_GAS_FISH_RELAY_ABI,
          functionName: "contribute",
          args: [state.give.targetId],
          value: parsed.wei,
        });
      } catch {
        /* 残高不足などでも参考ガス量を使用 */
      }
    }
    if (seq !== giveEstimateSeq) return;
    state.give.gasFee = gas * gasPrice;
    state.give.gasState = "ok";
  } catch {
    if (seq !== giveEstimateSeq) return;
    state.give.gasFee = null;
    state.give.gasState = "error";
  }
  updateGivePreconfirmGasDom(parsed);
}

function updateGivePreconfirmGasDom(parsed: ReturnType<typeof parseGasFishInput>) {
  const unit = NATIVE_SYMBOL;
  const el = $("give-preconfirm-gas");
  if (el) {
    if (!parsed.ok) el.textContent = t("give.preconfirmGasEmpty");
    else if (state.give.gasState === "estimating") el.textContent = t("give.preconfirmGasEstimating");
    else if (state.give.gasState === "error" || state.give.gasFee === null) el.textContent = t("give.preconfirmGasFailed");
    else el.textContent = t("give.preconfirmGas", { fee: formatTokenAmount(state.give.gasFee), unit });
  }
  const tot = $("give-preconfirm-total");
  if (tot) {
    if (!parsed.ok || state.give.gasFee === null) tot.textContent = t("give.preconfirmTotalEmpty");
    else tot.textContent = t("give.preconfirmTotal", { total: formatTokenAmount(parsed.wei + state.give.gasFee), unit });
  }
}

async function ensureGiveLoaded() {
  if (state.give.configState === "loading" || (!state.give.config && getGasFishRelayAddress() && state.give.configState !== "error")) {
    await refreshGasFishConfig();
  }
  if (state.account && state.give.statsState === "idle") {
    void refreshGasFishStats();
  }
  if (state.give.gasState === "idle") {
    void estimateGiveGas();
  }
}

function renderGiveOut(out: GiveOut | null): string {
  if (!out) return "";
  if (out.kind === "signing") {
    return renderNotice("info", t("give.signing"), "", `data-give-state="signing"`);
  }
  if (out.kind === "submitted") {
    return renderNotice(
      "info",
      t("give.submitted"),
      `Tx: ${txLinkHtml(out.txHash)}`,
      `data-give-state="submitted"`,
    );
  }
  if (out.kind === "error") {
    return renderErrorNotice(out.err, { allowSwitchMode: false, context: "give" });
  }
  const relayAddr = getGasFishRelayAddress() ?? ("0x0000000000000000000000000000000000000000" as Address);
  const targetLabel = gasFishTargetLabel(out.targetId) ?? t("gasfish.unknownTarget", { n: out.targetId });
  const countStr = out.contributionCount !== null ? String(out.contributionCount) : "—";
  const cumStr = out.cumulativeWei !== null ? formatTokenAmount(out.cumulativeWei) : "—";
  const issuedBadge: Badge = {
    uid: out.uid,
    recipient: out.contributor,
    easAttester: relayAddr,
    issuer: relayAddr,
    delegatedViaProxy: false,
    time: BigInt(out.confirmedAtSec),
    expirationTime: 0n,
    revocationTime: 0n,
    revoked: false,
    expired: false,
    status: "valid",
    revocable: false,
    refUID: zeroHash,
    badgeType: "gasfish",
    gasfish: {
      targetId: out.targetId,
      amountWei: out.amountWei,
      contributionCount: out.contributionCount ?? 1,
      cumulativeWei: out.cumulativeWei ?? out.amountWei,
    },
    data: null,
    rawData: "0x",
    txHash: out.txHash,
    blockNumber: 0n,
  };
  return `<div data-give-state="confirmed">
    ${renderNotice(
      "ok",
      t("give.doneTitle"),
      `${esc(t("give.doneSummary", {
        target: targetLabel,
        amount: formatTokenAmount(out.amountWei),
        unit: NATIVE_SYMBOL,
        count: countStr,
        cumulative: cumStr,
      }))}<br>UID: <span class="mono">${esc(shortUid(out.uid))}</span> ・ Tx: ${txLinkHtml(out.txHash)}<br>${esc(t("donate.doneActualGas", { fee: formatTokenAmount(out.gasFeeWei), unit: NATIVE_SYMBOL }))} ・ ${esc(t("donate.doneAt", { time: formatJstDateTime(out.confirmedAtSec) }))}`,
    )}
    <div style="margin-top:14px">${renderBadgeCard(issuedBadge, { account: state.account, gasFishTargets: currentGasFishTargets() })}</div>
    <div class="give-done-actions">
      <button class="btn primary" type="button" id="btn-give-view-list">${esc(t("give.viewInList"))}</button>
      <button class="btn" type="button" id="btn-give-send-again">${esc(t("give.sendAgain"))}</button>
    </div>
  </div>`;
}

function renderGive(): string {
  const unit = NATIVE_SYMBOL;
  const relayAddr = getGasFishRelayAddress();
  const isUnavailable = !relayAddr || state.give.configState === "unavailable";
  const cfg = state.give.config;
  const minWei = currentGiveMinWei();
  const minDisplay = formatTokenAmount(minWei);
  const raw = currentGiveRaw();
  const parsed = parseGasFishInput(raw, minWei);
  const gasFee = state.give.gasFee;
  const exceedsBalance =
    parsed.ok &&
    !!state.account &&
    state.balance !== null &&
    parsed.wei + (gasFee ?? 0n) > state.balance;

  let inputError = "";
  if (!parsed.ok) {
    if (parsed.reason === "empty") inputError = t("give.errEmpty");
    else if (parsed.reason === "invalid") inputError = t("give.errInvalid");
    else inputError = t("give.errBelowMin", { min: minDisplay, unit });
  } else if (exceedsBalance) {
    inputError = t("give.errExceedsBalance");
  }

  const targetId = state.give.targetId;
  const targetLabel = GAS_FISH_TARGET_LABELS[targetId];
  const selectedAddr = selectedGiveAddress();
  const busy = state.give.busy;

  const balanceHtml = state.balanceState === "loading"
    ? ` ・ <span class="give-addr-skeleton" aria-label="${esc(t("tech.loading"))}"></span>`
    : state.balanceState === "error"
      ? ` ・ ${esc(t("give.balanceLoadFailed"))}`
      : state.balance !== null
        ? ` ・ ${esc(t("donate.balance", { balance: formatTokenAmount(state.balance), unit }))}`
        : "";

  const connSection = !hasProvider()
    ? renderNotice("info", t("give.walletNotFound"), link("https://metamask.io/download/", t("donate.walletInstall")))
    : state.connecting
      ? `<p class="hint" role="status"><span class="spin" aria-hidden="true"></span>${esc(t("donate.connecting"))}</p>`
      : !state.account
        ? `<div class="actions" style="margin-top:8px"><p class="hint" style="margin:0">${esc(t("give.connectNeeded"))}</p><button class="btn primary" type="button" id="btn-connect">${esc(t("wallet.connect"))}</button></div>`
        : wrongNetwork()
          ? ""
          : `<div class="home-conn"><span class="dot" aria-hidden="true"></span><span>${esc(t("wallet.connectedStatus", { addr: short(state.account), network: t(IS_MAINNET ? "techPool.mainnetName" : "techPool.testnetName") }))}${balanceHtml}</span></div>`;

  const renderTargetCard = (id: GasFishTargetId) => {
    const label = GAS_FISH_TARGET_LABELS[id];
    const addr = cfg ? (id === TARGET_BURNS ? cfg.burnsAddress : cfg.internalAddress) : null;
    const isMock = !!addr && !isMainnetOfficialTargetAddress(id, addr);
    const addrHtml = state.give.configState === "loading" && relayAddr
      ? `<span class="give-addr-skeleton" aria-hidden="true"></span>`
      : addr
        ? `<span class="give-target-addr mono">${esc(short(addr))}</span>`
        : `<span class="give-target-addr">—</span>`;
    return `<label class="give-target">
      <input type="radio" name="give-target" value="${id}" data-give-target="${id}"${targetId === id ? " checked" : ""}${busy ? " disabled" : ""}>
      <span class="give-target-body">
        <span class="give-target-label">${esc(label)}</span>
        ${addrHtml}
        ${isMock ? `<span class="give-mock-badge">${esc(t("give.mockTargetNote"))}</span>` : ""}
      </span>
    </label>`;
  };

  const targetDetailHtml = state.give.configState === "error"
    ? `<div class="give-target-detail" role="alert">${icon("i-warn")} ${esc(t("give.targetLoadFailed"))} <button class="btn small" type="button" id="btn-give-reload-target" style="margin-left:8px">${esc(t("give.targetReload"))}</button></div>`
    : selectedAddr
      ? `<p class="give-target-detail"><strong>${esc(t("give.targetAddressLabel"))}</strong>: ${renderAddress(selectedAddr, { full: true })} ／ ${link(addressUrl(selectedAddr), t("tech.explorer"))}</p>`
      : "";

  const statsReady = !!state.account && state.give.statsState === "ok";
  const nextCountText = statsReady ? String(state.give.contributorCount + 1) : "—";
  const previewAmountText = parsed.ok ? formatTokenAmount(parsed.wei) : "—";
  const previewCumulativeText = parsed.ok && statsReady
    ? formatTokenAmount(state.give.contributorCumulativeWei + parsed.wei)
    : "—";

  const previewCard = renderCertificateCard({
    kind: "preview",
    badgeType: "gasfish",
    eventName: t("gasfish.title"),
    category: t("gasfish.typeLabel"),
    gasFishSentTo: t("gasfish.sentTo", { target: targetLabel }),
    certNo: "PREVIEW",
    recipient: state.account ?? "0x…",
    issuedDate: t("give.issuedDatePreview"),
    status: "preview",
  });

  const gasLineText = !parsed.ok
    ? t("give.preconfirmGasEmpty")
    : state.give.gasState === "estimating"
      ? t("give.preconfirmGasEstimating")
      : state.give.gasState === "error" || gasFee === null
        ? t("give.preconfirmGasFailed")
        : t("give.preconfirmGas", { fee: formatTokenAmount(gasFee), unit });
  const totalLineText = parsed.ok && gasFee !== null
    ? t("give.preconfirmTotal", { total: formatTokenAmount(parsed.wei + gasFee), unit })
    : t("give.preconfirmTotalEmpty");

  let whyReason = "";
  if (isUnavailable || state.give.configState === "error") {
    whyReason = t("give.whyUnavailable");
  } else if (wrongNetwork()) {
    whyReason = t("give.whyWrongNetwork");
  } else if (state.give.configState === "loading" || !selectedAddr) {
    whyReason = t("give.whyTargetLoading");
  } else if (busy) {
    whyReason = t("give.whyBusy");
  } else if (inputError) {
    whyReason = inputError;
  }

  const canSubmit =
    !!state.account &&
    !wrongNetwork() &&
    !isUnavailable &&
    state.give.configState === "ok" &&
    !!selectedAddr &&
    parsed.ok &&
    !exceedsBalance &&
    !busy;

  return `<section class="card" aria-labelledby="h-give">
    <h2 id="h-give">${esc(t("give.title"))}</h2>
    <p class="lead">${esc(t("give.lead"))}</p>

    <div class="give-notice" role="note">
      <p class="give-notice-title">${esc(t("give.unofficialLabel"))}</p>
      <p>${esc(t("give.unofficialBody"))}</p>
      <p>${esc(t("give.unofficialDiff"))}</p>
    </div>

    ${isUnavailable ? `<div style="margin-top:12px">${renderNotice("info", t("give.unavailable"), "", `data-give-unavailable="true"`)}</div>` : ""}

    <div class="donate-section">${connSection}</div>

    <div class="donate-section">
      <fieldset class="give-targets" role="radiogroup" aria-label="${esc(t("give.targetLabel"))}">
        <legend class="sec-h">${esc(t("give.targetLabel"))}</legend>
        ${renderTargetCard(TARGET_BURNS)}
        ${renderTargetCard(TARGET_INTERNAL)}
      </fieldset>
      ${targetDetailHtml}
    </div>

    <div class="donate-section">
      <h3 class="sec-h">${esc(t("give.amountLabel"))}</h3>
      <fieldset class="donate-presets" role="radiogroup" aria-label="${esc(t("give.amountLabel"))}">
        ${GAS_FISH_PRESETS.map((amt, idx) => `<label class="donate-preset">
          <input class="sr-only" type="radio" name="give-preset" value="${amt}" data-give-preset="${amt}"${state.give.preset === amt ? " checked" : ""}${busy ? " disabled" : ""}>
          <span class="donate-preset-amt">${amt} ${unit}</span>
          ${idx === 0 ? `<span class="donate-preset-tier">${esc(t("give.minBadge"))}</span>` : ""}
        </label>`).join("")}
        <label class="donate-preset">
          <input class="sr-only" type="radio" name="give-preset" value="custom" data-give-preset="custom"${state.give.preset === "custom" ? " checked" : ""}${busy ? " disabled" : ""}>
          <span class="donate-preset-amt">${esc(t("give.customOption"))}</span>
        </label>
      </fieldset>
      ${state.give.preset === "custom" ? `<div class="donate-custom-row">
        <input id="give-custom" type="text" inputmode="decimal" class="mono" value="${esc(state.give.custom)}" placeholder="${esc(minDisplay)}" aria-label="${esc(t("give.customOption"))}"${busy ? " disabled" : ""} />
        <span class="donate-unit">${unit}</span>
      </div>` : ""}
      <p class="hint" style="margin:8px 0 0">${esc(t("give.minHint", { min: minDisplay, unit }))}</p>
      ${inputError ? `<p class="field-msg" style="color:var(--danger);margin-top:8px" role="alert">${icon("i-warn")}${esc(inputError)}</p>` : ""}
    </div>

    <div class="donate-section">
      <h3 class="sec-h">${esc(t("give.previewTitle"))}</h3>
      <div class="donate-preview-wrap">
        ${previewCard}
        <div class="badge-supporter-line" style="margin-top:10px">
          <span>${esc(t("gasfish.cardLine", { amount: previewAmountText, unit, n: nextCountText, cumulative: previewCumulativeText }))}</span>
          <span class="badge-nonrevocable">${esc(t("gasfish.nonRevocable"))}</span>
        </div>
      </div>
    </div>

    <div class="donate-section">
      <h3 class="sec-h">${esc(t("give.preconfirmTitle"))}</h3>
      <ul class="donate-preconfirm">
        <li>${esc(t("give.preconfirmTarget", { target: targetLabel, shortAddr: selectedAddr ? short(selectedAddr) : "—" }))}${selectedAddr ? ` ${renderCopyButton(selectedAddr)}` : ""}</li>
        <li>${esc(t("give.preconfirmAmount", { amount: previewAmountText, unit }))}</li>
        <li>${esc(t("give.preconfirmMin", { min: minDisplay, unit }))}</li>
        <li id="give-preconfirm-gas">${esc(gasLineText)}</li>
        <li id="give-preconfirm-total">${esc(totalLineText)}</li>
        <li>${esc(t("give.preconfirmNoFee"))}</li>
        <li>${esc(t("give.preconfirmOwnerless"))}</li>
        <li>${esc(t("give.preconfirmAtomic"))}</li>
        <li>${esc(t("give.preconfirmRollback"))}</li>
        <li>${esc(t("give.preconfirmFinality"))}</li>
        <li>${esc(t("give.preconfirmPublic"))}</li>
        <li>${esc(t("give.preconfirmUnofficial"))}</li>
      </ul>
      ${state.account ? `<div class="actions" style="margin-top:16px">
        <button class="btn primary" type="button" id="btn-give-submit"${canSubmit ? "" : " disabled"}${!canSubmit && whyReason ? ' aria-describedby="why-give"' : ""}>${busy ? `<span class="spin" aria-hidden="true"></span>` : ""}${esc(t("give.submit"))}</button>
      </div>
      ${!canSubmit && whyReason ? `<p class="give-why" id="why-give">${esc(whyReason)}</p>` : ""}` : ""}
    </div>

    <div id="give-result" aria-live="polite">${renderGiveOut(state.give.out)}</div>

    <div class="donate-section">
      <p class="donate-direct-warn">${icon("i-warn")} ${esc(t("give.directTransferWarn"))}</p>
      <p class="hint">${esc(t("give.relayAddressLabel"))}: ${relayAddr ? `${renderAddress(relayAddr, { full: true })} ／ ${link(addressUrl(relayAddr), t("tech.explorer"))}` : esc(t("techGasFish.unset"))}</p>
    </div>
  </section>`;
}

async function runGive() {
  if (state.give.busy) return;
  const relayAddr = getGasFishRelayAddress();
  if (!relayAddr || state.give.configState !== "ok") return;
  const parsed = parseGasFishInput(currentGiveRaw(), currentGiveMinWei());
  if (!parsed.ok) return;
  const targetId = state.give.targetId;
  try {
    const w = await requireWallet();
    state.give.busy = true;
    state.give.out = { kind: "signing" };
    render();
    const txHash = await w.walletClient.writeContract({
      address: relayAddr,
      abi: OWNERLESS_GAS_FISH_RELAY_ABI,
      functionName: "contribute",
      args: [targetId],
      value: parsed.wei,
      account: w.account,
      chain: appChain,
    });
    state.give.out = { kind: "submitted", txHash };
    render();
    const receipt = await publicClient.waitForTransactionReceipt({ hash: txHash });
    if (receipt.status !== "success") {
      throw new AppError("tx-failed", "contribute() transaction reverted");
    }
    const ev = decodeGasFishContributedLog(receipt.logs, relayAddr);
    let uid: Hex = ev?.attestationUid ?? zeroHash;
    let contributionCount: number | null = ev ? ev.contributionCount : null;
    let cumulativeWei: bigint | null = ev ? ev.cumulativeWei : null;
    if (contributionCount === null || cumulativeWei === null) {
      try {
        const st = await fetchContributorStats(publicClient, w.account, relayAddr);
        contributionCount = st.count;
        cumulativeWei = st.cumulativeWei;
      } catch {
        /* 読めなければ — 表示 */
      }
    }
    const gasFeeWei = receipt.gasUsed * receipt.effectiveGasPrice;
    state.give.out = {
      kind: "confirmed",
      txHash,
      uid,
      targetId,
      amountWei: parsed.wei,
      contributionCount,
      cumulativeWei,
      gasFeeWei,
      confirmedAtSec: nowSec(),
      contributor: w.account,
    };
    await refreshBalance();
    await refreshGasFishStats();
  } catch (err) {
    state.give.out = { kind: "error", err };
  } finally {
    state.give.busy = false;
    render();
  }
}

// ---------------------------------------------------------------- 端末内ミュート UI

function renderMuteToast(): string {
  const toast = state.mute.toast;
  if (!toast) return "";
  return `<div class="mute-toast" role="status" aria-live="polite" data-mute-toast="true">
    <span>${esc(t("mute.hidden"))}</span>
    <button class="btn small ghost" type="button" id="btn-mute-undo">${esc(t("mute.undo"))}</button>
    <p class="mute-toast-note">${esc(toast.persisted ? t("mute.note") : t("mute.noStorage"))}</p>
  </div>`;
}

function renderMutedSection(muted: Badge[]): string {
  if (muted.length === 0) return "";
  return `<div class="mute-bar" data-muted-count="${muted.length}">
    <span>${esc(t("mute.count", { n: muted.length }))}</span>
    <button class="btn small ghost" type="button" id="btn-mute-toggle">${esc(t(state.mute.showList ? "mute.hideList" : "mute.show"))}</button>
  </div>
  ${state.mute.showList ? `<div class="mute-list-wrap" data-muted-list="open">
    <p class="hint" style="margin:0 0 12px">${esc(t("mute.note"))}</p>
    <div class="badge-list">${muted.map((b) => renderBadgeCard(b, { account: state.account, allowMute: true, muted: true, gasFishTargets: currentGasFishTargets() })).join("")}</div>
  </div>` : ""}`;
}

// 入力・変更イベント（寄付プリセット・カスタム金額・プール期限・バイト数リアルタイム更新）
document.addEventListener("change", (ev) => {
  const target = ev.target as HTMLElement;
  if (target.matches("input[data-donate-preset]")) {
    state.donate.preset = ((target as HTMLInputElement).dataset.donatePreset ?? DEFAULT_DONATION_PRESET) as typeof state.donate.preset;
    state.donate.out = null;
    render();
    if (state.donate.preset === "custom") $("donate-custom")?.focus();
  } else if (target.matches("input[data-give-target]")) {
    if (state.give.busy) return;
    const v = Number((target as HTMLInputElement).dataset.giveTarget);
    state.give.targetId = v === TARGET_INTERNAL ? TARGET_INTERNAL : TARGET_BURNS;
    state.give.gasState = "idle";
    state.give.out = null;
    render();
  } else if (target.matches("input[data-give-preset]")) {
    if (state.give.busy) return;
    state.give.preset = ((target as HTMLInputElement).dataset.givePreset ?? DEFAULT_GAS_FISH_PRESET) as typeof state.give.preset;
    state.give.gasState = "idle";
    state.give.out = null;
    render();
    if (state.give.preset === "custom") $("give-custom")?.focus();
  } else if (target.matches("select[data-pool-deadline]")) {
    const val = Number((target as HTMLSelectElement).value);
    if (val === 1800 || val === 3600) state.poolDeadlineSec = val;
    if (state.rv) paintRevoke();
    else render();
  }
});

document.addEventListener("input", (ev) => {
  const target = ev.target as HTMLElement;
  if (target.id === "donate-custom") {
    state.donate.custom = (target as HTMLInputElement).value;
    state.donate.out = null;
    const cursor = (target as HTMLInputElement).selectionStart;
    render();
    const el = $("donate-custom") as HTMLInputElement | null;
    if (el) {
      el.focus();
      if (cursor !== null) el.setSelectionRange(cursor, cursor);
    }
  } else if (target.id === "give-custom") {
    if (state.give.busy) return;
    state.give.custom = (target as HTMLInputElement).value;
    state.give.gasState = "idle";
    state.give.out = null;
    const cursor = (target as HTMLInputElement).selectionStart;
    render();
    const el = $("give-custom") as HTMLInputElement | null;
    if (el) {
      el.focus();
      if (cursor !== null) el.setSelectionRange(cursor, cursor);
    }
  } else if (target.id === "f-event" || target.id === "f-category" || target.id === "f-desc") {
    readIssueForm();
    const bcEl = $("byte-counter");
    if (bcEl) {
      bcEl.outerHTML = renderByteCounter(evaluateBadgeByteCount(issueForm), state.mode === "A");
    }
    syncIssue();
  }
});

// Phase A テスト・受け入れスクリーンショット用フック（通常利用では呼ばれない）
void relayGasLimitWithHeadroom;
(window as unknown as Record<string, unknown>).__eas42PhaseA = {
  state,
  issueForm,
  render,
  openRevoke,
  paintRevoke,
  setLang,
  setPoolState(ps: PoolState) {
    state.pool = ps;
    render();
  },
  setDonateOut(out: DonateOut | null) {
    state.donate.out = out;
    render();
  },
  setGiveOut(out: GiveOut | null) {
    state.give.out = out;
    render();
  },
  setGasFishOverride(override: { relayAddress?: Address | ""; schemaUid?: Hex | "" } | null) {
    setRuntimeGasFishOverride(override);
  },
  setIssueOut(out: IssueOut | null) {
    setIssueOut(out);
    render();
  },
  selectTab,
  applyTheme,
};
