/**
 * Phase B ローカル MetaMask デプロイ UI の E2E（ローカル anvil フォーク専用）。
 *
 * - 42 Chain メインネットをフォークしたローカル anvil（chainId 421018）に対してのみ実行する。
 * - Puppeteer で本物のブラウザ UI を開き、window.ethereum をモック EIP-1193 プロバイダに差し替える。
 *   モックは Node 側でローカル anvil のテストアカウント（eth_sendTransaction）へ転送する。
 * - 8 ステップを UI 上でクリックし、結果 JSON をダウンロードして
 *   scripts/verify-mainnet-deploy.ts を同じ anvil RPC に対して実行する。
 * - メインネットへは一切送信しない（フォーク元からの読み取りのみ）。
 *
 * 実行: npm run test:deploy-ui-e2e
 */
import { spawn, execFileSync, type ChildProcess } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { resolve } from "node:path";
import puppeteer, { type Page } from "puppeteer-core";

const ROOT = resolve(new URL("../..", import.meta.url).pathname);
const FORK_URL = process.env.FORK_URL ?? "https://evm.infinitedrive.xyz";
const ANVIL_PORT = Number(process.env.ANVIL_PORT ?? 18581);
const UI_PORT = Number(process.env.UI_PORT ?? 4243);
const ANVIL_RPC = "http://127.0.0.1:" + ANVIL_PORT;
const UI_URL = "http://127.0.0.1:" + UI_PORT + "/";
const OUT = resolve(process.env.E2E_OUT ?? "/workspace/eas-42-badge-app-design/mainnet-migration/deploy-ui-e2e");
const CHROME = process.env.CHROME ?? "/usr/bin/google-chrome";

function findAnvil(): string {
  if (process.env.ANVIL) return process.env.ANVIL;
  const p = resolve(homedir(), ".foundry/bin/anvil");
  return existsSync(p) ? p : "anvil";
}

async function rpc(method: string, params: unknown[] = []): Promise<any> {
  const r = await fetch(ANVIL_RPC, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }),
  });
  const j = (await r.json()) as any;
  if (j.error) {
    const e: any = new Error(j.error.message);
    e.code = j.error.code;
    e.data = j.error.data;
    throw e;
  }
  return j.result;
}

async function waitFor(fn: () => Promise<boolean>, ms: number, label: string) {
  const start = Date.now();
  while (Date.now() - start < ms) {
    try {
      if (await fn()) return;
    } catch {
      /* retry */
    }
    await new Promise((r) => setTimeout(r, 300));
  }
  throw new Error("timeout: " + label);
}

const procs: ChildProcess[] = [];
function start(cmd: string, args: string[], env: Record<string, string> = {}, cwd = ROOT): ChildProcess {
  const p = spawn(cmd, args, { cwd, env: { ...process.env, ...env }, stdio: ["ignore", "pipe", "pipe"], detached: true });
  p.stdout?.on("data", (d) => process.stdout.write("[" + cmd.split("/").pop() + "] " + d));
  p.stderr?.on("data", (d) => process.stderr.write("[" + cmd.split("/").pop() + "] " + d));
  procs.push(p);
  return p;
}
function stopAll() {
  for (const p of procs) {
    try {
      if (p.pid) process.kill(-p.pid, "SIGTERM");
    } catch {
      /* ignore */
    }
  }
}

const log: string[] = [];
function note(s: string) {
  const line = new Date().toLocaleString("ja-JP", { timeZone: "Asia/Tokyo" }) + " JST  " + s;
  console.log(line);
  log.push(line);
}

async function installMockProvider(page: Page, account: string, opts: { chainId: string }) {
  await page.evaluateOnNewDocument(
    (acct: string, chainId: string) => {
      const listeners: Record<string, ((...a: any[]) => void)[]> = {};
      const w = window as any;
      w.__mockSent = [];
      try {
        w.__mockChainId = sessionStorage.getItem("__mockChainId") || chainId;
      } catch {
        w.__mockChainId = chainId;
      }
      w.ethereum = {
        isMetaMask: true,
        on(ev: string, cb: (...a: any[]) => void) {
          (listeners[ev] ||= []).push(cb);
        },
        removeListener(ev: string, cb: (...a: any[]) => void) {
          listeners[ev] = (listeners[ev] || []).filter((x) => x !== cb);
        },
        async request({ method, params }: { method: string; params?: any[] }) {
          if (method === "eth_requestAccounts" || method === "eth_accounts") return [acct];
          if (method === "eth_chainId") return w.__mockChainId;
          if (method === "wallet_switchEthereumChain" || method === "wallet_addEthereumChain") {
            w.__mockChainId = "0x66c9a";
            try { sessionStorage.setItem("__mockChainId", "0x66c9a"); } catch {}
            (listeners["chainChanged"] || []).forEach((cb) => cb("0x66c9a"));
            return null;
          }
          if (method === "eth_sendTransaction") {
            const tx = { ...(params || [])[0] };
            if (!tx.from) tx.from = acct;
            w.__mockSent.push(tx);
          }
          const res = await fetch("/__mock_rpc", {
            method: "POST",
            headers: { "content-type": "application/json" },
            body: JSON.stringify({ method, params: params || [] }),
          });
          const j = await res.json();
          if (j.error) {
            const e: any = new Error(j.error.message);
            e.code = j.error.code;
            e.data = j.error.data;
            throw e;
          }
          return j.result;
        },
      };
    },
    account,
    opts.chainId,
  );
}

async function attachRpcProxy(page: Page) {
  await page.setRequestInterception(true);
  page.on("request", async (req) => {
    const u = new URL(req.url());
    if (u.pathname !== "/__mock_rpc") return req.continue();
    try {
      const body = JSON.parse(req.postData() || "{}");
      const r = await fetch(ANVIL_RPC, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: body.method, params: body.params }),
      });
      const text = await r.text();
      await req.respond({ status: 200, contentType: "application/json", body: text });
    } catch (e) {
      await req.respond({ status: 200, contentType: "application/json", body: JSON.stringify({ error: { message: String(e) } }) });
    }
  });
}

async function main() {
  mkdirSync(OUT, { recursive: true });
  const dl = resolve(OUT, "downloads");
  rmSync(dl, { recursive: true, force: true });
  mkdirSync(dl, { recursive: true });

  note("start anvil fork of " + FORK_URL + " on " + ANVIL_RPC);
  start(findAnvil(), ["--fork-url", FORK_URL, "--port", String(ANVIL_PORT), "--silent"]);
  await waitFor(async () => (await rpc("eth_chainId")) != null, 60000, "anvil");
  const chainId = parseInt(await rpc("eth_chainId"), 16);
  if (chainId !== 421018) throw new Error("fork chainId is not 421018: " + chainId);
  const accounts: string[] = await rpc("eth_accounts");
  const deployer = accounts[1]!; // 0x7099...79C8（anvil 既定のローカルテストアカウント）
  note("anvil fork chainId=" + chainId + " block=" + parseInt(await rpc("eth_blockNumber"), 16) + " deployer=" + deployer + " nonce=" + parseInt(await rpc("eth_getTransactionCount", [deployer]), 16));

  note("start local UI server " + UI_URL);
  start("npx", ["tsx", "tools/mainnet-deploy/server.ts"], { PORT: String(UI_PORT) });
  await waitFor(async () => (await fetch(UI_URL + "api/health")).ok, 60000, "ui server");

  const browser = await puppeteer.launch({ executablePath: CHROME, headless: true, args: ["--no-sandbox", "--disable-gpu"] });
  let exitCode = 0;
  try {
    const page = await browser.newPage();
    page.on("dialog", (d) => void d.accept());
    page.on("pageerror", (e) => note("pageerror: " + (e instanceof Error ? e.message : String(e))));
    page.on("console", (m) => {
      if (m.type() === "error") note("console.error: " + m.text());
    });
    await page.setViewport({ width: 1100, height: 1400 });
    await attachRpcProxy(page);
    // 最初は別チェーン（1）に接続している状態から始め、切り替えボタンを確認する
    await installMockProvider(page, deployer, { chainId: "0x1" });
    const cdp = await page.createCDPSession();
    await cdp.send("Browser.setDownloadBehavior", { behavior: "allow", downloadPath: dl });

    await page.goto(UI_URL, { waitUntil: "networkidle0" });
    await page.waitForFunction("window.__phaseBReady === true");
    note("predeploy confirm: " + (await page.$eval("#predeploy-confirm", (e) => (e.textContent || "").replace(/\s+/g, " "))));
    note("artifacts: " + (await page.$eval("#artifacts-status", (e) => e.textContent)));
    await page.screenshot({ path: resolve(OUT, "01-initial.png"), fullPage: true });

    await page.click("#btn-connect");
    await page.waitForFunction("document.querySelector('#w-address').textContent.startsWith('0x')");
    note("connected: " + (await page.$eval("#w-address", (e) => e.textContent)) + " chain=" + (await page.$eval("#w-chain", (e) => e.textContent)));
    const switchVisible = await page.$eval("#btn-switch", (e) => !(e as HTMLElement).hidden);
    note("switch button visible on wrong chain: " + switchVisible);
    await page.screenshot({ path: resolve(OUT, "02-wrong-chain.png"), fullPage: true });
    await page.click("#btn-switch");
    await page.waitForFunction("document.querySelector('#w-chain').textContent.startsWith('421018')");
    note("after switch: chain=" + (await page.$eval("#w-chain", (e) => e.textContent)) + " balance=" + (await page.$eval("#w-balance", (e) => e.textContent)) + " nonce=" + (await page.$eval("#w-nonce", (e) => e.textContent)));
    const predicted = await page.$$eval("#predicted .mono", (els) => els.map((e) => e.textContent));
    note("predicted: " + predicted.join(" | "));
    await page.screenshot({ path: resolve(OUT, "03-connected-mainnet.png"), fullPage: true });

    for (let i = 1; i <= 8; i++) {
      const sel = "#step-" + i + " button[data-action=send]";
      await page.waitForSelector(sel + ":not([disabled])", { timeout: 30000 });
      await page.click(sel);
      await page.waitForFunction(
        (n: number) => !!document.querySelector("#step-" + n + " [data-value]"),
        { timeout: 120000 },
        i,
      );
      const v = await page.$eval("#step-" + i + " [data-value]", (e) => e.textContent);
      const links = await page.$$eval("#step-" + i + " a", (as) => as.map((a) => (a as HTMLAnchorElement).href));
      note("step " + i + " done: " + v + " links=" + links.join(" "));
      if (i === 6) {
        // 既存 6 tx 完了後にもう一度再読み込みし、Gas FISH のステップ 7・8 へ再開できることを確認
        await page.reload({ waitUntil: "networkidle0" });
        await page.waitForFunction("window.__phaseBReady === true");
        const kept6 = await page.$$eval("[data-value]", (els) => els.length);
        note("reload after step 6: completed values shown = " + kept6);
        if (kept6 !== 6) throw new Error("progress not persisted across reload after step 6");
        const next = await page.$eval("#step-7", (e) => e.className);
        note("reload after step 6: step 7 class = " + next);
        await page.screenshot({ path: resolve(OUT, "04b-reload-resume-step7.png"), fullPage: true });
      }
      if (i === 8) {
        const gf = await page.$$eval("#gas-fish-params td", (els) => els.map((e) => e.textContent));
        note("step 8 card Gas FISH params: " + gf.join(" | "));
      }
      if (i === 3) {
        // 途中で再読み込みして進捗が保持されることを確認
        await page.reload({ waitUntil: "networkidle0" });
        await page.waitForFunction("window.__phaseBReady === true");
        const kept = await page.$$eval("[data-value]", (els) => els.length);
        note("reload after step 3: completed values shown = " + kept);
        if (kept !== 3) throw new Error("progress not persisted across reload");
        await page.screenshot({ path: resolve(OUT, "04-reload-resume.png"), fullPage: true });
      }
    }
    await page.screenshot({ path: resolve(OUT, "05-all-done.png"), fullPage: true });


    await page.click("#btn-download");
    await waitFor(async () => readdirSync(dl).includes("mainnet-deploy-result.json"), 20000, "download");
    const resultPath = resolve(dl, "mainnet-deploy-result.json");
    const result = JSON.parse(readFileSync(resultPath, "utf8"));
    writeFileSync(resolve(OUT, "mainnet-deploy-result.json"), JSON.stringify(result, null, 2) + "\n");
    note("downloaded result: " + JSON.stringify(result));
    note("verify command shown: " + (await page.$eval("#verify-cmd", (e) => e.textContent)));

    // 各 tx の receipt を記録
    const receipts: any[] = [];
    for (const [k, h] of Object.entries(result.transactions ?? {})) {
      const r = await rpc("eth_getTransactionReceipt", [h]);
      receipts.push({ step: k, hash: h, status: r.status, gasUsed: parseInt(r.gasUsed, 16), block: parseInt(r.blockNumber, 16), contractAddress: r.contractAddress });
    }
    writeFileSync(resolve(OUT, "receipts.json"), JSON.stringify(receipts, null, 2) + "\n");
    for (const r of receipts) note("receipt " + r.step + " " + r.hash + " status=" + r.status + " gasUsed=" + r.gasUsed);
    note("gasUsed total = " + receipts.reduce((a, r) => a + r.gasUsed, 0));

    // 検証 CLI
    const out = execFileSync("npx", ["tsx", "scripts/verify-mainnet-deploy.ts", "--file", resolve(OUT, "mainnet-deploy-result.json"), "--rpc-url", ANVIL_RPC], { cwd: ROOT, encoding: "utf8" });
    writeFileSync(resolve(OUT, "verify-output.txt"), out);
    const summary = out.split("\n").find((l) => l.startsWith("結果:"));
    note("verify-mainnet-deploy.ts: " + summary);
    const m = summary?.match(/PASS (\d+) \/ 全 (\d+)/);
    if (!summary || !summary.includes("ALL PASS") || !m || m[1] !== m[2]) {
      exitCode = 1;
      note("VERIFY FAILED");
    }

    // モバイル幅の表示確認
    await page.setViewport({ width: 380, height: 900 });
    await page.screenshot({ path: resolve(OUT, "06-mobile-380.png"), fullPage: true });
    const overflow = await page.evaluate("document.documentElement.scrollWidth > window.innerWidth");
    note("mobile 380px horizontal overflow: " + overflow);
  } catch (e) {
    exitCode = 1;
    note("E2E ERROR: " + ((e as Error).stack ?? String(e)));
  } finally {
    await browser.close();
    stopAll();
    writeFileSync(resolve(OUT, "e2e-log.txt"), log.join("\n") + "\n");
  }
  process.exit(exitCode);
}

main().catch((e) => {
  stopAll();
  console.error(e);
  process.exit(1);
});
