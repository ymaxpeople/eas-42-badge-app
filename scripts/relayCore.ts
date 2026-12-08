import { readFileSync } from "node:fs";
import {
  createPublicClient,
  createWalletClient,
  formatEther,
  getAddress,
  hashDomain,
  http,
  type Address,
  type Hex,
  type PublicClient,
} from "viem";
import { privateKeyToAccount } from "viem/accounts";
import { easAbi, proxyAbi } from "../src/abi";
import {
  BADGE_SCHEMA_UID,
  EAS_ADDRESS,
  EIP712_PROXY_ADDRESS,
  TESTNET_CHAIN_ID,
  testnetChain,
} from "../src/chain";
import {
  joinSignature,
  payloadDomain,
  payloadMessage,
  recoverProxyAttestSigner,
  recoverProxyRevokeSigner,
  revokePayloadDomain,
  revokePayloadMessage,
  type AnyPayload,
  type DelegatedAttestPayload,
  type DelegatedRevokePayload,
  type ProxyDomain,
} from "../src/eip712";
import { decodeBadgeData } from "../src/schema";

export const ATTESTED_TOPIC0 = "0x8bf46bf4cfd674fa735a3d63ec1c9ad4153f033c290341f3a588b75685141b35";
export const REVOKED_TOPIC0 = "0xf930a6e2523c9cc298691873087a740550b8fc85a0680830414c148ed927f615";
const ZERO_ADDR = "0x0000000000000000000000000000000000000000";

/** 1 tx あたりのガス代の上限（TEST42）。想定外に高いガス価格のときは送らない。 */
export const MAX_FEE_TEST42 = 0.05;

export function isLocalRpc(url: string): boolean {
  try {
    const u = new URL(url);
    return ["127.0.0.1", "localhost", "[::1]", "::1"].includes(u.hostname);
  } catch {
    return false;
  }
}

/** 秘密鍵ファイルを読む。中身はログや例外メッセージに出さない。 */
export function loadKeyFromFile(path: string) {
  let raw: string;
  try {
    raw = readFileSync(path, "utf8").trim();
  } catch {
    throw new Error(`鍵ファイルを読めません: ${path}`);
  }
  const hex = raw.startsWith("0x") ? raw : `0x${raw}`;
  if (!/^0x[0-9a-fA-F]{64}$/.test(hex)) {
    throw new Error("鍵ファイルの形式が不正です（32 バイトの 16 進数を想定）");
  }
  return privateKeyToAccount(hex as Hex);
}

export type VerifyResult = {
  signer: Address;
  digestDomainSeparator: Hex;
  onchainDomainSeparator: Hex;
  errors: string[];
  warnings: string[];
};

const DOMAIN_TYPES = {
  EIP712Domain: [
    { name: "name", type: "string" },
    { name: "version", type: "string" },
    { name: "chainId", type: "uint256" },
    { name: "verifyingContract", type: "address" },
  ],
} as const;

/** 発行・取り消し共通の検証（読み取りのみ）。 */
async function verifyCommon(
  domain: ProxyDomain,
  schema: Hex,
  value: bigint,
  deadline: bigint,
  client: PublicClient,
  errors: string[],
): Promise<{ localSep: Hex; onSep: Hex }> {
  const chainId = await client.getChainId();
  if (chainId !== TESTNET_CHAIN_ID) errors.push(`RPC の chainId が ${chainId}（想定 ${TESTNET_CHAIN_ID}）`);
  if (domain.chainId !== TESTNET_CHAIN_ID) errors.push(`ペイロードの chainId が ${domain.chainId}（想定 ${TESTNET_CHAIN_ID}）`);
  if (getAddress(domain.verifyingContract) !== getAddress(EIP712_PROXY_ADDRESS)) {
    errors.push(`domain.verifyingContract が EIP712Proxy ${EIP712_PROXY_ADDRESS} ではありません`);
  }
  if (schema.toLowerCase() !== BADGE_SCHEMA_UID.toLowerCase()) {
    errors.push(`schema がバッジスキーマ ${BADGE_SCHEMA_UID} ではありません`);
  }
  const [[, onName, onVersion, onChainId, onContract], onSep] = await Promise.all([
    client.readContract({ address: EIP712_PROXY_ADDRESS, abi: proxyAbi, functionName: "eip712Domain" }),
    client.readContract({ address: EIP712_PROXY_ADDRESS, abi: proxyAbi, functionName: "getDomainSeparator" }),
  ]);
  if (domain.name !== onName) errors.push(`domain.name "${domain.name}" がオンチェーン "${onName}" と異なります`);
  if (domain.version !== onVersion) errors.push(`domain.version "${domain.version}" がオンチェーン "${onVersion}" と異なります`);
  if (domain.chainId !== Number(onChainId)) errors.push(`domain.chainId がオンチェーン ${onChainId} と異なります`);
  if (getAddress(domain.verifyingContract) !== getAddress(onContract)) {
    errors.push("domain.verifyingContract がオンチェーンの proxy と異なります");
  }
  const localSep = hashDomain({
    domain: { name: domain.name, version: domain.version, chainId: BigInt(domain.chainId), verifyingContract: domain.verifyingContract },
    types: DOMAIN_TYPES,
  });
  if (localSep.toLowerCase() !== onSep.toLowerCase()) errors.push("ドメインセパレータがオンチェーンと一致しません");
  if (value !== 0n) errors.push("message.value が 0 ではありません（resolver への送金は未対応）");
  const block = await client.getBlock();
  if (deadline !== 0n && deadline < block.timestamp) {
    errors.push(`署名の有効期限（deadline=${deadline}）を過ぎています（現在 ${block.timestamp}）`);
  }
  return { localSep, onSep };
}

/** 発行ペイロードの送信前検証。エラーがあれば送信しない。 */
export async function verifyPayload(payload: DelegatedAttestPayload, client: PublicClient): Promise<VerifyResult> {
  const errors: string[] = [];
  const warnings: string[] = [];
  const domain = payloadDomain(payload);
  const message = payloadMessage(payload);
  const { localSep, onSep } = await verifyCommon(domain, message.schema, message.value, message.deadline, client, errors);

  try {
    decodeBadgeData(message.data);
  } catch {
    errors.push("message.data をスキーマ（string,string,string）としてデコードできません");
  }
  if (message.expirationTime !== 0n) {
    const block = await client.getBlock();
    if (message.expirationTime <= block.timestamp) {
      errors.push(`アテステーションの expirationTime（${message.expirationTime}）が過去です（現在 ${block.timestamp}）`);
    }
  }
  const sig = joinSignature({ v: payload.signature.v, r: payload.signature.r, s: payload.signature.s });
  let signer = ZERO_ADDR as Address;
  try {
    signer = await recoverProxyAttestSigner(domain, message, sig);
    if (getAddress(signer) !== getAddress(message.attester)) {
      errors.push(`署名者 ${signer} が message.attester ${message.attester} と一致しません`);
    }
  } catch (e) {
    errors.push(`署名を復元できません: ${(e as Error).message}`);
  }
  return { signer, digestDomainSeparator: localSep, onchainDomainSeparator: onSep, errors, warnings };
}

/** 取り消しペイロードの送信前検証。元の発行者（proxy.getAttester(uid)）の署名だけを受け付ける。 */
export async function verifyRevokePayload(payload: DelegatedRevokePayload, client: PublicClient): Promise<VerifyResult> {
  const errors: string[] = [];
  const warnings: string[] = [];
  const domain = revokePayloadDomain(payload);
  const message = revokePayloadMessage(payload);
  const { localSep, onSep } = await verifyCommon(domain, message.schema, message.value, message.deadline, client, errors);

  // 対象アテステーションの状態
  const att = await client.readContract({ address: EAS_ADDRESS, abi: easAbi, functionName: "getAttestation", args: [message.uid] });
  if (att.uid === ("0x" + "00".repeat(32))) {
    errors.push(`UID ${message.uid} のアテステーションが存在しません`);
  } else {
    if (att.schema.toLowerCase() !== message.schema.toLowerCase()) errors.push("対象アテステーションの schema が message.schema と異なります");
    if (!att.revocable) errors.push("このアテステーションは取り消し不可（revocable=false）です");
    if (att.revocationTime !== 0n) errors.push(`すでに取り消し済みです（revocationTime=${att.revocationTime}）`);
    if (getAddress(att.attester) !== getAddress(EIP712_PROXY_ADDRESS)) {
      errors.push(`この UID は proxy 経由の発行ではありません（EAS 上の attester=${att.attester}）。発行したウォレット自身が EAS.revoke で取り消してください`);
    }
  }
  const original = await client.readContract({ address: EIP712_PROXY_ADDRESS, abi: proxyAbi, functionName: "getAttester", args: [message.uid] });
  if (original === ZERO_ADDR) errors.push("proxy に発行者の記録がありません（proxy 経由で発行された UID ではありません）");
  else if (getAddress(original) !== getAddress(message.revoker)) {
    errors.push(`message.revoker ${message.revoker} が元の発行者 ${original} と一致しません（元の発行者だけが取り消せます）`);
  }

  const sig = joinSignature({ v: payload.signature.v, r: payload.signature.r, s: payload.signature.s });
  let signer = ZERO_ADDR as Address;
  try {
    signer = await recoverProxyRevokeSigner(domain, message, sig);
    if (getAddress(signer) !== getAddress(message.revoker)) {
      errors.push(`署名者 ${signer} が message.revoker ${message.revoker} と一致しません`);
    }
  } catch (e) {
    errors.push(`署名を復元できません: ${(e as Error).message}`);
  }
  return { signer, digestDomainSeparator: localSep, onchainDomainSeparator: onSep, errors, warnings };
}

export async function verifyAny(p: AnyPayload, client: PublicClient): Promise<VerifyResult> {
  return p.kind === "attest" ? verifyPayload(p.payload, client) : verifyRevokePayload(p.payload, client);
}

export type RelayResult = {
  kind: "attest" | "revoke";
  txHash: Hex;
  uid: Hex | null;
  issuer: Address;
  recipient: Address | null;
  relayer: Address;
  gasUsed: bigint;
  effectiveGasPrice: bigint;
  feeWei: bigint;
  blockNumber: bigint;
};

/** legacy tx。ガス価格はその場で取得し、nonce は pending から取り直す（古い値を使い回さない）。 */
async function sendWithGuards(
  opts: { rpcUrl: string; keyFile: string },
  build: (client: PublicClient, account: ReturnType<typeof loadKeyFromFile>) => Promise<{
    request: { address: Address; abi: typeof proxyAbi; functionName: string; args: unknown[] };
  }>,
) {
  const account = loadKeyFromFile(opts.keyFile);
  const client = createPublicClient({ chain: testnetChain, transport: http(opts.rpcUrl) });
  const wallet = createWalletClient({ account, chain: testnetChain, transport: http(opts.rpcUrl) });
  const { request } = await build(client, account);
  const gasPrice = await client.getGasPrice();
  const nonce = await client.getTransactionCount({ address: account.address, blockTag: "pending" });
  const gas = await client.estimateContractGas({
    account,
    address: request.address,
    abi: request.abi,
    functionName: request.functionName as never,
    args: request.args as never,
  } as never);
  const gasLimit = (gas * 12n) / 10n;
  const maxFee = gasLimit * gasPrice;
  if (Number(formatEther(maxFee)) > MAX_FEE_TEST42) {
    throw new Error(`想定ガス代 ${formatEther(maxFee)} TEST42 が上限 ${MAX_FEE_TEST42} を超えるため送信しません`);
  }
  const txHash = await wallet.writeContract({
    ...request,
    functionName: request.functionName as never,
    args: request.args as never,
    type: "legacy",
    gasPrice,
    gas: gasLimit,
    nonce,
  } as never);
  const receipt = await client.waitForTransactionReceipt({ hash: txHash });
  if (receipt.status !== "success") throw new Error(`トランザクション失敗: ${txHash}`);
  return { account, client, receipt, txHash };
}

export async function submitPayload(
  payload: DelegatedAttestPayload,
  opts: { rpcUrl: string; keyFile: string },
): Promise<RelayResult> {
  const message = payloadMessage(payload);
  const sig = payload.signature;
  const v = sig.v < 27 ? sig.v + 27 : sig.v;
  const req = {
    schema: message.schema,
    data: {
      recipient: message.recipient,
      expirationTime: message.expirationTime,
      revocable: message.revocable,
      refUID: message.refUID,
      data: message.data,
      value: message.value,
    },
    signature: { v, r: sig.r, s: sig.s },
    attester: message.attester,
    deadline: message.deadline,
  } as const;
  const { account, client, receipt, txHash } = await sendWithGuards(opts, async (client, account) => {
    const sim = await client.simulateContract({
      account,
      address: EIP712_PROXY_ADDRESS,
      abi: proxyAbi,
      functionName: "attestByDelegation",
      args: [req],
    });
    return { request: { address: EIP712_PROXY_ADDRESS, abi: proxyAbi, functionName: "attestByDelegation", args: [...sim.request.args] as unknown[] } };
  });
  let uid: Hex | null = null;
  for (const l of receipt.logs) {
    if (l.address.toLowerCase() === EAS_ADDRESS.toLowerCase() && l.topics[0] === ATTESTED_TOPIC0) uid = l.data;
  }
  let issuer = message.attester;
  if (uid) {
    issuer = await client.readContract({ address: EIP712_PROXY_ADDRESS, abi: proxyAbi, functionName: "getAttester", args: [uid] });
  }
  return {
    kind: "attest",
    txHash,
    uid,
    issuer,
    recipient: message.recipient,
    relayer: account.address,
    gasUsed: receipt.gasUsed,
    effectiveGasPrice: receipt.effectiveGasPrice,
    feeWei: receipt.gasUsed * receipt.effectiveGasPrice,
    blockNumber: receipt.blockNumber,
  };
}

export async function submitRevokePayload(
  payload: DelegatedRevokePayload,
  opts: { rpcUrl: string; keyFile: string },
): Promise<RelayResult> {
  const message = revokePayloadMessage(payload);
  const sig = payload.signature;
  const v = sig.v < 27 ? sig.v + 27 : sig.v;
  const req = {
    schema: message.schema,
    data: { uid: message.uid, value: message.value },
    signature: { v, r: sig.r, s: sig.s },
    revoker: message.revoker,
    deadline: message.deadline,
  } as const;
  const { account, receipt, txHash } = await sendWithGuards(opts, async (client, account) => {
    const sim = await client.simulateContract({
      account,
      address: EIP712_PROXY_ADDRESS,
      abi: proxyAbi,
      functionName: "revokeByDelegation",
      args: [req],
    });
    return { request: { address: EIP712_PROXY_ADDRESS, abi: proxyAbi, functionName: "revokeByDelegation", args: [...sim.request.args] as unknown[] } };
  });
  const revokedLog = receipt.logs.find(
    (l) => l.address.toLowerCase() === EAS_ADDRESS.toLowerCase() && l.topics[0] === REVOKED_TOPIC0,
  );
  return {
    kind: "revoke",
    txHash,
    uid: (revokedLog?.data as Hex | undefined) ?? message.uid,
    issuer: message.revoker,
    recipient: null,
    relayer: account.address,
    gasUsed: receipt.gasUsed,
    effectiveGasPrice: receipt.effectiveGasPrice,
    feeWei: receipt.gasUsed * receipt.effectiveGasPrice,
    blockNumber: receipt.blockNumber,
  };
}

export async function submitAny(p: AnyPayload, opts: { rpcUrl: string; keyFile: string }): Promise<RelayResult> {
  return p.kind === "attest" ? submitPayload(p.payload, opts) : submitRevokePayload(p.payload, opts);
}

export function formatFee(wei: bigint): string {
  return `${formatEther(wei)} TEST42`;
}
