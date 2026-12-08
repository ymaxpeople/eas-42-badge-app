import {
  hashTypedData,
  keccak256,
  parseSignature,
  recoverTypedDataAddress,
  toBytes,
  type Address,
  type Hex,
} from "viem";
import { BADGE_SCHEMA_UID, EIP712_PROXY_ADDRESS, TESTNET_CHAIN_ID } from "./chain";

/**
 * EIP712Proxy の delegated attestation 用 EIP-712 定義。
 * 出典: eas-contracts e6e9702 contracts/eip712/proxy/EIP712Proxy.sol
 *   ATTEST_PROXY_TYPEHASH = keccak256("Attest(address attester,bytes32 schema,address recipient,uint64 expirationTime,bool revocable,bytes32 refUID,bytes data,uint256 value,uint64 deadline)")
 *   constructor(...) EIP712(name, "1.4.0")
 * 注意: EAS 本体の delegated attest は "nonce" を使うが、EIP712Proxy は "value" を使い nonce を持たない
 * （署名の再利用は proxy 側で署名バイト列を記録して防ぐ）。
 */
export const PROXY_ATTEST_TYPE_STRING =
  "Attest(address attester,bytes32 schema,address recipient,uint64 expirationTime,bool revocable,bytes32 refUID,bytes data,uint256 value,uint64 deadline)";

export const PROXY_ATTEST_TYPES = {
  Attest: [
    { name: "attester", type: "address" },
    { name: "schema", type: "bytes32" },
    { name: "recipient", type: "address" },
    { name: "expirationTime", type: "uint64" },
    { name: "revocable", type: "bool" },
    { name: "refUID", type: "bytes32" },
    { name: "data", type: "bytes" },
    { name: "value", type: "uint256" },
    { name: "deadline", type: "uint64" },
  ],
} as const;

export const ZERO_BYTES32 = ("0x" + "00".repeat(32)) as Hex;

export type ProxyDomain = {
  name: string;
  version: string;
  chainId: number;
  verifyingContract: Address;
};

export type ProxyAttestMessage = {
  attester: Address;
  schema: Hex;
  recipient: Address;
  expirationTime: bigint;
  revocable: boolean;
  refUID: Hex;
  data: Hex;
  value: bigint;
  deadline: bigint;
};

export function proxyAttestTypedData(domain: ProxyDomain, message: ProxyAttestMessage) {
  return {
    domain: {
      name: domain.name,
      version: domain.version,
      chainId: domain.chainId,
      verifyingContract: domain.verifyingContract,
    },
    types: PROXY_ATTEST_TYPES,
    primaryType: "Attest" as const,
    message,
  };
}

export function computeProxyAttestTypeHash(): Hex {
  return keccak256(toBytes(PROXY_ATTEST_TYPE_STRING));
}

export function hashProxyAttest(domain: ProxyDomain, message: ProxyAttestMessage): Hex {
  return hashTypedData(proxyAttestTypedData(domain, message));
}

export async function recoverProxyAttestSigner(
  domain: ProxyDomain,
  message: ProxyAttestMessage,
  signature: Hex,
): Promise<Address> {
  return recoverTypedDataAddress({ ...proxyAttestTypedData(domain, message), signature });
}

export type SplitSignature = { v: number; r: Hex; s: Hex };

/** 65 バイト署名を proxy の Signature {v, r, s} に分解する。v は 27/28 に正規化。 */
export function splitSignature(signature: Hex): SplitSignature {
  const sig = parseSignature(signature);
  let v: number;
  if (sig.v !== undefined) v = Number(sig.v);
  else if (sig.yParity !== undefined) v = sig.yParity + 27;
  else throw new Error("署名の v を取得できません");
  if (v < 27) v += 27;
  if (v !== 27 && v !== 28) throw new Error(`未対応の署名 v: ${v}`);
  return { v, r: sig.r, s: sig.s };
}

export function joinSignature(sig: SplitSignature): Hex {
  const v = sig.v.toString(16).padStart(2, "0");
  return ("0x" + sig.r.slice(2) + sig.s.slice(2) + v) as Hex;
}

/** リレイヤーに渡す署名済みペイロード（JSON）。bigint は 10 進文字列で保存する。 */
export type DelegatedAttestPayload = {
  type: "eas-42-eip712proxy-delegated-attest";
  version: 1;
  chainId: number;
  proxy: Address;
  domain: { name: string; version: string; chainId: number; verifyingContract: Address };
  message: {
    attester: Address;
    schema: Hex;
    recipient: Address;
    expirationTime: string;
    revocable: boolean;
    refUID: Hex;
    data: Hex;
    value: string;
    deadline: string;
  };
  signature: { v: number; r: Hex; s: Hex };
  badge?: { eventName: string; category: string; description: string };
  createdAt?: string;
};

export const PAYLOAD_TYPE = "eas-42-eip712proxy-delegated-attest" as const;

export function buildPayload(args: {
  domain: ProxyDomain;
  message: ProxyAttestMessage;
  signature: Hex;
  badge?: { eventName: string; category: string; description: string };
  now?: Date;
}): DelegatedAttestPayload {
  const m = args.message;
  return {
    type: PAYLOAD_TYPE,
    version: 1,
    chainId: args.domain.chainId,
    proxy: args.domain.verifyingContract,
    domain: { ...args.domain },
    message: {
      attester: m.attester,
      schema: m.schema,
      recipient: m.recipient,
      expirationTime: m.expirationTime.toString(),
      revocable: m.revocable,
      refUID: m.refUID,
      data: m.data,
      value: m.value.toString(),
      deadline: m.deadline.toString(),
    },
    signature: splitSignature(args.signature),
    ...(args.badge ? { badge: args.badge } : {}),
    createdAt: (args.now ?? new Date()).toISOString(),
  };
}

const HEX32 = /^0x[0-9a-fA-F]{64}$/;
const ADDR = /^0x[0-9a-fA-F]{40}$/;
const HEX = /^0x([0-9a-fA-F]{2})*$/;
const UINT = /^\d+$/;

function req(cond: unknown, msg: string): void {
  if (!cond) throw new Error(`ペイロード不正: ${msg}`);
}

function isObj(x: unknown): x is Record<string, unknown> {
  return !!x && typeof x === "object" && !Array.isArray(x);
}

/** JSON を読み込み、形式を検証して型付きペイロードを返す（署名の正しさは別途検証）。 */
export function parsePayload(input: unknown): DelegatedAttestPayload {
  req(isObj(input), "オブジェクトではありません");
  const p = input as Record<string, unknown>;
  req(p.type === PAYLOAD_TYPE, `type が "${PAYLOAD_TYPE}" ではありません`);
  req(p.version === 1, "version が 1 ではありません");

  req(isObj(p.domain), "domain がありません");
  const d = p.domain as Record<string, unknown>;
  req(typeof d.name === "string" && typeof d.version === "string", "domain.name/version が文字列ではありません");
  req(typeof d.chainId === "number", "domain.chainId が数値ではありません");
  req(typeof d.verifyingContract === "string" && ADDR.test(d.verifyingContract), "domain.verifyingContract が不正です");

  req(isObj(p.message), "message がありません");
  const m = p.message as Record<string, unknown>;
  req(typeof m.attester === "string" && ADDR.test(m.attester), "message.attester が不正です");
  req(typeof m.recipient === "string" && ADDR.test(m.recipient), "message.recipient が不正です");
  req(typeof m.schema === "string" && HEX32.test(m.schema), "message.schema が不正です");
  req(typeof m.refUID === "string" && HEX32.test(m.refUID), "message.refUID が不正です");
  req(typeof m.data === "string" && HEX.test(m.data), "message.data が不正です");
  req(typeof m.revocable === "boolean", "message.revocable が真偽値ではありません");
  for (const k of ["expirationTime", "value", "deadline"]) {
    req(typeof m[k] === "string" && UINT.test(m[k] as string), `message.${k} が 10 進文字列ではありません`);
  }

  req(isObj(p.signature), "signature がありません");
  const s = p.signature as Record<string, unknown>;
  req(s.v === 27 || s.v === 28 || s.v === 0 || s.v === 1, "signature.v が不正です");
  req(typeof s.r === "string" && HEX32.test(s.r), "signature.r が不正です");
  req(typeof s.s === "string" && HEX32.test(s.s), "signature.s が不正です");

  // 整合性: トップレベルの chainId / proxy と domain の一致
  if (p.chainId !== undefined) req(p.chainId === d.chainId, "chainId と domain.chainId が一致しません");
  if (typeof p.proxy === "string") {
    req(p.proxy.toLowerCase() === String(d.verifyingContract).toLowerCase(), "proxy と domain.verifyingContract が一致しません");
  }
  return input as DelegatedAttestPayload;
}

export function payloadMessage(p: DelegatedAttestPayload): ProxyAttestMessage {
  return {
    attester: p.message.attester,
    schema: p.message.schema,
    recipient: p.message.recipient,
    expirationTime: BigInt(p.message.expirationTime),
    revocable: p.message.revocable,
    refUID: p.message.refUID,
    data: p.message.data,
    value: BigInt(p.message.value),
    deadline: BigInt(p.message.deadline),
  };
}

export function payloadDomain(p: DelegatedAttestPayload): ProxyDomain {
  return {
    name: p.domain.name,
    version: p.domain.version,
    chainId: p.domain.chainId,
    verifyingContract: p.domain.verifyingContract,
  };
}


// ---------------------------------------------------------------- Revoke（EIP712Proxy.revokeByDelegation）

/**
 * 出典: EIP712Proxy.sol
 *   REVOKE_PROXY_TYPEHASH = keccak256("Revoke(address revoker,bytes32 schema,bytes32 uid,uint256 value,uint64 deadline)")
 * proxy は _attesters[uid]（= 元の署名者）と revoker の一致を要求する（元の発行者だけが取り消せる）。
 */
export const PROXY_REVOKE_TYPE_STRING =
  "Revoke(address revoker,bytes32 schema,bytes32 uid,uint256 value,uint64 deadline)";

export const PROXY_REVOKE_TYPES = {
  Revoke: [
    { name: "revoker", type: "address" },
    { name: "schema", type: "bytes32" },
    { name: "uid", type: "bytes32" },
    { name: "value", type: "uint256" },
    { name: "deadline", type: "uint64" },
  ],
} as const;

export type ProxyRevokeMessage = {
  revoker: Address;
  schema: Hex;
  uid: Hex;
  value: bigint;
  deadline: bigint;
};

export function proxyRevokeTypedData(domain: ProxyDomain, message: ProxyRevokeMessage) {
  return {
    domain: {
      name: domain.name,
      version: domain.version,
      chainId: domain.chainId,
      verifyingContract: domain.verifyingContract,
    },
    types: PROXY_REVOKE_TYPES,
    primaryType: "Revoke" as const,
    message,
  };
}

export function computeProxyRevokeTypeHash(): Hex {
  return keccak256(toBytes(PROXY_REVOKE_TYPE_STRING));
}

export function hashProxyRevoke(domain: ProxyDomain, message: ProxyRevokeMessage): Hex {
  return hashTypedData(proxyRevokeTypedData(domain, message));
}

export async function recoverProxyRevokeSigner(
  domain: ProxyDomain,
  message: ProxyRevokeMessage,
  signature: Hex,
): Promise<Address> {
  return recoverTypedDataAddress({ ...proxyRevokeTypedData(domain, message), signature });
}

export const REVOKE_PAYLOAD_TYPE = "eas-42-eip712proxy-delegated-revoke" as const;

export type DelegatedRevokePayload = {
  type: typeof REVOKE_PAYLOAD_TYPE;
  version: 1;
  chainId: number;
  proxy: Address;
  domain: { name: string; version: string; chainId: number; verifyingContract: Address };
  message: {
    revoker: Address;
    schema: Hex;
    uid: Hex;
    value: string;
    deadline: string;
  };
  signature: { v: number; r: Hex; s: Hex };
  createdAt?: string;
};

export function buildRevokePayload(args: {
  domain: ProxyDomain;
  message: ProxyRevokeMessage;
  signature: Hex;
  now?: Date;
}): DelegatedRevokePayload {
  const m = args.message;
  return {
    type: REVOKE_PAYLOAD_TYPE,
    version: 1,
    chainId: args.domain.chainId,
    proxy: args.domain.verifyingContract,
    domain: { ...args.domain },
    message: {
      revoker: m.revoker,
      schema: m.schema,
      uid: m.uid,
      value: m.value.toString(),
      deadline: m.deadline.toString(),
    },
    signature: splitSignature(args.signature),
    createdAt: (args.now ?? new Date()).toISOString(),
  };
}

/** JSON を読み込み、形式を検証して取り消しペイロードを返す。 */
export function parseRevokePayload(input: unknown): DelegatedRevokePayload {
  req(isObj(input), "オブジェクトではありません");
  const p = input as Record<string, unknown>;
  req(p.type === REVOKE_PAYLOAD_TYPE, `type が "${REVOKE_PAYLOAD_TYPE}" ではありません`);
  req(p.version === 1, "version が 1 ではありません");
  req(isObj(p.domain), "domain がありません");
  const d = p.domain as Record<string, unknown>;
  req(typeof d.name === "string" && typeof d.version === "string", "domain.name/version が文字列ではありません");
  req(typeof d.chainId === "number", "domain.chainId が数値ではありません");
  req(typeof d.verifyingContract === "string" && ADDR.test(d.verifyingContract), "domain.verifyingContract が不正です");
  req(isObj(p.message), "message がありません");
  const m = p.message as Record<string, unknown>;
  req(typeof m.revoker === "string" && ADDR.test(m.revoker), "message.revoker が不正です");
  req(typeof m.schema === "string" && HEX32.test(m.schema), "message.schema が不正です");
  req(typeof m.uid === "string" && HEX32.test(m.uid), "message.uid が不正です");
  for (const k of ["value", "deadline"]) {
    req(typeof m[k] === "string" && UINT.test(m[k] as string), `message.${k} が 10 進文字列ではありません`);
  }
  req(isObj(p.signature), "signature がありません");
  const s = p.signature as Record<string, unknown>;
  req(s.v === 27 || s.v === 28 || s.v === 0 || s.v === 1, "signature.v が不正です");
  req(typeof s.r === "string" && HEX32.test(s.r), "signature.r が不正です");
  req(typeof s.s === "string" && HEX32.test(s.s), "signature.s が不正です");
  if (p.chainId !== undefined) req(p.chainId === d.chainId, "chainId と domain.chainId が一致しません");
  if (typeof p.proxy === "string") {
    req(p.proxy.toLowerCase() === String(d.verifyingContract).toLowerCase(), "proxy と domain.verifyingContract が一致しません");
  }
  return input as DelegatedRevokePayload;
}

export function revokePayloadMessage(p: DelegatedRevokePayload): ProxyRevokeMessage {
  return {
    revoker: p.message.revoker,
    schema: p.message.schema,
    uid: p.message.uid,
    value: BigInt(p.message.value),
    deadline: BigInt(p.message.deadline),
  };
}

export function revokePayloadDomain(p: DelegatedRevokePayload): ProxyDomain {
  return {
    name: p.domain.name,
    version: p.domain.version,
    chainId: p.domain.chainId,
    verifyingContract: p.domain.verifyingContract,
  };
}

// ---------------------------------------------------------------- まとめて発行（EIP712Proxy.multiAttestByDelegation）
/**
 * 出典: EIP712Proxy.sol（eas-contracts e6e9702）
 *   multiAttestByDelegation(MultiDelegatedProxyAttestationRequest[]) — 1 要素 = { schema, data[], signatures[], attester, deadline }
 *   data[j] ごとに「単発の Attest と同じ型付きデータ」の署名が 1 つずつ必要（signatures.length == data.length）。
 *   → 署名は受取人の数 N だけ必要。1 回の署名で N 件、は（デプロイ済みの proxy では）できない。
 *   同じ署名の再利用は UsedSignature で拒否される。署名は schema/attester/deadline を共有し、recipient（と data）だけが違う。
 */
export const BATCH_PAYLOAD_TYPE = "eas-42-eip712proxy-delegated-attest-batch" as const;

export type DelegatedAttestBatchPayload = {
  type: typeof BATCH_PAYLOAD_TYPE;
  version: 1;
  chainId: number;
  proxy: Address;
  domain: { name: string; version: string; chainId: number; verifyingContract: Address };
  schema: Hex;
  attester: Address;
  deadline: string;
  items: {
    recipient: Address;
    expirationTime: string;
    revocable: boolean;
    refUID: Hex;
    data: Hex;
    value: string;
    signature: { v: number; r: Hex; s: Hex };
  }[];
  badge?: { eventName: string; category: string; description: string };
  createdAt?: string;
};

export function buildBatchPayload(args: {
  domain: ProxyDomain;
  attester: Address;
  schema: Hex;
  deadline: bigint;
  items: { message: ProxyAttestMessage; signature: Hex }[];
  badge?: { eventName: string; category: string; description: string };
  now?: Date;
}): DelegatedAttestBatchPayload {
  return {
    type: BATCH_PAYLOAD_TYPE,
    version: 1,
    chainId: args.domain.chainId,
    proxy: args.domain.verifyingContract,
    domain: { ...args.domain },
    schema: args.schema,
    attester: args.attester,
    deadline: args.deadline.toString(),
    items: args.items.map(({ message: m, signature }) => ({
      recipient: m.recipient,
      expirationTime: m.expirationTime.toString(),
      revocable: m.revocable,
      refUID: m.refUID,
      data: m.data,
      value: m.value.toString(),
      signature: splitSignature(signature),
    })),
    ...(args.badge ? { badge: args.badge } : {}),
    createdAt: (args.now ?? new Date()).toISOString(),
  };
}

export function parseBatchPayload(input: unknown): DelegatedAttestBatchPayload {
  req(isObj(input), "オブジェクトではありません");
  const p = input as Record<string, unknown>;
  req(p.type === BATCH_PAYLOAD_TYPE, `type が "${BATCH_PAYLOAD_TYPE}" ではありません`);
  req(p.version === 1, "version が 1 ではありません");
  req(isObj(p.domain), "domain がありません");
  const d = p.domain as Record<string, unknown>;
  req(typeof d.name === "string" && typeof d.version === "string", "domain.name/version が文字列ではありません");
  req(typeof d.chainId === "number", "domain.chainId が数値ではありません");
  req(typeof d.verifyingContract === "string" && ADDR.test(d.verifyingContract), "domain.verifyingContract が不正です");
  req(typeof p.attester === "string" && ADDR.test(p.attester), "attester が不正です");
  req(typeof p.schema === "string" && HEX32.test(p.schema), "schema が不正です");
  req(typeof p.deadline === "string" && UINT.test(p.deadline), "deadline が 10 進文字列ではありません");
  req(Array.isArray(p.items) && p.items.length > 0, "items が空です");
  const seen = new Set<string>();
  (p.items as unknown[]).forEach((it, i) => {
    req(isObj(it), `items[${i}] がオブジェクトではありません`);
    const m = it as Record<string, unknown>;
    req(typeof m.recipient === "string" && ADDR.test(m.recipient), `items[${i}].recipient が不正です`);
    req(typeof m.refUID === "string" && HEX32.test(m.refUID), `items[${i}].refUID が不正です`);
    req(typeof m.data === "string" && HEX.test(m.data), `items[${i}].data が不正です`);
    req(typeof m.revocable === "boolean", `items[${i}].revocable が真偽値ではありません`);
    for (const k of ["expirationTime", "value"]) req(typeof m[k] === "string" && UINT.test(m[k] as string), `items[${i}].${k} が 10 進文字列ではありません`);
    req(isObj(m.signature), `items[${i}].signature がありません`);
    const s = m.signature as Record<string, unknown>;
    req(s.v === 27 || s.v === 28 || s.v === 0 || s.v === 1, `items[${i}].signature.v が不正です`);
    req(typeof s.r === "string" && HEX32.test(s.r), `items[${i}].signature.r が不正です`);
    req(typeof s.s === "string" && HEX32.test(s.s), `items[${i}].signature.s が不正です`);
    const key = `${(m.recipient as string).toLowerCase()}|${(m.data as string).toLowerCase()}|${s.r}|${s.s}`;
    req(!seen.has(key), `items[${i}] が重複しています`);
    seen.add(key);
  });
  if (p.chainId !== undefined) req(p.chainId === d.chainId, "chainId と domain.chainId が一致しません");
  if (typeof p.proxy === "string") req(p.proxy.toLowerCase() === String(d.verifyingContract).toLowerCase(), "proxy と domain.verifyingContract が一致しません");
  return input as DelegatedAttestBatchPayload;
}

export function batchDomain(p: DelegatedAttestBatchPayload): ProxyDomain {
  return { name: p.domain.name, version: p.domain.version, chainId: p.domain.chainId, verifyingContract: p.domain.verifyingContract };
}

/** items[i] を、単発の Attest と同じ ProxyAttestMessage に戻す（署名の検証・ダイジェスト計算用）。 */
export function batchItemMessage(p: DelegatedAttestBatchPayload, i: number): ProxyAttestMessage {
  const it = p.items[i];
  return {
    attester: p.attester,
    schema: p.schema,
    recipient: it.recipient,
    expirationTime: BigInt(it.expirationTime),
    revocable: it.revocable,
    refUID: it.refUID,
    data: it.data,
    value: BigInt(it.value),
    deadline: BigInt(p.deadline),
  };
}

export type AnyPayload =
  | { kind: "attest"; payload: DelegatedAttestPayload }
  | { kind: "attest-batch"; payload: DelegatedAttestBatchPayload }
  | { kind: "revoke"; payload: DelegatedRevokePayload };

/** type フィールドで発行 / 取り消しを判別して検証する（リレイヤーが使う）。 */
export function parseAnyPayload(input: unknown): AnyPayload {
  req(isObj(input), "オブジェクトではありません");
  const t = (input as Record<string, unknown>).type;
  if (t === PAYLOAD_TYPE) return { kind: "attest", payload: parsePayload(input) };
  if (t === BATCH_PAYLOAD_TYPE) return { kind: "attest-batch", payload: parseBatchPayload(input) };
  if (t === REVOKE_PAYLOAD_TYPE) return { kind: "revoke", payload: parseRevokePayload(input) };
  throw new Error(`ペイロード不正: 未対応の type です（"${PAYLOAD_TYPE}" / "${BATCH_PAYLOAD_TYPE}" / "${REVOKE_PAYLOAD_TYPE}"）`);
}

export const EXPECTED = {
  chainId: TESTNET_CHAIN_ID,
  proxy: EIP712_PROXY_ADDRESS,
  schema: BADGE_SCHEMA_UID,
};
