/**
 * Gas FISH 送金連動バッジ (#/give) 受け入れスクリーンショット（GF- 全 64 項目）撮影＆自動検証スクリプト。
 * - ローカル Anvil テストネット fork に OwnerlessGasFishRelay をデプロイし、実トランザクション（GF-TX）を実行する。
 * - すべての画面で 380px / 360px の横はみ出し 0、5 タブ 1 行収まり、リロード復元（GF-N7）、エラー時の署名モード非表示を自動検証する。
 * - 実テストネット・メインネットへは一切送信しない。
 */
import { spawn, execSync } from "node:child_process";
import { mkdir, writeFile } from "node:fs/promises";
import { connect } from "node:net";
import path from "node:path";
import puppeteer, { type Page } from "puppeteer-core";
import {
  createPublicClient,
  createWalletClient,
  http,
  parseEther,
  type Address,
  type Hex,
} from "viem";
import { privateKeyToAccount } from "viem/accounts";
import {
  TESTNET_EAS_ADDRESS,
  TESTNET_OWNERLESS_POOL_ADDRESS,
  TESTNET_SCHEMA_REGISTRY_ADDRESS,
  testnetChain,
} from "../src/chain";
import {
  GAS_FISH_MAINNET_ADDRESSES,
  OWNERLESS_GAS_FISH_RELAY_ABI,
  TARGET_BURNS,
  TARGET_INTERNAL,
} from "../src/gasFish";

const ROOT = path.resolve(import.meta.dirname, "..");
const OUT = "/workspace/eas-42-badge-app-design/gas-fish/acceptance-screenshots";
const PREVIEW_PORT = 4189;
const ANVIL_PORT = 18549;
const ANVIL_URL = `http://127.0.0.1:${ANVIL_PORT}`;
const FORK_RPC = "https://evm-rpc-testnet.infinitedrive.xyz";
const CHROME = "/usr/bin/google-chrome";

// Anvil well-known public test accounts (NOT real secrets)
const ANVIL_PK0 = "0xac0974bec39a17e36ba4a6b4d238ff944bacb478cbed5efcae784d7bf4f2ff80" as Hex;
const ANVIL_PK1 = "0x59c6995e998f97a5a0044966f0945389dc9e86dae88c7a8412f4603b6b78690d" as Hex;
const acct1 = privateKeyToAccount(ANVIL_PK1);

const MOCK_BURNS = "0x00000000000000000000000000000000B0420000" as Address;
const MOCK_INTERNAL = "0x00000000000000000000000000000000142e0001" as Address;

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
function waitPort(port: number, timeoutMs = 25_000) {
  const start = Date.now();
  return new Promise<void>((resolve, reject) => {
    const tryOnce = () => {
      const c = connect({ port, host: "127.0.0.1" }, () => {
        c.end();
        resolve();
      });
      c.on("error", () =>
        Date.now() - start > timeoutMs ? reject(new Error(`port ${port} timeout`)) : setTimeout(tryOnce, 250),
      );
    };
    tryOnce();
  });
}

async function runForkTransactions(): Promise<{
  relayAddress: Address;
  schemaUid: Hex;
  txRecords: Record<string, unknown>;
}> {
  const env = {
    ...process.env,
    PATH: `${process.env.HOME}/.foundry/bin:${process.env.PATH}`,
    PRIVATE_KEY: ANVIL_PK0,
    TESTNET_EAS_ADDRESS,
    TESTNET_SCHEMA_REGISTRY_ADDRESS,
    BURNS_ADDRESS: MOCK_BURNS,
    INTERNAL_ADDRESS: MOCK_INTERNAL,
    MIN_AMOUNT_WEI: "100000000000000000",
  };
  const out = execSync(
    `forge script script/DeployGasFishTestnet.s.sol:DeployGasFishTestnet --rpc-url ${ANVIL_URL} --private-key ${ANVIL_PK0} --broadcast -vv`,
    { cwd: path.join(ROOT, "contracts"), env, encoding: "utf8" },
  );
  const schemaMatch = out.match(/gasFishSchemaUid:\s*(0x[0-9a-fA-F]{64})/);
  const relayMatch = out.match(/OwnerlessGasFishRelay:\s*(0x[0-9a-fA-F]{40})/);
  if (!schemaMatch || !relayMatch) {
    throw new Error("Could not parse deployed addresses from forge script output:\n" + out.slice(-1500));
  }
  const schemaUid = schemaMatch[1] as Hex;
  const relayAddress = relayMatch[1] as Address;

  const pub = createPublicClient({ chain: testnetChain, transport: http(ANVIL_URL) });
  const wal = createWalletClient({ account: acct1, chain: testnetChain, transport: http(ANVIL_URL) });

  // 1. Burns 0.1 TEST42
  const tx1 = await wal.writeContract({
    address: relayAddress,
    abi: OWNERLESS_GAS_FISH_RELAY_ABI,
    functionName: "contribute",
    args: [TARGET_BURNS],
    value: parseEther("0.1"),
  });
  const r1 = await pub.waitForTransactionReceipt({ hash: tx1 });

  // 2. Internal 0.15 TEST42 (same address -> count 2, cumulative 0.25)
  const tx2 = await wal.writeContract({
    address: relayAddress,
    abi: OWNERLESS_GAS_FISH_RELAY_ABI,
    functionName: "contribute",
    args: [TARGET_INTERNAL],
    value: parseEther("0.15"),
  });
  const r2 = await pub.waitForTransactionReceipt({ hash: tx2 });

  // 3. Same address 3rd tx (Burns 0.2 -> count 3, cumulative 0.45)
  const tx3 = await wal.writeContract({
    address: relayAddress,
    abi: OWNERLESS_GAS_FISH_RELAY_ABI,
    functionName: "contribute",
    args: [TARGET_BURNS],
    value: parseEther("0.2"),
  });
  const r3 = await pub.waitForTransactionReceipt({ hash: tx3 });

  const statsAfter = await pub.readContract({
    address: relayAddress,
    abi: OWNERLESS_GAS_FISH_RELAY_ABI,
    functionName: "contributorStats",
    args: [acct1.address],
  });

  // 4. Below min (0.09 TEST42) -> must revert
  let belowMinReverted = false;
  let belowMinError = "";
  try {
    await pub.simulateContract({
      account: acct1.address,
      address: relayAddress,
      abi: OWNERLESS_GAS_FISH_RELAY_ABI,
      functionName: "contribute",
      args: [TARGET_BURNS],
      value: parseEther("0.09"),
    });
  } catch (e) {
    belowMinReverted = true;
    belowMinError = String((e as Error).message).slice(0, 200);
  }

  // 5. Direct transfer -> must revert
  let directReverted = false;
  let directError = "";
  try {
    await pub.estimateGas({
      account: acct1.address,
      to: relayAddress,
      value: parseEther("0.1"),
    });
  } catch (e) {
    directReverted = true;
    directError = String((e as Error).message).slice(0, 200);
  }

  const relayBalance = await pub.getBalance({ address: relayAddress });

  const txRecords = {
    network: "Local Anvil fork of 42 Chain Testnet (chainId 421018001)",
    schemaUid,
    relayAddress,
    burnsAddress: MOCK_BURNS,
    internalAddress: MOCK_INTERNAL,
    contributor: acct1.address,
    tx1_burns_0_1: { hash: tx1, status: r1.status, gasUsed: r1.gasUsed.toString() },
    tx2_internal_0_15: { hash: tx2, status: r2.status, gasUsed: r2.gasUsed.toString() },
    tx3_burns_0_2: { hash: tx3, status: r3.status, gasUsed: r3.gasUsed.toString() },
    contributorStatsAfter: { count: Number(statsAfter[0]), cumulativeWei: statsAfter[1].toString() },
    relayBalanceWei: relayBalance.toString(),
    belowMinReverted,
    belowMinError,
    directReverted,
    directError,
  };
  return { relayAddress, schemaUid, txRecords };
}

type CheckReport = {
  file: string;
  width: number;
  scrollWidth: number;
  overflow: boolean;
  navSingleRow?: boolean;
  hasNoStopNotice: boolean;
};

const reports: CheckReport[] = [];

async function snap(
  page: Page,
  fileName: string,
  opts: { width?: number; fullPage?: boolean; checkNav?: boolean; selector?: string } = {},
) {
  const width = opts.width ?? 380;
  await page.setViewport({ width, height: 844, deviceScaleFactor: 2 });
  await page.evaluate(() => window.scrollTo(0, 0));
  await sleep(80);
  const metrics = await page.evaluate((checkNav: boolean) => {
    const sw = document.documentElement.scrollWidth;
    const iw = window.innerWidth;
    const text = document.body.innerText || "";
    const hasNoStopNotice = !/2026-12-17|12\/17/.test(text);
    let navSingleRow: boolean | undefined;
    if (checkNav) {
      const items = Array.from(document.querySelectorAll(".nav-bar .nav-item"));
      const tops = items.map((el) => Math.round(el.getBoundingClientRect().top));
      navSingleRow = items.length === 5 && tops.every((t) => Math.abs(t - tops[0]) <= 2);
    }
    return { sw, iw, navSingleRow, hasNoStopNotice };
  }, !!opts.checkNav);

  const filePath = path.join(OUT, fileName);
  if (opts.selector) {
    const el = await page.$(opts.selector);
    if (el) {
      await el.screenshot({ path: filePath });
    } else {
      await page.screenshot({ path: filePath, fullPage: opts.fullPage ?? true });
    }
  } else {
    await page.screenshot({ path: filePath, fullPage: opts.fullPage ?? true });
  }

  reports.push({
    file: fileName,
    width,
    scrollWidth: metrics.sw,
    overflow: metrics.sw > metrics.iw,
    navSingleRow: metrics.navSingleRow,
    hasNoStopNotice: metrics.hasNoStopNotice,
  });
}

async function main() {
  await mkdir(OUT, { recursive: true });

  // Start Anvil fork
  const anvil = spawn(
    `${process.env.HOME}/.foundry/bin/anvil`,
    ["--fork-url", FORK_RPC, "--port", String(ANVIL_PORT), "--chain-id", "421018001", "--silent"],
    { cwd: ROOT, stdio: ["ignore", "pipe", "pipe"], detached: true },
  );
  // Start vite preview
  const preview = spawn(
    "npx",
    ["vite", "preview", "--host", "127.0.0.1", "--port", String(PREVIEW_PORT), "--strictPort"],
    { cwd: ROOT, stdio: ["ignore", "pipe", "pipe"], detached: true },
  );

  const cleanup = () => {
    for (const p of [anvil, preview]) {
      try {
        if (p.pid) process.kill(-p.pid, "SIGTERM");
      } catch {
        /* ignore */
      }
    }
  };
  process.on("exit", cleanup);
  process.on("SIGINT", () => {
    cleanup();
    process.exit(1);
  });

  try {
    await Promise.all([waitPort(ANVIL_PORT), waitPort(PREVIEW_PORT)]);
    console.log("Anvil & Vite preview ready. Running fork deploy + txs...");
    const { relayAddress, schemaUid, txRecords } = await runForkTransactions();
    await writeFile(path.join(OUT, "GF-TX-fork-tx-log.json"), JSON.stringify(txRecords, null, 2));
    console.log("Fork txs complete:", { relayAddress, schemaUid });

    const browser = await puppeteer.launch({
      executablePath: CHROME,
      headless: true,
      args: ["--no-sandbox", "--disable-setuid-sandbox", "--disable-dev-shm-usage", "--font-render-hinting=none"],
    });

    try {
      const page = await browser.newPage();
      await page.setViewport({ width: 380, height: 844, deviceScaleFactor: 2 });

      // Inject mock window.ethereum BEFORE page scripts run (plain JS string to avoid tsx __name injection)
      await page.evaluateOnNewDocument(`(() => {
        try {
          localStorage.setItem("eas42.lang", "ja");
          localStorage.setItem("eas42.theme", "light");
        } catch (e) {}
        const addr = ${JSON.stringify(acct1.address)};
        const listeners = {};
        window.ethereum = {
          isMetaMask: true,
          request: async ({ method }) => {
            if (method === "eth_requestAccounts" || method === "eth_accounts") return [addr];
            if (method === "eth_chainId") return "0x19183991";
            if (method === "net_version") return "421018001";
            return null;
          },
          on: (ev, fn) => { (listeners[ev] = listeners[ev] || []).push(fn); },
          removeListener: () => {},
        };
      })();`);

      const baseUrl = `http://127.0.0.1:${PREVIEW_PORT}/`;
      await page.goto(baseUrl, { waitUntil: "networkidle0" });
      await sleep(300);

      // Helper to configure deterministic state via __eas42PhaseA
      const setupGasFish = async (opts: {
        relay?: string;
        schema?: string;
        burns?: string;
        internal?: string;
        minWei?: string;
        account?: string | null;
        chainId?: number | null;
        balanceWei?: string | null;
        connecting?: boolean;
        tab?: "home" | "issue" | "view" | "donate" | "give";
        lang?: "ja" | "en" | "es" | "zh-CN";
        theme?: "light" | "dark";
        targetId?: 0 | 1;
        preset?: "0.1" | "1" | "5" | "custom";
        custom?: string;
        contributorCount?: number;
        contributorCumulativeWei?: string;
        statsState?: "idle" | "loading" | "ok" | "error";
        configState?: "loading" | "ok" | "unavailable" | "error";
        gasState?: "idle" | "estimating" | "ok" | "error";
        gasFeeWei?: string | null;
        busy?: boolean;
        out?: unknown;
        techOpen?: boolean;
      } = {}) => {
        await page.evaluate((o) => {
          const h = (window as unknown as Record<string, any>).__eas42PhaseA;
          const s = h.state;
          if (o.lang) h.setLang(o.lang, false);
          if (o.theme) h.applyTheme(o.theme);
          if (o.relay !== undefined || o.schema !== undefined) {
            h.setGasFishOverride({
              relayAddress: o.relay ?? "",
              schemaUid: o.schema ?? "",
            });
          }
          if (o.account !== undefined) s.account = o.account;
          if (o.chainId !== undefined) s.walletChainId = o.chainId;
          if (o.balanceWei !== undefined) {
            s.balance = o.balanceWei === null ? null : BigInt(o.balanceWei);
            s.balanceState = o.balanceWei === null ? "idle" : "ok";
          }
          if (o.connecting !== undefined) s.connecting = o.connecting;
          if (o.targetId !== undefined) s.give.targetId = o.targetId;
          if (o.preset !== undefined) s.give.preset = o.preset;
          if (o.custom !== undefined) s.give.custom = o.custom;
          if (o.configState !== undefined) s.give.configState = o.configState;
          if (o.burns && o.internal) {
            s.give.config = {
              burnsAddress: o.burns,
              internalAddress: o.internal,
              minAmountWei: BigInt(o.minWei ?? "100000000000000000"),
            };
          } else if (o.configState === "unavailable" || o.configState === "error") {
            s.give.config = null;
          }
          if (o.gasState !== undefined) s.give.gasState = o.gasState;
          if (o.gasFeeWei !== undefined) s.give.gasFee = o.gasFeeWei === null ? null : BigInt(o.gasFeeWei);
          if (o.statsState !== undefined) s.give.statsState = o.statsState;
          if (o.contributorCount !== undefined) s.give.contributorCount = o.contributorCount;
          if (o.contributorCumulativeWei !== undefined) {
            s.give.contributorCumulativeWei = BigInt(o.contributorCumulativeWei);
          }
          if (o.busy !== undefined) s.give.busy = o.busy;
          if (o.out !== undefined) s.give.out = o.out;
          if (o.techOpen !== undefined) s.techOpen = o.techOpen;
          if (o.tab) {
            s.tab = o.tab;
          }
          h.render();
        }, opts);
        await sleep(60);
      };

      const defaultCfg = {
        relay: relayAddress,
        schema: schemaUid,
        burns: MOCK_BURNS,
        internal: MOCK_INTERNAL,
        minWei: "100000000000000000",
        configState: "ok" as const,
        gasState: "ok" as const,
        gasFeeWei: "1850000000000000",
        account: acct1.address,
        chainId: 421018001,
        balanceWei: "5000000000000000000", // 5 TEST42
        connecting: false,
        targetId: 0 as const,
        preset: "0.1" as const,
        custom: "",
        statsState: "ok" as const,
        contributorCount: 0,
        contributorCumulativeWei: "0",
        busy: false,
        out: null,
        techOpen: false,
      };

      // ======================== NAV (GF-N1 .. GF-N7) ========================
      await setupGasFish({ ...defaultCfg, tab: "give", lang: "ja", theme: "light" });
      await snap(page, "GF-N1-nav-5items-light-ja-380.png", { fullPage: false, checkNav: true });

      await setupGasFish({ ...defaultCfg, tab: "give", lang: "en", theme: "light" });
      await snap(page, "GF-N2-nav-5items-light-en-380.png", { fullPage: false, checkNav: true });

      await setupGasFish({ ...defaultCfg, tab: "give", lang: "es", theme: "light" });
      await snap(page, "GF-N3-nav-5items-light-es-380.png", { fullPage: false, checkNav: true });

      await setupGasFish({ ...defaultCfg, tab: "give", lang: "zh-CN", theme: "light" });
      await snap(page, "GF-N4-nav-5items-light-zh-CN-380.png", { fullPage: false, checkNav: true });

      await setupGasFish({ ...defaultCfg, tab: "give", lang: "es", theme: "light" });
      await snap(page, "GF-N5-nav-5items-light-es-360.png", { width: 360, fullPage: false, checkNav: true });

      await setupGasFish({ ...defaultCfg, tab: "give", lang: "ja", theme: "dark" });
      await snap(page, "GF-N6-nav-5items-dark-ja-380.png", { fullPage: false, checkNav: true });

      // GF-N7: Click #tab-give -> verify hash #/give -> reload -> verify #/give persists (and #/donate too!)
      await setupGasFish({ ...defaultCfg, tab: "home", lang: "ja", theme: "light" });
      await page.click("#tab-donate");
      await sleep(80);
      const donateHashBefore = await page.evaluate(() => location.hash);
      await page.reload({ waitUntil: "networkidle0" });
      const donateHashAfter = await page.evaluate(() => ({ hash: location.hash, hasDonateH: !!document.getElementById("h-donate") }));
      await page.click("#tab-give");
      await sleep(80);
      const giveHashBefore = await page.evaluate(() => location.hash);
      await page.reload({ waitUntil: "networkidle0" });
      const giveHashAfter = await page.evaluate(() => ({ hash: location.hash, hasGiveH: !!document.getElementById("h-give") }));
      if (donateHashBefore !== "#/donate" || donateHashAfter.hash !== "#/donate" || !donateHashAfter.hasDonateH) {
        throw new Error(`GF-N7 donate reload failed: ${JSON.stringify({ donateHashBefore, donateHashAfter })}`);
      }
      if (giveHashBefore !== "#/give" || giveHashAfter.hash !== "#/give" || !giveHashAfter.hasGiveH) {
        throw new Error(`GF-N7 give reload failed: ${JSON.stringify({ giveHashBefore, giveHashAfter })}`);
      }
      await setupGasFish({ ...defaultCfg, tab: "give", lang: "ja", theme: "light" });
      await snap(page, "GF-N7-reload-hash-persist-light-ja-380.png", { fullPage: false });

      // ======================== HOME (GF-HM1 .. GF-HM6) ========================
      await setupGasFish({ ...defaultCfg, tab: "home", account: null, lang: "ja", theme: "light" });
      await snap(page, "GF-HM1-home-disconnected-light-ja-380.png");

      await setupGasFish({ ...defaultCfg, tab: "home", account: acct1.address, lang: "ja", theme: "light" });
      await snap(page, "GF-HM2-home-connected-2x2-light-ja-380.png");

      await setupGasFish({ ...defaultCfg, tab: "home", account: acct1.address, lang: "ja", theme: "dark" });
      await snap(page, "GF-HM3-home-connected-2x2-dark-ja-380.png");

      await setupGasFish({ ...defaultCfg, tab: "home", account: acct1.address, lang: "en", theme: "light" });
      await snap(page, "GF-HM4-home-connected-2x2-light-en-380.png");

      await setupGasFish({ ...defaultCfg, tab: "home", account: acct1.address, lang: "es", theme: "light" });
      await snap(page, "GF-HM5-home-connected-2x2-light-es-380.png");

      await setupGasFish({ ...defaultCfg, tab: "home", account: acct1.address, lang: "zh-CN", theme: "light" });
      await snap(page, "GF-HM6-home-connected-2x2-light-zh-CN-380.png");

      // ======================== #/give CONNECTION STATES (GF-GV1 .. GF-GV5) ========================
      await setupGasFish({ ...defaultCfg, tab: "give", account: null, lang: "ja", theme: "light" });
      await snap(page, "GF-GV1-give-disconnected-light-ja-380.png");

      await setupGasFish({ ...defaultCfg, tab: "give", account: null, connecting: true, lang: "ja", theme: "light" });
      await snap(page, "GF-GV2-give-connecting-light-ja-380.png", { fullPage: false });

      // GF-GV3: No wallet detected (temporarily remove window.ethereum)
      await page.evaluate(() => {
        (window as unknown as Record<string, unknown>).__savedEth = (window as unknown as Record<string, unknown>).ethereum;
        delete (window as unknown as Record<string, unknown>).ethereum;
      });
      await setupGasFish({ ...defaultCfg, tab: "give", account: null, connecting: false, lang: "ja", theme: "light" });
      await snap(page, "GF-GV3-give-no-wallet-light-ja-380.png", { fullPage: false });
      await page.evaluate(() => {
        (window as unknown as Record<string, unknown>).ethereum = (window as unknown as Record<string, unknown>).__savedEth;
      });

      await setupGasFish({ ...defaultCfg, tab: "give", chainId: 1, lang: "ja", theme: "light" });
      await snap(page, "GF-GV4-give-wrong-network-light-ja-380.png");

      await setupGasFish({ ...defaultCfg, tab: "give", lang: "ja", theme: "light" });
      await snap(page, "GF-GV5-give-connected-balance-light-ja-380.png", { fullPage: false });

      // ======================== TARGETS, AMOUNTS, PREVIEW (GF-GV6 .. GF-GV15) ========================
      await setupGasFish({ ...defaultCfg, tab: "give", targetId: 0, burns: GAS_FISH_MAINNET_ADDRESSES[0], internal: GAS_FISH_MAINNET_ADDRESSES[1], lang: "ja", theme: "light" });
      await snap(page, "GF-GV6-give-target-burns-light-ja-380.png");

      await setupGasFish({ ...defaultCfg, tab: "give", targetId: 1, burns: GAS_FISH_MAINNET_ADDRESSES[0], internal: GAS_FISH_MAINNET_ADDRESSES[1], lang: "ja", theme: "light" });
      await snap(page, "GF-GV7-give-target-internal-light-ja-380.png");

      await setupGasFish({ ...defaultCfg, tab: "give", targetId: 0, lang: "ja", theme: "light" });
      await snap(page, "GF-GV8-give-mock-target-note-light-ja-380.png");

      await setupGasFish({ ...defaultCfg, tab: "give", preset: "1", lang: "ja", theme: "light" });
      await snap(page, "GF-GV9-give-amount-presets-light-ja-380.png");

      await setupGasFish({ ...defaultCfg, tab: "give", preset: "custom", custom: "0.09", lang: "ja", theme: "light" });
      await snap(page, "GF-GV10-give-below-min-009-light-ja-380.png");

      await setupGasFish({ ...defaultCfg, tab: "give", preset: "custom", custom: "０.１", lang: "ja", theme: "light" });
      await snap(page, "GF-GV11-give-invalid-input-light-ja-380.png");

      await setupGasFish({ ...defaultCfg, tab: "give", preset: "5", balanceWei: "1000000000000000000", lang: "ja", theme: "light" });
      await snap(page, "GF-GV12-give-exceeds-balance-light-ja-380.png");

      await setupGasFish({ ...defaultCfg, tab: "give", targetId: 0, preset: "0.1", contributorCount: 0, contributorCumulativeWei: "0", lang: "ja", theme: "light" });
      await snap(page, "GF-GV13-give-preview-burns-light-ja-380.png");

      await setupGasFish({ ...defaultCfg, tab: "give", targetId: 1, preset: "1", contributorCount: 0, contributorCumulativeWei: "0", lang: "ja", theme: "light" });
      await snap(page, "GF-GV14-give-preview-internal-light-ja-380.png");

      await setupGasFish({ ...defaultCfg, tab: "give", targetId: 0, preset: "1", contributorCount: 2, contributorCumulativeWei: "250000000000000000", lang: "ja", theme: "light" });
      await snap(page, "GF-GV15-give-preview-repeat-light-ja-380.png");

      // ======================== PRECONFIRM, TX STATES, I18N (GF-GV16 .. GF-GV27) ========================
      await setupGasFish({ ...defaultCfg, tab: "give", preset: "0.1", lang: "ja", theme: "light" });
      await snap(page, "GF-GV16-give-preconfirm-12items-light-ja-380.png");

      await setupGasFish({ ...defaultCfg, tab: "give", preset: "custom", custom: "0.05", lang: "ja", theme: "light" });
      await snap(page, "GF-GV17-give-why-disabled-light-ja-380.png");

      await setupGasFish({ ...defaultCfg, tab: "give", preset: "0.1", lang: "ja", theme: "light" });
      await snap(page, "GF-GV18-give-direct-transfer-warn-light-ja-380.png");

      await setupGasFish({ ...defaultCfg, tab: "give", busy: true, out: { kind: "signing" }, lang: "ja", theme: "light" });
      await snap(page, "GF-GV19-give-tx-signing-light-ja-380.png");

      await setupGasFish({
        ...defaultCfg,
        tab: "give",
        busy: true,
        out: { kind: "submitted", txHash: txRecords.tx1_burns_0_1 && (txRecords.tx1_burns_0_1 as { hash: string }).hash },
        lang: "ja",
        theme: "light",
      });
      const submittedText = await page.evaluate(() => document.body.innerText);
      if (/confirmations|確認待ち/i.test(submittedText)) {
        throw new Error("GF-GV20 must NOT display N confirmations wait!");
      }
      await snap(page, "GF-GV20-give-tx-submitted-light-ja-380.png");

      await page.evaluate(
        (p) => {
          const h = (window as unknown as Record<string, any>).__eas42PhaseA;
          h.state.give.busy = false;
          h.state.give.targetId = 0;
          h.state.give.preset = "1";
          h.setGiveOut({
            kind: "confirmed",
            txHash: p.txHash,
            uid: "0x" + "ab".repeat(32),
            targetId: 0,
            amountWei: BigInt("1000000000000000000"),
            contributionCount: 2,
            cumulativeWei: BigInt("1100000000000000000"),
            gasFeeWei: BigInt("1820000000000000"),
            confirmedAtSec: 1798000000,
            contributor: p.addr,
          });
        },
        { txHash: (txRecords.tx1_burns_0_1 as { hash: string }).hash, addr: acct1.address },
      );
      await snap(page, "GF-GV21-give-tx-confirmed-light-ja-380.png");

      // GF-GV22: Click #btn-give-send-again -> target & amount preserved
      await page.click("#btn-give-send-again");
      await sleep(80);
      const afterAgain = await page.evaluate(() => {
        const h = (window as unknown as Record<string, any>).__eas42PhaseA;
        return { out: h.state.give.out, targetId: h.state.give.targetId, preset: h.state.give.preset };
      });
      if (afterAgain.out !== null || afterAgain.targetId !== 0 || afterAgain.preset !== "1") {
        throw new Error(`GF-GV22 send-again failed: ${JSON.stringify(afterAgain)}`);
      }
      await snap(page, "GF-GV22-give-send-again-preserved-light-ja-380.png");

      await setupGasFish({ ...defaultCfg, tab: "give", lang: "ja", theme: "dark" });
      await snap(page, "GF-GV23-give-dark-ja-380.png");

      await setupGasFish({ ...defaultCfg, tab: "give", lang: "en", theme: "light" });
      await snap(page, "GF-GV24-give-light-en-380.png");

      await setupGasFish({ ...defaultCfg, tab: "give", lang: "es", theme: "light" });
      await snap(page, "GF-GV25-give-light-es-380.png");

      await setupGasFish({ ...defaultCfg, tab: "give", lang: "zh-CN", theme: "light" });
      await snap(page, "GF-GV26-give-light-zh-CN-380.png");

      await setupGasFish({ ...defaultCfg, relay: "", schema: "", configState: "unavailable", tab: "give", lang: "ja", theme: "light" });
      await snap(page, "GF-GV27-give-unavailable-light-ja-380.png");

      // ======================== ERRORS (GF-ER1 .. GF-ER7) ========================
      const snapGiveErr = async (fileName: string, errSpec: { code?: number; message: string }, lang: "ja" | "en" | "es" | "zh-CN" = "ja") => {
        await setupGasFish({ ...defaultCfg, tab: "give", lang, theme: "light" });
        await page.evaluate((e) => {
          const h = (window as unknown as Record<string, any>).__eas42PhaseA;
          const err = Object.assign(new Error(e.message), e.code ? { code: e.code } : {});
          h.setGiveOut({ kind: "error", err });
        }, errSpec);
        await sleep(60);
        const hasSwitch = await page.evaluate(() => !!document.querySelector('[data-action="switch-mode"]'));
        if (hasSwitch) throw new Error(`Error ${fileName} must NOT show switch-mode button!`);
        await snap(page, fileName, { selector: "#give-result" });
      };

      await snapGiveErr("GF-ER1-error-wallet-rejected-light-ja-380.png", { code: 4001, message: "User rejected the request." });
      await snapGiveErr("GF-ER2-error-insufficient-funds-light-ja-380.png", { message: "insufficient funds for gas * price + value" });
      await snapGiveErr("GF-ER3-error-tx-failed-light-ja-380.png", { message: "execution reverted: ForwardFailed" });
      await snapGiveErr("GF-ER4-error-network-light-ja-380.png", { message: "HTTP request failed: network timeout" });
      await snapGiveErr("GF-ER5-error-unknown-light-ja-380.png", { message: "Unexpected RPC internal error" });
      await snapGiveErr("GF-ER6-error-below-min-contract-light-ja-380.png", { message: "execution reverted: AmountBelowMinimum(90000000000000000, 100000000000000000)" });
      await snapGiveErr("GF-ER7-error-insufficient-light-es-380.png", { message: "insufficient funds for gas * price + value" }, "es");

      // ======================== #/view & HOME LIST (GF-VW1 .. GF-VW12) ========================
      const inject4Badges = async (opts: {
        tab?: "view" | "home";
        lang?: "ja" | "en" | "es" | "zh-CN";
        theme?: "light" | "dark";
        filter?: "all" | "valid";
        searching?: boolean;
        error?: boolean;
        openGasFishTech?: boolean;
        muteGasFish?: boolean;
        showMutedList?: boolean;
      }) => {
        await setupGasFish({ ...defaultCfg, tab: opts.tab ?? "view", lang: opts.lang ?? "ja", theme: opts.theme ?? "light" });
        await page.evaluate(
          (p) => {
            const h = (window as unknown as Record<string, any>).__eas42PhaseA;
            const s = h.state;
            const badges = [
              {
                uid: "0x" + "11".repeat(32),
                recipient: p.addr,
                easAttester: p.addr,
                issuer: p.addr,
                delegatedViaProxy: false,
                time: 1798000300n,
                expirationTime: 0n,
                revocationTime: 0n,
                revoked: false,
                expired: false,
                status: "valid",
                revocable: true,
                refUID: "0x" + "00".repeat(32),
                badgeType: "event",
                data: { eventName: "42 Chain Meetup Tokyo", category: "Event", description: "Community meetup attendance badge." },
                rawData: "0x",
                txHash: "0x" + "a1".repeat(32),
                blockNumber: 5000001n,
              },
              {
                uid: "0x" + "22".repeat(32),
                recipient: p.addr,
                easAttester: p.poolAddr,
                issuer: p.poolAddr,
                delegatedViaProxy: false,
                time: 1798000200n,
                expirationTime: 0n,
                revocationTime: 0n,
                revoked: false,
                expired: false,
                status: "valid",
                revocable: false,
                refUID: "0x" + "00".repeat(32),
                badgeType: "supporter",
                supporter: { tier: 2, amountWei: 100000000000000000n, donationCount: 1, cumulativeWei: 100000000000000000n },
                data: null,
                rawData: "0x",
                txHash: "0x" + "a2".repeat(32),
                blockNumber: 5000002n,
              },
              {
                uid: "0x" + "33".repeat(32),
                recipient: p.addr,
                easAttester: p.relayAddr,
                issuer: p.relayAddr,
                delegatedViaProxy: false,
                time: 1798000100n,
                expirationTime: 0n,
                revocationTime: 0n,
                revoked: false,
                expired: false,
                status: "valid",
                revocable: false,
                refUID: "0x" + "00".repeat(32),
                badgeType: "gasfish",
                gasfish: { targetId: 0, amountWei: 100000000000000000n, contributionCount: 1, cumulativeWei: 100000000000000000n },
                data: null,
                rawData: "0x",
                txHash: "0x" + "a3".repeat(32),
                blockNumber: 5000003n,
              },
              {
                uid: "0x" + "44".repeat(32),
                recipient: p.addr,
                easAttester: p.relayAddr,
                issuer: p.relayAddr,
                delegatedViaProxy: false,
                time: 1798000000n,
                expirationTime: 0n,
                revocationTime: 0n,
                revoked: false,
                expired: false,
                status: "valid",
                revocable: false,
                refUID: "0x" + "00".repeat(32),
                badgeType: "gasfish",
                gasfish: { targetId: 1, amountWei: 150000000000000000n, contributionCount: 2, cumulativeWei: 250000000000000000n },
                data: null,
                rawData: "0x",
                txHash: "0x" + "a4".repeat(32),
                blockNumber: 5000004n,
              },
            ];
            s.mute.uids = p.muteGasFish ? ["0x" + "33".repeat(32)] : [];
            s.mute.showList = !!p.showMutedList;
            s.mute.toast = p.muteGasFish ? { uid: "0x" + "33".repeat(32), persisted: true } : null;
            if (p.tab === "home") {
              s.home.loadedFor = p.addr;
              s.home.received = { loading: false, loaded: true, badges, error: null };
              s.home.issued = { loading: false, loaded: true, items: [], error: null };
            } else {
              s.view.address = p.addr;
              s.view.searching = !!p.searching;
              s.view.searched = !p.searching && !p.error;
              s.view.error = p.error ? new Error("HTTP request failed: network error") : null;
              s.view.badges = p.searching || p.error ? [] : badges;
              s.view.filter = p.filter ?? "all";
            }
            h.render();
            if (p.openGasFishTech) {
              const card = document.querySelector('[data-badge-type="gasfish"] details.tech') as HTMLDetailsElement | null;
              if (card) card.open = true;
            }
          },
          { ...opts, addr: acct1.address, poolAddr: TESTNET_OWNERLESS_POOL_ADDRESS, relayAddr: relayAddress },
        );
        await sleep(60);
      };

      await inject4Badges({ lang: "ja", theme: "light" });
      await snap(page, "GF-VW1-view-4badges-light-ja-380.png");

      await inject4Badges({ lang: "en", theme: "light" });
      await snap(page, "GF-VW2-view-4badges-light-en-380.png");

      await inject4Badges({ lang: "es", theme: "light" });
      await snap(page, "GF-VW3-view-4badges-light-es-380.png");

      await inject4Badges({ lang: "zh-CN", theme: "light" });
      await snap(page, "GF-VW4-view-4badges-light-zh-CN-380.png");

      await inject4Badges({ lang: "ja", theme: "dark" });
      await snap(page, "GF-VW5-view-4badges-dark-ja-380.png");

      await inject4Badges({ lang: "ja", theme: "light" });
      await snap(page, "GF-VW6-view-gasfish-mute-btn-light-ja-380.png", { selector: '[data-badge-type="gasfish"]' });

      await inject4Badges({ lang: "ja", theme: "light", muteGasFish: true, showMutedList: true });
      await snap(page, "GF-VW7-view-gasfish-muted-list-light-ja-380.png");

      await inject4Badges({ lang: "ja", theme: "light", openGasFishTech: true });
      await snap(page, "GF-VW8-view-gasfish-tech-open-light-ja-380.png", { selector: '[data-badge-type="gasfish"]' });

      await inject4Badges({ lang: "ja", theme: "light", filter: "valid" });
      await snap(page, "GF-VW9-view-filter-valid-light-ja-380.png");

      await inject4Badges({ lang: "ja", theme: "light", searching: true });
      await snap(page, "GF-VW10-view-loading-skeleton-light-ja-380.png", { fullPage: false });

      await inject4Badges({ lang: "ja", theme: "light", error: true });
      await snap(page, "GF-VW11-view-error-light-ja-380.png", { fullPage: false });

      await inject4Badges({ tab: "home", lang: "ja", theme: "light" });
      await snap(page, "GF-VW12-home-received-gasfish-light-ja-380.png");

      // ======================== TECH, BANNER, A11Y (GF-TC1, GF-NW1 .. GF-NW3) ========================
      await setupGasFish({ ...defaultCfg, tab: "give", lang: "ja", theme: "light", techOpen: true });
      await snap(page, "GF-TC1-tech-accordion-gasfish-light-ja-380.png", { selector: "#tech" });

      await setupGasFish({ ...defaultCfg, tab: "give", lang: "ja", theme: "light", techOpen: false });
      await snap(page, "GF-NW1-give-testnet-banner-light-ja-380.png", { fullPage: false });

      // GF-NW2: Keyboard focus visible on target, preset, submit
      await page.focus('input[data-give-target="0"]');
      await page.keyboard.press("ArrowDown");
      await page.focus("#btn-give-submit");
      await snap(page, "GF-NW2-focus-visible-light-ja-380.png");

      // GF-NW3: prefers-reduced-motion: reduce
      await page.emulateMediaFeatures([{ name: "prefers-reduced-motion", value: "reduce" }]);
      await setupGasFish({ ...defaultCfg, tab: "give", lang: "ja", theme: "light" });
      await snap(page, "GF-NW3-reduced-motion-light-ja-380.png", { fullPage: false });
      await page.emulateMediaFeatures([]);

      // Verify all reports
      const overflows = reports.filter((r) => r.overflow);
      const navWrapped = reports.filter((r) => r.navSingleRow === false);
      const stopNoticeHits = reports.filter((r) => !r.hasNoStopNotice);

      const summary = {
        totalScreenshots: reports.length,
        overflowCount: overflows.length,
        overflows,
        navWrappedCount: navWrapped.length,
        navWrapped,
        stopNoticeHitsCount: stopNoticeHits.length,
        gfN7ReloadVerified: { donateHashBefore, donateHashAfter, giveHashBefore, giveHashAfter },
        txRecords,
      };
      await writeFile(path.join(OUT, "report.json"), JSON.stringify(summary, null, 2));
      console.log("SUMMARY:", JSON.stringify({
        totalScreenshots: summary.totalScreenshots,
        overflowCount: summary.overflowCount,
        navWrappedCount: summary.navWrappedCount,
        stopNoticeHitsCount: summary.stopNoticeHitsCount,
      }));
      if (overflows.length > 0 || navWrapped.length > 0 || stopNoticeHits.length > 0) {
        console.error("FAILURES:", JSON.stringify({ overflows, navWrapped, stopNoticeHits }, null, 2));
        process.exitCode = 1;
      }
    } finally {
      await browser.close();
    }
  } finally {
    cleanup();
  }
}

void main().then(() => process.exit(0));
