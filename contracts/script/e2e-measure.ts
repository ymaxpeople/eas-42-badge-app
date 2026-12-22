// ローカル anvil 専用 E2E ガス計測（公開テスト鍵のみ使用。テストネット/メインネット送信なし）
import { createWalletClient, createPublicClient, http, encodeAbiParameters, encodeDeployData, encodeFunctionData, parseAbi, hexToSignature, keccak256, toHex, type Hex, type Abi } from "viem";
import { privateKeyToAccount } from "viem/accounts";
import fs from "node:fs";

const rpc = process.env.RPC ?? "http://127.0.0.1:18666";
const pub = createPublicClient({ transport: http(rpc) });
const chain = { id: 31337, name: "anvil", nativeCurrency: { name: "E", symbol: "E", decimals: 18 }, rpcUrls: { default: { http: [rpc] } } } as const;
// anvil default accounts (well-known local test keys)
const deployer = privateKeyToAccount("0xac0974bec39a17e36ba4a6b4d238ff944bacb478cbed5efcae784d7bf4f2ff80");
const issuer = privateKeyToAccount("0x59c6995e998f97a5a0044966f0945389dc9e86dae88c7a8412f4603b6b78690d");
const donor = privateKeyToAccount("0x5de4111afa1a4b94908f83103eb1f1706367c2e68ca870fc3fb9a804cdab365a");
const relayer = privateKeyToAccount("0x7c852118294e51e653712a81e05800f419141751be58f605c371e15141b007a6");
const recipient = "0x90F79bf6EB2c4f870365E785982E1f101E93b906";
const w = (a: any) => createWalletClient({ account: a, chain, transport: http(rpc) });

const art = (p: string) => JSON.parse(fs.readFileSync(p, "utf8"));
const regArt = art("out/SchemaRegistry.sol/SchemaRegistry.json");
const easArt = art("out/EAS.sol/EAS.json");
const proxyArt = art("out/EIP712Proxy.sol/EIP712Proxy.json");
const poolArt = art("out/OwnerlessDonationRelayPool.sol/OwnerlessDonationRelayPool.json");

const GP = 5_625_000_000n;
// anvil は basefee を需要で変動させるため、各 tx の直前に次ブロックの basefee をメインネット実測値 5 gwei に固定する
async function pinBaseFee() { await pub.request({ method: "anvil_setNextBlockBaseFeePerGas" as any, params: ["0x12a05f200"] as any }); }
const rows: any[] = [];
const cost42 = (g: bigint) => (Number(g * GP) / 1e18).toFixed(10);

async function deploy(label: string, a: any, args: any[]): Promise<Hex> {
  await pinBaseFee();
  const hash = await w(deployer).deployContract({ abi: a.abi, bytecode: a.bytecode.object, args, gasPrice: GP });
  const r = await pub.waitForTransactionReceipt({ hash });
  if (r.status !== "success") throw new Error("deploy failed " + label);
  rows.push({ label, hash, contract: r.contractAddress, gasUsed: Number(r.gasUsed), effectiveGasPrice: r.effectiveGasPrice.toString(), cost42: cost42(r.gasUsed) });
  return r.contractAddress!;
}
async function send(label: string, acct: any, p: any, extra: any = {}) {
  await pinBaseFee();
  const hash = await w(acct).sendTransaction({ ...p, gasPrice: p.gasPrice ?? GP });
  const r = await pub.waitForTransactionReceipt({ hash });
  rows.push({ label, hash, status: r.status, gasUsed: Number(r.gasUsed), effectiveGasPrice: r.effectiveGasPrice.toString(), cost42: cost42(r.gasUsed), ...extra, _r: r });
  return r;
}

const REG = await deploy("SchemaRegistry deploy", regArt, []);
const EAS = await deploy("EAS deploy", easArt, [REG]);
const PROXY = await deploy("EIP712Proxy deploy", proxyArt, [EAS, "EIP712Proxy"]);
const regAbi = parseAbi(["function register(string schema, address resolver, bool revocable) returns (bytes32)"]);
let rc = await send("registry.register (badge schema)", deployer, { to: REG, data: encodeFunctionData({ abi: regAbi, functionName: "register", args: ["string eventName,string category,string description", "0x0000000000000000000000000000000000000000", true] }) });
const S1 = rc.logs[0].topics[1] as Hex;
console.error("reg log", rc.logs.map(l=>[l.address,l.topics,l.data]));
rc = await send("registry.register (supporter schema)", deployer, { to: REG, data: encodeFunctionData({ abi: regAbi, functionName: "register", args: ["uint8 tier,uint256 amountWei,uint32 donationCount,uint256 cumulativeWei", "0x0000000000000000000000000000000000000000", false] }) });
const S2 = rc.logs[0].topics[2] ?? rc.logs[0].topics[1];
// schema uid is indexed? Registered(bytes32 indexed uid, address indexed registerer, ...)
const S2uid = (rc.logs.find(l => l.address.toLowerCase() === REG.toLowerCase())!.topics[1]) as Hex;
const S1uid = S1;

const poolAbi = poolArt.abi as Abi;
const cfg = {
  eas: EAS, eip712Proxy: PROXY, badgeSchemaUid: S1uid, supporterSchemaUid: S2uid,
  minDonationWei: 10n ** 16n, tier2ThresholdWei: 10n ** 17n, tier3ThresholdWei: 10n ** 18n,
  maxGasPriceWei: 20n * 10n ** 9n, baseFeeMultiplier: 2n, maxReimbursementPerTxWei: 2n * 10n ** 16n,
  dailyBudgetWei: 5n * 10n ** 16n, maxDeadlineWindowSec: 3600n, maxDataBytes: 1024n,
};
const POOL = await deploy("OwnerlessDonationRelayPool deploy", poolArt, [cfg]);

const data = encodeAbiParameters([{ type: "string" }, { type: "string" }, { type: "string" }], ["Solidity Workshop", "study", "badge"]);
const poolCall = (fn: string, args: any[] = []) => encodeFunctionData({ abi: poolAbi, functionName: fn, args });

// donations
await send("pool.donate 0.1 (donor first)", donor, { to: POOL, data: poolCall("donate"), value: 10n ** 17n });
await send("pool.donate 1.0 (donor second)", donor, { to: POOL, data: poolCall("donate"), value: 10n ** 18n });
await send("pool.donate 0.01 (tier1, other donor)", issuer, { to: POOL, data: poolCall("donate"), value: 10n ** 16n });

// delegated attest
const block = await pub.getBlock();
const deadline = block.timestamp + 1800n;
const domain = { name: "EIP712Proxy", version: "1.4.0", chainId: 31337, verifyingContract: PROXY } as const;
const types = { Attest: [
  { name: "attester", type: "address" }, { name: "schema", type: "bytes32" }, { name: "recipient", type: "address" },
  { name: "expirationTime", type: "uint64" }, { name: "revocable", type: "bool" }, { name: "refUID", type: "bytes32" },
  { name: "data", type: "bytes" }, { name: "value", type: "uint256" }, { name: "deadline", type: "uint64" }] } as const;
const zero = ("0x" + "00".repeat(32)) as Hex;
const mkAttest = async (dl: bigint, d: Hex) => {
  const message = { attester: issuer.address, schema: S1uid, recipient, expirationTime: 0n, revocable: true, refUID: zero, data: d, value: 0n, deadline: dl };
  console.error("MSG", JSON.stringify(message, (k,v)=> typeof v==="bigint"? v.toString(): v), JSON.stringify(domain));
  const sig = hexToSignature(await issuer.signTypedData({ domain, types, primaryType: "Attest", message }));
  return { schema: S1uid, data: { recipient, expirationTime: 0n, revocable: true, refUID: zero, data: d, value: 0n }, signature: { v: Number(sig.v), r: sig.r, s: sig.s }, attester: issuer.address, deadline: dl };
};

async function relayMeasure(label: string, fn: string, req: any, gasPrice: bigint) {
  const rb0 = await pub.getBalance({ address: relayer.address });
  const pb0 = await pub.getBalance({ address: POOL });
  const r = await send(label, relayer, { to: POOL, data: poolCall(fn, [req]), gas: 1_500_000n, gasPrice }, {});
  const rb1 = await pub.getBalance({ address: relayer.address });
  const pb1 = await pub.getBalance({ address: POOL });
  const fee = r.gasUsed * r.effectiveGasPrice;
  const reimb = pb0 - pb1;
  const row = rows[rows.length - 1];
  Object.assign(row, {
    txFeeWei: fee.toString(),
    reimbursedWei: reimb.toString(),
    relayerNetWei: (rb1 - rb0).toString(),
    reimbursementMinusFeeWei: (reimb - fee).toString(),
    relayerProfitOrLoss42: (Number(rb1 - rb0) / 1e18).toFixed(10),
    gasPriceSetting: gasPrice.toString(),
  });
  return r;
}

console.error("ADDRS", REG, EAS, PROXY, POOL, S1uid, S2uid, data.length);
const req = await mkAttest(deadline, data);
const rr = await relayMeasure("pool.relayAttestByDelegation", "relayAttestByDelegation", req, GP);
// uid from EAS Attested log: topics[?]
const easLog = rr.logs.find(l => l.address.toLowerCase() === EAS.toLowerCase())!;
const uid = ("0x" + easLog.data.slice(2, 66)) as Hex; // Attested: uid is first non-indexed word

// spike
console.error("UID", uid, rr.status, rr.logs.map(l=>[l.address,l.topics.length,l.data.length]));
const req2 = await mkAttest(deadline + 1n, data);
await relayMeasure("pool.relayAttestByDelegation (gasPrice 1000 gwei spike)", "relayAttestByDelegation", req2, 1000n * 10n ** 9n);

// revoke
const rtypes = { Revoke: [ { name: "revoker", type: "address" }, { name: "schema", type: "bytes32" }, { name: "uid", type: "bytes32" }, { name: "value", type: "uint256" }, { name: "deadline", type: "uint64" } ] } as const;
const rsig = hexToSignature(await issuer.signTypedData({ domain, types: rtypes, primaryType: "Revoke", message: { revoker: issuer.address, schema: S1uid, uid, value: 0n, deadline } }));
const rreq = { schema: S1uid, data: { uid, value: 0n }, signature: { v: Number(rsig.v), r: rsig.r, s: rsig.s }, revoker: issuer.address, deadline };
await relayMeasure("pool.relayRevokeByDelegation", "relayRevokeByDelegation", rreq, GP);

// direct transfer rejection
try {
  await w(donor).sendTransaction({ to: POOL, value: 10n ** 17n, gasPrice: GP });
  rows.push({ label: "raw transfer to pool", result: "UNEXPECTED SUCCESS" });
} catch (e: any) {
  rows.push({ label: "raw transfer to pool (receive)", result: "rejected (estimate/send failed as expected)" });
}

const status = await pub.readContract({ address: POOL, abi: poolAbi, functionName: "poolStatus" }) as bigint[];
const clean = rows.map(({ _r, ...x }) => x);
console.log(JSON.stringify({ addresses: { REG, EAS, PROXY, POOL, badgeSchema: S1uid, supporterSchema: S2uid, relayedUid: uid }, poolStatus: status.map(String), rows: clean }, null, 1));
