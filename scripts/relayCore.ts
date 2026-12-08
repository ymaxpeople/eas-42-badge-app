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
import { proxyAbi } from "../src/abi";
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
  type DelegatedAttestPayload,
} from "../src/eip712";
import { decodeBadgeData } from "../src/schema";

export const ATTESTED_TOPIC0 = "0x8bf46bf4cfd674fa735a3d63ec1c9ad4153f033c290341f3a588b75685141b35";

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

/** 送信前の検証（読み取りのみ）。エラーがあれば送信しない。 */
export async function verifyPayload(payload: DelegatedAttestPayload, client: PublicClient): Promise<VerifyResult> {
  const errors: string[] = [];
  const warnings: string[] = [];
  const domain = payloadDomain(payload);
  const message = payloadMessage(payload);

  const chainId = await client.getChainId();
  if (chainId !== TESTNET_CHAIN_ID) errors.push(`RPC の chainId が ${chainId}（想定 ${TESTNET_CHAIN_ID}）`);
  if (domain.chainId !== TESTNET_CHAIN_ID) errors.push(`ペイロードの chainId が ${domain.chainId}（想定 ${TESTNET_CHAIN_ID}）`);
  if (getAddress(domain.verifyingContract) !== getAddress(EIP712_PROXY_ADDRESS)) {
    errors.push(`domain.verifyingContract が EIP712Proxy ${EIP712_PROXY_ADDRESS} ではありません`);
  }
  if (message.schema.toLowerCase() !== BADGE_SCHEMA_UID.toLowerCase()) {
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
    types: { EIP712Domain: [
      { name: "name", type: "string" },
      { name: "version", type: "string" },
      { name: "chainId", type: "uint256" },
      { name: "verifyingContract", type: "address" },
    ] },
  });
  if (localSep.toLowerCase() !== onSep.toLowerCase()) errors.push("ドメインセパレータがオンチェーンと一致しません");

  if (message.value !== 0n) errors.push("message.value が 0 ではありません（resolver への送金は未対応）");

  const block = await client.getBlock();
  if (message.deadline !== 0n && message.deadline < block.timestamp) {
    errors.push(`署名の有効期限（deadline=${message.deadline}）を過ぎています（現在 ${block.timestamp}）`);
  }

  try {
    decodeBadgeData(message.data);
  } catch {
    errors.push("message.data をスキーマ（string,string,string）としてデコードできません");
  }

  const sig = joinSignature({ v: payload.signature.v, r: payload.signature.r, s: payload.signature.s });
  let signer = "0x0000000000000000000000000000000000000000" as Address;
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

export type RelayResult = {
  txHash: Hex;
  uid: Hex | null;
  issuer: Address;
  recipient: Address;
  relayer: Address;
  gasUsed: bigint;
  effectiveGasPrice: bigint;
  feeWei: bigint;
  blockNumber: bigint;
};

export async function submitPayload(
  payload: DelegatedAttestPayload,
  opts: { rpcUrl: string; keyFile: string },
): Promise<RelayResult> {
  const account = loadKeyFromFile(opts.keyFile);
  const client = createPublicClient({ chain: testnetChain, transport: http(opts.rpcUrl) });
  const wallet = createWalletClient({ account, chain: testnetChain, transport: http(opts.rpcUrl) });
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
  const { request } = await client.simulateContract({
    account,
    address: EIP712_PROXY_ADDRESS,
    abi: proxyAbi,
    functionName: "attestByDelegation",
    args: [req],
  });
  const txHash = await wallet.writeContract(request);
  const receipt = await client.waitForTransactionReceipt({ hash: txHash });
  if (receipt.status !== "success") throw new Error(`トランザクション失敗: ${txHash}`);
  let uid: Hex | null = null;
  for (const l of receipt.logs) {
    if (l.address.toLowerCase() === EAS_ADDRESS.toLowerCase() && l.topics[0] === ATTESTED_TOPIC0) uid = l.data;
  }
  let issuer = message.attester;
  if (uid) {
    issuer = await client.readContract({ address: EIP712_PROXY_ADDRESS, abi: proxyAbi, functionName: "getAttester", args: [uid] });
  }
  return {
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

export function formatFee(wei: bigint): string {
  return `${formatEther(wei)} TEST42`;
}
