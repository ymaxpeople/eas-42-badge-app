/**
 * anvil で 42 テストネットをフォークし、直接発行（EAS.attest）と肩代わり発行（EIP712Proxy.attestByDelegation）を試す。
 * 送信先は 127.0.0.1 の anvil のみ。実テストネットへは何も送らない。
 * 使う鍵は anvil の公開テスト用アカウント（#1, #2, #3）で、秘密情報ではない。
 */
import { spawn, execFileSync } from "node:child_process";
import { mkdtempSync, writeFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import {
  createPublicClient,
  createWalletClient,
  formatEther,
  http,
  type Address,
  type Hex,
} from "viem";
import { anvilAccount } from "./anvilAccounts";
import { easAbi } from "../src/abi";
import { loadBadges } from "../src/badges";
import {
  BADGE_SCHEMA_UID,
  EAS_ADDRESS,
  EIP712_PROXY_ADDRESS,
  RPC_URLS,
  testnetChain,
} from "../src/chain";
import { ZERO_BYTES32, buildPayload, parsePayload, proxyAttestTypedData } from "../src/eip712";
import { readProxyDomain } from "../src/proxyDomain";
import { encodeBadgeData } from "../src/schema";

const PORT = 18547;
const FORK_URL = `http://127.0.0.1:${PORT}`;

// anvil のデフォルト mnemonic のアカウント（公開されているテスト用の値）
const ISSUER = anvilAccount(1);
const RELAYER = anvilAccount(2);
const RECIPIENT = anvilAccount(3).address;
const RECIPIENT2 = "0x000000000000000000000000000000000000dEaD" as Address;

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
let failures = 0;
function check(name: string, cond: boolean, detail = "") {
  console.log(`${cond ? "PASS" : "FAIL"}  ${name}${detail ? "  " + detail : ""}`);
  if (!cond) failures++;
}

async function waitRpc() {
  for (let i = 0; i < 240; i++) {
    try {
      const r = await fetch(FORK_URL, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "eth_chainId", params: [] }),
      });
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
  const anvil = spawn("anvil", ["--fork-url", RPC_URLS[0], "--port", String(PORT), "--silent"], {
    stdio: ["ignore", "pipe", "pipe"],
  });
  const tmp = mkdtempSync(path.join(tmpdir(), "eas-relay-"));
  try {
    await waitRpc();
    const client = createPublicClient({ chain: testnetChain, transport: http(FORK_URL) });
    const forkBlock = await client.getBlockNumber();
    console.log(`fork block: ${forkBlock}, chainId: ${await client.getChainId()}`);
    check("fork chainId = 421018001", (await client.getChainId()) === 421018001);

    for (const a of [ISSUER.address, RELAYER.address]) {
      await client.request({ method: "anvil_setBalance" as never, params: [a, "0x" + (10n ** 18n).toString(16)] as never });
    }

    const pd = await readProxyDomain(client);
    console.log("proxy domain:", pd.domain, "sep:", pd.onchainDomainSeparator);
    check("proxy typehash 一致", pd.typeHashMatches);

    // ---------------- Mode A: 直接発行 ----------------
    const issuerWallet = createWalletClient({ account: ISSUER, chain: testnetChain, transport: http(FORK_URL) });
    const badgeA = { eventName: "Fork Direct Event", category: "attendance", description: "direct attest on anvil fork" };
    const { request } = await client.simulateContract({
      account: ISSUER,
      address: EAS_ADDRESS,
      abi: easAbi,
      functionName: "attest",
      args: [
        {
          schema: BADGE_SCHEMA_UID,
          data: { recipient: RECIPIENT, expirationTime: 0n, revocable: true, refUID: ZERO_BYTES32, data: encodeBadgeData(badgeA), value: 0n },
        },
      ],
    });
    const txA = await issuerWallet.writeContract(request);
    const rcA = await client.waitForTransactionReceipt({ hash: txA });
    const logA = rcA.logs.find((l) => l.address.toLowerCase() === EAS_ADDRESS.toLowerCase());
    const uidA = logA?.data as Hex;
    console.log(`\n[Mode A] tx=${txA} uid=${uidA} gas=${rcA.gasUsed} fee=${formatEther(rcA.gasUsed * rcA.effectiveGasPrice)} TEST42`);
    check("Mode A: tx 成功", rcA.status === "success");
    const attA = await client.readContract({ address: EAS_ADDRESS, abi: easAbi, functionName: "getAttestation", args: [uidA] });
    check("Mode A: attester = 発行者ウォレット", attA.attester.toLowerCase() === ISSUER.address.toLowerCase());
    check("Mode A: recipient 一致", attA.recipient.toLowerCase() === RECIPIENT.toLowerCase());

    // ---------------- Mode B: 署名のみ → リレイヤー CLI ----------------
    const block = await client.getBlock();
    const badgeB = { eventName: "Fork Delegated Event", category: "speaker", description: "delegated attest on anvil fork" };
    const message = {
      attester: ISSUER.address,
      schema: BADGE_SCHEMA_UID,
      recipient: RECIPIENT2,
      expirationTime: 0n,
      revocable: true,
      refUID: ZERO_BYTES32,
      data: encodeBadgeData(badgeB),
      value: 0n,
      deadline: block.timestamp + 86_400n,
    };
    const signature = await ISSUER.signTypedData(proxyAttestTypedData(pd.domain, message));
    const payload = buildPayload({ domain: pd.domain, message, signature, badge: badgeB });
    const payloadPath = path.join(tmp, "payload.json");
    writeFileSync(payloadPath, JSON.stringify(payload, null, 2));
    // 画面の出力を JSON として読み直せることを確認
    parsePayload(JSON.parse(JSON.stringify(payload)));

    const keyPath = path.join(tmp, "relayer.key");
    // anvil の公開テスト鍵 #2 をファイルに書く（テスト用、秘密ではない）
    const pk = RELAYER.getHdKey().privateKey;
    if (!pk) throw new Error("テスト用鍵を導出できません");
    const relayerKeyHex = "0x" + Buffer.from(pk).toString("hex");
    writeFileSync(keyPath, relayerKeyHex + "\n", { mode: 0o600 });

    const root = path.resolve(import.meta.dirname, "..");
    const relay = (extraEnv: Record<string, string>, args: string[]) => {
      try {
        const out = execFileSync("npx", ["tsx", "scripts/relay.ts", ...args], {
          cwd: root,
          env: { ...process.env, ...extraEnv },
          encoding: "utf8",
          stdio: ["ignore", "pipe", "pipe"],
        });
        return { code: 0, out };
      } catch (e) {
        const err = e as { status?: number; stdout?: string; stderr?: string };
        return { code: err.status ?? 1, out: `${err.stdout ?? ""}${err.stderr ?? ""}` };
      }
    };

    const dry = relay({ RPC_URL: FORK_URL }, [payloadPath, "--dry-run"]);
    console.log("\n[relay --dry-run]\n" + dry.out.trim());
    check("relay --dry-run 成功", dry.code === 0 && /検証 OK/.test(dry.out));

    const remote = relay({ RPC_URL: RPC_URLS[0], RELAYER_KEY_FILE: keyPath }, [payloadPath]);
    check("relay: リモート RPC は承認なしで拒否", remote.code === 3 && /REFUSING/.test(remote.out));

    const issuerBefore = await client.getBalance({ address: ISSUER.address });
    const relayerBefore = await client.getBalance({ address: RELAYER.address });
    const sent = relay({ RPC_URL: FORK_URL, RELAYER_KEY_FILE: keyPath }, [payloadPath]);
    console.log("\n[relay 送信（fork）]\n" + sent.out.trim());
    check("relay 送信成功（fork）", sent.code === 0 && /送信結果/.test(sent.out));
    check("relay 出力に鍵が含まれない", !sent.out.toLowerCase().includes(relayerKeyHex.slice(2, 40)));
    const uidB = (sent.out.match(/attestation UID: (0x[0-9a-fA-F]{64})/)?.[1] ?? null) as Hex | null;
    const issuerAfter = await client.getBalance({ address: ISSUER.address });
    const relayerAfter = await client.getBalance({ address: RELAYER.address });
    check("発行者の残高は減らない（ガスはリレイヤー負担）", issuerBefore === issuerAfter, `${formatEther(issuerBefore)} -> ${formatEther(issuerAfter)}`);
    check("リレイヤーの残高が減る", relayerAfter < relayerBefore, `${formatEther(relayerBefore)} -> ${formatEther(relayerAfter)}`);

    if (uidB) {
      const attB = await client.readContract({ address: EAS_ADDRESS, abi: easAbi, functionName: "getAttestation", args: [uidB] });
      check("Mode B: EAS 上の attester = EIP712Proxy", attB.attester.toLowerCase() === EIP712_PROXY_ADDRESS.toLowerCase());
    }

    // 同じ署名の再利用は拒否される（UsedSignature）
    const replay = relay({ RPC_URL: FORK_URL, RELAYER_KEY_FILE: keyPath }, [payloadPath]);
    check("同じ署名の再送は拒否（UsedSignature）", replay.code !== 0, /UsedSignature|0xcce9a824/.test(replay.out) ? "UsedSignature" : "(エラー内容不明)");

    // 期限切れの署名
    const expiredMsg = { ...message, recipient: RECIPIENT, deadline: block.timestamp - 10n };
    const expiredSig = await ISSUER.signTypedData(proxyAttestTypedData(pd.domain, expiredMsg));
    const expiredPath = path.join(tmp, "expired.json");
    writeFileSync(expiredPath, JSON.stringify(buildPayload({ domain: pd.domain, message: expiredMsg, signature: expiredSig })));
    const expired = relay({ RPC_URL: FORK_URL, RELAYER_KEY_FILE: keyPath }, [expiredPath]);
    check("期限切れ deadline は検証で拒否", expired.code === 2 && /有効期限/.test(expired.out));

    // 改ざん（recipient 変更）
    const tampered = JSON.parse(JSON.stringify(payload));
    tampered.message.recipient = RECIPIENT;
    const tamperedPath = path.join(tmp, "tampered.json");
    writeFileSync(tamperedPath, JSON.stringify(tampered));
    const tamp = relay({ RPC_URL: FORK_URL, RELAYER_KEY_FILE: keyPath }, [tamperedPath]);
    check("改ざんペイロードは検証で拒否", tamp.code === 2 && /一致しません/.test(tamp.out));

    // ---------------- 閲覧ロジック（RPC 経路: anvil は Blockscout を持たない） ----------------
    console.log("\n[閲覧ロジック]");
    const v1 = await loadBadges(RECIPIENT, client, "rpc");
    const b1 = v1.badges.find((b) => b.uid.toLowerCase() === uidA.toLowerCase());
    check("閲覧: 直接発行バッジが一覧に出る", !!b1);
    check("閲覧: 直接発行の発行者 = 発行者ウォレット", b1?.issuer.toLowerCase() === ISSUER.address.toLowerCase());
    check("閲覧: 直接発行のデコード", JSON.stringify(b1?.data) === JSON.stringify(badgeA));

    const v2 = await loadBadges(RECIPIENT2, client, "rpc");
    const b2 = v2.badges.find((b) => uidB && b.uid.toLowerCase() === uidB.toLowerCase());
    check("閲覧: 肩代わりバッジが一覧に出る", !!b2);
    check("閲覧: 肩代わりは delegatedViaProxy=true", b2?.delegatedViaProxy === true);
    check("閲覧: 肩代わりの発行者 = proxy.getAttester = 署名者", b2?.issuer.toLowerCase() === ISSUER.address.toLowerCase(), `issuer=${b2?.issuer}`);
    check("閲覧: 肩代わりのデコード", JSON.stringify(b2?.data) === JSON.stringify(badgeB));

    // 既存（実テストネット）のアテステーションもフォーク上で見える
    const v3 = await loadBadges("0x598d7dF0dD3aDe8c045376755B4CDbC6Ec10B9Db", client, "rpc");
    check(
      "閲覧: 実テストネットの肩代わり UID 0x99c8… がフォーク上でも見える",
      v3.badges.some((b) => b.uid.toLowerCase() === "0x99c860113d4fb690d326f5e3c905041a02e6e8eaaa7ea0a7681b4e7529dc4112"),
    );
  } finally {
    anvil.kill("SIGTERM");
    rmSync(tmp, { recursive: true, force: true });
  }
  console.log(`\n${failures === 0 ? "ALL PASS" : `${failures} FAILED`}`);
  process.exit(failures === 0 ? 0 : 1);
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
