/**
 * 署名済みペイロード（発行画面 / 閲覧画面の出力 JSON）を EIP712Proxy に送信するリレイヤー。
 *   - 発行ペイロード  → attestByDelegation
 *   - 取り消しペイロード → revokeByDelegation
 *
 *   RELAYER_KEY_FILE=/path/to/key RPC_URL=http://127.0.0.1:8545 npm run relay -- payload.json [--dry-run]
 *
 * - 秘密鍵は RELAYER_KEY_FILE で指定したファイルから読む（コード・引数・ログには出さない）。
 * - ローカル（127.0.0.1 / localhost）以外の RPC へは CONFIRM_REAL_BROADCAST=USER_APPROVED がないと送信しない。
 * - 送信前にシミュレーションし、nonce とガス価格はその場で取得する。
 * - --dry-run: 検証とシミュレーションのみで送信しない。
 */
import { readFileSync } from "node:fs";
import { createPublicClient, http } from "viem";
import { RPC_URLS, testnetChain } from "../src/chain";
import { parseAnyPayload } from "../src/eip712";
import { formatFee, isLocalRpc, submitAny, verifyAny } from "./relayCore";

async function main() {
  const args = process.argv.slice(2).filter((a) => a !== "--");
  const dryRun = args.includes("--dry-run");
  const file = args.find((a) => !a.startsWith("--"));
  if (!file) {
    console.error("使い方: RELAYER_KEY_FILE=<鍵ファイル> [RPC_URL=<rpc>] npm run relay -- <payload.json> [--dry-run]");
    process.exit(1);
  }
  const rpcUrl = process.env.RPC_URL ?? RPC_URLS[0];
  const parsed = parseAnyPayload(JSON.parse(readFileSync(file, "utf8")));
  const client = createPublicClient({ chain: testnetChain, transport: http(rpcUrl) });

  console.log(`RPC: ${rpcUrl}${isLocalRpc(rpcUrl) ? " (local)" : " (REMOTE)"}`);
  // 送信ガードは最初に判定する（--dry-run 以外で、ローカル以外の RPC は明示承認が必要）
  if (!dryRun) {
    if (!isLocalRpc(rpcUrl) && process.env.CONFIRM_REAL_BROADCAST !== "USER_APPROVED") {
      console.error("REFUSING: ローカル以外の RPC への送信には CONFIRM_REAL_BROADCAST=USER_APPROVED（ユーザーの明示承認）が必要です。");
      process.exit(3);
    }
  }
  console.log(`種別: ${parsed.kind === "attest" ? "発行（attestByDelegation）" : "取り消し（revokeByDelegation）"}`);
  const v = await verifyAny(parsed, client);
  console.log(`署名者（復元）: ${v.signer}`);
  if (parsed.kind === "attest") {
    const m = parsed.payload.message;
    console.log(`発行者（message.attester）: ${m.attester}`);
    console.log(`受取（message.recipient）: ${m.recipient}`);
    console.log(`expirationTime: ${m.expirationTime}  deadline: ${m.deadline}`);
  } else {
    const m = parsed.payload.message;
    console.log(`取り消し者（message.revoker）: ${m.revoker}`);
    console.log(`対象 UID: ${m.uid}`);
    console.log(`deadline: ${m.deadline}`);
  }
  console.log(`domainSeparator local=${v.digestDomainSeparator} onchain=${v.onchainDomainSeparator}`);
  if (v.errors.length) {
    console.error("検証エラー:\n- " + v.errors.join("\n- "));
    process.exit(2);
  }
  console.log("検証 OK");

  if (dryRun) {
    console.log("--dry-run: 送信しません。");
    return;
  }
  const keyFile = process.env.RELAYER_KEY_FILE;
  if (!keyFile) {
    console.error("RELAYER_KEY_FILE（リレイヤーの秘密鍵ファイルのパス）を指定してください。");
    process.exit(1);
  }
  const r = await submitAny(parsed, { rpcUrl, keyFile });
  console.log("--- 送信結果 ---");
  console.log(`tx: ${r.txHash}`);
  console.log(`attestation UID: ${r.uid}`);
  console.log(`${r.kind === "attest" ? "発行者（proxy.getAttester）" : "取り消し者"}: ${r.issuer}`);
  if (r.recipient) console.log(`受取: ${r.recipient}`);
  console.log(`リレイヤー（tx 送信者）: ${r.relayer}`);
  console.log(`block: ${r.blockNumber}`);
  console.log(`gas: ${r.gasUsed} / gasPrice ${r.effectiveGasPrice} wei / ガス代 ${formatFee(r.feeWei)}`);
}

main().catch((e) => {
  console.error(`エラー: ${(e as Error).message}`);
  process.exit(1);
});
