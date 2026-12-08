import "./style.css";
import {
  formatEther,
  getAddress,
  isAddress,
  type Address,
  type Hex,
  type PublicClient,
  type WalletClient,
} from "viem";
import {
  BADGE_SCHEMA_STRING,
  BADGE_SCHEMA_UID,
  EAS_ADDRESS,
  EIP712_PROXY_ADDRESS,
  EXPLORER_URL,
  SCHEMA_REGISTRY_ADDRESS,
  TESTNET_CHAIN_ID,
  addressUrl,
  txUrl,
} from "./chain";
import { easAbi, schemaRegistryAbi } from "./abi";
import { connectWallet, currentChainId, ensureChain, getProvider, watchWallet, type EthereumProvider } from "./wallet";
import { assertExpectedBadgeSchema, encodeBadgeData, type BadgeData } from "./schema";
import {
  ZERO_BYTES32,
  buildPayload,
  hashProxyAttest,
  proxyAttestTypedData,
  recoverProxyAttestSigner,
  type ProxyAttestMessage,
  type ProxyDomain,
} from "./eip712";
import { readProxyDomain } from "./proxyDomain";
import { loadBadges, makePublicClient, type Badge } from "./badges";

const publicClient: PublicClient = makePublicClient();

type State = {
  account: Address | null;
  walletClient: WalletClient | null;
  provider: EthereumProvider | null;
  walletChainId: number | null;
  tab: "issue" | "view";
  mode: "A" | "B";
  proxyDomain: ProxyDomain | null;
  schemaOk: boolean | null;
  schemaText: string | null;
  deadlineDays: number;
};

const state: State = {
  account: null,
  walletClient: null,
  provider: null,
  walletChainId: null,
  tab: location.hash.startsWith("#/view") ? "view" : "issue",
  mode: "A",
  proxyDomain: null,
  schemaOk: null,
  schemaText: null,
  deadlineDays: 1,
};

const app = document.getElementById("app")!;

function esc(s: unknown): string {
  return String(s ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

function short(addr: string): string {
  return addr.length > 12 ? `${addr.slice(0, 6)}…${addr.slice(-4)}` : addr;
}

function fmtTime(ts: bigint): string {
  if (ts === 0n) return "—";
  const d = new Date(Number(ts) * 1000);
  return (
    d.toLocaleString("ja-JP", { timeZone: "Asia/Tokyo", hour12: false }) + " JST"
  );
}

function link(href: string, text: string): string {
  return `<a href="${esc(href)}" target="_blank" rel="noopener noreferrer">${esc(text)}</a>`;
}

function render() {
  app.innerHTML = `
    <div class="app">
      <header class="top">
        <div class="brand">
          <img class="mark" src="./favicon.svg" alt="" />
          <div>
            <h1>42 EAS バッジ — 発行・閲覧</h1>
            <p class="sub">Ethereum Attestation Service（EAS）/ Infinite Drive テストネット</p>
          </div>
        </div>
        <div class="wallet-box">
          <span class="pill testnet">テストネット chainId ${TESTNET_CHAIN_ID}</span>
          ${walletPill()}
          <button class="btn small" id="btn-connect">${state.account ? "再接続" : "ウォレット接続"}</button>
        </div>
      </header>

      <nav class="tabs">
        <button class="tab ${state.tab === "issue" ? "active" : ""}" data-tab="issue">バッジ発行</button>
        <button class="tab ${state.tab === "view" ? "active" : ""}" data-tab="view">バッジ閲覧</button>
      </nav>

      <main>
        ${state.tab === "issue" ? renderIssue() : renderView()}
      </main>

      <footer class="footer">
        <div>EAS ${link(addressUrl(EAS_ADDRESS), EAS_ADDRESS)} ／ EIP712Proxy ${link(addressUrl(EIP712_PROXY_ADDRESS), EIP712_PROXY_ADDRESS)} ／ SchemaRegistry ${link(addressUrl(SCHEMA_REGISTRY_ADDRESS), SCHEMA_REGISTRY_ADDRESS)}</div>
        <div>スキーマ UID <span class="mono">${BADGE_SCHEMA_UID}</span>${schemaStatus()}</div>
        <div>ローカル専用ツール。メインネットには接続しません。</div>
      </footer>
    </div>`;
  bindCommon();
  if (state.tab === "issue") bindIssue();
  else bindView();
}

function schemaStatus(): string {
  if (state.schemaOk === null) return "";
  return state.schemaOk
    ? ` <span class="pill ok">オンチェーンのスキーマと一致</span>`
    : ` <span class="pill bad">オンチェーンのスキーマが想定と異なります: ${esc(state.schemaText)}</span>`;
}

function walletPill(): string {
  if (!state.account) return `<span class="pill">未接続</span>`;
  const wrong = state.walletChainId !== null && state.walletChainId !== TESTNET_CHAIN_ID;
  return `<span class="pill ${wrong ? "bad" : "ok"}" title="${esc(state.account)}">${esc(short(state.account))}${
    wrong ? `（chainId ${state.walletChainId}：テストネットではありません）` : ""
  }</span>`;
}

// ---------------------------------------------------------------- issue

const issueForm = {
  eventName: "",
  category: "",
  description: "",
  recipient: "",
};

function renderIssue(): string {
  return `
    <section class="card">
      <h2>バッジを発行する</h2>
      <p class="lead">スキーマ: <span class="mono">${esc(BADGE_SCHEMA_STRING)}</span></p>
      <div class="grid">
        <div class="field">
          <label for="f-event">イベント名（eventName）</label>
          <input id="f-event" type="text" maxlength="200" value="${esc(issueForm.eventName)}" placeholder="例: Cardano Meetup Tokyo 2026" />
        </div>
        <div class="field">
          <label for="f-category">カテゴリ（category）</label>
          <input id="f-category" type="text" maxlength="100" value="${esc(issueForm.category)}" placeholder="例: attendance" />
        </div>
        <div class="field full">
          <label for="f-desc">説明（description）</label>
          <textarea id="f-desc" maxlength="1000" placeholder="例: Attended the event">${esc(issueForm.description)}</textarea>
        </div>
        <div class="field full">
          <label for="f-recipient">受取アドレス（recipient）</label>
          <input id="f-recipient" type="text" class="mono" value="${esc(issueForm.recipient)}" placeholder="0x…" />
        </div>
      </div>
      <div class="warn-box">⚠️ イベント名・カテゴリ・説明・受取アドレスは<strong>ブロックチェーン上に公開</strong>され、誰でも閲覧できます。氏名・メールアドレス・電話番号などの<strong>個人情報は入力しないでください</strong>。</div>

      <div class="modes">
        <div class="mode ${state.mode === "A" ? "active" : ""}" data-mode="A" id="mode-a">
          <h3>A. 直接発行（ウォレットがガス代を払う）</h3>
          <p>接続中のウォレットから EAS.attest を送信します。発行者 = 接続ウォレット。</p>
        </div>
        <div class="mode ${state.mode === "B" ? "active" : ""}" data-mode="B" id="mode-b">
          <h3>B. 署名のみ（ガス代肩代わり）</h3>
          <p>発行者は EIP712Proxy 向けの EIP-712 署名だけを行い、署名済みデータをリレイヤーに渡します。送信とガス代はリレイヤーが負担します。</p>
        </div>
      </div>

      <div class="actions">
        ${
          state.mode === "A"
            ? `<button class="btn primary" id="btn-attest">ウォレットで発行（attest）</button>`
            : `<label class="pill">署名の有効期限
                 <select id="sel-deadline">
                   ${[1, 3, 7].map((d) => `<option value="${d}" ${state.deadlineDays === d ? "selected" : ""}>${d} 日</option>`).join("")}
                 </select>
               </label>
               <button class="btn primary" id="btn-sign">署名してペイロードを作成</button>`
        }
      </div>
      <div id="issue-result"></div>
    </section>
    <section class="card">
      <h2>コントラクト情報</h2>
      <dl class="kv">
        <dt>ネットワーク</dt><dd>Infinite Drive テストネット（chainId ${TESTNET_CHAIN_ID}）／ ${link(EXPLORER_URL, "explorer")}</dd>
        <dt>EAS</dt><dd class="mono">${link(addressUrl(EAS_ADDRESS), EAS_ADDRESS)}</dd>
        <dt>EIP712Proxy</dt><dd class="mono">${link(addressUrl(EIP712_PROXY_ADDRESS), EIP712_PROXY_ADDRESS)}</dd>
        <dt>EIP-712 ドメイン</dt><dd class="mono" id="domain-info">${
          state.proxyDomain
            ? `name="${esc(state.proxyDomain.name)}", version="${esc(state.proxyDomain.version)}", chainId=${state.proxyDomain.chainId}, verifyingContract=${esc(state.proxyDomain.verifyingContract)}`
            : "読み込み中…"
        }</dd>
      </dl>
    </section>`;
}

function readIssueForm(): BadgeData & { recipient: string } {
  issueForm.eventName = (document.getElementById("f-event") as HTMLInputElement).value;
  issueForm.category = (document.getElementById("f-category") as HTMLInputElement).value;
  issueForm.description = (document.getElementById("f-desc") as HTMLTextAreaElement).value;
  issueForm.recipient = (document.getElementById("f-recipient") as HTMLInputElement).value;
  return { ...issueForm };
}

function validateIssue(f: BadgeData & { recipient: string }): { recipient: Address } {
  if (!f.eventName.trim()) throw new Error("イベント名を入力してください。");
  if (!f.category.trim()) throw new Error("カテゴリを入力してください。");
  if (!isAddress(f.recipient.trim(), { strict: false })) throw new Error("受取アドレスが正しい 0x アドレスではありません。");
  return { recipient: getAddress(f.recipient.trim()) };
}

function setIssueResult(html: string) {
  const el = document.getElementById("issue-result");
  if (el) el.innerHTML = html;
}

async function requireWallet(): Promise<{ account: Address; walletClient: WalletClient; provider: EthereumProvider }> {
  if (!state.account || !state.walletClient || !state.provider) {
    await doConnect();
  }
  if (!state.account || !state.walletClient || !state.provider) throw new Error("ウォレットが接続されていません。");
  await ensureChain(state.provider);
  state.walletChainId = await currentChainId(state.provider);
  const cid = await publicClient.getChainId();
  if (cid !== TESTNET_CHAIN_ID) throw new Error(`RPC の chainId が ${cid} です（想定 ${TESTNET_CHAIN_ID}）。`);
  return { account: state.account, walletClient: state.walletClient, provider: state.provider };
}

async function checkSchemaOnchain(): Promise<void> {
  const rec = await publicClient.readContract({
    address: SCHEMA_REGISTRY_ADDRESS,
    abi: schemaRegistryAbi,
    functionName: "getSchema",
    args: [BADGE_SCHEMA_UID],
  });
  state.schemaText = rec.schema;
  try {
    assertExpectedBadgeSchema(rec.schema);
    state.schemaOk = true;
  } catch {
    state.schemaOk = false;
    throw new Error(`オンチェーンのスキーマが想定と異なるため中止します: "${rec.schema}"`);
  }
}

function errMsg(err: unknown): string {
  const e = err as { shortMessage?: string; details?: string; message?: string; code?: number };
  if (e?.code === 4001) return "ウォレットで拒否されました。";
  return e?.shortMessage ?? e?.message ?? String(err);
}

async function doDirectAttest() {
  const btn = document.getElementById("btn-attest") as HTMLButtonElement | null;
  try {
    const f = readIssueForm();
    const { recipient } = validateIssue(f);
    if (btn) btn.disabled = true;
    setIssueResult(`<div class="ok-box">準備中…</div>`);
    const { account, walletClient } = await requireWallet();
    await checkSchemaOnchain();
    const data = encodeBadgeData({ eventName: f.eventName.trim(), category: f.category.trim(), description: f.description.trim() });
    const request = {
      schema: BADGE_SCHEMA_UID,
      data: { recipient, expirationTime: 0n, revocable: true, refUID: ZERO_BYTES32, data, value: 0n },
    } as const;
    const { request: simReq } = await publicClient.simulateContract({
      account,
      address: EAS_ADDRESS,
      abi: easAbi,
      functionName: "attest",
      args: [request],
    });
    setIssueResult(`<div class="ok-box">ウォレットでトランザクションを承認してください…</div>`);
    const hash = await walletClient.writeContract(simReq);
    setIssueResult(`<div class="ok-box">送信しました。承認待ち… ${link(txUrl(hash), hash)}</div>`);
    const receipt = await publicClient.waitForTransactionReceipt({ hash });
    if (receipt.status !== "success") throw new Error(`トランザクションが失敗しました: ${hash}`);
    const uid = extractAttestedUid(receipt.logs);
    const fee = receipt.gasUsed * receipt.effectiveGasPrice;
    setIssueResult(`
      <div class="ok-box">
        <strong>発行しました。</strong>
        <dl class="kv" style="margin-top:8px">
          <dt>トランザクション</dt><dd class="mono">${link(txUrl(hash), hash)}</dd>
          <dt>アテステーション UID</dt><dd class="mono">${uid ?? "（ログから取得できませんでした）"}</dd>
          <dt>発行者（attester）</dt><dd class="mono">${link(addressUrl(account), account)}</dd>
          <dt>受取（recipient）</dt><dd class="mono">${link(addressUrl(recipient), recipient)}</dd>
          <dt>ガス代</dt><dd>${receipt.gasUsed} gas ／ ${formatEther(fee)} TEST42</dd>
        </dl>
      </div>`);
  } catch (err) {
    setIssueResult(`<div class="err-box">${esc(errMsg(err))}</div>`);
  } finally {
    if (btn) btn.disabled = false;
  }
}

const ATTESTED_TOPIC0 = "0x8bf46bf4cfd674fa735a3d63ec1c9ad4153f033c290341f3a588b75685141b35";
function extractAttestedUid(logs: readonly { address: string; topics: readonly Hex[]; data: Hex }[]): Hex | null {
  for (const l of logs) {
    if (l.address.toLowerCase() === EAS_ADDRESS.toLowerCase() && l.topics[0] === ATTESTED_TOPIC0) return l.data;
  }
  return null;
}


async function doSignDelegated() {
  const btn = document.getElementById("btn-sign") as HTMLButtonElement | null;
  try {
    const f = readIssueForm();
    const { recipient } = validateIssue(f);
    if (btn) btn.disabled = true;
    setIssueResult(`<div class="ok-box">準備中…</div>`);
    const { account } = await requireWallet();
    await checkSchemaOnchain();
    const pd = await readProxyDomain(publicClient);
    state.proxyDomain = pd.domain;
    if (!pd.typeHashMatches) throw new Error("EIP712Proxy の Attest typehash が想定と一致しません。");
    if (pd.domain.chainId !== TESTNET_CHAIN_ID) throw new Error(`proxy ドメインの chainId が ${pd.domain.chainId} です。`);

    const block = await publicClient.getBlock();
    const deadline = block.timestamp + BigInt(state.deadlineDays) * 86_400n;
    const badge = { eventName: f.eventName.trim(), category: f.category.trim(), description: f.description.trim() };
    const message: ProxyAttestMessage = {
      attester: account,
      schema: BADGE_SCHEMA_UID,
      recipient,
      expirationTime: 0n,
      revocable: true,
      refUID: ZERO_BYTES32,
      data: encodeBadgeData(badge),
      value: 0n,
      deadline,
    };
    const typed = proxyAttestTypedData(pd.domain, message);
    setIssueResult(`<div class="ok-box">ウォレットで署名（eth_signTypedData_v4）を承認してください…</div>`);
    // JSON-RPC の eth_signTypedData_v4 を直接呼ぶ（viem 経由だと余計な EIP712Domain 型が付く場合があるため）
    const typedJson = JSON.stringify(
      {
        types: {
          EIP712Domain: [
            { name: "name", type: "string" },
            { name: "version", type: "string" },
            { name: "chainId", type: "uint256" },
            { name: "verifyingContract", type: "address" },
          ],
          ...typed.types,
        },
        primaryType: typed.primaryType,
        domain: typed.domain,
        message: typed.message,
      },
      (_k, v) => (typeof v === "bigint" ? v.toString() : v),
    );
    const signature = (await state.provider!.request({
      method: "eth_signTypedData_v4",
      params: [account, typedJson],
    })) as Hex;

    const recovered = await recoverProxyAttestSigner(pd.domain, message, signature);
    if (recovered.toLowerCase() !== account.toLowerCase()) {
      throw new Error(`署名の復元アドレス ${recovered} が接続ウォレット ${account} と一致しません。`);
    }
    const payload = buildPayload({ domain: pd.domain, message, signature, badge });
    const json = JSON.stringify(payload, null, 2);
    setIssueResult(`
      <div class="ok-box">
        <strong>署名しました（トランザクションは送信していません）。</strong>
        <dl class="kv" style="margin-top:8px">
          <dt>発行者（署名者）</dt><dd class="mono">${esc(account)}（復元一致 ✓）</dd>
          <dt>受取（recipient）</dt><dd class="mono">${esc(recipient)}</dd>
          <dt>署名の有効期限</dt><dd>${fmtTime(deadline)}（deadline=${deadline}）</dd>
          <dt>EIP-712 digest</dt><dd class="mono">${hashProxyAttest(pd.domain, message)}</dd>
        </dl>
      </div>
      <div class="actions">
        <button class="btn" id="btn-copy">JSON をコピー</button>
        <button class="btn" id="btn-download">JSON をダウンロード</button>
      </div>
      <pre class="json" id="payload-json">${esc(json)}</pre>
      <p class="lead" style="margin-top:10px">リレイヤーはこの JSON を保存し、<span class="mono">npm run relay -- payload.json</span> で EIP712Proxy.attestByDelegation を送信します（詳細は README）。有効期限を過ぎると送信できません。</p>`);
    document.getElementById("btn-copy")?.addEventListener("click", async () => {
      await navigator.clipboard.writeText(json);
    });
    document.getElementById("btn-download")?.addEventListener("click", () => {
      const blob = new Blob([json], { type: "application/json" });
      const a = document.createElement("a");
      a.href = URL.createObjectURL(blob);
      a.download = `eas-badge-payload-${Date.now()}.json`;
      a.click();
      URL.revokeObjectURL(a.href);
    });
  } catch (err) {
    setIssueResult(`<div class="err-box">${esc(errMsg(err))}</div>`);
  } finally {
    if (btn) btn.disabled = false;
  }
}

function bindIssue() {
  document.querySelectorAll<HTMLElement>(".mode").forEach((el) =>
    el.addEventListener("click", () => {
      readIssueForm();
      state.mode = el.dataset.mode === "B" ? "B" : "A";
      render();
    }),
  );
  document.getElementById("btn-attest")?.addEventListener("click", doDirectAttest);
  document.getElementById("btn-sign")?.addEventListener("click", doSignDelegated);
  document.getElementById("sel-deadline")?.addEventListener("change", (e) => {
    state.deadlineDays = Number((e.target as HTMLSelectElement).value) || 1;
  });
  for (const id of ["f-event", "f-category", "f-desc", "f-recipient"]) {
    document.getElementById(id)?.addEventListener("input", () => readIssueForm());
  }
}

// ---------------------------------------------------------------- view

let viewAddress = "";
let viewHtml = "";

function renderView(): string {
  return `
    <section class="card">
      <h2>受け取ったバッジを見る</h2>
      <p class="lead">アドレスを入れると、そのアドレスが受取人（recipient）になっているバッジスキーマのアテステーションを一覧表示します。</p>
      <div class="grid">
        <div class="field full">
          <label for="v-address">アドレス</label>
          <input id="v-address" type="text" class="mono" value="${esc(viewAddress)}" placeholder="0x…" />
        </div>
      </div>
      <div class="actions">
        <button class="btn primary" id="btn-search">検索</button>
      </div>
      <div id="view-result">${viewHtml}</div>
    </section>`;
}

function badgeCard(b: Badge): string {
  const status = b.revoked
    ? `<span class="pill bad">取消済み（revoked）</span>`
    : b.expired
      ? `<span class="pill bad">期限切れ</span>`
      : `<span class="pill ok">有効</span>`;
  const d = b.data;
  return `
    <article class="badge-card ${b.revoked ? "revoked" : ""}">
      <div class="badge-head">
        <div>
          <div class="badge-cat">${esc(d?.category ?? "（デコード不可）")}</div>
          <p class="badge-title">${esc(d?.eventName ?? "（デコード不可）")}</p>
        </div>
        <div>${status}</div>
      </div>
      <p class="badge-desc">${esc(d?.description ?? b.rawData)}</p>
      <dl class="kv">
        <dt>発行者（attester）</dt>
        <dd class="mono">${link(addressUrl(b.issuer), b.issuer)}${
          b.delegatedViaProxy ? ` <span class="pill">ガス代肩代わり（EIP712Proxy 経由）</span>` : ""
        }</dd>
        <dt>発行日時</dt><dd>${fmtTime(b.time)}</dd>
        ${b.revoked ? `<dt>取消日時</dt><dd>${fmtTime(b.revocationTime)}</dd>` : ""}
        ${b.expirationTime !== 0n ? `<dt>有効期限</dt><dd>${fmtTime(b.expirationTime)}</dd>` : ""}
        <dt>UID</dt><dd class="mono">${b.uid}</dd>
        ${b.txHash ? `<dt>発行トランザクション</dt><dd class="mono">${link(txUrl(b.txHash), b.txHash)}</dd>` : ""}
        <dt>受取人</dt><dd class="mono">${link(addressUrl(b.recipient), b.recipient)}</dd>
      </dl>
    </article>`;
}

async function doSearch() {
  const input = document.getElementById("v-address") as HTMLInputElement;
  viewAddress = input.value.trim();
  const out = document.getElementById("view-result")!;
  if (!isAddress(viewAddress, { strict: false })) {
    viewHtml = `<div class="err-box">アドレスが正しい 0x アドレスではありません。</div>`;
    out.innerHTML = viewHtml;
    return;
  }
  const addr = getAddress(viewAddress);
  out.innerHTML = `<div class="ok-box">検索中…</div>`;
  try {
    const { badges, source, fallbackReason } = await loadBadges(addr, publicClient);
    const src =
      source === "blockscout"
        ? "Blockscout API"
        : `RPC eth_getLogs（10000 ブロックずつ分割）${fallbackReason ? `／Blockscout 失敗: ${esc(fallbackReason)}` : ""}`;
    if (badges.length === 0) {
      viewHtml = `<div class="ok-box">このアドレスが受け取ったバッジは見つかりませんでした。（取得元: ${src}）</div>`;
    } else {
      viewHtml = `
        <p class="lead" style="margin-top:14px">${badges.length} 件（取得元: ${src}）</p>
        <div class="badge-list">${badges.map(badgeCard).join("")}</div>`;
    }
  } catch (err) {
    viewHtml = `<div class="err-box">${esc(errMsg(err))}</div>`;
  }
  out.innerHTML = viewHtml;
}

function bindView() {
  document.getElementById("btn-search")?.addEventListener("click", doSearch);
  document.getElementById("v-address")?.addEventListener("keydown", (e) => {
    if ((e as KeyboardEvent).key === "Enter") doSearch();
  });
}

// ---------------------------------------------------------------- common

async function doConnect() {
  const r = await connectWallet();
  state.account = r.address;
  state.walletClient = r.walletClient;
  state.provider = r.provider;
  state.walletChainId = await currentChainId(r.provider);
  watchWallet(r.provider, {
    accounts: (accounts) => {
      state.account = accounts[0] ? (accounts[0] as Address) : null;
      render();
    },
    chain: (hex) => {
      state.walletChainId = Number.parseInt(hex, 16);
      render();
    },
  });
}

function bindCommon() {
  document.querySelectorAll<HTMLElement>(".tab").forEach((el) =>
    el.addEventListener("click", () => {
      if (state.tab === "issue") {
        try {
          readIssueForm();
        } catch {
          /* ignore */
        }
      } else {
        const v = document.getElementById("v-address") as HTMLInputElement | null;
        if (v) viewAddress = v.value;
      }
      state.tab = el.dataset.tab === "view" ? "view" : "issue";
      location.hash = state.tab === "view" ? "#/view" : "#/issue";
      render();
    }),
  );
  document.getElementById("btn-connect")?.addEventListener("click", async () => {
    try {
      await doConnect();
    } catch (err) {
      alert(errMsg(err));
    }
    render();
  });
}

window.addEventListener("hashchange", () => {
  const t = location.hash.startsWith("#/view") ? "view" : "issue";
  if (t !== state.tab) {
    state.tab = t;
    render();
  }
});

render();

// 起動時に読み取り専用でスキーマと proxy ドメインを確認
(async () => {
  try {
    await checkSchemaOnchain();
  } catch {
    /* schemaOk=false */
  }
  try {
    const pd = await readProxyDomain(publicClient);
    state.proxyDomain = pd.domain;
  } catch {
    /* ignore */
  }
  render();
  const p = getProvider();
  if (p) {
    try {
      const accounts = (await p.request({ method: "eth_accounts" })) as string[];
      if (accounts?.length) {
        // 既に許可済みなら表示だけ更新（接続要求はしない）
        state.provider = p;
        state.account = accounts[0] as Address;
        state.walletChainId = await currentChainId(p);
        render();
      }
    } catch {
      /* ignore */
    }
  }
})();
