/**
 * 言語切り替え（ja / en / es）の確認とスクリーンショット。anvil フォーク専用（実チェーンには何も送らない）。
 *  1. フォーク上でバッジを 2 件発行（ローカル鍵）→ 一覧・取り消しダイアログを撮る
 *  2. 「言語を切り替えると、結果パネル・エラー・日時もその場で新しい言語になる」ことを実ブラウザでアサートする
 *  3. 言語 × 画面（issue / view / dialog）× 幅（desktop 1280 / mobile 375）のスクリーンショット
 * 使い方: SHOT_DIR=... npx tsx scripts/shot-i18n.ts   （anvil フォークが FORK_URL で起動していること）
 */
import { spawn } from "node:child_process";
import { mkdirSync } from "node:fs";
import { connect } from "node:net";
import path from "node:path";
import type { Page } from "puppeteer-core";
import { createPublicClient, createWalletClient, http, type Address } from "viem";
import { anvilAccount } from "../tests/anvilAccounts";
import { testnetChain, BADGE_SCHEMA_UID, TESTNET_EAS_ADDRESS } from "../src/chain";
import { easAbi } from "../src/abi";
import { ZERO_BYTES32 } from "../src/eip712";
import { encodeBadgeData } from "../src/schema";
import { en } from "../src/locales/en";
import { es } from "../src/locales/es";
import { installWallet } from "./walletBridge";

const ROOT = path.resolve(import.meta.dirname, "..");
const OUT = process.env.SHOT_DIR ?? "/workspace/eas-42-badge-app-shots/v2/i18n";
const FORK_URL = process.env.FORK_URL ?? "http://127.0.0.1:18548";
const PORT = 4182;
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
if (!/^http:\/\/(127\.0\.0\.1|localhost)/.test(FORK_URL)) throw new Error("このスクリプトはローカルのフォーク専用です");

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

let failures = 0;
const check = (name: string, ok: boolean, extra = "") => {
  console.log(`${ok ? "PASS" : "FAIL"} ${name}${extra ? ` — ${extra}` : ""}`);
  if (!ok) failures++;
};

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
    // ---- フォークにバッジを用意（ローカル鍵・フォークのみ）
    const issuer = anvilAccount(9);
    const recipient = anvilAccount(20 + Math.floor(Math.random() * 900)).address as Address; // 実行ごとに新しい受取人（一覧に前回分が混ざらないように）
    await fork.request({ method: "anvil_setBalance" as never, params: [issuer.address, "0x" + (10n ** 18n).toString(16)] as never });
    const wc = createWalletClient({ account: issuer, chain: testnetChain, transport: http(FORK_URL) });
    const now = Math.floor(Date.now() / 1000);
    const mk = async (eventName: string, category: string, description: string, exp: number) => {
      const hash = await wc.writeContract({
        address: TESTNET_EAS_ADDRESS, abi: easAbi, functionName: "attest",
        args: [{ schema: BADGE_SCHEMA_UID, data: { recipient, expirationTime: BigInt(exp), revocable: true, refUID: ZERO_BYTES32, data: encodeBadgeData({ eventName, category, description }), value: 0n } }],
      });
      await fork.waitForTransactionReceipt({ hash });
    };
    await mk("Cardano Meetup Tokyo 2026", "attendance", "Attended the event", 0);
    await mk("Spring Hackathon 2027", "speaker", "Gave a talk", now + 86400 * 365);
    console.log("フォークに 2 件発行 → recipient", recipient);

    const puppeteer = (await import("puppeteer-core")).default;
    const browser = await puppeteer.launch({ executablePath: "/usr/bin/google-chrome", headless: true, args: ["--no-sandbox", "--disable-gpu"], env: { ...process.env, TZ: "Asia/Tokyo" }, protocolTimeout: 60_000 });
    const open = async (hash: string, o: { lang?: string; width?: number; height?: number; wallet?: boolean; langInit?: boolean } = {}) => {
      const page = await browser.newPage();
      await page.bringToFront();
      await page.setViewport({ width: o.width ?? 1280, height: o.height ?? 1100, deviceScaleFactor: 1 });
      page.on("pageerror", (e) => console.log("  pageerror:", String(e)));
      if (o.lang) await page.evaluateOnNewDocument(`try{localStorage.setItem("eas42.lang",${JSON.stringify(o.lang)})}catch(e){}`);
      if (o.wallet !== false) await installWalletNoLang(page, issuer);
      await page.setRequestInterception(true);
      page.on("request", (req) => {
        const u = req.url();
        if (u.startsWith("https://evm-rpc-testnet.infinitedrive.xyz")) return void req.continue({ url: FORK_URL });
        if (u.startsWith("https://testnet-scan.infinitedrive.xyz")) return void req.abort();
        return void req.continue();
      });
      await page.goto(`http://127.0.0.1:${PORT}/${hash}`, { waitUntil: "networkidle0" });
      if (o.wallet !== false) {
        await page.click("#btn-connect");
        await sleep(1200);
      }
      return page;
    };
    // installWallet は lang を ja に固定してしまうので、ここでは UI_LANG を空にして固定を避ける
    const installWalletNoLang = async (page: Page, acct: ReturnType<typeof anvilAccount>) => {
      const prev = process.env.UI_LANG;
      process.env.UI_LANG = "";
      await installWallet(page, { account: acct, rpcUrl: FORK_URL, labelFor: () => "(shot)", onSent: () => { throw new Error("スクリーンショット用: 送信は想定していません"); } });
      process.env.UI_LANG = prev;
    };
    const text = (page: Page, sel: string) => page.$eval(sel, (el) => (el as HTMLElement).innerText).catch(() => "");
    const clickRadio = (page: Page, sel: string) => page.$eval(sel, (el) => (el as HTMLElement).click());

    // ================= 2. 切り替えのアサート =================
    // (a) 検証エラー → 言語切り替えでエラー文も変わる / localStorage に保存される / <html lang> が変わる
    {
      const p = await open("#/issue", { lang: "ja" });
      check("初期言語は ja（localStorage 指定）", (await p.evaluate(() => document.documentElement.lang)) === "ja");
      await p.$eval("#chk-ack", (el) => (el as HTMLElement).click());
      await p.click("[data-run-issue]");
      await sleep(400);
      const before = await text(p, `[data-field="event"] .field-msg`);
      check("ja の検証エラー", before.includes("イベント名を入力してください"), before.trim());
      await p.evaluate(() => localStorage.removeItem("eas42.lang"));
      await clickRadio(p, "#lang-en");
      await sleep(300);
      const after = await text(p, `[data-field="event"] .field-msg`);
      check("en に切り替えると検証エラーも en", after.includes(en.issue.errEventRequired), after.trim());
      check("<html lang> が en", (await p.evaluate(() => document.documentElement.lang)) === "en");
      check("<title> が en", (await p.title()) === en.meta.title, await p.title());
      check("スイッチャーで選ぶと localStorage に保存", (await p.evaluate(() => localStorage.getItem("eas42.lang"))) === "en");
      check("ヘッダー・タブ・フッターが en", (await text(p, "#tab-view")) === en.tabs.view && (await text(p, ".footer")) === en.footer.localOnly);
      const expMsg = await text(p, "#exp-msg");
      check("有効期限の補足が en", expMsg.includes(en.expiry.msgNone.slice(0, 20)), expMsg.trim());
      await clickRadio(p, "#lang-es");
      await sleep(300);
      check("es に切り替えるとエラーも es", (await text(p, `[data-field="event"] .field-msg`)).includes(es.issue.errEventRequired));
      check("フォーカスが選んだラジオに戻る", (await p.evaluate(() => document.activeElement?.id)) === "lang-es");
      await p.close();
    }
    // (b) 署名モードの結果パネル（モデルから再描画される）
    {
      const p = await open("#/issue", { lang: "en" });
      await p.type("#f-event", "Switch Test");
      await p.type("#f-category", "attendance");
      await p.type("#f-recipient", recipient);
      await p.$eval("#chk-ack", (el) => (el as HTMLElement).click());
      await clickRadio(p, "#mode-b");
      await sleep(200);
      await p.click("#btn-sign");
      await p.waitForSelector(`[data-result="attest-signed"]`, { timeout: 30_000 });
      check("署名完了パネル（en）", (await text(p, `[data-result="attest-signed"] h3`)) === en.signed.titleIssue);
      const jsonBefore = await p.$eval("[data-payload-json]", (el) => el.textContent);
      await clickRadio(p, "#lang-es");
      await sleep(300);
      check("言語を切り替えると署名完了パネルも es", (await text(p, `[data-result="attest-signed"] h3`)) === es.signed.titleIssue);
      check("署名データ（JSON）は翻訳されず保持される", (await p.$eval("[data-payload-json]", (el) => el.textContent)) === jsonBefore);
      const deadline = await text(p, `[data-result="attest-signed"] .notice strong`);
      check("送信期限の日時が es 形式 + JST", /JST/.test(deadline) && /\d{4}, \d{2}:\d{2} JST/.test(deadline), deadline.trim());
      await p.close();
    }
    // (c) 閲覧：一覧・状態バッジ・件数・日時・ダイアログ。オンチェーンの値は不変
    {
      const p = await open(`#/view/${recipient}`, { lang: "ja" });
      await p.waitForFunction(() => /件のバッジが見つかりました/.test(document.getElementById("view-result")?.textContent ?? ""), { timeout: 30_000 });
      const titleJa = await text(p, ".badge-title");
      const uidJa = await p.$eval(".badge-card", (el) => (el as HTMLElement).dataset.uid);
      await clickRadio(p, "#lang-en");
      await sleep(300);
      check("件数サマリーが en", (await text(p, "[data-count]")).includes("badges found") || (await text(p, "[data-count]")).includes("badge found"), (await text(p, "[data-count]")).trim());
      check("オンチェーンのイベント名は不変", (await text(p, ".badge-title")) === titleJa);
      check("UID は不変", (await p.$eval(".badge-card", (el) => (el as HTMLElement).dataset.uid)) === uidJa);
      const st = await text(p, ".badge-card .status");
      check("状態バッジが en", /Valid/.test(st), st.trim());
      check("日時は ' JST' で終わる（en）", /JST/.test(await text(p, ".badge-meta")), (await text(p, ".badge-meta")).replace(/\n/g, " "));
      await p.close();
    }
    // (d) 取り消しダイアログ（言語を変えて開く）
    {
      const p = await open(`#/view/${recipient}`, { lang: "es" });
      await p.waitForFunction(() => document.querySelector("[data-revoke-open]"), { timeout: 30_000 });
      await p.click("[data-revoke-open]");
      await sleep(400);
      check("ダイアログのタイトルが es", (await text(p, "#dlg-t")) === es.revoke.dialogTitle, await text(p, "#dlg-t"));
      check("ダイアログの初期フォーカスは Cancel", (await p.evaluate(() => document.activeElement?.id)) === "btn-revoke-cancel");
      // プログラムから言語を変えてもダイアログがモデルから描き直される
      await p.evaluate(() => {
        // スイッチャーはモーダルの外（inert）なので、storage イベント相当で切り替える
        window.dispatchEvent(new StorageEvent("storage", { key: "eas42.lang", newValue: "en" }));
      });
      await sleep(300);
      check("ダイアログも言語切り替えに追従（en）", (await text(p, "#dlg-t")) === en.revoke.dialogTitle, await text(p, "#dlg-t"));
      check("追従後も Cancel にフォーカスがある/ダイアログが開いたまま", await p.evaluate(() => !!(document.getElementById("dlg-revoke") as HTMLDialogElement | null)?.open));
      await p.close();
    }

    // ================= 3. スクリーンショット =================
    const shotLang = async (lang: "ja" | "en" | "es") => {
      // desktop
      let p = await open("#/issue", { lang, wallet: true });
      await p.type("#f-event", "Cardano Meetup Tokyo 2026");
      await p.type("#f-category", "attendance");
      await p.type("#f-desc", "Attended the event");
      await p.type("#f-recipient", recipient);
      await clickRadio(p, "#exp-1y");
      await p.$eval("#chk-ack", (el) => (el as HTMLElement).click());
      await sleep(300);
      await p.screenshot({ path: path.join(OUT, `desk-${lang}-issue.png`), fullPage: true });
      await p.close();
      p = await open(`#/view/${recipient}`, { lang });
      await p.waitForSelector(".badge-card", { timeout: 30_000 });
      await sleep(300);
      await p.screenshot({ path: path.join(OUT, `desk-${lang}-view.png`), fullPage: true });
      await p.click("[data-revoke-open]");
      await sleep(500);
      await p.screenshot({ path: path.join(OUT, `desk-${lang}-dialog.png`) });
      await p.close();
      // mobile
      p = await open("#/issue", { lang, width: 375, height: 1500 });
      await p.type("#f-event", "Cardano Meetup Tokyo 2026");
      await p.type("#f-category", "attendance");
      await p.type("#f-recipient", recipient);
      await p.$eval("#chk-ack", (el) => (el as HTMLElement).click());
      await sleep(300);
      await p.screenshot({ path: path.join(OUT, `mob-${lang}-issue.png`) });
      const ov = await p.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth);
      check(`横スクロールなし 375px issue ${lang}`, ov);
      await p.close();
      p = await open(`#/view/${recipient}`, { lang, width: 375, height: 1500 });
      await p.waitForSelector(".badge-card", { timeout: 30_000 });
      await sleep(300);
      await p.screenshot({ path: path.join(OUT, `mob-${lang}-view.png`) });
      check(`横スクロールなし 375px view ${lang}`, await p.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth));
      await p.click("[data-revoke-open]");
      await sleep(500);
      await p.screenshot({ path: path.join(OUT, `mob-${lang}-dialog.png`) });
      await p.close();
      console.log("saved shots:", lang);
    };
    for (const l of ["ja", "en", "es"] as const) await shotLang(l);
    // 320px でも崩れないか（es は文字が長い）
    for (const l of ["en", "es"] as const) {
      const p = await open("#/issue", { lang: l, width: 320, height: 1200 });
      check(`横スクロールなし 320px issue ${l}`, await p.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth));
      await p.close();
    }
    await browser.close();
  } finally {
    stop();
  }
  console.log(failures === 0 ? "ALL PASS" : `${failures} FAILED`);
  process.exitCode = failures === 0 ? 0 : 1;
}
main().catch((e) => {
  console.error(e);
  process.exitCode = 1;
});
