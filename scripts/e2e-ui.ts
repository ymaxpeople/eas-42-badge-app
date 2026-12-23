/**
 * UI を実際に操作して、発行（直接 / 肩代わり）→ 閲覧 → 取り消し（直接 / 肩代わり）→ 期限切れ表示 までを通す。
 *
 *   TARGET=fork  : anvil フォーク（http://127.0.0.1:18548）。実チェーンには何も送らない（リハーサル）。
 *   TARGET=real  : 実テストネット（chainId 421018001）。CONFIRM_REAL_BROADCAST=USER_APPROVED が必須。
 *                  発行者ウォレット = DEPLOYER_KEY_FILE、肩代わりの署名者 = ISSUER_KEY_FILE、リレイヤー = DEPLOYER_KEY_FILE。
 *
 * ブラウザは headless Chrome（puppeteer-core）。ウォレットは window.ethereum のモックで、署名・送信は Node 側の鍵に橋渡しする
 * （scripts/walletBridge.ts）。再実行しても二重に送らないよう、進捗を state ファイルに保存する。
 * 鍵は出力しない。
 */
import { spawn, execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { connect } from "node:net";
import { tmpdir } from "node:os";
import path from "node:path";
import { createPublicClient, formatEther, http, type Address, type Hex } from "viem";
import type { Browser, Page } from "puppeteer-core";
import { anvilAccount } from "../tests/anvilAccounts";
import { TESTNET_RPC_URLS, testnetChain } from "../src/chain";
import { loadKeyFromFile } from "./relayCore";
import { installWallet, type SentTx } from "./walletBridge";

const TARGET = process.env.TARGET === "real" ? "real" : "fork";
const ROOT = path.resolve(import.meta.dirname, "..");
const FORK_URL = process.env.FORK_URL ?? "http://127.0.0.1:18548";
const RPC_URL = TARGET === "real" ? TESTNET_RPC_URLS[0] : FORK_URL;
const OUT = process.env.SHOT_DIR ?? (TARGET === "real" ? "/workspace/eas-42-badge-app-shots/v2" : "/workspace/eas-42-badge-app-shots/v2-fork-rehearsal");
const PORT = 4180;
const EXP_SECS = Number(process.env.EXP_SECS ?? (TARGET === "real" ? 300 : 130));
const STATE_FILE = path.join(ROOT, "relay-out", `e2e-${TARGET}-state.json`);

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
function waitPort(port: number, timeoutMs = 20_000) {
  const start = Date.now();
  return new Promise<void>((resolve, reject) => {
    const tryOnce = () => {
      const c = connect({ port, host: "127.0.0.1" }, () => {
        c.end();
        resolve();
      });
      c.on("error", () => (Date.now() - start > timeoutMs ? reject(new Error("preview が起動しません")) : setTimeout(tryOnce, 200)));
    };
    tryOnce();
  });
}

type State = {
  done: Record<string, boolean>;
  uid: Record<string, Hex>;
  expAt?: number; // 期限つきバッジの expirationTime（Unix 秒）
  txs: { label: string; hash: Hex; from: Address; to: Address; gasUsed: string; feeWei: string; block: string }[];
  results: Record<string, string>;
  balanceBeforeWei?: string;
};
const state: State = existsSync(STATE_FILE)
  ? (JSON.parse(readFileSync(STATE_FILE, "utf8")) as State)
  : { done: {}, uid: {}, txs: [], results: {} };
function save() {
  mkdirSync(path.dirname(STATE_FILE), { recursive: true });
  writeFileSync(STATE_FILE, JSON.stringify(state, null, 2));
}

let currentLabel = "";

async function main() {
  if (TARGET === "real" && process.env.CONFIRM_REAL_BROADCAST !== "USER_APPROVED") {
    console.error("REFUSING: TARGET=real には CONFIRM_REAL_BROADCAST=USER_APPROVED が必要です。");
    process.exit(2);
  }
  mkdirSync(OUT, { recursive: true });
  const tmp = mkdtempSync(path.join(tmpdir(), "eas-e2e-"));

  // ---- アカウント ----
  let deployer: ReturnType<typeof loadKeyFromFile>;
  let issuer: ReturnType<typeof loadKeyFromFile>;
  let deployerKeyFile: string;
  if (TARGET === "real") {
    deployerKeyFile = process.env.DEPLOYER_KEY_FILE ?? "/home/box/secrets/eas-42-testnet-deployer.key";
    deployer = loadKeyFromFile(deployerKeyFile);
    issuer = loadKeyFromFile(process.env.ISSUER_KEY_FILE ?? "/home/box/secrets/eas-42-testnet-issuer.key");
  } else {
    // anvil の公開テスト用アカウント。リレイヤー鍵ファイルは一時ディレクトリに作る。
    const d = anvilAccount(2);
    const pk = d.getHdKey().privateKey;
    if (!pk) throw new Error("テスト鍵を導出できません");
    deployerKeyFile = path.join(tmp, "relayer.key");
    writeFileSync(deployerKeyFile, "0x" + Buffer.from(pk).toString("hex") + "\n", { mode: 0o600 });
    deployer = loadKeyFromFile(deployerKeyFile);
    const i = anvilAccount(1);
    const ipk = i.getHdKey().privateKey;
    if (!ipk) throw new Error("テスト鍵を導出できません");
    const ikf = path.join(tmp, "issuer.key");
    writeFileSync(ikf, "0x" + Buffer.from(ipk).toString("hex") + "\n", { mode: 0o600 });
    issuer = loadKeyFromFile(ikf);
  }
  console.log(`TARGET=${TARGET} RPC=${RPC_URL}`);
  console.log(`発行者ウォレット（直接発行・直接取り消し・リレイヤー）: ${deployer.address}`);
  console.log(`肩代わりの署名者（issuer）: ${issuer.address}`);

  const chain = createPublicClient({ chain: testnetChain, transport: http(RPC_URL) });
  if ((await chain.getChainId()) !== 421018001) throw new Error("chainId が 421018001 ではありません");
  if (TARGET === "fork") {
    for (const a of [deployer.address, issuer.address]) {
      await chain.request({ method: "anvil_setBalance" as never, params: [a, "0x" + (10n ** 18n).toString(16)] as never });
    }
  }
  if (state.balanceBeforeWei === undefined) {
    state.balanceBeforeWei = (await chain.getBalance({ address: deployer.address })).toString();
    save();
  }
  console.log(`deployer 残高(開始時): ${formatEther(BigInt(state.balanceBeforeWei))} TEST42`);

  // ---- アプリ（preview） ----
  const preview = spawn("npx", ["vite", "preview", "--host", "127.0.0.1", "--port", String(PORT), "--strictPort"], {
    cwd: ROOT,
    stdio: ["ignore", "pipe", "pipe"],
    detached: true,
  });
  const stop = () => {
    try {
      if (preview.pid) process.kill(-preview.pid, "SIGTERM");
    } catch {
      /* ignore */
    }
  };
  let browser: Browser | undefined;
  try {
    await waitPort(PORT);
    const puppeteer = await import("puppeteer-core");
    browser = await puppeteer.default.launch({
      executablePath: process.env.CHROME ?? "/usr/bin/google-chrome",
      headless: true,
      args: ["--no-sandbox", "--disable-gpu"],
      env: { ...process.env, TZ: "Asia/Tokyo" },
      protocolTimeout: 60_000,
    });

    const onSent = (t: SentTx) => {
      state.txs.push({
        label: t.label,
        hash: t.hash,
        from: t.from,
        to: t.to,
        gasUsed: t.gasUsed.toString(),
        feeWei: t.feeWei.toString(),
        block: t.blockNumber.toString(),
      });
      save();
      console.log(`  [tx] ${t.label}: ${t.hash} (gas ${t.gasUsed}, ${formatEther(t.feeWei)} TEST42)`);
    };

    async function newPage(account: ReturnType<typeof loadKeyFromFile>, hash: string): Promise<Page> {
      const page = await browser!.newPage();
      await page.setViewport({ width: 1280, height: 1200 });
      page.on("dialog", (d) => {
        console.log("  dialog:", d.message());
        void d.dismiss();
      });
      if (process.env.DEBUG_UI) page.on("console", (m) => console.log("  console:", m.text()));
      page.on("pageerror", (e) => console.log("  pageerror:", String(e)));
      await installWallet(page, { account, rpcUrl: RPC_URL, labelFor: () => currentLabel, onSent });
      if (TARGET === "fork") {
        await page.setRequestInterception(true);
        page.on("request", (req) => {
          const url = req.url();
          if (url.startsWith("https://evm-rpc-testnet.infinitedrive.xyz")) return void req.continue({ url: FORK_URL });
          if (url.startsWith("https://testnet-scan.infinitedrive.xyz")) return void req.abort(); // RPC フォールバックを使う
          return void req.continue();
        });
      }
      await page.goto(`http://127.0.0.1:${PORT}/${hash}`, { waitUntil: "networkidle0" });
      await page.click("#btn-connect");
      await page.waitForSelector("#wallet .pill.ok", { timeout: 30_000 });
      await sleep(500);
      return page;
    }

    const shot = async (page: Page, name: string) => { await page.bringToFront(); return page.screenshot({ path: path.join(OUT, name), fullPage: true }); };
    const text = async (page: Page, sel: string) => { await page.bringToFront(); return page.$eval(sel, (el) => (el.textContent ?? "").trim()); };
    const step = async (name: string, fn: () => Promise<void>) => {
      if (state.done[name]) {
        console.log(`SKIP (done) ${name}`);
        return;
      }
      console.log(`\n== ${name}`);
      currentLabel = name;
      await fn();
      state.done[name] = true;
      save();
    };

    const click = async (page: Page, sel: string) => {
      await page.bringToFront();
      await page.$eval(sel, (el) => (el as HTMLElement).click()); // sr-only のラジオも確実に押す
    };
    const fillIssue = async (page: Page, v: { event: string; category: string; desc: string; recipient: string; exp?: string; ack?: boolean }) => {
      await page.bringToFront();
      // 有効期限のプリセット（再描画されるので、先に選んでから文字を入れる）
      await click(page, v.exp ? "#exp-custom" : "#exp-none");
      for (const [id, val] of [["#f-event", v.event], ["#f-category", v.category], ["#f-recipient", v.recipient]] as const) {
        await page.$eval(id, (el) => ((el as HTMLInputElement).value = ""));
        await page.type(id, val);
      }
      await page.$eval("#f-desc", (el) => ((el as HTMLTextAreaElement).value = ""));
      await page.type("#f-desc", v.desc);
      if (v.exp) {
        await page.$eval("#f-exp", (el, val) => {
          (el as HTMLInputElement).value = val as string;
          el.dispatchEvent(new Event("input", { bubbles: true }));
        }, v.exp);
      }
      const checked = await page.$eval("#chk-ack", (el) => (el as HTMLInputElement).checked);
      if ((v.ack ?? true) !== checked) await click(page, "#chk-ack");
    };
    const jstLocal = (sec: number) => {
      const f = new Intl.DateTimeFormat("sv-SE", { timeZone: "Asia/Tokyo", year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", hour12: false }).format(new Date(sec * 1000));
      return f.replace(" ", "T");
    };
    const waitResult = async (page: Page, sel: string, timeout = 120_000) => {
      await page.bringToFront();
      await page.waitForFunction(
        (s) => !!document.querySelector(s) || !!document.querySelector('[data-error="true"]'),
        { timeout },
        sel,
      );
      const err = await page.$('[data-error="true"]');
      if (err && !(await page.$(sel))) throw new Error("UI エラー: " + (await err.evaluate((e) => e.textContent)));
    };
    const search = async (page: Page, addr: string) => {
      await page.bringToFront();
      await page.$eval("#v-address", (el) => ((el as HTMLInputElement).value = ""));
      await page.type("#v-address", addr);
      await page.click("#btn-search");
      await sleep(800);
      await page.waitForFunction(() => /件のバッジが見つかりました|見つかりませんでした/.test(document.getElementById("view-result")?.textContent ?? "") || !!document.querySelector('#view-result [data-error="true"]'), { timeout: 90_000 });
      await sleep(300);
    };
    const relayCli = (file: string, dry: boolean) => {
      const env = { ...process.env, RPC_URL, RELAYER_KEY_FILE: deployerKeyFile, ...(TARGET === "real" ? { CONFIRM_REAL_BROADCAST: "USER_APPROVED" } : {}) };
      try {
        const out = execFileSync("npx", ["tsx", "scripts/relay.ts", file, ...(dry ? ["--dry-run"] : [])], { cwd: ROOT, env, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] });
        return out;
      } catch (e) {
        const err = e as { stdout?: string; stderr?: string };
        throw new Error(`relay 失敗: ${(err.stdout ?? "") + (err.stderr ?? "")}`);
      }
    };
    const recordRelay = (label: string, out: string) => {
      const hash = out.match(/^tx: (0x[0-9a-fA-F]{64})/m)?.[1] as Hex | undefined;
      const gas = out.match(/^gas: (\d+) \/ gasPrice (\d+) wei/m);
      if (!hash || !gas) throw new Error("relay 出力を解釈できません:\n" + out);
      const rel = out.match(/^リレイヤー（tx 送信者）: (0x[0-9a-fA-F]{40})/m)?.[1] as Address;
      state.txs.push({ label, hash, from: rel, to: "0x691925696765C41057D7f64e2b165B6109f79D8E", gasUsed: gas[1], feeWei: (BigInt(gas[1]) * BigInt(gas[2])).toString(), block: out.match(/^block: (\d+)/m)?.[1] ?? "" });
      save();
      console.log(`  [tx] ${label}: ${hash} (gas ${gas[1]})`);
      return hash;
    };

    const depPage = await newPage(deployer, "#/issue");
    const issPage = await newPage(issuer, "#/issue");

    // -------- 1. 直接発行（期限なし）: deployer → recipient = issuer アドレス --------
    await step("1. 直接発行（期限なし）", async () => {
      await fillIssue(depPage, { event: "EAS Badge Test A (direct)", category: "test", desc: "direct attest, no expiry - non-personal test text", recipient: issuer.address });
      await shot(depPage, "01-issue-direct-form.png");
      await depPage.bringToFront();
      await depPage.click("#btn-attest");
      await waitResult(depPage, '[data-result="attest-direct"]');
      state.uid.A = (await text(depPage, '[data-result="attest-direct"] [data-out="uid"]')) as Hex;
      console.log("  UID A:", state.uid.A);
      await shot(depPage, "02-issue-direct-result.png");
    });

    // -------- 2. 有効期限の検証（過去・空欄）と、期限つき直接発行 --------
    await step("2. 有効期限つき直接発行", async () => {
      // 過去の日時 → エラー（送信しない）
      const past = jstLocal(Math.floor(Date.now() / 1000) - 3600);
      await fillIssue(depPage, { event: "EAS Badge Test C (expiring)", category: "test", desc: "direct attest with expiry - non-personal test text", recipient: issuer.address, exp: past });
      await depPage.bringToFront();
      await depPage.click("#btn-attest");
      await depPage.waitForSelector('.field[data-field="exp"][data-invalid="true"]');
      const msg = await text(depPage, "#exp-msg");
      if (!/過去/.test(msg)) throw new Error("過去の期限が拒否されませんでした: " + msg);
      console.log("  過去の期限 → 拒否:", msg);
      await shot(depPage, "03-issue-expiry-validation-error.png");
      // 未来（EXP_SECS 秒後を分単位に切り上げ）
      const target = Math.ceil((Math.floor(Date.now() / 1000) + EXP_SECS) / 60) * 60;
      await fillIssue(depPage, { event: "EAS Badge Test C (expiring)", category: "test", desc: "direct attest with expiry - non-personal test text", recipient: issuer.address, exp: jstLocal(target) });
      await shot(depPage, "04-issue-expiry-form.png");
      await depPage.bringToFront();
      await depPage.click("#btn-attest");
      await waitResult(depPage, '[data-result="attest-direct"]');
      state.uid.C = (await text(depPage, '[data-result="attest-direct"] [data-out="uid"]')) as Hex;
      const expText = await text(depPage, '[data-result="attest-direct"] [data-out="expiration"]');
      state.expAt = target;
      state.results.expText = expText;
      console.log("  UID C:", state.uid.C, "期限:", expText);
      await shot(depPage, "05-issue-expiry-result.png");
    });

    // -------- 3. 肩代わり発行（署名 → リレイヤー送信）: issuer が署名、deployer が送信、recipient = deployer --------
    await step("3. 肩代わり発行", async () => {
      await issPage.bringToFront();
      await click(issPage, "#mode-b");
      await fillIssue(issPage, { event: "EAS Badge Test B (delegated)", category: "test", desc: "delegated attest, gasless for issuer - non-personal test text", recipient: deployer.address });
      await issPage.bringToFront();
      await issPage.click("#btn-sign");
      await waitResult(issPage, '[data-result="attest-signed"]');
      await shot(issPage, "06-issue-delegated-signed.png");
      const json = await text(issPage, '[data-payload-json="issue"]');
      const file = path.join(ROOT, "relay-out", `attest-B-${TARGET}.json`);
      mkdirSync(path.dirname(file), { recursive: true });
      writeFileSync(file, json);
      const dry = relayCli(file, true);
      if (!/検証 OK/.test(dry)) throw new Error("dry-run 検証失敗:\n" + dry);
      console.log("  relay --dry-run OK");
      const out = relayCli(file, false);
      recordRelay("3. 肩代わり発行（relayer が attestByDelegation）", out);
      state.uid.B = out.match(/attestation UID: (0x[0-9a-fA-F]{64})/)![1] as Hex;
      console.log("  UID B:", state.uid.B);
      const iss = out.match(/発行者（proxy\.getAttester）: (0x[0-9a-fA-F]{40})/)?.[1];
      if (iss?.toLowerCase() !== issuer.address.toLowerCase()) throw new Error("proxy.getAttester が署名者と一致しません");
    });

    // -------- 4. 閲覧（発行者以外 / 発行者のウォレットで表示が変わる） --------
    await step("4. 閲覧", async () => {
      await issPage.bringToFront();
      await issPage.click('[data-tab="view"]');
      await search(issPage, issuer.address); // A, C（発行者は deployer）→ issuer 接続では取り消しボタンが出ない
      for (const k of ["A", "C"]) {
        if (await issPage.$(`[data-revoke-open="${state.uid[k]}"]`)) throw new Error(`発行者以外に ${k} の取り消しボタンが出ています`);
      }
      await shot(issPage, "07-view-not-issuer-no-revoke-button.png");
      await depPage.bringToFront();
      await depPage.click('[data-tab="view"]');
      await search(depPage, issuer.address); // deployer 接続 → A, C に取り消しボタン
      for (const k of ["A", "C"]) {
        const ok = await depPage.$(`[data-uid="${state.uid[k]}"] [data-revoke-open="${state.uid[k]}"][data-revoke-direct="${state.uid[k]}"]`);
        if (!ok) throw new Error(`UID ${k} に取り消しボタンがありません`);
      }
      await shot(depPage, "08-view-issuer-revoke-buttons.png");
    });

    // -------- 5. 直接取り消し（EAS.revoke）: A --------
    await step("5. 直接取り消し", async () => {
      await depPage.bringToFront();
      await depPage.click(`[data-revoke-open="${state.uid.A}"]`);
      await depPage.waitForSelector("#btn-revoke-exec");
      const focused = await depPage.evaluate(() => document.activeElement?.id);
      if (focused !== "btn-revoke-cancel") throw new Error("ダイアログの初期フォーカスがキャンセルではありません: " + focused);
      await shot(depPage, "09-revoke-direct-confirm-dialog.png");
      await depPage.click("#btn-revoke-exec");
      await waitResult(depPage, '[data-result="revoke-direct"]');
      await shot(depPage, "10-revoke-direct-result.png");
      await depPage.waitForSelector(`[data-uid="${state.uid.A}"][data-badge-status="revoked"]`, { timeout: 60_000 });
      console.log("  A は取り消し済みと表示された");
    });

    // -------- 6. 肩代わり取り消し（署名 → リレイヤー送信）: B --------
    await step("6. 肩代わり取り消し", async () => {
      await issPage.bringToFront();
      await issPage.click('[data-tab="view"]');
      await search(issPage, deployer.address);
      const btn = `[data-revoke-open="${state.uid.B}"][data-revoke-sign="${state.uid.B}"]`;
      if (!(await issPage.$(btn))) throw new Error("B に署名取り消しボタンがありません");
      await shot(issPage, "11-view-delegated-revoke-button.png");
      await issPage.bringToFront();
      await issPage.click(btn);
      await issPage.waitForSelector("#btn-revoke-exec");
      await shot(issPage, "12-revoke-delegated-confirm-dialog.png");
      await issPage.click("#btn-revoke-exec");
      await waitResult(issPage, '[data-result="revoke-signed"]');
      await shot(issPage, "13-revoke-delegated-signed.png");
      const json = await text(issPage, `[data-payload-json="revoke-${state.uid.B}"]`);
      const file = path.join(ROOT, "relay-out", `revoke-B-${TARGET}.json`);
      writeFileSync(file, json);
      const dry = relayCli(file, true);
      if (!/検証 OK/.test(dry) || !/取り消し/.test(dry)) throw new Error("dry-run 検証失敗:\n" + dry);
      const out = relayCli(file, false);
      recordRelay("6. 肩代わり取り消し（relayer が revokeByDelegation）", out);
      await click(issPage, "#btn-revoke-close");
      await search(issPage, deployer.address);
      await issPage.waitForSelector(`[data-uid="${state.uid.B}"][data-badge-status="revoked"]`, { timeout: 60_000 });
      await shot(issPage, "14-view-after-delegated-revoke.png");
      console.log("  B は取り消し済みと表示された");
    });

    // -------- 7. 期限切れ表示 --------
    await step("7. 期限切れ表示", async () => {
      const expAt = state.expAt!;
      const waitMs = (expAt + 20) * 1000 - Date.now();
      if (waitMs > 0) {
        console.log(`  期限（${new Date(expAt * 1000).toISOString()}）まで約 ${Math.ceil(waitMs / 1000)} 秒待ちます`);
        // 期限前の表示（有効）を 1 枚撮る
        await depPage.bringToFront();
        await depPage.click('[data-tab="view"]');
        await search(depPage, issuer.address);
        const pre = await depPage.$eval(`[data-uid="${state.uid.C}"]`, (el) => el.getAttribute("data-badge-status"));
        console.log("  期限前の C の状態:", pre);
        state.results.cBefore = String(pre);
        await shot(depPage, "15-view-before-expiry.png");
        await sleep(Math.max(0, waitMs));
      }
      await depPage.bringToFront();
      await depPage.click('[data-tab="view"]');
      await search(depPage, issuer.address);
      const after = await depPage.$eval(`[data-uid="${state.uid.C}"]`, (el) => el.getAttribute("data-badge-status"));
      state.results.cAfter = String(after);
      console.log("  期限後の C の状態:", after);
      await shot(depPage, "16-view-expired.png");
      if (after !== "expired") throw new Error("期限切れ表示になっていません: " + after);
      const label = await depPage.$eval(`[data-uid="${state.uid.C}"] [data-status]`, (el) => el.textContent);
      if (label?.trim() !== "期限切れ") throw new Error("ラベルが 期限切れ ではありません: " + label);
      // 状態フィルタ（期限切れだけ表示）
      await click(depPage, '[data-filter="expired"]');
      const shown = await depPage.$$eval(".badge-card", (els) => els.map((e) => e.getAttribute("data-badge-status")));
      if (!shown.length || shown.some((x) => x !== "expired")) throw new Error("フィルタが効いていません: " + shown.join());
      await shot(depPage, "17-view-filter-expired.png");
      // チェーン時刻でも期限を過ぎていること
      const ts = (await chain.getBlock()).timestamp;
      console.log(`  チェーン最新ブロック時刻 ${ts} ≥ 期限 ${expAt}:`, ts >= BigInt(expAt));
    });

    // -------- まとめ --------
    const bal = await chain.getBalance({ address: deployer.address });
    const spent = BigInt(state.balanceBeforeWei!) - bal;
    console.log("\n==== 結果 ====");
    for (const t of state.txs) console.log(`${t.label}\n   ${t.hash}  gas=${t.gasUsed} fee=${formatEther(BigInt(t.feeWei))} TEST42`);
    console.log(`UID A (直接・期限なし→取り消し済み): ${state.uid.A}`);
    console.log(`UID B (肩代わり→取り消し済み)      : ${state.uid.B}`);
    console.log(`UID C (期限つき→期限切れ)          : ${state.uid.C}`);
    console.log(`deployer 残高: ${formatEther(BigInt(state.balanceBeforeWei!))} → ${formatEther(bal)} TEST42（差 ${formatEther(spent)}）`);
    state.results.balanceAfterWei = bal.toString();
    state.results.checkedAt = new Date().toISOString();
    save();
  } finally {
    await browser?.close().catch(() => undefined);
    stop();
    rmSync(tmp, { recursive: true, force: true });
  }
}

main().catch((e) => {
  console.error(e);
  save();
  setTimeout(() => process.exit(1), 3000).unref();
  process.exitCode = 1;
});
