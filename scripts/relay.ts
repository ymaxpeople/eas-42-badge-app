/**
 * 署名済みペイロード（発行画面 / 閲覧画面の出力 JSON）を EIP712Proxy に送信するリレイヤー。
 *   - 発行ペイロード       → attestByDelegation
 *   - まとめて発行ペイロード → multiAttestByDelegation（N 件を 1 トランザクション）
 *   - 取り消しペイロード    → revokeByDelegation
 *
 *   RELAYER_KEY_FILE=/path/to/key RPC_URL=<rpc> npm run relay -- payload.json [--dry-run] [--max-fee 0.05] [--out result.json]
 *
 * - 対応ネットワークはペイロードの domain.chainId で決まる:
 *     421018    = 42 Chain メインネット（通貨 42、既定 RPC https://evm.infinitedrive.xyz）
 *     421018001 = 42 Chain テストネット（通貨 TEST42、既定 RPC https://evm-rpc-testnet.infinitedrive.xyz）
 *   それ以外の chainId は拒否する。RPC_URL を省略すると、ペイロードのネットワークの既定 RPC を使う。
 * - 秘密鍵は RELAYER_KEY_FILE で指定したファイルから読む（コード・引数・ログには出さない）。
 *   テストネット（ローカル以外）で未指定のときの既定は /home/box/secrets/eas-42-relayer.key（リレイヤー専用ウォレット）。
 *   メインネットでは既定の鍵ファイルへフォールバックしない（送信時は RELAYER_KEY_FILE が必須）。
 * - ローカル（127.0.0.1 / localhost）以外の RPC へは CONFIRM_REAL_BROADCAST=USER_APPROVED がないと送信しない。
 * - RPC の chainId がペイロードの chainId と一致しない場合（メインネットとテストネットの取り違えなど）は検証で拒否する。
 *   送信前にシミュレーションし、nonce とガス価格はその場で取得する。
 * - --dry-run: 検証とシミュレーション（ガス見積もり）のみで送信しない（鍵も読まない）。
 * - --max-fee <42|TEST42>: 1 tx のガス代の上限（既定 0.05）。
 * - --out <file>: 結果（tx・UID など）を JSON で保存する。
 */
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { createPublicClient, http } from "viem";
import { parseAnyPayload } from "../src/eip712";
import {
  estimateDryRunGas,
  formatFee,
  isLocalRpc,
  loadKeyFromFile,
  MAX_FEE_TEST42,
  relayNetworkForChainId,
  resolveRelayerKeyFile,
  submitAny,
  submitBatchPayload,
  unsupportedChainIdMessage,
  verifyAny,
} from "./relayCore";

export const DEFAULT_TESTNET_RELAYER_KEY_FILE = "/home/box/secrets/eas-42-relayer.key";

function optValue(args: string[], name: string): string | undefined {
  const i = args.indexOf(name);
  return i >= 0 ? args[i + 1] : undefined;
}

async function main() {
  const args = process.argv.slice(2).filter((a) => a !== "--");
  const dryRun = args.includes("--dry-run");
  const maxFeeArg = optValue(args, "--max-fee");
  const outFile = optValue(args, "--out");
  const valueArgs = new Set([maxFeeArg, outFile].filter(Boolean) as string[]);
  const file = args.find((a) => !a.startsWith("--") && !valueArgs.has(a));
  if (!file) {
    console.error("使い方: [RELAYER_KEY_FILE=<鍵ファイル>] [RPC_URL=<rpc>] npm run relay -- <payload.json> [--dry-run] [--max-fee <上限>] [--out <result.json>]");
    process.exit(1);
  }
  const maxFee = maxFeeArg !== undefined ? Number(maxFeeArg) : MAX_FEE_TEST42;
  if (!Number.isFinite(maxFee) || maxFee <= 0) {
    console.error("--max-fee は正の数で指定してください。");
    process.exit(1);
  }
  const parsed = parseAnyPayload(JSON.parse(readFileSync(file, "utf8")));
  const payloadChainId = parsed.payload.domain.chainId;
  const net = relayNetworkForChainId(payloadChainId);
  if (!net) {
    console.error(`エラー: ${unsupportedChainIdMessage(payloadChainId)}`);
    process.exit(2);
  }
  const rpcUrl = process.env.RPC_URL ?? net.defaultRpcUrl;
  const client = createPublicClient({ chain: net.chain, transport: http(rpcUrl, { timeout: 120_000 }) });

  console.log(`RPC: ${rpcUrl}${isLocalRpc(rpcUrl) ? " (local)" : " (REMOTE)"}`);
  console.log(`ネットワーク: ${net.label}（chainId ${net.chainId}、通貨 ${net.nativeSymbol}、EIP712Proxy ${net.eip712ProxyAddress}）`);
  // 送信ガードは最初に判定する（--dry-run 以外で、ローカル以外の RPC は明示承認が必要）
  if (!dryRun) {
    if (!isLocalRpc(rpcUrl) && process.env.CONFIRM_REAL_BROADCAST !== "USER_APPROVED") {
      console.error("REFUSING: ローカル以外の RPC への送信には CONFIRM_REAL_BROADCAST=USER_APPROVED（ユーザーの明示承認）が必要です。");
      process.exit(3);
    }
  }
  console.log(`種別: ${parsed.kind === "attest" ? "発行（attestByDelegation）" : parsed.kind === "attest-batch" ? `まとめて発行（multiAttestByDelegation, ${parsed.payload.items.length} 件）` : "取り消し（revokeByDelegation）"}`);
  const v = await verifyAny(parsed, client);
  console.log(`署名者（復元）: ${v.signer}`);
  if (parsed.kind === "attest") {
    const m = parsed.payload.message;
    console.log(`発行者（message.attester）: ${m.attester}`);
    console.log(`受取（message.recipient）: ${m.recipient}`);
    console.log(`expirationTime: ${m.expirationTime}  deadline: ${m.deadline}`);
  } else if (parsed.kind === "attest-batch") {
    const p = parsed.payload;
    console.log(`発行者（attester）: ${p.attester}`);
    console.log(`件数: ${p.items.length}（各件に署名 1 つ。すべて同じ attester の署名であることを検証済み）  deadline: ${p.deadline}`);
    p.items.forEach((it, i) => console.log(`  [${i + 1}] ${it.recipient}  expirationTime=${it.expirationTime}`));
  } else {
    const m = parsed.payload.message;
    console.log(`取り消し者（message.revoker）: ${m.revoker}`);
    console.log(`対象 UID: ${m.uid}`);
    console.log(`deadline: ${m.deadline}`);
  }
  console.log(`domainSeparator local=${v.digestDomainSeparator} onchain=${v.onchainDomainSeparator}`);
  for (const w of v.warnings) console.warn(`警告: ${w}`);
  if (v.errors.length) {
    console.error("検証エラー:\n- " + v.errors.join("\n- "));
    process.exit(2);
  }
  console.log("検証 OK");

  if (dryRun) {
    // シミュレーションのみ（鍵は読まない）。発行・まとめて発行・取り消しのいずれもガス見積もりを表示する。
    try {
      const gas = await estimateDryRunGas(parsed, client);
      const price = await client.getGasPrice();
      console.log(`シミュレーション OK: 見積もりガス ${gas}（約 ${formatFee(gas * price, net.nativeSymbol)}、ガス価格 ${price} wei）`);
    } catch (e) {
      console.error(`シミュレーション失敗: ${(e as Error).message.split("\n")[0]}`);
      process.exit(2);
    }
    console.log("--dry-run: 送信しません。");
    return;
  }
  const keyFile = resolveRelayerKeyFile({
    chainId: net.chainId,
    rpcUrl,
    envKeyFile: process.env.RELAYER_KEY_FILE,
    defaultTestnetKeyFile: DEFAULT_TESTNET_RELAYER_KEY_FILE,
    defaultTestnetKeyExists: existsSync(DEFAULT_TESTNET_RELAYER_KEY_FILE),
  });
  if (!keyFile) {
    console.error(
      net.network === "mainnet"
        ? "RELAYER_KEY_FILE（リレイヤーの秘密鍵ファイルのパス）を指定してください（メインネットでは既定の鍵ファイルを使いません）。"
        : "RELAYER_KEY_FILE（リレイヤーの秘密鍵ファイルのパス）を指定してください。",
    );
    process.exit(1);
  }
  console.log(`リレイヤー鍵ファイル: ${keyFile}（アドレス ${loadKeyFromFile(keyFile).address}）`);

  if (parsed.kind === "attest-batch") {
    const r = await submitBatchPayload(parsed.payload, { rpcUrl, keyFile, maxFee });
    console.log("--- 送信結果 ---");
    console.log(`tx: ${r.txHash}`);
    console.log(`発行者（proxy.getAttester）: ${r.attester}`);
    console.log(`リレイヤー（tx 送信者）: ${r.relayer}`);
    r.items.forEach((it, i) => console.log(`  [${i + 1}] ${it.recipient}  UID ${it.uid}  発行者 ${it.issuer}`));
    console.log(`block: ${r.blockNumber}`);
    console.log(`gas: ${r.gasUsed} / gasPrice ${r.effectiveGasPrice} wei / ガス代 ${formatFee(r.feeWei, net.nativeSymbol)}（1 件あたり約 ${r.gasUsed / BigInt(r.items.length)} gas）`);
    if (outFile) writeFileSync(outFile, JSON.stringify(r, (_k, x) => (typeof x === "bigint" ? x.toString() : x), 2));
    return;
  }
  const r = await submitAny(parsed, { rpcUrl, keyFile, maxFee });
  console.log("--- 送信結果 ---");
  console.log(`tx: ${r.txHash}`);
  console.log(`attestation UID: ${r.uid}`);
  console.log(`${r.kind === "attest" ? "発行者（proxy.getAttester）" : "取り消し者"}: ${r.issuer}`);
  if (r.recipient) console.log(`受取: ${r.recipient}`);
  console.log(`リレイヤー（tx 送信者）: ${r.relayer}`);
  console.log(`block: ${r.blockNumber}`);
  console.log(`gas: ${r.gasUsed} / gasPrice ${r.effectiveGasPrice} wei / ガス代 ${formatFee(r.feeWei, net.nativeSymbol)}`);
  if (outFile) writeFileSync(outFile, JSON.stringify(r, (_k, x) => (typeof x === "bigint" ? x.toString() : x), 2));
}

main().catch((e) => {
  console.error("エラー:", (e as Error).message);
  process.exit(1);
});
