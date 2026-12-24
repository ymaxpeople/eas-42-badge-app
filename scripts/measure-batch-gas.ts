/**
 * まとめて発行のガス実測（anvil フォーク専用。実チェーンには何も送らない）。
 * ブロックガス上限 10,000,000（実チェーンと同じ）で、件数 × データ長ごとに multiAttestByDelegation を eth_estimateGas する。
 *   anvil --fork-url <rpc> --port 18549 --gas-limit 10000000 --silent &
 *   npx tsx scripts/measure-batch-gas.ts
 */
import { createPublicClient, http, type Address } from "viem";
import { anvilAccount } from "../tests/anvilAccounts";
import { proxyAbi } from "../src/abi";
import { BADGE_SCHEMA_UID, TESTNET_EIP712_PROXY_ADDRESS, testnetChain } from "../src/chain";
import { ZERO_BYTES32, proxyAttestTypedData } from "../src/eip712";
import { readProxyDomain } from "../src/proxyDomain";
import { encodeBadgeData } from "../src/schema";

const URL = process.env.FORK_URL ?? "http://127.0.0.1:18549";
if (!/^http:\/\/(127\.0\.0\.1|localhost)/.test(URL)) throw new Error("ローカルのフォーク専用");

async function main() {
  const client = createPublicClient({ chain: testnetChain, transport: http(URL, { timeout: 240_000 }) });
  const signer = anvilAccount(1);
  const relayer = anvilAccount(2);
  const { domain } = await readProxyDomain(client);
  const block = await client.getBlock();
  console.log("block gasLimit", block.gasLimit);
  const deadline = block.timestamp + 86400n;
  const profiles: [string, { eventName: string; category: string; description: string }][] = [
    ["短い（イベント名 25 / カテゴリ 10 / 説明 18 文字）", { eventName: "Cardano Meetup Tokyo 2026", category: "attendance", description: "Attended the event" }],
    ["中（説明 300 文字）", { eventName: "Cardano Meetup Tokyo 2026", category: "attendance", description: "x".repeat(300) }],
    ["最大（イベント名 200 / カテゴリ 100 / 説明 1000 文字）", { eventName: "e".repeat(200), category: "c".repeat(100), description: "d".repeat(1000) }],
  ];
  for (const [label, badge] of profiles) {
    const data = encodeBadgeData(badge);
    console.log(`\n## ${label}  data=${(data.length - 2) / 2} bytes`);
    for (const n of [1, 2, 5, 8, 12, 18, 20, 24]) {
      const items = [];
      for (let i = 0; i < n; i++) {
        const recipient = ("0x" + (BigInt(0x1000) + BigInt(i) + 1n).toString(16).padStart(40, "0")) as Address;
        const message = { attester: signer.address, schema: BADGE_SCHEMA_UID, recipient, expirationTime: 0n, revocable: true, refUID: ZERO_BYTES32, data, value: 0n, deadline };
        const t = proxyAttestTypedData(domain, message);
        const sig = await signer.signTypedData(t as never);
        const r = sig.slice(2, 66), s = sig.slice(66, 130), v = parseInt(sig.slice(130, 132), 16);
        items.push({ message, sig: { v, r: ("0x" + r) as `0x${string}`, s: ("0x" + s) as `0x${string}` } });
      }
      const req = {
        schema: BADGE_SCHEMA_UID,
        data: items.map((x) => ({ recipient: x.message.recipient, expirationTime: 0n, revocable: true, refUID: ZERO_BYTES32, data, value: 0n })),
        signatures: items.map((x) => x.sig),
        attester: signer.address,
        deadline,
      };
      try {
        const gas = await client.estimateContractGas({ account: relayer, address: TESTNET_EIP712_PROXY_ADDRESS, abi: proxyAbi, functionName: "multiAttestByDelegation", args: [[req]] });
        console.log(`N=${String(n).padStart(2)}  gas=${gas}  1件あたり ${gas / BigInt(n)}  ブロック上限の ${(Number(gas) / 1e7 * 100).toFixed(1)}%`);
      } catch (e) {
        console.log(`N=${String(n).padStart(2)}  失敗: ${(e as Error).message.split("\n")[0].slice(0, 120)}`);
        break;
      }
    }
  }
}
main().catch((e) => {
  console.error(e);
  process.exitCode = 1;
});
