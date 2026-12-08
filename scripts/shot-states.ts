/**
 * 画面状態のスクリーンショット（読み取り専用 / フォーク）。トランザクションは一切送らない。
 *  - フォーク（anvil, FORK_URL）: 誤ネットワーク、ウォレットなし、残高 0（署名モード自動選択）、検証エラー、取り消しダイアログ、モバイル幅
 *  - 実テストネット（読み取りのみ）: 実際に発行・取り消した UID の閲覧画面（ウォレット未接続）
 * 使い方: SHOT_DIR=... npx tsx scripts/shot-states.ts   （anvil フォークが FORK_URL で起動していること）
 */
import { spawn } from "node:child_process";
import { existsSync, mkdirSync, readFileSync } from "node:fs";
import { connect } from "node:net";
import path from "node:path";
import type { Page } from "puppeteer-core";
import { anvilAccount } from "../tests/anvilAccounts";
import { createPublicClient, http } from "viem";
import { testnetChain } from "../src/chain";
import { installWallet, setUiLang } from "./walletBridge";

const ROOT = path.resolve(import.meta.dirname, "..");
const OUT = process.env.SHOT_DIR ?? "/workspace/eas-42-badge-app-shots/v2";
const FORK_URL = process.env.FORK_URL ?? "http://127.0.0.1:18548";
const PORT = 4181;
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const REAL = existsSync(path.join(ROOT, "relay-out/e2e-real-state.json")) ? JSON.parse(readFileSync(path.join(ROOT, "relay-out/e2e-real-state.json"), "utf8")) : null;

function waitPort(port: number) {
  const start = Date.now();
  return new Promise<void>((resolve, reject) => {
    const t = () => {
      const c = connect({ port, host: "127.0.0.1" }, () => (c.end(), resolve()));
      c.on("error", () => (Date.now() - start > 20000 ? reject(new Error("preview")) : setTimeout(t, 200)));
    };
    t();
  });
}

async function main() {
  mkdirSync(OUT, { recursive: true });
  const preview = spawn("npx", ["vite", "preview", "--host", "127.0.0.1", "--port", String(PORT), "--strictPort"], { cwd: ROOT, stdio: "ignore", detached: true });
  const stop = () => {
    try {
      if (preview.pid) process.kill(-preview.pid, "SIGTERM");
    } catch {
      /* ignore */
    }
  };
  const fork = createPublicClient({ chain: testnetChain, transport: http(FORK_URL) });
  try {
    await waitPort(PORT);
    const puppeteer = (await import("puppeteer-core")).default;
    const browser = await puppeteer.launch({ executablePath: "/usr/bin/google-chrome", headless: true, args: ["--no-sandbox", "--disable-gpu"], env: { ...process.env, TZ: "Asia/Tokyo" }, protocolTimeout: 60_000 });
    const open = async (opts: { hash: string; wallet?: { idx: number; chainHex?: string; balanceEth?: bigint }; real?: boolean; width?: number; height?: number; connect?: boolean; lang?: string }) => {
      const page = await browser.newPage();
      await page.setViewport({ width: opts.width ?? 1280, height: opts.height ?? 1200, deviceScaleFactor: 1 });
      page.on("dialog", (d) => void d.dismiss());
      await setUiLang(page, opts.lang);
      if (opts.wallet) {
        const acct = anvilAccount(opts.wallet.idx);
        if (opts.wallet.balanceEth !== undefined) {
          await fork.request({ method: "anvil_setBalance" as never, params: [acct.address, "0x" + (opts.wallet.balanceEth * 10n ** 18n).toString(16)] as never });
        }
        await installWallet(page, { account: acct, rpcUrl: FORK_URL, labelFor: () => "(shot)", onSent: () => { throw new Error("スクリーンショット用: 送信は想定していません"); }, walletChainHex: opts.wallet.chainHex });
      }
      if (!opts.real) {
        await page.setRequestInterception(true);
        page.on("request", (req) => {
          const u = req.url();
          if (u.startsWith("https://evm-rpc-testnet.infinitedrive.xyz")) return void req.continue({ url: FORK_URL });
          if (u.startsWith("https://testnet-scan.infinitedrive.xyz")) return void req.abort();
          return void req.continue();
        });
      }
      await page.goto(`http://127.0.0.1:${PORT}/${opts.hash}`, { waitUntil: "networkidle0" });
      if (opts.wallet && opts.connect !== false) {
        await page.click("#btn-connect");
        await sleep(1200);
      }
      return page;
    };
    const shot = async (page: Page, name: string, fullPage = true) => {
      await page.screenshot({ path: path.join(OUT, name), fullPage });
      console.log("saved", name);
    };

    // ---- フォーク上の状態
    // 1. 誤ネットワーク（chainId 1）
    let p = await open({ hash: "#/issue", wallet: { idx: 6, chainHex: "0x1", balanceEth: 1n } });
    await shot(p, "s1-wrong-network.png");
    await p.close();
    // 2. ウォレットなし
    p = await open({ hash: "#/issue" });
    await shot(p, "s2-no-wallet.png");
    await p.close();
    // 3. 残高 0 → 署名モード自動選択（おすすめ）
    p = await open({ hash: "#/issue", wallet: { idx: 7, balanceEth: 0n } });
    await shot(p, "s3-zero-balance-signed-recommended.png");
    // 4. 検証エラー（空のまま実行）
    await p.$eval("#chk-ack", (el) => (el as HTMLElement).click());
    await p.click("#btn-sign");
    await sleep(500);
    await shot(p, "s4-validation-errors.png");
    await p.close();
    // 5. モバイル幅（375px）: 発行・閲覧
    // モバイルは「実行ボタンが画面下に固定」を見せるため、縦長ビューポートをそのまま撮る（fullPage だと sticky が途中に写る）
    p = await open({ hash: "#/issue", wallet: { idx: 8, balanceEth: 1n }, width: 375, height: 1500 });
    await shot(p, "s5-mobile-issue.png", false);
    await p.close();
    // 横スクロールの有無（320px / 375px, 発行・閲覧）
    for (const w of [320, 375]) {
      for (const hash of ["#/issue", "#/view/0xBa8b97c7728f8517F97309ad46c53E2330c196a1"]) {
        const page = await open({ hash, wallet: { idx: 8, balanceEth: 1n }, width: w, height: 900, real: hash.startsWith("#/view") });
        await sleep(hash.startsWith("#/view") ? 3000 : 300);
        const m = await page.evaluate(() => ({ sw: document.documentElement.scrollWidth, iw: window.innerWidth }));
        console.log(`横スクロール確認 ${w}px ${hash.slice(0, 8)}: scrollWidth=${m.sw} innerWidth=${m.iw} → ${m.sw <= m.iw ? "OK" : "NG"}`);
        await page.close();
      }
    }

    // ---- 実テストネット（読み取りのみ）: 実際に発行・取り消しした UID
    if (REAL) {
      const issuerAddr = "0x598d7dF0dD3aDe8c045376755B4CDbC6Ec10B9Db";
      const depAddr = "0xBa8b97c7728f8517F97309ad46c53E2330c196a1";
      for (const [addr, name, w] of [[issuerAddr, "r1-real-view-recipient-A-C.png", 1280], [depAddr, "r2-real-view-recipient-B.png", 1280], [issuerAddr, "r3-real-view-mobile.png", 375]] as const) {
        const page = await open({ hash: `#/view/${addr}`, real: true, width: w, height: 1000 });
        await page.waitForFunction(() => /件のバッジが見つかりました|見つかりませんでした/.test(document.getElementById("view-result")?.textContent ?? ""), { timeout: 90_000 });
        await sleep(400);
        await shot(page, name, w !== 375);
        await page.close();
      }
    }
    await browser.close();
  } finally {
    stop();
  }
}
main().catch((e) => {
  console.error(e);
  process.exitCode = 1;
});
