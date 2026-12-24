/**
 * まとめて発行の fork e2e。anvil で 42 テストネットをフォーク（ブロックガス上限を実チェーンと同じ 10,000,000 に設定）し、
 *   - 署名 N 個 → multiAttestByDelegation（リレイヤー CLI 経由、--dry-run / ガード / 異常系を含む）
 *   - 上限件数（短い内容で 18 件、20 件）の実測
 *   - 直接 EAS.multiAttest（ウォレット 1 回確認）
 * を確認する。送信先は 127.0.0.1 の anvil のみ。鍵は anvil の公開テスト用アカウント。
 */
import { spawn, execFileSync } from "node:child_process";
import { mkdtempSync, writeFileSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { createPublicClient, createWalletClient, formatEther, http, getAddress, type Address, type Hex } from "viem";
import { anvilAccount } from "./anvilAccounts";
import { easAbi, proxyAbi } from "../src/abi";
import { loadBadges } from "../src/badges";
import { BADGE_SCHEMA_UID, TESTNET_EAS_ADDRESS, TESTNET_EIP712_PROXY_ADDRESS, TESTNET_RPC_URLS, testnetChain } from "../src/chain";
import { ZERO_BYTES32, buildBatchPayload, proxyAttestTypedData } from "../src/eip712";
import { BATCH_GAS_BUDGET, MAX_BATCH_SIZE, buildResultsCsv, extractAttestedUids, maxBatchFor } from "../src/bulk";
import { readProxyDomain } from "../src/proxyDomain";
import { encodeBadgeData } from "../src/schema";

const PORT = 18550;
const FORK_URL = `http://127.0.0.1:${PORT}`;
const ISSUER = anvilAccount(1);
const RELAYER = anvilAccount(2);
const OTHER = anvilAccount(4);

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
let failures = 0;
function check(name: string, cond: boolean, detail = "") {
  console.log(`${cond ? "PASS" : "FAIL"}  ${name}${detail ? "  " + detail : ""}`);
  if (!cond) failures++;
}
/** 決定的なテスト用の受取人アドレス（実在の鍵とは無関係） */
const recipientsOf = (n: number, salt = 1) =>
  Array.from({ length: n }, (_, i) => getAddress(("0x" + (BigInt(salt) * 0x1000n + BigInt(i) + 1n).toString(16).padStart(40, "a")) as Address));

async function waitRpc() {
  for (let i = 0; i < 240; i++) {
    try {
      const r = await fetch(FORK_URL, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "eth_chainId", params: [] }) });
      if (r.ok) return;
    } catch {
      /* retry */
    }
    await sleep(250);
  }
  throw new Error("anvil が起動しませんでした");
}

async function main() {
  process.env.PATH = `${process.env.HOME}/.foundry/bin:${process.env.PATH ?? ""}`;
  const anvil = spawn("anvil", ["--fork-url", TESTNET_RPC_URLS[0], "--port", String(PORT), "--gas-limit", "10000000", "--silent"], { stdio: ["ignore", "pipe", "pipe"] });
  const tmp = mkdtempSync(path.join(tmpdir(), "eas-bulk-"));
  try {
    await waitRpc();
    const client = createPublicClient({ chain: testnetChain, transport: http(FORK_URL, { timeout: 240_000 }) });
    check("fork chainId = 421018001", (await client.getChainId()) === 421018001);
    for (const a of [ISSUER.address, RELAYER.address, OTHER.address]) {
      await client.request({ method: "anvil_setBalance" as never, params: [a, "0x" + (10n ** 18n).toString(16)] as never });
    }
    const pd = await readProxyDomain(client);
    check("proxy typehash 一致", pd.typeHashMatches);
    const block = await client.getBlock();
    console.log(`block gasLimit = ${block.gasLimit}`);
    check("ブロックガス上限 10,000,000（実チェーンと同じ）", block.gasLimit === 10_000_000n);

    const root = path.resolve(import.meta.dirname, "..");
    const keyPath = path.join(tmp, "relayer.key");
    writeFileSync(keyPath, "0x" + Buffer.from(RELAYER.getHdKey().privateKey!).toString("hex") + "\n", { mode: 0o600 });
    const relay = (extraEnv: Record<string, string>, args: string[]) => {
      try {
        const out = execFileSync("npx", ["tsx", "scripts/relay.ts", ...args], { cwd: root, env: { ...process.env, ...extraEnv }, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] });
        return { code: 0, out };
      } catch (e) {
        const err = e as { status?: number; stdout?: string; stderr?: string };
        return { code: err.status ?? 1, out: `${err.stdout ?? ""}${err.stderr ?? ""}` };
      }
    };

    const badge = { eventName: "Fork Bulk Event", category: "attendance", description: "bulk attest on anvil fork" };
    async function makePayload(recipients: Address[], opts: { signer?: typeof ISSUER; deadline?: bigint; expiration?: bigint; badgeOverride?: typeof badge } = {}) {
      const signer = opts.signer ?? ISSUER;
      const b = opts.badgeOverride ?? badge;
      const deadline = opts.deadline ?? block.timestamp + 86_400n;
      const items = [];
      for (const recipient of recipients) {
        const message = { attester: signer.address, schema: BADGE_SCHEMA_UID, recipient, expirationTime: opts.expiration ?? 0n, revocable: true, refUID: ZERO_BYTES32, data: encodeBadgeData(b), value: 0n, deadline };
        items.push({ message, signature: await signer.signTypedData(proxyAttestTypedData(pd.domain, message)) });
      }
      return buildBatchPayload({ domain: pd.domain, attester: signer.address, schema: BADGE_SCHEMA_UID, deadline, items, badge: b });
    }
    const save = (name: string, p: unknown) => {
      const f = path.join(tmp, name);
      writeFileSync(f, JSON.stringify(p, null, 2));
      return f;
    };

    // ---------------- 署名 5 個 → リレイヤー ----------------
    const rcpts5 = recipientsOf(5, 1);
    const p5 = await makePayload(rcpts5, { expiration: block.timestamp + 30n * 86_400n });
    const f5 = save("batch5.json", p5);
    check("署名は受取人の数だけ（5 件 = 5 署名）", p5.items.length === 5 && new Set(p5.items.map((i) => i.signature.r)).size === 5);

    const dry = relay({ RPC_URL: FORK_URL }, [f5, "--dry-run"]);
    console.log("\n[relay --dry-run]\n" + dry.out.trim());
    check("--dry-run 成功（検証 OK + ガス見積もり）", dry.code === 0 && /検証 OK/.test(dry.out) && /見積もりガス/.test(dry.out) && /送信しません/.test(dry.out));
    const remote = relay({ RPC_URL: TESTNET_RPC_URLS[0], RELAYER_KEY_FILE: keyPath }, [f5]);
    check("リモート RPC は承認なしで拒否（exit 3）", remote.code === 3 && /REFUSING/.test(remote.out));

    const outJson = path.join(tmp, "result.json");
    const before = await client.getBalance({ address: RELAYER.address });
    const sent = relay({ RPC_URL: FORK_URL, RELAYER_KEY_FILE: keyPath }, [f5, "--out", outJson]);
    console.log("\n[relay 送信（fork, N=5）]\n" + sent.out.trim());
    check("relay 送信成功", sent.code === 0 && /送信結果/.test(sent.out));
    const result = JSON.parse(readFileSync(outJson, "utf8")) as { txHash: Hex; items: { recipient: Address; uid: Hex; issuer: Address }[]; gasUsed: string };
    check("--out の JSON に 5 件の UID", result.items.length === 5 && result.items.every((i) => /^0x[0-9a-f]{64}$/.test(i.uid)));
    check("relay 出力に鍵が含まれない", !sent.out.toLowerCase().includes(Buffer.from(RELAYER.getHdKey().privateKey!).toString("hex").slice(0, 40)));
    const after = await client.getBalance({ address: RELAYER.address });
    check("リレイヤーの残高だけが減る（発行者は 0 のまま減らない）", after < before && (await client.getBalance({ address: ISSUER.address })) === 10n ** 18n, `${formatEther(before - after)} TEST42`);
    console.log(`N=5 gasUsed=${result.gasUsed}`);

    const rc = await client.getTransactionReceipt({ hash: result.txHash });
    check("tx 成功", rc.status === "success");
    for (let i = 0; i < 5; i++) {
      const att = await client.readContract({ address: TESTNET_EAS_ADDRESS, abi: easAbi, functionName: "getAttestation", args: [result.items[i].uid] });
      const who = await client.readContract({ address: TESTNET_EIP712_PROXY_ADDRESS, abi: proxyAbi, functionName: "getAttester", args: [result.items[i].uid] });
      check(`[${i + 1}] recipient / schema / 有効期限 / 本来の発行者(getAttester)=署名者`, getAddress(att.recipient) === rcpts5[i] && att.schema === BADGE_SCHEMA_UID && att.expirationTime === block.timestamp + 30n * 86_400n && getAddress(who) === getAddress(ISSUER.address));
    }
    const uids = extractAttestedUids(rc.logs, rcpts5, TESTNET_EAS_ADDRESS);
    check("extractAttestedUids がリレイヤー結果と一致", uids.every((u, i) => u.uid === result.items[i].uid));
    const csv = buildResultsCsv({ rows: uids.map((u) => ({ recipient: u.recipient, uid: u.uid, status: "issued" as const, txHash: result.txHash })), badge, expirationTime: 0n, addressUrl: (a) => `https://testnet-scan.infinitedrive.xyz/address/${a}` });
    check("結果 CSV が 1 + 5 行", csv.trim().split("\r\n").length === 6);
    const badges = (await loadBadges(rcpts5[2], client, "rpc")).badges;
    check("閲覧画面（loadBadges）で受取人から見える・発行者は署名者", badges.length === 1 && getAddress(badges[0].issuer) === getAddress(ISSUER.address), `issuer=${badges[0]?.issuer}`);

    // ---------------- 異常系 ----------------
    const replay = relay({ RPC_URL: FORK_URL, RELAYER_KEY_FILE: keyPath }, [f5]);
    check("同じペイロードの再送は拒否（UsedSignature で revert）", replay.code !== 0 && /UsedSignature|revert|失敗/i.test(replay.out), replay.out.trim().split("\n").slice(-1)[0]);

    const rcptsT = recipientsOf(3, 2);
    const pT = await makePayload(rcptsT);
    const tampered = JSON.parse(JSON.stringify(pT));
    tampered.items[1].recipient = recipientsOf(1, 9)[0];
    const t = relay({ RPC_URL: FORK_URL, RELAYER_KEY_FILE: keyPath }, [save("tampered.json", tampered), "--dry-run"]);
    check("受取人をすり替えたペイロードは検証で拒否（exit 2、該当 items[1]）", t.code === 2 && /items\[1\].*署名者/.test(t.out));

    const mixed = await makePayload(recipientsOf(2, 3));
    const other = await makePayload(recipientsOf(1, 4), { signer: OTHER });
    mixed.items[1] = other.items[0];
    const m = relay({ RPC_URL: FORK_URL, RELAYER_KEY_FILE: keyPath }, [save("mixed.json", mixed), "--dry-run"]);
    check("別人の署名が 1 つ混ざると拒否", m.code === 2 && /items\[1\]/.test(m.out));

    const dupSig = await makePayload(recipientsOf(2, 5));
    dupSig.items[1] = { ...dupSig.items[0], recipient: dupSig.items[1].recipient };
    const d = relay({ RPC_URL: FORK_URL, RELAYER_KEY_FILE: keyPath }, [save("dupsig.json", dupSig), "--dry-run"]);
    check("署名の使い回し（受取人だけ変更）を拒否", d.code === 2);

    const dupRcpt = await makePayload([recipientsOf(1, 6)[0], recipientsOf(1, 6)[0]]);
    const dr = relay({ RPC_URL: FORK_URL, RELAYER_KEY_FILE: keyPath }, [save("duprcpt.json", dupRcpt), "--dry-run"]);
    check("受取人の重複を拒否（同じ内容 → 同じ署名として parse 段階で exit 1、または検証で exit 2）", dr.code !== 0 && /重複/.test(dr.out));

    const expired = await makePayload(recipientsOf(2, 7), { deadline: block.timestamp - 10n });
    const ex = relay({ RPC_URL: FORK_URL, RELAYER_KEY_FILE: keyPath }, [save("expired.json", expired), "--dry-run"]);
    check("署名の deadline 切れを拒否", ex.code === 2 && /deadline/.test(ex.out));

    const badChain = JSON.parse(JSON.stringify(await makePayload(recipientsOf(1, 8))));
    badChain.domain.chainId = 1;
    badChain.chainId = 1;
    const bc = relay({ RPC_URL: FORK_URL, RELAYER_KEY_FILE: keyPath }, [save("badchain.json", badChain), "--dry-run"]);
    check("chainId が 421018001 でないペイロードを拒否", bc.code === 2 && /chainId/.test(bc.out));

    const over = await makePayload(recipientsOf(MAX_BATCH_SIZE + 1, 10));
    const ov = relay({ RPC_URL: FORK_URL, RELAYER_KEY_FILE: keyPath }, [save("over.json", over), "--dry-run"]);
    check(`上限超過（${MAX_BATCH_SIZE + 1} 件）を拒否`, ov.code === 2 && /上限/.test(ov.out));

    const longBadge = { eventName: "E".repeat(200), category: "C".repeat(100), description: "D".repeat(1000) };
    const longMax = maxBatchFor((encodeBadgeData(longBadge).length - 2) / 2);
    const overLong = await makePayload(recipientsOf(longMax + 1, 11), { badgeOverride: longBadge });
    const ol = relay({ RPC_URL: FORK_URL, RELAYER_KEY_FILE: keyPath }, [save("overlong.json", overLong), "--dry-run"]);
    check(`内容が長いと上限が下がる（最大長の内容は ${longMax} 件まで）`, ol.code === 2 && /上限/.test(ol.out));

    // ---------------- 実測: 上限件数 ----------------
    {
      const n = maxBatchFor(288);
      const pn = await makePayload(recipientsOf(n, 20 + n));
      const o = path.join(tmp, `r${n}.json`);
      const s = relay({ RPC_URL: FORK_URL, RELAYER_KEY_FILE: keyPath }, [save(`b${n}.json`, pn), "--out", o]);
      check(`N=${n}（短い内容の動的上限）が 1 tx で通る`, s.code === 0);
      if (s.code === 0) {
        const r = JSON.parse(readFileSync(o, "utf8")) as { gasUsed: string };
        const g = BigInt(r.gasUsed);
        console.log(`N=${n} gasUsed=${g}（ブロック上限の ${(Number(g) / 100_000).toFixed(1)}%、予算 ${BATCH_GAS_BUDGET}）`);
        check(`N=${n} の実ガスが予算 7.5M 以内`, g <= BigInt(BATCH_GAS_BUDGET));
      } else console.log(s.out.slice(-600));
      // 絶対上限 20 件は、短い内容でも動的上限（18 件）を超えるのでリレイヤーが拒否する（実測では 8.07M で通るが、余裕を持たせた設計）
      const p20 = await makePayload(recipientsOf(MAX_BATCH_SIZE, 60));
      const r20 = relay({ RPC_URL: FORK_URL, RELAYER_KEY_FILE: keyPath }, [save("b20.json", p20), "--dry-run"]);
      check(`N=${MAX_BATCH_SIZE} は短い内容でも動的上限 ${n} を超えるため拒否`, r20.code === 2 && /上限/.test(r20.out));
    }

    // ---------------- 直接 EAS.multiAttest（ウォレット 1 回確認） ----------------
    const rcptsD = recipientsOf(6, 30);
    const issuerWallet = createWalletClient({ account: ISSUER, chain: testnetChain, transport: http(FORK_URL, { timeout: 240_000 }) });
    const { request } = await client.simulateContract({
      account: ISSUER,
      address: TESTNET_EAS_ADDRESS,
      abi: easAbi,
      functionName: "multiAttest",
      args: [[{ schema: BADGE_SCHEMA_UID, data: rcptsD.map((recipient) => ({ recipient, expirationTime: 0n, revocable: true, refUID: ZERO_BYTES32, data: encodeBadgeData(badge), value: 0n })) }]],
    });
    const txD = await issuerWallet.writeContract(request);
    const rcD = await client.waitForTransactionReceipt({ hash: txD });
    check("直接 multiAttest: 1 tx で 6 件", rcD.status === "success");
    const uD = extractAttestedUids(rcD.logs, rcptsD, TESTNET_EAS_ADDRESS);
    check("直接 multiAttest: UID を受取人ごとに取り出せ、attester = 発行者ウォレット", await (async () => {
      for (const u of uD) {
        if (!u.uid) return false;
        const att = await client.readContract({ address: TESTNET_EAS_ADDRESS, abi: easAbi, functionName: "getAttestation", args: [u.uid] });
        if (getAddress(att.attester) !== getAddress(ISSUER.address) || getAddress(att.recipient) !== u.recipient) return false;
      }
      return true;
    })(), `gas=${rcD.gasUsed}`);
  } finally {
    anvil.kill("SIGTERM");
    rmSync(tmp, { recursive: true, force: true });
  }
  console.log(failures === 0 ? "\nALL PASS" : `\n${failures} FAILED`);
  process.exit(failures === 0 ? 0 : 1);
}
main().catch((e) => {
  console.error(e);
  process.exit(1);
});
