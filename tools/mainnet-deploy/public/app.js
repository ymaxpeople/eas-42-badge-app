// @ts-nocheck
/* global Viem */
// Phase B ローカル MetaMask デプロイ UI（ブラウザ側）。
// 秘密鍵は扱わない。署名・送信は window.ethereum（MetaMask）に依頼するだけ。
import {
  STEPS,
  MAINNET_CHAIN_ID,
  MAINNET_CHAIN_ID_HEX,
  MAINNET_ADD_CHAIN_PARAMS,
  MAINNET_EXPLORER_URL,
  LOW_BALANCE_WEI,
  POOL_PARAMS,
  buildStepTx,
  predictCreateAddresses,
  extractSchemaUid,
  buildResultJson,
  isComplete,
  validateManualValue,
  VERIFY_COMMAND,
  GAS_FISH_BURNS_MAINNET,
  GAS_FISH_INTERNAL_MAINNET,
  GAS_FISH_BURNS_LABEL,
  GAS_FISH_INTERNAL_LABEL,
  GAS_FISH_MIN_AMOUNT_WEI,
} from "/deployPlan.js";

const STORAGE_KEY = "eas42.phaseB.mainnetDeploy.v1";
const $ = (id) => document.getElementById(id);

const state = {
  artifacts: null,
  artifactsError: null,
  account: null,
  chainId: null,
  balance: null,
  nonce: null,
  saved: loadSaved(),
  busy: false,
};

function emptySaved() {
  return { deployer: null, startNonce: null, values: {}, txs: {}, pending: {}, manual: {}, failed: {} };
}
function loadSaved() {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (!raw) return emptySaved();
    return { ...emptySaved(), ...JSON.parse(raw) };
  } catch {
    return emptySaved();
  }
}
function persist() {
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(state.saved));
  } catch {
    /* 保存できなくても続行 */
  }
}

const eth = () => window.ethereum;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const short = (h) => (h ? h.slice(0, 10) + "…" + h.slice(-6) : "");
const fmt42 = (wei) => {
  const s = Viem.formatEther(wei);
  return s + " 42";
};
function txUrl(h) {
  return MAINNET_EXPLORER_URL + "/tx/" + h;
}
function addrUrl(a) {
  return MAINNET_EXPLORER_URL + "/address/" + a;
}
function el(tag, attrs = {}, children = []) {
  const e = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) {
    if (k === "class") e.className = v;
    else if (k === "text") e.textContent = v;
    else if (k.startsWith("on")) e.addEventListener(k.slice(2), v);
    else if (v === true) e.setAttribute(k, "");
    else if (v !== false && v != null) e.setAttribute(k, String(v));
  }
  for (const c of [].concat(children)) if (c != null) e.append(c);
  return e;
}
function link(href, text) {
  return el("a", { href, target: "_blank", rel: "noopener noreferrer", text, class: "mono" });
}
function msg(text, kind) {
  const g = $("global-msg");
  g.textContent = text || "";
  g.className = "status" + (kind ? " " + kind : "");
}

// ---------------------------------------------------------------- artifacts
async function loadArtifacts() {
  try {
    const r = await fetch("/api/artifacts", { cache: "no-store" });
    const j = await r.json();
    if (!j.ok) {
      state.artifacts = null;
      state.artifactsError = j.message + (j.missing?.length ? "（不足: " + j.missing.join(", ") + "）" : "") + (j.errors?.length ? "（" + j.errors.join("; ") + "）" : "");
    } else {
      state.artifacts = j.artifacts;
      state.artifactsError = null;
    }
  } catch (e) {
    state.artifacts = null;
    state.artifactsError = "ビルド成果物の取得に失敗しました: " + (e?.message ?? e);
  }
  renderArtifacts();
}
function renderArtifacts() {
  const st = $("artifacts-status");
  const list = $("artifacts-list");
  list.replaceChildren();
  if (!state.artifacts) {
    st.textContent = state.artifactsError ?? "確認中…";
    st.className = "status w err";
    return;
  }
  st.textContent = Object.keys(state.artifacts).length + " つのコントラクトのビルド成果物を読み込みました。";
  st.className = "status w ok";
  for (const [name, a] of Object.entries(state.artifacts)) {
    list.append(el("dt", { text: name }), el("dd", { class: "mono", text: "compiler " + (a.compiler ?? "?") + " / デプロイ後 " + a.deployedBytecodeSize + " bytes / keccak " + a.bytecodeHash.slice(0, 18) + "…" }));
  }
}

// ---------------------------------------------------------------- wallet
async function rpc(method, params = []) {
  return eth().request({ method, params });
}

async function refreshWallet() {
  if (!eth() || !state.account) {
    renderWallet();
    return;
  }
  try {
    state.chainId = parseInt(await rpc("eth_chainId"), 16);
    const accounts = await rpc("eth_accounts");
    state.account = accounts?.[0] ?? null;
    if (state.account) {
      state.balance = BigInt(await rpc("eth_getBalance", [state.account, "latest"]));
      state.nonce = parseInt(await rpc("eth_getTransactionCount", [state.account, "latest"]), 16);
    }
  } catch (e) {
    msg("ウォレット情報の取得に失敗しました: " + (e?.message ?? e), "err");
  }
  renderWallet();
  renderSteps();
}

async function connect() {
  if (!eth()) {
    msg("MetaMask（window.ethereum）が見つかりません。MetaMask 拡張機能を入れたブラウザで開いてください。", "err");
    return;
  }
  try {
    const accounts = await eth().request({ method: "eth_requestAccounts" });
    state.account = accounts?.[0] ?? null;
    msg("");
  } catch (e) {
    msg("接続がキャンセルまたは失敗しました: " + (e?.message ?? e), "err");
  }
  await refreshWallet();
}

async function switchChain() {
  try {
    await eth().request({ method: "wallet_switchEthereumChain", params: [{ chainId: MAINNET_CHAIN_ID_HEX }] });
  } catch (e) {
    const code = e?.code ?? e?.data?.originalError?.code;
    if (code === 4902 || /unrecognized chain|not added|4902/i.test(e?.message ?? "")) {
      try {
        await eth().request({ method: "wallet_addEthereumChain", params: [MAINNET_ADD_CHAIN_PARAMS] });
      } catch (e2) {
        msg("ネットワークの追加がキャンセルまたは失敗しました: " + (e2?.message ?? e2), "err");
      }
    } else {
      msg("ネットワークの切り替えがキャンセルまたは失敗しました: " + (e?.message ?? e), "err");
    }
  }
  await refreshWallet();
}

function hasProgress() {
  return Object.keys(state.saved.values).length > 0 || Object.keys(state.saved.pending).length > 0;
}

function guards() {
  const errs = [];
  const warns = [];
  if (!state.artifacts) errs.push("ビルド成果物がありません。");
  if (!eth()) errs.push("MetaMask が見つかりません。");
  else if (!state.account) errs.push("MetaMask に接続してください。");
  if (state.account && state.chainId !== MAINNET_CHAIN_ID) errs.push("MetaMask のネットワークを 42 Chain メインネット（421018）に切り替えてください。");
  if (state.saved.deployer && state.account && state.saved.deployer.toLowerCase() !== state.account.toLowerCase()) {
    errs.push("進捗を保存したアカウント（" + state.saved.deployer + "）と接続中のアカウントが違います。同じアカウントに切り替えるか、進捗をリセットしてください。");
  }
  if (state.account && state.balance != null && state.balance < LOW_BALANCE_WEI) warns.push("残高が 0.15 42 未満です（" + fmt42(state.balance) + "）。8 tx の費用は約 0.0558 42 ですが、余裕を持って 0.3〜0.5 42 を推奨します。");
  if (state.account && state.nonce != null && state.nonce !== 0 && !hasProgress()) warns.push("このアカウントの nonce が 0 ではありません（nonce = " + state.nonce + "）。新規アカウントでない場合もデプロイはできますが、アドレスの事前予測は表示しません。");
  return { errs, warns, blocked: errs.length > 0 };
}

function renderWallet() {
  $("w-address").textContent = state.account ?? (eth() ? "未接続" : "MetaMask が見つかりません");
  $("w-chain").textContent = state.chainId == null ? "—" : state.chainId + (state.chainId === MAINNET_CHAIN_ID ? "（42 Chain メインネット）" : "（メインネットではありません）");
  $("w-balance").textContent = state.balance == null ? "—" : fmt42(state.balance);
  $("w-nonce").textContent = state.nonce == null ? "—" : String(state.nonce);
  $("btn-switch").hidden = !(state.account && state.chainId !== MAINNET_CHAIN_ID);
  $("btn-connect").textContent = state.account ? "接続済み（再確認）" : "MetaMask に接続";
  const box = $("wallet-warnings");
  box.replaceChildren();
  const g = guards();
  for (const e of g.errs) box.append(el("div", { class: "w err", text: e }));
  for (const w of g.warns) box.append(el("div", { class: "w warn", text: w, "data-warn": "1" }));
  if (state.account && !g.blocked && g.warns.length === 0) box.append(el("div", { class: "w ok", text: "デプロイの準備ができています。" }));
}

// ---------------------------------------------------------------- receipts
async function waitReceipt(hash, timeoutMs = 600000) {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    const r = await rpc("eth_getTransactionReceipt", [hash]);
    if (r) return r;
    await sleep(2000);
  }
  throw new Error("レシートの確認がタイムアウトしました: " + hash);
}

async function applyReceipt(step, hash, receipt) {
  delete state.saved.pending[step.key];
  if (receipt.status !== "0x1") {
    state.saved.failed[step.key] = hash;
    persist();
    throw new Error("トランザクションが失敗しました（status " + receipt.status + "）: " + hash);
  }
  delete state.saved.failed[step.key];
  let value;
  if (step.kind === "deploy") {
    value = receipt.contractAddress ? Viem.getAddress(receipt.contractAddress) : null;
    if (!value) throw new Error("レシートにコントラクトアドレスがありません");
    const code = await rpc("eth_getCode", [value, "latest"]);
    if (!code || code === "0x") throw new Error("デプロイ先にコードがありません: " + value);
  } else {
    value = extractSchemaUid(receipt.logs ?? [], state.saved.values.registry);
    if (!value) throw new Error("Registered イベントが見つかりませんでした。手動でスキーマ UID を入力してください。");
    const chk = validateManualValue(step, value);
    if (!chk.ok) throw new Error("登録されたスキーマ UID が想定と違います: " + value);
  }
  state.saved.values[step.key] = value;
  state.saved.txs[step.key] = hash;
  persist();
}

// ---------------------------------------------------------------- steps
function firstIncompleteIndex() {
  const i = STEPS.findIndex((s) => !state.saved.values[s.key]);
  return i === -1 ? STEPS.length : i;
}

async function runStep(step) {
  if (state.busy) return;
  const g = guards();
  if (g.blocked) {
    msg(g.errs.join(" "), "err");
    return;
  }
  if (STEPS.slice(0, step.index - 1).some((s) => !state.saved.values[s.key])) {
    msg("前のステップを先に完了してください。", "err");
    return;
  }
  state.busy = true;
  renderSteps();
  try {
    // 送信直前に状態を再確認
    await refreshWallet();
    if (guards().blocked) throw new Error(guards().errs.join(" "));
    if (!state.saved.deployer) {
      state.saved.deployer = Viem.getAddress(state.account);
      state.saved.startNonce = state.nonce;
      persist();
    }
    const tx = buildStepTx(step, state.artifacts, state.saved.values);
    const req = { from: state.account, data: tx.data };
    if (tx.to) req.to = tx.to;
    msg("ステップ " + step.index + ": MetaMask で内容を確認して承認してください…");
    const hash = await eth().request({ method: "eth_sendTransaction", params: [req] });
    state.saved.pending[step.key] = hash;
    persist();
    renderSteps();
    msg("ステップ " + step.index + ": 送信しました。確定を待っています… " + hash);
    const receipt = await waitReceipt(hash);
    await applyReceipt(step, hash, receipt);
    msg("ステップ " + step.index + " が完了しました。", "ok");
  } catch (e) {
    const rejected = e?.code === 4001;
    msg(rejected ? "ステップ " + step.index + ": MetaMask で拒否されました。" : "ステップ " + step.index + ": " + (e?.message ?? e), rejected ? "warn" : "err");
  } finally {
    state.busy = false;
    await refreshWallet();
    renderSteps();
    renderExport();
  }
}

async function recheckPending(step) {
  const hash = state.saved.pending[step.key];
  if (!hash) return;
  try {
    const receipt = await rpc("eth_getTransactionReceipt", [hash]);
    if (!receipt) {
      msg("まだ確定していません: " + hash, "warn");
      return;
    }
    await applyReceipt(step, hash, receipt);
    msg("ステップ " + step.index + " の確定を確認しました。", "ok");
  } catch (e) {
    msg("確認に失敗しました: " + (e?.message ?? e), "err");
  }
  renderSteps();
  renderExport();
}

function clearPending(step) {
  delete state.saved.pending[step.key];
  persist();
  renderSteps();
}

async function saveManual(step, input) {
  const chk = validateManualValue(step, input.value);
  const errBox = input.parentElement.querySelector(".manual-err");
  if (!chk.ok) {
    errBox.textContent = chk.error;
    return;
  }
  if (step.kind === "deploy" && eth() && state.chainId === MAINNET_CHAIN_ID) {
    try {
      const code = await rpc("eth_getCode", [chk.value, "latest"]);
      if (!code || code === "0x") {
        errBox.textContent = "このアドレスにはコントラクトがありません（現在のネットワーク上）。";
        return;
      }
    } catch {
      /* 確認できなくても保存は許可 */
    }
  }
  errBox.textContent = "";
  state.saved.values[step.key] = chk.value;
  state.saved.manual[step.key] = true;
  delete state.saved.pending[step.key];
  if (!state.saved.deployer && state.account) state.saved.deployer = Viem.getAddress(state.account);
  persist();
  renderSteps();
  renderExport();
}

function poolParamsTable() {
  const f = (w) => Viem.formatEther(w) + " 42";
  const rows = [
    ["minDonation（最低寄付額）", f(POOL_PARAMS.minDonationWei)],
    ["tier（Tier 1 / 2 / 3 のしきい値）", "0.01 / " + Viem.formatEther(POOL_PARAMS.tier2ThresholdWei) + " / " + Viem.formatEther(POOL_PARAMS.tier3ThresholdWei) + " 42"],
    ["maxGasPrice（ガス単価上限）", Number(POOL_PARAMS.maxGasPriceWei) / 1e9 + " gwei"],
    ["baseFeeMultiplier", String(POOL_PARAMS.baseFeeMultiplier)],
    ["maxReimbursePerTx（1 tx 払い戻し上限）", f(POOL_PARAMS.maxReimbursementPerTxWei)],
    ["dailyBudget（1 日の予算）", f(POOL_PARAMS.dailyBudgetWei)],
    ["maxDeadlineWindow（署名期限の上限）", String(POOL_PARAMS.maxDeadlineWindowSec) + " 秒"],
    ["maxDataBytes（データ上限）", String(POOL_PARAMS.maxDataBytes) + " バイト"],
  ];
  const t = el("table", { class: "params" });
  for (const [k, v] of rows) t.append(el("tr", {}, [el("th", { text: k }), el("td", { text: v })]));
  return t;
}

function gasFishParamsTable() {
  const t = el("table", { class: "params", id: "gas-fish-params" });
  const rows = [
    ["Burns and distributions（targetId 0）", GAS_FISH_BURNS_LABEL + "  " + GAS_FISH_BURNS_MAINNET],
    ["Internal operations（targetId 1）", GAS_FISH_INTERNAL_LABEL + "  " + GAS_FISH_INTERNAL_MAINNET],
    ["minAmountWei（最低送金額）", Viem.formatEther(GAS_FISH_MIN_AMOUNT_WEI) + " 42（上限なし）"],
    ["スキーマ", "revocable = false（取り消し不可）・resolver なし"],
  ];
  for (const [k, v] of rows) t.append(el("tr", {}, [el("th", { text: k }), el("td", { class: "mono", text: v })]));
  t.append(el("tr", {}, [el("td", { colspan: "2", text: "非公式・コミュニティ製の中継コントラクトです（Gas FISH 運営とは関係ありません）。" })]));
  return t;
}

function renderPreDeployConfirm() {
  const box = $("predeploy-confirm");
  if (!box) return;
  box.replaceChildren(
    el("strong", { text: "デプロイ前の確認: Gas FISH 公式メインネット宛先（ステップ 8 で固定）" }),
    el("div", { class: "mono", id: "predeploy-burns", text: "targetId 0 " + GAS_FISH_BURNS_LABEL + ": " + GAS_FISH_BURNS_MAINNET }),
    el("div", { class: "mono", id: "predeploy-internal", text: "targetId 1 " + GAS_FISH_INTERNAL_LABEL + ": " + GAS_FISH_INTERNAL_MAINNET }),
    el("div", { text: "最低送金額 " + Viem.formatEther(GAS_FISH_MIN_AMOUNT_WEI) + " 42・上限なし。非公式・コミュニティ製。" }),
  );
}

function renderSteps() {
  renderPreDeployConfirm();
  const ol = $("steps");
  ol.replaceChildren();
  const active = firstIncompleteIndex();
  const blocked = guards().blocked || state.busy;

  // 予測アドレス
  const pred = $("predicted");
  pred.replaceChildren();
  const dep = state.saved.deployer ?? state.account;
  const startNonce = state.saved.startNonce ?? (hasProgress() ? null : state.nonce);
  if (dep && startNonce != null) {
    const p = predictCreateAddresses(dep, startNonce);
    pred.append(
      el("div", { text: "予測アドレス（送信元 " + short(dep) + "、開始 nonce " + startNonce + "）:" }),
      el("div", { class: "mono", id: "pred-registry", text: "1 SchemaRegistry: " + p.registry }),
      el("div", { class: "mono", id: "pred-eas", text: "2 EAS: " + p.eas }),
      el("div", { class: "mono", id: "pred-proxy", text: "3 EIP712Proxy: " + p.proxy }),
      el("div", { class: "mono", id: "pred-pool", text: "6 Pool: " + p.pool }),
      el("div", { class: "mono", id: "pred-gas-fish-relay", text: "8 OwnerlessGasFishRelay: " + p.gasFishRelay }),
    );
  }

  STEPS.forEach((step, i) => {
    const val = state.saved.values[step.key];
    const pending = state.saved.pending[step.key];
    const failed = state.saved.failed[step.key];
    const li = el("li", { class: "step " + (val ? "done" : i === active ? "active" : "locked"), id: "step-" + step.index, "data-step": step.key });
    const badge = val
      ? el("span", { class: "badge done", text: state.saved.manual[step.key] ? "完了（手動入力）" : "完了" })
      : pending
        ? el("span", { class: "badge pending", text: "送信済み・確定待ち" })
        : failed
          ? el("span", { class: "badge failed", text: "失敗" })
          : el("span", { class: "badge", text: i === active ? "次はここ" : "待機" });
    li.append(el("h3", {}, [el("span", { text: "ステップ " + step.index + ": " + step.title }), badge]));
    li.append(el("div", { class: "note", text: step.detail }));
    if (step.key === "pool") li.append(poolParamsTable());
    if (step.key === "gasFishRelay") li.append(gasFishParamsTable());

    if (val) {
      const line = el("div", {}, [el("span", { text: step.kind === "deploy" ? "アドレス: " : "スキーマ UID: " }), el("span", { class: "mono", "data-value": step.key, text: val })]);
      li.append(line);
      const links = el("div", { class: "row" });
      if (step.kind === "deploy") links.append(link(addrUrl(val), "エクスプローラーでアドレスを見る"));
      const h = state.saved.txs[step.key];
      if (h) links.append(link(txUrl(h), "tx: " + short(h)));
      li.append(links);
    }

    if (pending) {
      li.append(el("div", {}, [el("span", { text: "送信済み tx: " }), link(txUrl(pending), pending)]));
      li.append(
        el("div", { class: "row" }, [
          el("button", { type: "button", text: "確定を再確認", "data-action": "recheck", onclick: () => recheckPending(step) }),
          el("button", { type: "button", text: "保留を取り消す（未送信・失敗だった場合）", "data-action": "clear-pending", onclick: () => clearPending(step) }),
        ]),
      );
    }
    if (failed && !val) li.append(el("div", {}, [el("span", { text: "失敗した tx: " }), link(txUrl(failed), failed)]));

    if (!val && !pending) {
      const canRun = i === active && !blocked;
      li.append(
        el("div", { class: "row" }, [
          el("button", {
            type: "button",
            class: "primary",
            "data-action": "send",
            disabled: !canRun,
            text: "MetaMask で署名・送信",
            onclick: () => runStep(step),
          }),
        ]),
      );
    }

    // 手動入力（再開用）
    const input = el("input", {
      type: "text",
      spellcheck: "false",
      autocomplete: "off",
      "data-manual": step.key,
      placeholder: step.kind === "deploy" ? "デプロイ済みアドレス 0x…" : "登録済みスキーマ UID 0x…",
      "aria-label": "ステップ " + step.index + " の手動入力",
    });
    if (val) input.value = val;
    li.append(
      el("details", { class: "manual-wrap" }, [
        el("summary", { text: "手動で入力して再開（ブラウザを変えた場合など）" }),
        el("div", { class: "manual" }, [
          input,
          el("button", { type: "button", text: "この値で保存", "data-action": "manual-save", onclick: () => saveManual(step, input) }),
          el("div", { class: "manual-err w err" }),
        ]),
      ]),
    );
    ol.append(li);
  });
}

// ---------------------------------------------------------------- export
function renderExport() {
  $("verify-cmd").textContent = VERIFY_COMMAND;
  const done = isComplete(state.saved.values);
  $("btn-download").disabled = !done;
  $("export-status").textContent = done
    ? STEPS.length + " ステップすべて完了しました。結果 JSON をダウンロードし、検証コマンドを実行してください。"
    : STEPS.length + " ステップがすべて完了すると、結果 JSON をダウンロードできます。（完了 " + STEPS.filter((s) => state.saved.values[s.key]).length + " / " + STEPS.length + "）";
  const pre = $("result-preview");
  if (done) {
    pre.hidden = false;
    pre.textContent = JSON.stringify(resultJson(), null, 2);
  } else {
    pre.hidden = true;
  }
}
function resultJson() {
  const txs = {};
  for (const s of STEPS) if (state.saved.txs[s.key]) txs[s.key] = state.saved.txs[s.key];
  return buildResultJson(state.saved.values, txs, state.saved.deployer ?? state.account ?? null);
}
function downloadResult() {
  const blob = new Blob([JSON.stringify(resultJson(), null, 2) + "\n"], { type: "application/json" });
  const a = el("a", { href: URL.createObjectURL(blob), download: "mainnet-deploy-result.json" });
  document.body.append(a);
  a.click();
  setTimeout(() => {
    URL.revokeObjectURL(a.href);
    a.remove();
  }, 1000);
}

function resetProgress() {
  if (!confirm("保存した進捗（アドレス・スキーマ UID・tx hash）をすべて消去します。よろしいですか？")) return;
  state.saved = emptySaved();
  persist();
  renderSteps();
  renderExport();
  renderWallet();
  msg("進捗をリセットしました。");
}

// ---------------------------------------------------------------- init
async function init() {
  $("btn-connect").addEventListener("click", connect);
  $("btn-switch").addEventListener("click", switchChain);
  $("btn-reset").addEventListener("click", resetProgress);
  $("btn-download").addEventListener("click", downloadResult);
  $("btn-copy-cmd").addEventListener("click", async () => {
    try {
      await navigator.clipboard.writeText(VERIFY_COMMAND);
      msg("検証コマンドをコピーしました。", "ok");
    } catch {
      msg("コピーできませんでした。手動でコピーしてください。", "warn");
    }
  });
  if (eth()?.on) {
    eth().on("accountsChanged", () => refreshWallet());
    eth().on("chainChanged", () => refreshWallet());
  }
  await loadArtifacts();
  if (eth()) {
    try {
      const accounts = await rpc("eth_accounts");
      if (accounts?.length) state.account = accounts[0];
    } catch {
      /* ignore */
    }
  }
  await refreshWallet();
  // 再読み込み後、確定待ちの tx を自動で確認
  for (const s of STEPS) if (state.saved.pending[s.key] && eth()) await recheckPending(s);
  renderSteps();
  renderExport();
  window.__phaseBReady = true;
}

init();
