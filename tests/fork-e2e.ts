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
import { easAbi, proxyAbi } from "../src/abi";
import { loadBadges } from "../src/badges";
import {
  BADGE_SCHEMA_UID,
  TESTNET_EAS_ADDRESS,
  TESTNET_EIP712_PROXY_ADDRESS,
  TESTNET_RPC_URLS,
  testnetChain,
} from "../src/chain";
import {
  ZERO_BYTES32,
  buildPayload,
  buildRevokePayload,
  parsePayload,
  proxyAttestTypedData,
  proxyRevokeTypedData,
} from "../src/eip712";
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
  const anvil = spawn("anvil", ["--fork-url", TESTNET_RPC_URLS[0], "--port", String(PORT), "--silent"], {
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
      address: TESTNET_EAS_ADDRESS,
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
    const logA = rcA.logs.find((l) => l.address.toLowerCase() === TESTNET_EAS_ADDRESS.toLowerCase());
    const uidA = logA?.data as Hex;
    console.log(`\n[Mode A] tx=${txA} uid=${uidA} gas=${rcA.gasUsed} fee=${formatEther(rcA.gasUsed * rcA.effectiveGasPrice)} TEST42`);
    check("Mode A: tx 成功", rcA.status === "success");
    const attA = await client.readContract({ address: TESTNET_EAS_ADDRESS, abi: easAbi, functionName: "getAttestation", args: [uidA] });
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

    const remote = relay({ RPC_URL: TESTNET_RPC_URLS[0], RELAYER_KEY_FILE: keyPath }, [payloadPath]);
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
      const attB = await client.readContract({ address: TESTNET_EAS_ADDRESS, abi: easAbi, functionName: "getAttestation", args: [uidB] });
      check("Mode B: EAS 上の attester = EIP712Proxy", attB.attester.toLowerCase() === TESTNET_EIP712_PROXY_ADDRESS.toLowerCase());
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

    // ---------------- 有効期限 ----------------
    console.log("\n[有効期限]");
    const badgeE = { eventName: "Fork Expiring Event", category: "expiry", description: "expires soon (anvil fork)" };
    const tsNow = (await client.getBlock()).timestamp;
    const expAt = tsNow + 120n;
    const attestExp = async (exp: bigint) =>
      client.simulateContract({
        account: ISSUER,
        address: TESTNET_EAS_ADDRESS,
        abi: easAbi,
        functionName: "attest",
        args: [{ schema: BADGE_SCHEMA_UID, data: { recipient: RECIPIENT, expirationTime: exp, revocable: true, refUID: ZERO_BYTES32, data: encodeBadgeData(badgeE), value: 0n } }],
      });
    let pastRejected = false;
    try {
      await attestExp(tsNow - 5n);
    } catch {
      pastRejected = true;
    }
    check("EAS は過去の expirationTime を拒否する（シミュレーション）", pastRejected);
    const simE = await attestExp(expAt);
    const txE = await issuerWallet.writeContract(simE.request);
    const rcE = await client.waitForTransactionReceipt({ hash: txE });
    const uidE = rcE.logs.find((l) => l.address.toLowerCase() === TESTNET_EAS_ADDRESS.toLowerCase())?.data as Hex;
    const chainNow = (await client.getBlock()).timestamp;
    const v4a = await loadBadges(RECIPIENT, client, "rpc", Number(chainNow));
    const eA = v4a.badges.find((b) => b.uid.toLowerCase() === uidE.toLowerCase());
    check("期限前は status=valid", eA?.status === "valid" && eA.expirationTime === expAt, `exp=${eA?.expirationTime}`);
    const v4b = await loadBadges(RECIPIENT, client, "rpc", Number(expAt) + 1);
    const eB = v4b.badges.find((b) => b.uid.toLowerCase() === uidE.toLowerCase());
    check("期限後は status=expired", eB?.status === "expired");
    // チェーン時刻を進めて、EAS 側でも期限切れの後に取り消し可能か（期限切れでも revoke 可）を確認
    await client.request({ method: "evm_increaseTime" as never, params: [200] as never });
    await client.request({ method: "evm_mine" as never, params: [] as never });
    const chainLater = (await client.getBlock()).timestamp;
    check("チェーン時刻が期限を過ぎた", chainLater > expAt, `${chainLater} > ${expAt}`);
    const v4c = await loadBadges(RECIPIENT, client, "rpc", Number(chainLater));
    check("チェーン時刻基準でも expired", v4c.badges.find((b) => b.uid.toLowerCase() === uidE.toLowerCase())?.status === "expired");

    // 肩代わり発行 + 期限（リレイヤー経由）
    const blockX = await client.getBlock();
    const msgX = { ...message, recipient: RECIPIENT, expirationTime: blockX.timestamp + 600n, deadline: blockX.timestamp + 86_400n, data: encodeBadgeData({ eventName: "Fork Delegated Expiring", category: "expiry", description: "delegated with expiry" }) };
    const sigX = await ISSUER.signTypedData(proxyAttestTypedData(pd.domain, msgX));
    const pathX = path.join(tmp, "payload-exp.json");
    writeFileSync(pathX, JSON.stringify(buildPayload({ domain: pd.domain, message: msgX, signature: sigX })));
    const sentX = relay({ RPC_URL: FORK_URL, RELAYER_KEY_FILE: keyPath }, [pathX]);
    check("肩代わり発行（期限つき）がリレイヤーで成功", sentX.code === 0, "");
    const uidX = (sentX.out.match(/attestation UID: (0x[0-9a-fA-F]{64})/)?.[1] ?? null) as Hex | null;
    if (uidX) {
      const aX = await client.readContract({ address: TESTNET_EAS_ADDRESS, abi: easAbi, functionName: "getAttestation", args: [uidX] });
      check("EAS に expirationTime が記録されている", aX.expirationTime === msgX.expirationTime);
    }
    // 過去の expirationTime を署名したペイロードは送信前検証で拒否
    const blockY = await client.getBlock();
    const msgY = { ...message, recipient: RECIPIENT, expirationTime: blockY.timestamp - 10n, deadline: blockY.timestamp + 3600n };
    const sigY = await ISSUER.signTypedData(proxyAttestTypedData(pd.domain, msgY));
    const pathY = path.join(tmp, "payload-pastexp.json");
    writeFileSync(pathY, JSON.stringify(buildPayload({ domain: pd.domain, message: msgY, signature: sigY })));
    const rejY = relay({ RPC_URL: FORK_URL, RELAYER_KEY_FILE: keyPath }, [pathY]);
    check("過去の expirationTime のペイロードは検証で拒否", rejY.code === 2 && /expirationTime/.test(rejY.out));

    // ---------------- 取り消し ----------------
    console.log("\n[取り消し]");
    const unauthorized = async (acct: typeof RELAYER, uid: Hex) => {
      try {
        await client.simulateContract({ account: acct, address: TESTNET_EAS_ADDRESS, abi: easAbi, functionName: "revoke", args: [{ schema: BADGE_SCHEMA_UID, data: { uid, value: 0n } }] });
        return false;
      } catch {
        return true;
      }
    };
    check("直接取り消し: 発行者以外は拒否（AccessDenied）", await unauthorized(RELAYER, uidA));
    if (uidB) check("肩代わり発行の UID は発行者本人でも EAS.revoke では取り消せない（attester=proxy）", await unauthorized(ISSUER, uidB));

    const simR = await client.simulateContract({ account: ISSUER, address: TESTNET_EAS_ADDRESS, abi: easAbi, functionName: "revoke", args: [{ schema: BADGE_SCHEMA_UID, data: { uid: uidA, value: 0n } }] });
    const txR = await issuerWallet.writeContract(simR.request);
    const rcR = await client.waitForTransactionReceipt({ hash: txR });
    check("直接取り消し（EAS.revoke）成功", rcR.status === "success", `gas=${rcR.gasUsed}`);
    const attA2 = await client.readContract({ address: TESTNET_EAS_ADDRESS, abi: easAbi, functionName: "getAttestation", args: [uidA] });
    check("revocationTime が記録された", attA2.revocationTime !== 0n);
    const vR = await loadBadges(RECIPIENT, client, "rpc");
    check("閲覧: 取り消し済みの status=revoked", vR.badges.find((b) => b.uid.toLowerCase() === uidA.toLowerCase())?.status === "revoked");
    check("二重取り消しは拒否", await unauthorized(ISSUER, uidA));

    if (uidB) {
      const mkRevoke = async (signer: typeof ISSUER, uid: Hex, deadlineDelta: bigint, file: string) => {
        const blk = await client.getBlock();
        const m = { revoker: signer.address, schema: BADGE_SCHEMA_UID, uid, value: 0n, deadline: blk.timestamp + deadlineDelta };
        const sg = await signer.signTypedData(proxyRevokeTypedData(pd.domain, m));
        const p2 = path.join(tmp, file);
        writeFileSync(p2, JSON.stringify(buildRevokePayload({ domain: pd.domain, message: m, signature: sg })));
        return p2;
      };
      // 元の発行者以外（RELAYER）が署名した取り消しは検証で拒否
      const badP = await mkRevoke(RELAYER, uidB, 3600n, "revoke-wrong-signer.json");
      const badR = relay({ RPC_URL: FORK_URL, RELAYER_KEY_FILE: keyPath }, [badP, "--dry-run"]);
      check("元の発行者以外の署名による取り消しは検証で拒否", badR.code === 2 && /元の発行者/.test(badR.out));
      // 期限切れの署名
      const expP = await mkRevoke(ISSUER, uidB, -5n, "revoke-expired.json");
      const expR = relay({ RPC_URL: FORK_URL, RELAYER_KEY_FILE: keyPath }, [expP, "--dry-run"]);
      check("期限切れの取り消し署名は検証で拒否", expR.code === 2 && /有効期限/.test(expR.out));
      // 正しい取り消し
      const okP = await mkRevoke(ISSUER, uidB, 3600n, "revoke-ok.json");
      const dryR = relay({ RPC_URL: FORK_URL }, [okP, "--dry-run"]);
      check("取り消しペイロード --dry-run 成功", dryR.code === 0 && /取り消し/.test(dryR.out) && /検証 OK/.test(dryR.out));
      const remoteR = relay({ RPC_URL: TESTNET_RPC_URLS[0], RELAYER_KEY_FILE: keyPath }, [okP]);
      check("取り消し: リモート RPC は承認なしで拒否", remoteR.code === 3 && /REFUSING/.test(remoteR.out));
      const issuerBal0 = await client.getBalance({ address: ISSUER.address });
      const sentR = relay({ RPC_URL: FORK_URL, RELAYER_KEY_FILE: keyPath }, [okP]);
      console.log("\n[relay 取り消し送信（fork）]\n" + sentR.out.trim().split("\n").slice(-8).join("\n"));
      check("肩代わり取り消し（revokeByDelegation）成功", sentR.code === 0 && /送信結果/.test(sentR.out));
      check("取り消し出力に鍵が含まれない", !sentR.out.toLowerCase().includes(relayerKeyHex.slice(2, 40)));
      check("発行者の残高は減らない（取り消しのガスもリレイヤー負担）", issuerBal0 === (await client.getBalance({ address: ISSUER.address })));
      const attB2 = await client.readContract({ address: TESTNET_EAS_ADDRESS, abi: easAbi, functionName: "getAttestation", args: [uidB] });
      check("肩代わり発行の revocationTime が記録された", attB2.revocationTime !== 0n);
      const vB = await loadBadges(RECIPIENT2, client, "rpc");
      const bB = vB.badges.find((b) => b.uid.toLowerCase() === uidB.toLowerCase());
      check("閲覧: 肩代わり発行の取り消し済み status=revoked・発行者は署名者", bB?.status === "revoked" && bB.issuer.toLowerCase() === ISSUER.address.toLowerCase());
      // 再送は検証で拒否（すでに取り消し済み）
      const again = relay({ RPC_URL: FORK_URL, RELAYER_KEY_FILE: keyPath }, [okP]);
      check("同じ取り消しの再送は検証で拒否（取り消し済み）", again.code === 2 && /すでに取り消し済み/.test(again.out));
      // proxy の元発行者記録は変わらない
      const orig = await client.readContract({ address: TESTNET_EIP712_PROXY_ADDRESS, abi: proxyAbi, functionName: "getAttester", args: [uidB] });
      check("proxy.getAttester は元の署名者のまま", orig.toLowerCase() === ISSUER.address.toLowerCase());
    }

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
