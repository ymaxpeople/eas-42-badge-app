import { readFileSync } from "node:fs";
import {
  createPublicClient,
  createWalletClient,
  defineChain,
  formatEther,
  getAddress,
  hashDomain,
  http,
  type Address,
  type Chain,
  type Hex,
  type PublicClient,
} from "viem";
import { privateKeyToAccount } from "viem/accounts";
import { easAbi, proxyAbi } from "../src/abi";
import {
  MAINNET_CHAIN_ID,
  MAINNET_CONFIG,
  TESTNET_CHAIN_ID,
  TESTNET_CONFIG,
  testnetChain,
} from "../src/chain";
import {
  joinSignature,
  batchDomain,
  batchItemMessage,
  payloadDomain,
  payloadMessage,
  recoverProxyAttestSigner,
  recoverProxyRevokeSigner,
  revokePayloadDomain,
  revokePayloadMessage,
  type AnyPayload,
  type DelegatedAttestBatchPayload,
  type DelegatedAttestPayload,
  type DelegatedRevokePayload,
  type ProxyDomain,
} from "../src/eip712";
import { decodeBadgeData } from "../src/schema";
import { BLOCK_GAS_LIMIT, maxBatchFor } from "../src/bulk";

/**
 * リレイヤーが対応するネットワーク（ペイロードの domain.chainId から決める）。
 * - 421018: 42 Chain メインネット（通貨 42）
 * - 421018001: 42 Chain テストネット（通貨 TEST42）
 */
export type RelayNetwork = {
  network: "mainnet" | "testnet";
  chainId: number;
  label: string;
  nativeSymbol: "42" | "TEST42";
  defaultRpcUrl: string;
  easAddress: Address;
  eip712ProxyAddress: Address;
  badgeSchemaUid: Hex;
  chain: Chain;
};

export const mainnetChain: Chain = defineChain({
  id: MAINNET_CHAIN_ID,
  name: MAINNET_CONFIG.chainName,
  nativeCurrency: { name: MAINNET_CONFIG.nativeName, symbol: MAINNET_CONFIG.nativeSymbol, decimals: 18 },
  rpcUrls: { default: { http: [...MAINNET_CONFIG.rpcUrls] } },
  blockExplorers: { default: { name: MAINNET_CONFIG.explorerName, url: MAINNET_CONFIG.explorerUrl } },
});

export const RELAY_MAINNET: RelayNetwork = {
  network: "mainnet",
  chainId: MAINNET_CHAIN_ID,
  label: "42 Chain メインネット",
  nativeSymbol: MAINNET_CONFIG.nativeSymbol,
  defaultRpcUrl: MAINNET_CONFIG.rpcUrls[0],
  easAddress: MAINNET_CONFIG.eas,
  eip712ProxyAddress: MAINNET_CONFIG.eip712Proxy,
  badgeSchemaUid: MAINNET_CONFIG.eventSchemaUid,
  chain: mainnetChain,
};

export const RELAY_TESTNET: RelayNetwork = {
  network: "testnet",
  chainId: TESTNET_CHAIN_ID,
  label: "42 Chain テストネット",
  nativeSymbol: TESTNET_CONFIG.nativeSymbol,
  defaultRpcUrl: TESTNET_CONFIG.rpcUrls[0],
  easAddress: TESTNET_CONFIG.eas,
  eip712ProxyAddress: TESTNET_CONFIG.eip712Proxy,
  badgeSchemaUid: TESTNET_CONFIG.eventSchemaUid,
  chain: testnetChain,
};

export const SUPPORTED_RELAY_CHAIN_IDS = [MAINNET_CHAIN_ID, TESTNET_CHAIN_ID] as const;

/** chainId からネットワーク設定を返す。未対応なら null。 */
export function relayNetworkForChainId(chainId: number): RelayNetwork | null {
  if (chainId === MAINNET_CHAIN_ID) return RELAY_MAINNET;
  if (chainId === TESTNET_CHAIN_ID) return RELAY_TESTNET;
  return null;
}

export function unsupportedChainIdMessage(chainId: number): string {
  return `未対応の chainId ${chainId} です（対応: ${MAINNET_CHAIN_ID} = 42 Chain メインネット / ${TESTNET_CHAIN_ID} = 42 Chain テストネット）`;
}

/** ペイロードの domain.chainId からネットワーク設定を返す。未対応なら例外。 */
export function relayNetworkForPayload(p: AnyPayload): RelayNetwork {
  const chainId = p.payload.domain.chainId;
  const net = relayNetworkForChainId(chainId);
  if (!net) throw new Error(unsupportedChainIdMessage(chainId));
  return net;
}

/**
 * 送信時に使うリレイヤー鍵ファイルを決める（--dry-run では呼ばない）。
 * - RELAYER_KEY_FILE があればそれを使う。
 * - テストネット（421018001）かつローカル以外の RPC のときだけ、既定のテストネット用鍵ファイルがあればそれを使う（従来どおり）。
 * - メインネット（421018）では既定のテストネット用鍵ファイルへ絶対にフォールバックしない（RELAYER_KEY_FILE 必須）。
 */
export function resolveRelayerKeyFile(args: {
  chainId: number;
  rpcUrl: string;
  envKeyFile?: string;
  defaultTestnetKeyFile: string;
  defaultTestnetKeyExists: boolean;
}): string | undefined {
  if (args.envKeyFile) return args.envKeyFile;
  if (args.chainId === TESTNET_CHAIN_ID && !isLocalRpc(args.rpcUrl) && args.defaultTestnetKeyExists) {
    return args.defaultTestnetKeyFile;
  }
  return undefined;
}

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

/** 発行・取り消し共通の検証（読み取りのみ）。ネットワークはペイロードの domain.chainId で決める。 */
async function verifyCommon(
  domain: ProxyDomain,
  schema: Hex,
  value: bigint,
  deadline: bigint,
  client: PublicClient,
  errors: string[],
): Promise<{ localSep: Hex; onSep: Hex; net: RelayNetwork | null }> {
  const localSep = hashDomain({
    domain: { name: domain.name, version: domain.version, chainId: BigInt(domain.chainId), verifyingContract: domain.verifyingContract },
    types: DOMAIN_TYPES,
  });
  const zeroSep = ("0x" + "00".repeat(32)) as Hex;
  const net = relayNetworkForChainId(domain.chainId);
  const chainId = await client.getChainId();
  if (!net) {
    errors.push(unsupportedChainIdMessage(domain.chainId));
    if (chainId !== domain.chainId) errors.push(`RPC の chainId が ${chainId} で、ペイロードの chainId ${domain.chainId} と一致しません`);
    return { localSep, onSep: zeroSep, net: null };
  }
  if (chainId !== domain.chainId) {
    const rpcNet = relayNetworkForChainId(chainId);
    errors.push(
      `RPC の chainId が ${chainId}${rpcNet ? `（${rpcNet.label}）` : ""} で、ペイロードの chainId ${domain.chainId}（${net.label}）と一致しません（ネットワークの取り違え）`,
    );
  }
  if (getAddress(domain.verifyingContract) !== getAddress(net.eip712ProxyAddress)) {
    errors.push(`domain.verifyingContract が ${net.label} の EIP712Proxy ${net.eip712ProxyAddress} ではありません`);
  }
  if (schema.toLowerCase() !== net.badgeSchemaUid.toLowerCase()) {
    errors.push(`schema が ${net.label} のバッジスキーマ ${net.badgeSchemaUid} ではありません`);
  }
  let onSep = zeroSep;
  try {
    const [[, onName, onVersion, onChainId, onContract], sep] = await Promise.all([
      client.readContract({ address: net.eip712ProxyAddress, abi: proxyAbi, functionName: "eip712Domain" }),
      client.readContract({ address: net.eip712ProxyAddress, abi: proxyAbi, functionName: "getDomainSeparator" }),
    ]);
    onSep = sep;
    if (domain.name !== onName) errors.push(`domain.name "${domain.name}" がオンチェーン "${onName}" と異なります`);
    if (domain.version !== onVersion) errors.push(`domain.version "${domain.version}" がオンチェーン "${onVersion}" と異なります`);
    if (domain.chainId !== Number(onChainId)) errors.push(`domain.chainId がオンチェーン ${onChainId} と異なります`);
    if (getAddress(domain.verifyingContract) !== getAddress(onContract)) {
      errors.push("domain.verifyingContract がオンチェーンの proxy と異なります");
    }
    if (localSep.toLowerCase() !== onSep.toLowerCase()) errors.push("ドメインセパレータがオンチェーンと一致しません");
  } catch (e) {
    errors.push(`${net.label} の EIP712Proxy ${net.eip712ProxyAddress} からドメインを読めません: ${(e as Error).message.split("\n")[0]}`);
  }
  if (value !== 0n) errors.push("message.value が 0 ではありません（resolver への送金は未対応）");
  const block = await client.getBlock();
  if (deadline !== 0n && deadline < block.timestamp) {
    errors.push(`署名の有効期限（deadline=${deadline}）を過ぎています（現在 ${block.timestamp}）`);
  }
  return { localSep, onSep, net };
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
  const { localSep, onSep, net } = await verifyCommon(domain, message.schema, message.value, message.deadline, client, errors);
  if (!net) return { signer: ZERO_ADDR as Address, digestDomainSeparator: localSep, onchainDomainSeparator: onSep, errors, warnings };

  // 対象アテステーションの状態
  const att = await client.readContract({ address: net.easAddress, abi: easAbi, functionName: "getAttestation", args: [message.uid] });
  if (att.uid === ("0x" + "00".repeat(32))) {
    errors.push(`UID ${message.uid} のアテステーションが存在しません`);
  } else {
    if (att.schema.toLowerCase() !== message.schema.toLowerCase()) errors.push("対象アテステーションの schema が message.schema と異なります");
    if (!att.revocable) errors.push("このアテステーションは取り消し不可（revocable=false）です");
    if (att.revocationTime !== 0n) errors.push(`すでに取り消し済みです（revocationTime=${att.revocationTime}）`);
    if (getAddress(att.attester) !== getAddress(net.eip712ProxyAddress)) {
      errors.push(`この UID は proxy 経由の発行ではありません（EAS 上の attester=${att.attester}）。発行したウォレット自身が EAS.revoke で取り消してください`);
    }
  }
  const original = await client.readContract({ address: net.eip712ProxyAddress, abi: proxyAbi, functionName: "getAttester", args: [message.uid] });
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

/** まとめて発行ペイロードの送信前検証（読み取りのみ）。1 件でも不正なら送信しない。 */
export async function verifyBatchPayload(payload: DelegatedAttestBatchPayload, client: PublicClient): Promise<VerifyResult> {
  const errors: string[] = [];
  const warnings: string[] = [];
  const domain = batchDomain(payload);
  const { localSep, onSep } = await verifyCommon(domain, payload.schema, 0n, BigInt(payload.deadline), client, errors);
  const n = payload.items.length;
  const dataBytes = payload.items.length ? (payload.items[0].data.length - 2) / 2 : 0;
  const maxN = maxBatchFor(Math.max(...payload.items.map((it) => (it.data.length - 2) / 2), dataBytes));
  if (n > maxN) errors.push(`件数 ${n} が、この内容での 1 回あたりの上限 ${maxN} 件（ブロックガス上限 10,000,000 に収まる目安）を超えています`);
  const block = await client.getBlock();
  const seenRecipients = new Set<string>();
  const seenSigs = new Set<string>();
  for (let i = 0; i < n; i++) {
    const tag = `items[${i}]`;
    const message = batchItemMessage(payload, i);
    if (message.recipient === ZERO_ADDR) errors.push(`${tag}: 受取人がゼロアドレスです`);
    if (seenRecipients.has(message.recipient.toLowerCase())) errors.push(`${tag}: 受取人 ${message.recipient} が重複しています`);
    seenRecipients.add(message.recipient.toLowerCase());
    if (message.value !== 0n) errors.push(`${tag}: value が 0 ではありません（resolver への送金は未対応）`);
    if (!message.revocable) warnings.push(`${tag}: revocable=false です`);
    try {
      decodeBadgeData(message.data);
    } catch {
      errors.push(`${tag}: data をスキーマ（string,string,string）としてデコードできません`);
    }
    if (message.expirationTime !== 0n && message.expirationTime <= block.timestamp) {
      errors.push(`${tag}: expirationTime（${message.expirationTime}）が過去です（現在 ${block.timestamp}）`);
    }
    const sig = payload.items[i].signature;
    const sigKey = `${sig.r}${sig.s}`.toLowerCase();
    if (seenSigs.has(sigKey)) errors.push(`${tag}: 署名が他の件と同じです（署名の使い回しは proxy が拒否します）`);
    seenSigs.add(sigKey);
    try {
      const signer = await recoverProxyAttestSigner(domain, message, joinSignature({ v: sig.v, r: sig.r, s: sig.s }));
      if (getAddress(signer) !== getAddress(payload.attester)) errors.push(`${tag}: 署名者 ${signer} が attester ${payload.attester} と一致しません`);
    } catch (e) {
      errors.push(`${tag}: 署名を復元できません: ${(e as Error).message}`);
    }
  }
  return { signer: payload.attester, digestDomainSeparator: localSep, onchainDomainSeparator: onSep, errors, warnings };
}

export async function verifyAny(p: AnyPayload, client: PublicClient): Promise<VerifyResult> {
  if (p.kind === "attest") return verifyPayload(p.payload, client);
  if (p.kind === "attest-batch") return verifyBatchPayload(p.payload, client);
  return verifyRevokePayload(p.payload, client);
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
  opts: { rpcUrl: string; keyFile: string; maxFee?: number },
  net: RelayNetwork,
  build: (client: PublicClient, account: ReturnType<typeof loadKeyFromFile>) => Promise<{
    request: { address: Address; abi: typeof proxyAbi; functionName: string; args: unknown[] };
  }>,
) {
  const account = loadKeyFromFile(opts.keyFile);
  const client = createPublicClient({ chain: net.chain, transport: http(opts.rpcUrl, { timeout: 120_000 }) });
  const wallet = createWalletClient({ account, chain: net.chain, transport: http(opts.rpcUrl, { timeout: 120_000 }) });
  // 送信直前にも RPC の chainId がペイロードのネットワークと一致することを確認する（取り違えた RPC へは送らない）。
  const rpcChainId = await client.getChainId();
  if (rpcChainId !== net.chainId) {
    throw new Error(`RPC の chainId が ${rpcChainId} で、ペイロードの chainId ${net.chainId}（${net.label}）と一致しないため送信しません`);
  }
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
  // +20% の余裕。ただしブロックガス上限（実チェーンは 10,000,000）を超えるとトランザクション自体が拒否されるため、その 99% で頭打ちにする。
  const gasLimit = (() => {
    const padded = (gas * 12n) / 10n;
    const ceiling = (BigInt(BLOCK_GAS_LIMIT) * 99n) / 100n;
    return padded > ceiling && gas <= ceiling ? ceiling : padded;
  })();
  const maxFee = gasLimit * gasPrice;
  const feeCap = opts.maxFee ?? MAX_FEE_TEST42;
  if (Number(formatEther(maxFee)) > feeCap) {
    throw new Error(`想定ガス代 ${formatEther(maxFee)} ${net.nativeSymbol} が上限 ${feeCap} を超えるため送信しません（--max-fee で明示的に引き上げ可）`);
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
  opts: { rpcUrl: string; keyFile: string; maxFee?: number },
): Promise<RelayResult> {
  const message = payloadMessage(payload);
  const net = networkForDomainChainId(payloadDomain(payload).chainId);
  const req = attestRequest(payload);
  const { account, client, receipt, txHash } = await sendWithGuards(opts, net, async (client, account) => {
    const sim = await client.simulateContract({
      account,
      address: net.eip712ProxyAddress,
      abi: proxyAbi,
      functionName: "attestByDelegation",
      args: [req],
    });
    return { request: { address: net.eip712ProxyAddress, abi: proxyAbi, functionName: "attestByDelegation", args: [...sim.request.args] as unknown[] } };
  });
  let uid: Hex | null = null;
  for (const l of receipt.logs) {
    if (l.address.toLowerCase() === net.easAddress.toLowerCase() && l.topics[0] === ATTESTED_TOPIC0) uid = l.data;
  }
  let issuer = message.attester;
  if (uid) {
    issuer = await client.readContract({ address: net.eip712ProxyAddress, abi: proxyAbi, functionName: "getAttester", args: [uid] });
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
  opts: { rpcUrl: string; keyFile: string; maxFee?: number },
): Promise<RelayResult> {
  const message = revokePayloadMessage(payload);
  const net = networkForDomainChainId(revokePayloadDomain(payload).chainId);
  const req = revokeRequest(payload);
  const { account, receipt, txHash } = await sendWithGuards(opts, net, async (client, account) => {
    const sim = await client.simulateContract({
      account,
      address: net.eip712ProxyAddress,
      abi: proxyAbi,
      functionName: "revokeByDelegation",
      args: [req],
    });
    return { request: { address: net.eip712ProxyAddress, abi: proxyAbi, functionName: "revokeByDelegation", args: [...sim.request.args] as unknown[] } };
  });
  const revokedLog = receipt.logs.find(
    (l) => l.address.toLowerCase() === net.easAddress.toLowerCase() && l.topics[0] === REVOKED_TOPIC0,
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

export type BatchRelayResult = {
  kind: "attest-batch";
  txHash: Hex;
  attester: Address;
  relayer: Address;
  items: { recipient: Address; uid: Hex; issuer: Address }[];
  gasUsed: bigint;
  effectiveGasPrice: bigint;
  feeWei: bigint;
  blockNumber: bigint;
};

export function batchRequest(payload: DelegatedAttestBatchPayload) {
  return {
    schema: payload.schema,
    data: payload.items.map((it) => ({
      recipient: it.recipient,
      expirationTime: BigInt(it.expirationTime),
      revocable: it.revocable,
      refUID: it.refUID,
      data: it.data,
      value: BigInt(it.value),
    })),
    signatures: payload.items.map((it) => ({ v: it.signature.v < 27 ? it.signature.v + 27 : it.signature.v, r: it.signature.r, s: it.signature.s })),
    attester: payload.attester,
    deadline: BigInt(payload.deadline),
  } as const;
}

/** まとめて発行を 1 トランザクションで送る（multiAttestByDelegation）。UID は Attested ログの順（= items の順）。 */
export async function submitBatchPayload(
  payload: DelegatedAttestBatchPayload,
  opts: { rpcUrl: string; keyFile: string; maxFee?: number },
): Promise<BatchRelayResult> {
  const net = networkForDomainChainId(batchDomain(payload).chainId);
  const req = batchRequest(payload);
  const { account, client, receipt, txHash } = await sendWithGuards(opts, net, async (client, account) => {
    const sim = await client.simulateContract({
      account,
      address: net.eip712ProxyAddress,
      abi: proxyAbi,
      functionName: "multiAttestByDelegation",
      args: [[req]],
    });
    return { request: { address: net.eip712ProxyAddress, abi: proxyAbi, functionName: "multiAttestByDelegation", args: [...sim.request.args] as unknown[] } };
  });
  const logs = receipt.logs.filter((l) => l.address.toLowerCase() === net.easAddress.toLowerCase() && l.topics[0] === ATTESTED_TOPIC0);
  if (logs.length !== payload.items.length) throw new Error(`Attested ログが ${logs.length} 件です（想定 ${payload.items.length}）`);
  const items: BatchRelayResult["items"] = [];
  for (let i = 0; i < logs.length; i++) {
    const uid = logs[i].data as Hex;
    // 順序の検証: ログの受取人（indexed topic1）が items[i] と一致すること
    const recipientTopic = getAddress(("0x" + logs[i].topics[1]!.slice(26)) as Address);
    if (recipientTopic !== getAddress(payload.items[i].recipient)) throw new Error(`Attested ログ ${i} の受取人が items[${i}] と一致しません`);
    const issuer = await client.readContract({ address: net.eip712ProxyAddress, abi: proxyAbi, functionName: "getAttester", args: [uid] });
    items.push({ recipient: payload.items[i].recipient, uid, issuer });
  }
  return {
    kind: "attest-batch",
    txHash,
    attester: payload.attester,
    relayer: account.address,
    items,
    gasUsed: receipt.gasUsed,
    effectiveGasPrice: receipt.effectiveGasPrice,
    feeWei: receipt.gasUsed * receipt.effectiveGasPrice,
    blockNumber: receipt.blockNumber,
  };
}

export async function submitAny(p: Exclude<AnyPayload, { kind: "attest-batch" }>, opts: { rpcUrl: string; keyFile: string; maxFee?: number }): Promise<RelayResult> {
  return p.kind === "attest" ? submitPayload(p.payload, opts) : submitRevokePayload(p.payload, opts);
}

export function formatFee(wei: bigint, symbol: "42" | "TEST42" = "TEST42"): string {
  return `${formatEther(wei)} ${symbol}`;
}

export function networkForDomainChainId(chainId: number): RelayNetwork {
  const net = relayNetworkForChainId(chainId);
  if (!net) throw new Error(unsupportedChainIdMessage(chainId));
  return net;
}

/** 発行ペイロードを attestByDelegation の引数に変換する。 */
export function attestRequest(payload: DelegatedAttestPayload) {
  const message = payloadMessage(payload);
  const sig = payload.signature;
  return {
    schema: message.schema,
    data: {
      recipient: message.recipient,
      expirationTime: message.expirationTime,
      revocable: message.revocable,
      refUID: message.refUID,
      data: message.data,
      value: message.value,
    },
    signature: { v: sig.v < 27 ? sig.v + 27 : sig.v, r: sig.r, s: sig.s },
    attester: message.attester,
    deadline: message.deadline,
  } as const;
}

/** 取り消しペイロードを revokeByDelegation の引数に変換する。 */
export function revokeRequest(payload: DelegatedRevokePayload) {
  const message = revokePayloadMessage(payload);
  const sig = payload.signature;
  return {
    schema: message.schema,
    data: { uid: message.uid, value: message.value },
    signature: { v: sig.v < 27 ? sig.v + 27 : sig.v, r: sig.r, s: sig.s },
    revoker: message.revoker,
    deadline: message.deadline,
  } as const;
}

export const DRY_RUN_SIM_ACCOUNT = "0x000000000000000000000000000000000000dEaD" as const;

/**
 * --dry-run 用のガス見積もり（読み取りのみ。鍵は使わない）。
 * 対象は、ペイロードのネットワークの EIP712Proxy。
 */
export async function estimateDryRunGas(p: AnyPayload, client: PublicClient): Promise<bigint> {
  const net = relayNetworkForPayload(p);
  const account = DRY_RUN_SIM_ACCOUNT;
  if (p.kind === "attest") {
    return client.estimateContractGas({
      account,
      address: net.eip712ProxyAddress,
      abi: proxyAbi,
      functionName: "attestByDelegation",
      args: [attestRequest(p.payload)],
    });
  }
  if (p.kind === "attest-batch") {
    return client.estimateContractGas({
      account,
      address: net.eip712ProxyAddress,
      abi: proxyAbi,
      functionName: "multiAttestByDelegation",
      args: [[batchRequest(p.payload)]],
    });
  }
  return client.estimateContractGas({
    account,
    address: net.eip712ProxyAddress,
    abi: proxyAbi,
    functionName: "revokeByDelegation",
    args: [revokeRequest(p.payload)],
  });
}
