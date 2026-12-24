/**
 * まとめて発行（bulk）の UI E2E。ブラウザ（puppeteer-core + モックウォレット）で実際に操作する。
 *
 *   TARGET=fork : anvil フォーク（ブロックガス上限 10,000,000）。リハーサル + 異常系（中断・再開、直接 bulk、検証エラー）。
 *   TARGET=real : 実テストネット。署名者 = ISSUER_KEY_FILE（既定 eas-42-testnet-issuer.key。残高ゼロでよい＝署名のみ）、
 *                 リレイヤー = RELAYER_KEY_FILE（既定 eas-42-relayer.key）。CONFIRM_REAL_BROADCAST=USER_APPROVED が必須。
 *                 受取人 = その場で生成した使い捨てアドレス（鍵は保存しない。アドレスのみ表示）。
 * 流れ: 一覧を貼る → 検証 → N 回署名（進捗）→ 署名済み JSON → リレイヤー CLI（--dry-run → 送信）→ tx ハッシュを貼る → UID 一覧 → CSV。
 * 鍵は出力しない。環境変数: RECIPIENTS（件数）, SHOT_DIR。
 */
import { spawn, execFileSync, type ChildProcess } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { connect } from "node:net";
import { tmpdir } from "node:os";
import path from "node:path";
import { createPublicClient, formatEther, getAddress, http, type Address, type Hex } from "viem";
import { generatePrivateKey, privateKeyToAddress } from "viem/accounts";
import type { Browser, ElementHandle, Page } from "puppeteer-core";
import { anvilAccount } from "../tests/anvilAccounts";
import { easAbi, proxyAbi } from "../src/abi";
import { BADGE_SCHEMA_UID, TESTNET_EAS_ADDRESS, TESTNET_EIP712_PROXY_ADDRESS, TESTNET_RPC_URLS, testnetChain } from "../src/chain";
import { loadKeyFromFile } from "./relayCore";
import { installWallet } from "./walletBridge";

const TARGET = process.env.TARGET === "real" ? "real" : "fork";
const ROOT = path.resolve(import.meta.dirname, "..");
const FORK_PORT = 18548;
const FORK_URL = `http://127.0.0.1:${FORK_PORT}`;
const RPC_URL = TARGET === "real" ? TESTNET_RPC_URLS[0] : FORK_URL;
const OUT = process.env.SHOT_DIR ?? (TARGET === "real" ? path.join(ROOT, "relay-out", "bulk-real") : path.join(ROOT, "relay-out", "bulk-fork"));
const PORT = 4181;
const LANG = process.env.UI_LANG === "en" ? "en" : "ja";
const N = Number(process.env.RECIPIENTS ?? (TARGET === "real" ? 4 : 5));
const EXPLORER = "https://testnet-scan.infinitedrive.xyz";

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
let failures = 0;
function check(name: string, cond: boolean, detail = "") {
  console.log(`${cond ? "PASS" : "FAIL"}  ${name}${detail ? "  " + detail : ""}`);
  if (!cond) failures++;
}
function waitPort(port: number, timeoutMs = 30_000) {
  const start = Date.now();
  return new Promise<void>((resolve, reject) => {
    const tryOnce = () => {
      const c = connect({ port, host: "127.0.0.1" }, () => {
        c.end();
        resolve();
      });
      c.on("error", () => (Date.now() - start > timeoutMs ? reject(new Error(`port ${port} が開きません`)) : setTimeout(tryOnce, 200)));
    };
    tryOnce();
  });
}

async function main() {
  if (TARGET === "real" && process.env.CONFIRM_REAL_BROADCAST !== "USER_APPROVED") {
    console.error("REFUSING: TARGET=real には CONFIRM_REAL_BROADCAST=USER_APPROVED が必要です。");
    process.exit(2);
  }
  mkdirSync(OUT, { recursive: true });
  const tmp = mkdtempSync(path.join(tmpdir(), "eas-bulk-ui-"));
  process.env.PATH = `${process.env.HOME}/.foundry/bin:${process.env.PATH ?? ""}`;
  const children: ChildProcess[] = [];
  const stopAll = () => {
    for (const c of children) {
      try {
        if (c.pid) process.kill(-c.pid, "SIGTERM");
      } catch {
        /* ignore */
      }
    }
  };

  // ---- アカウント ----
  let issuer: ReturnType<typeof loadKeyFromFile>;
  let relayerKeyFile: string;
  let relayerAddress: Address;
  if (TARGET === "real") {
    issuer = loadKeyFromFile(process.env.ISSUER_KEY_FILE ?? "/home/box/secrets/eas-42-testnet-issuer.key");
    relayerKeyFile = process.env.RELAYER_KEY_FILE ?? "/home/box/secrets/eas-42-relayer.key";
    relayerAddress = loadKeyFromFile(relayerKeyFile).address;
  } else {
    const writeKey = (name: string, acct: ReturnType<typeof anvilAccount>) => {
      const f = path.join(tmp, name);
      writeFileSync(f, "0x" + Buffer.from(acct.getHdKey().privateKey!).toString("hex") + "\n", { mode: 0o600 });
      return f;
    };
    issuer = loadKeyFromFile(writeKey("issuer.key", anvilAccount(1)));
    relayerKeyFile = writeKey("relayer.key", anvilAccount(2));
    relayerAddress = loadKeyFromFile(relayerKeyFile).address;
    const anvil = spawn("anvil", ["--fork-url", TESTNET_RPC_URLS[0], "--port", String(FORK_PORT), "--gas-limit", "10000000", "--silent"], { stdio: "ignore", detached: true });
    children.push(anvil);
    await waitPort(FORK_PORT, 60_000);
  }
  console.log(`TARGET=${TARGET} RPC=${RPC_URL}  N=${N}`);
  console.log(`署名者（issuer）: ${issuer.address}`);
  console.log(`リレイヤー: ${relayerAddress}`);

  const chain = createPublicClient({ chain: testnetChain, transport: http(RPC_URL, { timeout: 240_000 }) });
  if ((await chain.getChainId()) !== 421018001) throw new Error("chainId が 421018001 ではありません");
  if (TARGET === "fork") {
    for (const a of [relayerAddress, anvilAccount(3).address]) {
      await chain.request({ method: "anvil_setBalance" as never, params: [a, "0x" + (10n ** 18n).toString(16)] as never });
    }
    // issuer は残高ゼロ（実際の使い方と同じ。署名だけで動くことを確認）
    await chain.request({ method: "anvil_setBalance" as never, params: [issuer.address, "0x0"] as never });
  }
  const relayerBefore = await chain.getBalance({ address: relayerAddress });
  const issuerBalance = await chain.getBalance({ address: issuer.address });
  console.log(`リレイヤー残高(開始時): ${formatEther(relayerBefore)} TEST42 / issuer 残高: ${formatEther(issuerBalance)} TEST42`);

  // 受取人（使い捨て。鍵はここで捨てる）
  const recipients: Address[] = Array.from({ length: N }, () => privateKeyToAddress(generatePrivateKey()));
  writeFileSync(path.join(OUT, "recipients.txt"), recipients.join("\n") + "\n");
  console.log("受取人（使い捨て）:\n  " + recipients.join("\n  "));

  const preview = spawn("npx", ["vite", "preview", "--host", "127.0.0.1", "--port", String(PORT), "--strictPort"], { cwd: ROOT, stdio: "ignore", detached: true });
  children.push(preview);
  let browser: Browser | undefined;
  try {
    await waitPort(PORT);
    const puppeteer = await import("puppeteer-core");
    browser = await puppeteer.default.launch({
      executablePath: process.env.CHROME ?? "/usr/bin/google-chrome",
      headless: true,
      args: ["--no-sandbox", "--disable-gpu"],
      env: { ...process.env, TZ: "Asia/Tokyo" },
      protocolTimeout: 120_000,
    });

    async function newPage(account: ReturnType<typeof loadKeyFromFile>, hash = "#/issue", w = Number(process.env.VW ?? 1280), h = Number(process.env.VH ?? 1400)): Promise<Page> {
      const page = await browser!.newPage();
      await page.setViewport({ width: w, height: h });
      page.on("pageerror", (e) => console.log("  pageerror:", String(e)));
      await installWallet(page, { account, rpcUrl: RPC_URL, labelFor: () => "bulk", onSent: (t) => console.log(`  [wallet tx] ${t.hash} gas ${t.gasUsed}`) });
      if (TARGET === "fork") {
        await page.setRequestInterception(true);
        page.on("request", (req) => {
          const url = req.url();
          if (url.startsWith("https://evm-rpc-testnet.infinitedrive.xyz")) return void req.continue({ url: FORK_URL });
          if (url.startsWith("https://testnet-scan.infinitedrive.xyz")) return void req.abort();
          return void req.continue();
        });
      }
      await page.goto(`http://127.0.0.1:${PORT}/${hash}`, { waitUntil: "networkidle0" });
      await page.click("#btn-connect");
      await page.waitForSelector("#wallet .pill.ok", { timeout: 30_000 });
      await sleep(400);
      return page;
    }
    const click = async (page: Page, sel: string) => {
      await page.bringToFront();
      await page.$eval(sel, (el) => (el as HTMLElement).click());
    };
    const text = async (page: Page, sel: string) => (await page.$eval(sel, (el) => (el.textContent ?? "").trim()));
    const setValue = async (page: Page, sel: string, v: string) => {
      await page.bringToFront();
      await page.$eval(sel, (el, val) => {
        (el as HTMLInputElement).value = val as string;
        el.dispatchEvent(new Event("input", { bubbles: true }));
      }, v);
    };
    const fillBadge = async (page: Page, v: { event: string; category: string; desc: string }) => {
      await page.bringToFront();
      for (const [id, val] of [["#f-event", v.event], ["#f-category", v.category], ["#f-desc", v.desc]] as const) await setValue(page, id, val);
    };
    const noHScroll = async (page: Page, label: string) => {
      await page.bringToFront();
      const w = await page.evaluate(() => ({ sw: document.documentElement.scrollWidth, iw: window.innerWidth }));
      check(`横スクロールなし（${label}: scrollWidth ${w.sw} <= ${w.iw}）`, w.sw <= w.iw);
    };
    const shot = async (page: Page, name: string) => {
      await page.bringToFront();
      await page.screenshot({ path: path.join(OUT, name), fullPage: true });
    };
    const relayCli = (file: string, args: string[], extraEnv: Record<string, string> = {}) => {
      const env = { ...process.env, RPC_URL, RELAYER_KEY_FILE: relayerKeyFile, ...(TARGET === "real" ? { CONFIRM_REAL_BROADCAST: "USER_APPROVED" } : {}), ...extraEnv };
      try {
        return execFileSync("npx", ["tsx", "scripts/relay.ts", file, ...args], { cwd: ROOT, env, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] });
      } catch (e) {
        const err = e as { stdout?: string; stderr?: string };
        throw new Error(`relay 失敗: ${(err.stdout ?? "") + (err.stderr ?? "")}`);
      }
    };
    /** ウォレットの署名要求（eth_signTypedData_v4）の回数を数える。reject 番号を指定すると、その回だけ拒否する。 */
    const hookSigs = async (page: Page, rejectAt = 0) => {
      await page.evaluate((rej) => {
        const w = window as unknown as { ethereum: { request: (a: unknown) => Promise<unknown> }; __sigCalls: number; __sigRejected: number };
        w.__sigCalls = 0;
        w.__sigRejected = 0;
        const orig = w.ethereum.request.bind(w.ethereum);
        w.ethereum.request = async (a: unknown) => {
          if ((a as { method: string }).method === "eth_signTypedData_v4") {
            w.__sigCalls++;
            if (rej && w.__sigCalls === rej && !w.__sigRejected) {
              w.__sigRejected = 1;
              const e = new Error("User rejected the request.") as Error & { code: number };
              e.code = 4001;
              throw e;
            }
          }
          return orig(a);
        };
      }, rejectAt);
    };
    const sigCalls = (page: Page) => page.evaluate(() => (window as unknown as { __sigCalls: number }).__sigCalls);
    const waitSel = async (page: Page, sel: string, timeout = 240_000) => {
      await page.bringToFront();
      await page.waitForSelector(sel, { timeout });
    };

    const badge = { event: "Bulk Badge Test (EAS 42)", category: "test", desc: "bulk issuance test - non-personal test text" };

    // ===================== 1. 貼り付け・検証 =====================
    const page = await newPage(issuer);
    await click(page, "#rcpt-bulk");
    await page.waitForSelector("#f-bulk");
    await fillBadge(page, badge);
    check("まとめて発行に切り替わる（textarea が出て、1 人用の入力欄は消える）", !!(await page.$("#f-bulk")) && !(await page.$("#f-recipient")));

    const lowerFirst = recipients[0].toLowerCase();
    const messy = [recipients[0], lowerFirst /* 重複 */, "0x1234", "0x" + "0".repeat(40), "0x" + recipients[1].slice(2).split("").map((c) => (/[a-f]/.test(c) ? c.toUpperCase() : /[A-F]/.test(c) ? c.toLowerCase() : c)).join("") /* チェックサム不一致 */, recipients[2] ?? recipients[0]].join("\n");
    await setValue(page, "#f-bulk", messy);
    await sleep(200);
    const attrs = await page.$eval("#bulk-summary", (el) => ({ total: el.getAttribute("data-bulk-total"), ok: el.getAttribute("data-bulk-ok"), errors: el.getAttribute("data-bulk-errors") }));
    const errLines = await page.$$eval("[data-bulk-error-line]", (els) => els.map((e) => e.getAttribute("data-bulk-error-line")));
    check("検証: 6 行 / 有効 2 / エラー 4（重複・形式・ゼロ・チェックサム）", attrs.total === "6" && attrs.ok === "2" && attrs.errors === "4", JSON.stringify(attrs));
    check("エラー行が行番号つきで表示される", errLines.length === 4, errLines.join(","));
    await click(page, "#mode-b");
    await click(page, "#chk-ack");
    const disabledWithErrors = await page.$eval("#btn-sign", (b) => (b as HTMLButtonElement).disabled);
    check("エラー行があると実行ボタンは無効", disabledWithErrors);
    await noHScroll(page, "検証エラー表示");
    await shot(page, "01-validation-errors.png");

    // CSV（ヘッダー付き）を貼る
    const csv = "name,address,note\n" + recipients.map((a, i) => `Test ${i + 1},${a},"memo, ${i + 1}"`).join("\n");
    await setValue(page, "#f-bulk", csv);
    await sleep(200);
    const okAttrs = await page.$eval("#bulk-summary", (el) => ({ total: el.getAttribute("data-bulk-total"), ok: el.getAttribute("data-bulk-ok"), errors: el.getAttribute("data-bulk-errors") }));
    check(`CSV（address 列あり）: ${N} 件すべて有効`, okAttrs.total === String(N) && okAttrs.ok === String(N) && okAttrs.errors === "0", JSON.stringify(okAttrs));
    const notice = await page.$eval("#bulk-mode-notice", (el) => ({ kind: el.querySelector("[data-bulk-notice]")?.getAttribute("data-bulk-notice"), text: el.textContent ?? "" }));
    check(`方法 B の注意書きに署名回数（${N} 回）が出る`, notice.kind === "signed" && notice.text.includes(String(N)));
    // .csv ファイルのアップロード
    const csvPath = path.join(tmp, "recipients.csv");
    writeFileSync(csvPath, "address\n" + recipients.join("\n") + "\n");
    await setValue(page, "#f-bulk", "");
    const input = (await page.$("#f-bulk-file")) as ElementHandle<HTMLInputElement> | null;
    await input!.uploadFile(csvPath);
    await sleep(500);
    check("CSV ファイルのアップロードで textarea に読み込まれる", ((await page.$eval("#f-bulk", (e) => (e as HTMLTextAreaElement).value)).split("\n").filter(Boolean).length) >= N);
    await shot(page, "02-valid-list.png");

    // 上限超過
    const many = Array.from({ length: 25 }, (_, i) => "0x" + (BigInt(i) + 1n).toString(16).padStart(40, "b")).map((a) => getAddress(a)).join("\n");
    await setValue(page, "#f-bulk", many);
    await sleep(200);
    check("上限超過（25 件）は tooMany エラーで実行不可", !!(await page.$('[data-bulk-error="tooMany"]')) && (await page.$eval("#btn-sign", (b) => (b as HTMLButtonElement).disabled)));
    await setValue(page, "#f-bulk", recipients.join("\n"));
    await sleep(200);

    // ===================== 2. N 回署名（方法 B）=====================
    if (TARGET === "fork") {
      // 2-a. 3 回目の署名をウォレットが拒否 → 署名済み分は保持され、続きから再開できる
      await hookSigs(page, Math.min(3, N));
      await click(page, "#btn-sign");
      await waitSel(page, '[data-action="bulk-resume"]');
      const calls1 = await sigCalls(page);
      check(`中断: 署名 ${Math.min(3, N) - 1} 件で止まり、「続きから」が出る`, calls1 === Math.min(3, N));
      await shot(page, "03-interrupted.png");

      // ---- P1-1: 中断中は入力欄がロックされ、「署名済み N 件は…固定されています」と内容の要約が出る ----
      const lock = await page.evaluate(() => {
        const ids = ["f-event", "f-category", "f-desc", "f-bulk", "f-bulk-file", "rcpt-single", "rcpt-bulk", "exp-none", "mode-a", "mode-b", "sel-deadline"];
        const dis = Object.fromEntries(ids.map((id) => [id, (document.getElementById(id) as HTMLInputElement | null)?.disabled ?? null]));
        const note = document.querySelector("[data-bulk-locked]");
        return {
          dis,
          note: note?.textContent ?? "",
          summary: note?.querySelector("[data-bulk-locked-summary]")?.textContent ?? "",
          count: note?.getAttribute("data-bulk-locked-count"),
          live: document.getElementById("bulk-feedback")?.hasAttribute("aria-live") ?? null,
          mainDisabled: (document.querySelector("[data-run-issue]") as HTMLButtonElement | null)?.disabled ?? null,
        };
      });
      const done = Math.min(3, N) - 1;
      check("P1-1: ロックの案内が出る（署名済み件数つき）", lock.count === String(done) && lock.note.includes(LANG === "en" ? `${done} signed badges are locked to the content below` : `署名済み ${done} 件は、下の内容で固定されています`), lock.note.slice(0, 80));
      check("P1-1: 固定された内容の 1 行の要約（イベント名・受取人数）", lock.summary.includes(badge.event) && lock.summary.includes(LANG === "en" ? `${N} recipients` : `受取人 ${N} 人`), lock.summary);
      check("P1-1: 入力欄（内容・一覧・ファイル・相手・期限・方法・期限日数）がすべて無効", Object.values(lock.dis).every((v) => v === true), JSON.stringify(lock.dis));
      check("P1-1: ステップ 3 の実行ボタンも無効（続きから／やり直しだけを使う）", lock.mainDisabled === true);
      check("P2-2: #bulk-feedback（表全体）に aria-live がない", lock.live === false);
      // 無効な欄は入力できない（値は変わらない）
      const evBefore = await page.$eval("#f-event", (e) => (e as HTMLInputElement).value);
      await page.focus("#f-event").catch(() => undefined);
      await page.keyboard.type("CHANGED");
      const evAfter = await page.$eval("#f-event", (e) => (e as HTMLInputElement).value);
      check("P1-1: ロック中はイベント名を書き換えられない", evBefore === evAfter && evAfter === badge.event);

      // ---- P2-3: 署名済みが未発行の間は beforeunload で確認が出る ----
      const unload = () =>
        page.evaluate(() => {
          const e = new Event("beforeunload", { cancelable: true });
          window.dispatchEvent(e);
          return e.defaultPrevented;
        });
      check("P2-3: 中断中（署名済みあり・未発行）は beforeunload がキャンセルされる", await unload());

      // ---- P3-8: 「最初からやり直す」は署名済みがあるとき確認ダイアログを出す ----
      await click(page, '[data-action="bulk-restart"]');
      await waitSel(page, "#dlg-restart[open]", 10_000);
      check("P3-8: やり直しの確認ダイアログが出る", (await text(page, "#dlg-restart-t")).includes(LANG === "en" ? "Start over?" : "最初からやり直しますか"));
      await click(page, "#btn-restart-cancel");
      await sleep(300);
      check("P3-8: キャンセルすると中断状態のまま（続きから、が残る）", !!(await page.$('[data-action="bulk-resume"]')) && !!(await page.$("[data-bulk-locked]")));

      await click(page, '[data-action="bulk-resume"]');
    } else {
      await hookSigs(page, 0);
      await click(page, "#btn-sign");
    }
    await waitSel(page, '[data-result="bulk-signed"]');
    if (TARGET === "fork") {
      // ロックが解除され、入力欄がまた使える。beforeunload はまだ（未発行の署名がある）
      const unlocked = await page.evaluate(() => !(document.getElementById("f-event") as HTMLInputElement).disabled && !document.querySelector("[data-bulk-locked]"));
      check("P1-1: 署名が全部そろうとロックが解除される", unlocked);
      const prevented = await page.evaluate(() => {
        const e = new Event("beforeunload", { cancelable: true });
        window.dispatchEvent(e);
        return e.defaultPrevented;
      });
      check("P2-3: 署名完了パネル（未発行）でも beforeunload がキャンセルされる", prevented);

      // ---- P3-9: 入力が変わると、古い署名済みパネル（payload）が消える ----
      await setValue(page, "#f-event", badge.event + " changed");
      await sleep(300);
      check("P3-9: イベント名を変えると署名済みパネルが消える", !(await page.$('[data-result="bulk-signed"]')));
      await setValue(page, "#f-event", badge.event);
      await sleep(300);
      // やり直して、もう一度 N 回署名する
      await click(page, "#chk-ack");
      await click(page, "#btn-sign");
      await waitSel(page, '[data-result="bulk-signed"]');
      check("P3-9 のあと、署名し直せる（署名済みパネルが再び出る）", !!(await page.$('[data-result="bulk-signed"]')));
    }
    const calls = await sigCalls(page);
    const expectCalls = TARGET === "fork" ? 2 * N + 1 : N; // fork は拒否 1 回 + P3-9 のあと署名し直し N 回が余計
    check(`署名ダイアログの回数 = 受取人 N 人分（${N} 回${TARGET === "fork" ? " + 拒否 1 回" : ""}）`, calls === expectCalls, `calls=${calls}`);
    check("署名済みパネルが N 件と表示", (await page.$eval('[data-result="bulk-signed"]', (e) => e.getAttribute("data-bulk-count"))) === String(N));
    await noHScroll(page, "署名済みパネル");
    await shot(page, "04-signed.png");
    const json = await text(page, '[data-payload-json="bulk"]');
    const payloadPath = path.join(OUT, "batch-payload.json");
    writeFileSync(payloadPath, json);
    const parsed = JSON.parse(json) as { items: { recipient: Address; signature: { r: string } }[] };
    check("JSON の items = N、署名はすべて異なる", parsed.items.length === N && new Set(parsed.items.map((i) => i.signature.r)).size === N);
    check("受取人の順序が入力どおり", parsed.items.every((it, i) => it.recipient === recipients[i]));
    check("署名だけで issuer（残高 " + formatEther(issuerBalance) + "）のガスを使っていない", (await chain.getBalance({ address: issuer.address })) === issuerBalance);

    // ===================== 3. リレイヤー =====================
    const dry = relayCli(payloadPath, ["--dry-run"]);
    console.log(dry.trim().split("\n").slice(-3).join("\n"));
    check("relay --dry-run OK", /検証 OK/.test(dry) && /見積もりガス/.test(dry));
    const outJson = path.join(OUT, "relay-result.json");
    const sent = relayCli(payloadPath, ["--out", outJson]);
    console.log(sent.trim());
    const result = JSON.parse(readFileSync(outJson, "utf8")) as { txHash: Hex; gasUsed: string; effectiveGasPrice: string; feeWei: string; items: { recipient: Address; uid: Hex; issuer: Address }[]; blockNumber: string };
    check("relay 送信成功: N 件の UID", result.items.length === N);

    // ===================== 4. tx ハッシュを貼る → UID 一覧 =====================
    await setValue(page, "#f-batch-tx", result.txHash);
    await click(page, "#btn-batch-check");
    await waitSel(page, '[data-result="bulk-issued"]', 120_000);
    const rows = await page.$$eval('[data-result="bulk-issued"] tr[data-row-status]', (trs) => trs.map((tr) => ({ s: tr.getAttribute("data-row-status"), r: tr.getAttribute("data-recipient"), uid: tr.querySelector('[data-out="uid"]')?.textContent?.trim().split(/\s+/)[0] ?? "" })));
    check(`UID 一覧に ${N} 行・すべて「発行済み」`, rows.length === N && rows.every((r) => r.s === "issued"));
    check("UID が relay の結果と受取人ごとに一致", rows.every((r) => result.items.find((i) => i.recipient === r.r)?.uid === r.uid));
    const links = await page.$$eval('[data-result="bulk-issued"] a[href]', (as) => as.map((a) => (a as HTMLAnchorElement).href));
    check("Blockscout へのリンク（tx と受取人アドレス）がある", links.some((l) => l.startsWith(`${EXPLORER}/tx/${result.txHash}`)) && links.filter((l) => l.startsWith(`${EXPLORER}/address/`)).length >= N, `${links.length} links`);
    await noHScroll(page, "UID 一覧");
    await shot(page, "05-result.png");
    check("P2-4: 結果パネルに「新しくまとめて発行」ボタンがある", !!(await page.$('[data-result="bulk-issued"] [data-action="bulk-restart"]')));
    if (TARGET === "fork") {
      const prevented = await page.evaluate(() => {
        const e = new Event("beforeunload", { cancelable: true });
        window.dispatchEvent(e);
        return e.defaultPrevented;
      });
      check("P2-3: 発行済み（結果表示）になったら beforeunload は確認しない", !prevented);
    }

    // CSV ダウンロード
    const dl = path.join(tmp, "dl");
    mkdirSync(dl);
    const cdp = await page.createCDPSession();
    await cdp.send("Browser.setDownloadBehavior", { behavior: "allow", downloadPath: dl });
    await click(page, "[data-bulk-csv]");
    let file = "";
    for (let i = 0; i < 40 && !file; i++) {
      await sleep(250);
      file = readdirSync(dl).find((f) => f.endsWith(".csv")) ?? "";
    }
    check("CSV がダウンロードされる", !!file, file);
    if (file) {
      const raw = readFileSync(path.join(dl, file));
      check("P2-5: ダウンロードした CSV の先頭が UTF-8 BOM（EF BB BF）", raw[0] === 0xef && raw[1] === 0xbb && raw[2] === 0xbf, raw.subarray(0, 3).toString("hex"));
      const body = raw.toString("utf8").replace(/^\uFEFF/, "");
      writeFileSync(path.join(OUT, "result.csv"), body);
      const lines = body.trim().split("\r\n");
      check(`CSV は 1 + ${N} 行、UID と tx URL を含む`, lines.length === N + 1 && result.items.every((i) => body.includes(i.uid)) && body.includes(`${EXPLORER}/tx/${result.txHash}`), lines[0]);
    }
    await cdp.detach();

    // ===================== 5. チェーン上の検証（アプリとは独立）=====================
    const rc = await chain.getTransactionReceipt({ hash: result.txHash });
    check("tx の status = success（1 つの tx）", rc.status === "success" && getAddress(rc.to!) === getAddress(TESTNET_EIP712_PROXY_ADDRESS));
    for (let i = 0; i < N; i++) {
      const [att, who] = await Promise.all([
        chain.readContract({ address: TESTNET_EAS_ADDRESS, abi: easAbi, functionName: "getAttestation", args: [result.items[i].uid] }),
        chain.readContract({ address: TESTNET_EIP712_PROXY_ADDRESS, abi: proxyAbi, functionName: "getAttester", args: [result.items[i].uid] }),
      ]);
      check(`[${i + 1}] on-chain: recipient / schema / 取り消されていない / 発行者 = 署名者`, getAddress(att.recipient) === recipients[i] && att.schema === BADGE_SCHEMA_UID && att.revocationTime === 0n && getAddress(who) === getAddress(issuer.address));
    }
    const relayerAfter = await chain.getBalance({ address: relayerAddress });
    const cost = relayerBefore - relayerAfter;
    console.log(`\nN=${N}  tx=${result.txHash}\n  gasUsed=${result.gasUsed}  fee=${formatEther(BigInt(result.feeWei))} TEST42  relayer 減少=${formatEther(cost)} TEST42`);
    check("リレイヤーの減少 = tx のガス代", cost === BigInt(result.feeWei));

    // ===================== 6. 言語切り替え（結果画面が保たれ、文言が変わる）=====================
    await page.bringToFront();
    const beforeLang = await text(page, '[data-result="bulk-issued"] strong');
    const otherLang = (process.env.UI_LANG ?? "ja") === "en" ? "ja" : "en";
    await click(page, `#lang-${otherLang}`);
    await sleep(500);
    const htmlLang = await page.evaluate(() => document.documentElement.lang);
    check(`P3-11: 言語を切り替えると <html lang> が ${otherLang} になる`, htmlLang === otherLang, htmlLang);
    const afterLang = await page.$eval('[data-result="bulk-issued"] strong', (e) => e.textContent ?? "").catch(() => "");
    const rowsAfter = (await page.$$('[data-result="bulk-issued"] tr[data-row-status="issued"]')).length;
    check(`言語を切り替えても UID 一覧が保たれ、文言だけ変わる（"${beforeLang}" → "${afterLang}"）`, rowsAfter === N && afterLang !== "" && afterLang !== beforeLang);
    await click(page, `#lang-${otherLang === "en" ? "ja" : "en"}`); // 元に戻す
    await sleep(300);

    if (TARGET === "fork") {
      // ===================== 7. 直接 bulk（方法 A: ウォレット 1 回確認）=====================
      const direct = anvilAccount(3);
      const dkf = path.join(tmp, "direct.key");
      writeFileSync(dkf, "0x" + Buffer.from(direct.getHdKey().privateKey!).toString("hex") + "\n", { mode: 0o600 });
      const dPage = await newPage(loadKeyFromFile(dkf));
      await click(dPage, "#rcpt-bulk");
      await dPage.waitForSelector("#f-bulk");
      await fillBadge(dPage, badge);
      const dRecipients: Address[] = Array.from({ length: 3 }, () => privateKeyToAddress(generatePrivateKey()));
      await setValue(dPage, "#f-bulk", dRecipients.join("\n"));
      await click(dPage, "#mode-a");
      await click(dPage, "#chk-ack");
      await dPage.waitForSelector("#bulk-mode-notice [data-bulk-notice='direct']");
      await hookSigs(dPage, 0);
      await click(dPage, "#btn-attest");
      await waitSel(dPage, '[data-result="bulk-issued"]');
      check("直接 bulk: 署名ダイアログ 0 回（ウォレットの送信確認 1 回）・3 件発行", (await sigCalls(dPage)) === 0 && (await dPage.$$('[data-result="bulk-issued"] tr[data-row-status="issued"]')).length === 3);
      const dUids = await dPage.$$eval('[data-result="bulk-issued"] [data-out="uid"]', (els) => els.map((e) => (e.textContent ?? "").trim().split(/\s+/)[0]));
      const att = await chain.readContract({ address: TESTNET_EAS_ADDRESS, abi: easAbi, functionName: "getAttestation", args: [dUids[0] as Hex] });
      check("直接 bulk: attester = 発行者ウォレット本人（proxy ではない）", getAddress(att.attester) === getAddress(direct.address));
      await shot(dPage, "06-direct-result.png");
    }
  } finally {
    await browser?.close().catch(() => undefined);
    stopAll();
    rmSync(tmp, { recursive: true, force: true });
  }
  console.log(failures === 0 ? "\nALL PASS" : `\n${failures} FAILED`);
  process.exit(failures === 0 ? 0 : 1);
}
main().catch((e) => {
  console.error(e);
  process.exit(1);
});
