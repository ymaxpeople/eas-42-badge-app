import {
  createPublicClient,
  fallback,
  http,
  pad,
  parseAbiItem,
  type Address,
  type Hex,
  type Log,
  type PublicClient,
} from "viem";
import {
  BADGE_SCHEMA_UID,
  BLOCKSCOUT_API_URL,
  EAS_ADDRESS,
  EAS_DEPLOY_BLOCK,
  EIP712_PROXY_ADDRESS,
  RPC_LOG_RANGE_LIMIT,
  RPC_URLS,
  testnetChain,
} from "./chain";
import { easAbi, proxyAbi } from "./abi";
import { decodeBadgeData, type BadgeData } from "./schema";
import { badgeStatus, type BadgeStatus } from "./expiry";

export const ATTESTED_EVENT = parseAbiItem(
  "event Attested(address indexed recipient, address indexed attester, bytes32 uid, bytes32 indexed schemaUID)",
);

export type LogSource = "blockscout" | "rpc";

export type Badge = {
  uid: Hex;
  recipient: Address;
  /** EAS 上の attester。肩代わり発行（EIP712Proxy 経由）の場合は proxy アドレスになる。 */
  easAttester: Address;
  /** 実際の発行者。proxy 経由なら proxy.getAttester(uid)、それ以外は EAS の attester。 */
  issuer: Address;
  delegatedViaProxy: boolean;
  time: bigint;
  expirationTime: bigint;
  revocationTime: bigint;
  revoked: boolean;
  expired: boolean;
  status: BadgeStatus;
  revocable: boolean;
  refUID: Hex;
  data: BadgeData | null;
  rawData: Hex;
  txHash: Hex | null;
  blockNumber: bigint | null;
};

export function makePublicClient(rpcUrl?: string): PublicClient {
  const urls = rpcUrl ? [rpcUrl] : [...RPC_URLS];
  return createPublicClient({
    chain: testnetChain,
    transport: urls.length === 1 ? http(urls[0]) : fallback(urls.map((u) => http(u))),
  });
}

type RawAttestedLog = {
  uid: Hex;
  recipient: Address;
  attester: Address;
  blockNumber: bigint | null;
  txHash: Hex | null;
};

function topicAddress(topic: string): Address {
  return ("0x" + topic.slice(26)) as Address;
}

/** Blockscout (Etherscan 互換) API で Attested ログを取得。範囲制限なしで一括取得できる。 */
export async function fetchAttestedLogsViaBlockscout(
  recipient: Address,
  apiUrl = BLOCKSCOUT_API_URL,
): Promise<RawAttestedLog[]> {
  const topic0 = "0x8bf46bf4cfd674fa735a3d63ec1c9ad4153f033c290341f3a588b75685141b35"; // keccak256("Attested(address,address,bytes32,bytes32)")
  const params = new URLSearchParams({
    module: "logs",
    action: "getLogs",
    fromBlock: EAS_DEPLOY_BLOCK.toString(),
    toBlock: "latest",
    address: EAS_ADDRESS,
    topic0,
    topic1: pad(recipient, { size: 32 }),
    topic3: BADGE_SCHEMA_UID,
    topic0_1_opr: "and",
    topic1_3_opr: "and",
    topic0_3_opr: "and",
  });
  const res = await fetch(`${apiUrl}?${params.toString()}`);
  if (!res.ok) throw new Error(`Blockscout API HTTP ${res.status}`);
  const json = (await res.json()) as { status: string; message: string; result: unknown };
  if (!Array.isArray(json.result)) {
    if (/no logs/i.test(json.message ?? "")) return [];
    throw new Error(`Blockscout API: ${json.message}`);
  }
  return (json.result as Array<Record<string, unknown>>).map((l) => {
    const topics = l.topics as string[];
    return {
      uid: l.data as Hex,
      recipient: topicAddress(topics[1]),
      attester: topicAddress(topics[2]),
      blockNumber: l.blockNumber ? BigInt(l.blockNumber as string) : null,
      txHash: (l.transactionHash as Hex) ?? null,
    };
  });
}

/** RPC eth_getLogs を 10000 ブロックずつ分割して取得（テストネット RPC の範囲制限対策）。 */
export async function fetchAttestedLogsViaRpc(
  recipient: Address,
  client: PublicClient,
  fromBlock = EAS_DEPLOY_BLOCK,
): Promise<RawAttestedLog[]> {
  const latest = await client.getBlockNumber();
  const out: RawAttestedLog[] = [];
  // テストネット RPC の制限は「最大 10000 ブロック」（to - from < 10000 でないとエラー）。
  // 余裕をみて 1 チャンク 10000 ブロック（to = from + 9999）。
  const step = RPC_LOG_RANGE_LIMIT - 1n;
  for (let from = fromBlock; from <= latest; from += step + 1n) {
    let to = from + step;
    if (to > latest) to = latest;
    const logs = (await client.getLogs({
      address: EAS_ADDRESS,
      event: ATTESTED_EVENT,
      args: { recipient, schemaUID: BADGE_SCHEMA_UID },
      fromBlock: from,
      toBlock: to,
    })) as Log<bigint, number, false, typeof ATTESTED_EVENT>[];
    for (const l of logs) {
      out.push({
        uid: l.args.uid as Hex,
        recipient: l.args.recipient as Address,
        attester: l.args.attester as Address,
        blockNumber: l.blockNumber,
        txHash: l.transactionHash,
      });
    }
  }
  return out;
}

export async function fetchAttestedLogs(
  recipient: Address,
  client: PublicClient,
  prefer: LogSource = "blockscout",
): Promise<{ logs: RawAttestedLog[]; source: LogSource; fallbackReason?: string }> {
  if (prefer === "rpc") return { logs: await fetchAttestedLogsViaRpc(recipient, client), source: "rpc" };
  if (prefer === "blockscout") {
    try {
      const bs = await fetchAttestedLogsViaBlockscout(recipient);
      // Blockscout のインデックスは数秒〜遅れることがあるため、直近 1 チャンク分は RPC で補完して UID で統合する。
      try {
        const latest = await client.getBlockNumber();
        const from = latest > RPC_LOG_RANGE_LIMIT - 1n ? latest - (RPC_LOG_RANGE_LIMIT - 1n) : 0n;
        const recent = await fetchAttestedLogsViaRpc(recipient, client, from > EAS_DEPLOY_BLOCK ? from : EAS_DEPLOY_BLOCK);
        const known = new Set(bs.map((l) => l.uid.toLowerCase()));
        for (const l of recent) if (!known.has(l.uid.toLowerCase())) bs.push(l);
      } catch {
        /* 補完に失敗しても Blockscout の結果だけで続行 */
      }
      return { logs: bs, source: "blockscout" };
    } catch (err) {
      const logs = await fetchAttestedLogsViaRpc(recipient, client);
      return { logs, source: "rpc", fallbackReason: (err as Error).message };
    }
  }
  return { logs: await fetchAttestedLogsViaRpc(recipient, client), source: "rpc" };
}

/** ログの UID から EAS.getAttestation を読み、バッジ情報に組み立てる。 */
export async function loadBadges(
  recipient: Address,
  client: PublicClient,
  prefer: LogSource = "blockscout",
  /** 現在時刻（Unix 秒）。省略時は端末時刻。テスト用。 */
  nowSecOverride?: number,
): Promise<{ badges: Badge[]; source: LogSource; fallbackReason?: string }> {
  const { logs, source, fallbackReason } = await fetchAttestedLogs(recipient, client, prefer);
  const now = BigInt(nowSecOverride ?? Math.floor(Date.now() / 1000));
  const seen = new Set<string>();
  const badges: Badge[] = [];
  for (const log of logs) {
    const key = log.uid.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    const att = await client.readContract({
      address: EAS_ADDRESS,
      abi: easAbi,
      functionName: "getAttestation",
      args: [log.uid],
    });
    if (att.schema.toLowerCase() !== BADGE_SCHEMA_UID.toLowerCase()) continue;
    if (att.recipient.toLowerCase() !== recipient.toLowerCase()) continue;

    const delegatedViaProxy = att.attester.toLowerCase() === EIP712_PROXY_ADDRESS.toLowerCase();
    let issuer = att.attester;
    if (delegatedViaProxy) {
      try {
        const original = await client.readContract({
          address: EIP712_PROXY_ADDRESS,
          abi: proxyAbi,
          functionName: "getAttester",
          args: [log.uid],
        });
        if (original !== "0x0000000000000000000000000000000000000000") issuer = original;
      } catch {
        /* proxy 参照に失敗した場合は EAS の attester（proxy）のまま */
      }
    }

    let data: BadgeData | null = null;
    try {
      data = decodeBadgeData(att.data);
    } catch {
      data = null;
    }
    const status = badgeStatus(att, now);
    const revoked = status === "revoked";
    const expired = att.expirationTime !== 0n && att.expirationTime <= now;
    badges.push({
      uid: att.uid,
      recipient: att.recipient,
      easAttester: att.attester,
      issuer,
      delegatedViaProxy,
      time: att.time,
      expirationTime: att.expirationTime,
      revocationTime: att.revocationTime,
      revoked,
      expired,
      status,
      revocable: att.revocable,
      refUID: att.refUID,
      data,
      rawData: att.data,
      txHash: log.txHash,
      blockNumber: log.blockNumber,
    });
  }
  badges.sort((a, b) => (a.time === b.time ? 0 : a.time > b.time ? -1 : 1));
  return { badges, source, fallbackReason };
}
