/**
 * ヘッドレス Chrome で画面のスクリーンショットを撮る。
 * - 閲覧ページ: 実テストネット（読み取りのみ）
 * - 発行ページ: anvil フォーク（FORK_URL, 既定 http://127.0.0.1:18548）に対して、Node 側の anvil テスト用アカウントで
 *   ブラウザ内のモックウォレット（eth_signTypedData_v4 / eth_sendTransaction）を代行する。実テストネットへは送らない。
 */
import { spawn } from "node:child_process";
import { mkdir } from "node:fs/promises";
import { connect } from "node:net";
import path from "node:path";
import { createWalletClient, http, type Hex } from "viem";
import { anvilAccount } from "../tests/anvilAccounts";
import { testnetChain } from "../src/chain";

const ROOT = path.resolve(import.meta.dirname, "..");
const OUT = process.env.SHOT_DIR ?? "/workspace/eas-42-badge-app-shots";
const PORT = 4180;
const FORK_URL = process.env.FORK_URL ?? "http://127.0.0.1:18548";
// anvil 公開テスト用アカウント #1（秘密ではない）
const MOCK = anvilAccount(1);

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

/** ブラウザ内モックウォレット（tsx の __name 注入を避けるため文字列で持つ）。署名と送信は Node 側へ橋渡しする。 */
const MOCK_WALLET_SRC = (addr: string) => `
(() => {
  const addr = ${JSON.stringify(addr)};
  const listeners = {};
  window.ethereum = {
    isMetaMask: true,
    request: async ({ method, params }) => {
      if (method === "eth_requestAccounts" || method === "eth_accounts") return [addr];
      if (method === "eth_chainId") return "0x19183991";
      if (method === "net_version") return "421018001";
      if (method === "wallet_switchEthereumChain" || method === "wallet_addEthereumChain") return null;
      if (method === "eth_signTypedData_v4") return window.__nodeSignTyped(String(params && params[1]));
      if (method === "eth_sendTransaction") return window.__nodeSendTx(params && params[0]);
      const e = new Error("mock wallet: unsupported " + method); e.code = 4200; throw e;
    },
    on: (ev, fn) => { (listeners[ev] = listeners[ev] || []).push(fn); },
    removeListener: (ev, fn) => { listeners[ev] = (listeners[ev] || []).filter((x) => x !== fn); },
  };
})();
`;

async function main() {
  await mkdir(OUT, { recursive: true });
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
  try {
    await waitPort(PORT);
    const puppeteer = await import("puppeteer-core");
    const browser = await puppeteer.default.launch({
      executablePath: process.env.CHROME ?? "/usr/bin/google-chrome",
      headless: true,
      args: ["--no-sandbox", "--disable-gpu"],
      protocolTimeout: 60_000,
    });

    // ---------- 閲覧（実テストネット、読み取りのみ） ----------
    const view = await browser.newPage();
    view.on("dialog", (d) => void d.dismiss());
    await view.setViewport({ width: 1280, height: 1100 });
    await view.goto(`http://127.0.0.1:${PORT}/#/view`, { waitUntil: "networkidle0" });
    for (const [file, addr] of [
      ["03-view-delegated-recipient.png", "0x598d7dF0dD3aDe8c045376755B4CDbC6Ec10B9Db"],
      ["04-view-direct-recipient.png", "0xBa8b97c7728f8517F97309ad46c53E2330c196a1"],
    ] as const) {
      await view.$eval("#v-address", (el) => ((el as HTMLInputElement).value = ""));
      await view.type("#v-address", addr);
      await view.click("#btn-search");
      await view.waitForFunction(() => /件（取得元|見つかりませんでした|err-box/.test(document.getElementById("view-result")?.innerHTML ?? ""), {
        timeout: 60_000,
      });
      await sleep(400);
      await view.screenshot({ path: path.join(OUT, file), fullPage: true });
      console.log("saved", file, "|", (await view.$eval("#view-result", (el) => el.textContent ?? "")).replace(/\s+/g, " ").slice(0, 300));
    }

    // ---------- 発行（anvil フォーク + Node 側テスト用アカウント） ----------
    const forkWallet = createWalletClient({ account: MOCK, chain: testnetChain, transport: http(FORK_URL) });
    const page = await browser.newPage();
    await page.setViewport({ width: 1280, height: 1300 });
    await page.exposeFunction("__nodeSignTyped", async (json: string) => {
      const td = JSON.parse(json);
      const { EIP712Domain: _d, ...types } = td.types;
      return MOCK.signTypedData({ domain: td.domain, types, primaryType: td.primaryType, message: td.message });
    });
    await page.exposeFunction("__nodeSendTx", async (t: { to: Hex; data: Hex; value?: Hex; gas?: Hex }) => {
      const hash = await forkWallet.sendTransaction({
        to: t.to,
        data: t.data,
        value: t.value ? BigInt(t.value) : 0n,
        ...(t.gas ? { gas: BigInt(t.gas) } : {}),
      });
      return hash;
    });
    await page.evaluateOnNewDocument(MOCK_WALLET_SRC(MOCK.address));
    // アプリの読み取り RPC をフォークへ向ける
    await page.setRequestInterception(true);
    page.on("request", (req) => {
      const url = req.url();
      if (url.startsWith("https://evm-rpc-testnet.infinitedrive.xyz")) {
        req.continue({ url: FORK_URL });
        return;
      }
      if (url.startsWith("https://testnet-scan.infinitedrive.xyz")) {
        // フォーク上の新しいログは Blockscout に無いので、RPC フォールバックへ
        req.abort();
        return;
      }
      req.continue();
    });

    page.on("dialog", async (d) => {
      console.log("dialog:", d.message());
      await d.dismiss();
    });
    page.on("pageerror", (e) => console.log("pageerror:", String(e)));
    page.on("console", (m) => (m.type() === "error" ? console.log("console.error:", m.text()) : undefined));
    await page.goto(`http://127.0.0.1:${PORT}/#/issue`, { waitUntil: "networkidle0" });
    await page.click("#btn-connect");
    await sleep(800);
    await page.type("#f-event", "Fork Screenshot Event");
    await page.type("#f-category", "attendance");
    await page.type("#f-desc", "UI screenshot on anvil fork (no real broadcast)");
    await page.type("#f-recipient", "0x3C44CdDdB6a900fa2b585dd299e03d12FA4293BC");
    await page.screenshot({ path: path.join(OUT, "01-issue-mode-a.png"), fullPage: true });
    console.log("saved 01-issue-mode-a.png");

    // Mode A: 直接発行（フォーク上）
    await page.click("#btn-attest");
    await page.waitForFunction(() => /発行しました|err-box/.test(document.getElementById("issue-result")?.innerHTML ?? ""), { timeout: 90_000 });
    await sleep(300);
    await page.screenshot({ path: path.join(OUT, "02-issue-mode-a-result.png"), fullPage: true });
    console.log("saved 02-issue-mode-a-result.png |", (await page.$eval("#issue-result", (el) => el.textContent ?? "")).replace(/\s+/g, " ").slice(0, 400));

    // Mode B: 署名のみ
    await page.click("#mode-b");
    await sleep(300);
    await page.click("#btn-sign");
    await page.waitForFunction(() => /署名しました|err-box/.test(document.getElementById("issue-result")?.innerHTML ?? ""), { timeout: 60_000 });
    await sleep(300);
    await page.screenshot({ path: path.join(OUT, "05-issue-mode-b-payload.png"), fullPage: true });
    console.log("saved 05-issue-mode-b-payload.png |", (await page.$eval("#issue-result", (el) => el.textContent ?? "")).replace(/\s+/g, " ").slice(0, 300));

    await view.close();
    await browser.close();
  } finally {
    stop();
  }
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
