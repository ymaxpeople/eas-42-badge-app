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
  SUPPORTER_SCHEMA_UID,
  getGasFishRelayAddress,
  getGasFishSchemaUid,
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
import { decodeSupporterData, type SupporterBadgeData } from "./pool";
import { decodeGasFishData, type GasFishBadgeData } from "./gasFish";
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
  badgeType?: "event" | "supporter" | "gasfish";
  supporter?: SupporterBadgeData | null;
  gasfish?: GasFishBadgeData | null;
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

const ATTESTED_TOPIC0 = "0x8bf46bf4cfd674fa735a3d63ec1c9ad4153f033c290341f3a588b75685141b35"; // keccak256("Attested(address,address,bytes32,bytes32)")

async function queryBlockscoutLogs(params: URLSearchParams, apiUrl = BLOCKSCOUT_API_URL): Promise<RawAttestedLog[]> {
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

/** Blockscout (Etherscan 互換) API で受取人の Attested ログを取得。範囲制限なしで一括取得できる。 */
export async function fetchAttestedLogsViaBlockscout(
  recipient: Address,
  apiUrl = BLOCKSCOUT_API_URL,
): Promise<RawAttestedLog[]> {
  const mk = (schemaUid: Hex) =>
    new URLSearchParams({
      module: "logs",
      action: "getLogs",
      fromBlock: EAS_DEPLOY_BLOCK.toString(),
      toBlock: "latest",
      address: EAS_ADDRESS,
      topic0: ATTESTED_TOPIC0,
      topic1: pad(recipient, { size: 32 }),
      topic3: schemaUid,
      topic0_1_opr: "and",
      topic1_3_opr: "and",
      topic0_3_opr: "and",
    });
  const gasFishSchemaUid = getGasFishSchemaUid();
  const [eventLogs, supporterLogs, gasFishLogs] = await Promise.all([
    queryBlockscoutLogs(mk(BADGE_SCHEMA_UID), apiUrl),
    queryBlockscoutLogs(mk(SUPPORTER_SCHEMA_UID), apiUrl).catch(() => [] as RawAttestedLog[]),
    gasFishSchemaUid
      ? queryBlockscoutLogs(mk(gasFishSchemaUid), apiUrl).catch(() => [] as RawAttestedLog[])
      : Promise.resolve([] as RawAttestedLog[]),
  ]);
  return [...eventLogs, ...supporterLogs, ...gasFishLogs];
}

/** Blockscout API で発行者（直接発行 attester）の Attested ログを取得。 */
export async function fetchIssuedLogsViaBlockscout(
  attester: Address,
  apiUrl = BLOCKSCOUT_API_URL,
): Promise<RawAttestedLog[]> {
  const params = new URLSearchParams({
    module: "logs",
    action: "getLogs",
    fromBlock: EAS_DEPLOY_BLOCK.toString(),
    toBlock: "latest",
    address: EAS_ADDRESS,
    topic0: ATTESTED_TOPIC0,
    topic2: pad(attester, { size: 32 }),
    topic3: BADGE_SCHEMA_UID,
    topic0_2_opr: "and",
    topic2_3_opr: "and",
    topic0_3_opr: "and",
  });
  return queryBlockscoutLogs(params, apiUrl);
}

async function queryRpcLogsChunked(
  args: { recipient?: Address; attester?: Address; schemaUID: Hex },
  client: PublicClient,
  fromBlock = EAS_DEPLOY_BLOCK,
): Promise<RawAttestedLog[]> {
  const latest = await client.getBlockNumber();
  const out: RawAttestedLog[] = [];
  const step = RPC_LOG_RANGE_LIMIT - 1n;
  for (let from = fromBlock; from <= latest; from += step + 1n) {
    let to = from + step;
    if (to > latest) to = latest;
    const logs = (await client.getLogs({
      address: EAS_ADDRESS,
      event: ATTESTED_EVENT,
      args,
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

/** RPC eth_getLogs を 10000 ブロックずつ分割して取得（テストネット RPC の範囲制限対策）。 */
export async function fetchAttestedLogsViaRpc(
  recipient: Address,
  client: PublicClient,
  fromBlock = EAS_DEPLOY_BLOCK,
): Promise<RawAttestedLog[]> {
  const gasFishSchemaUid = getGasFishSchemaUid();
  const [eventLogs, supporterLogs, gasFishLogs] = await Promise.all([
    queryRpcLogsChunked({ recipient, schemaUID: BADGE_SCHEMA_UID }, client, fromBlock),
    queryRpcLogsChunked({ recipient, schemaUID: SUPPORTER_SCHEMA_UID }, client, fromBlock).catch(
      () => [] as RawAttestedLog[],
    ),
    gasFishSchemaUid
      ? queryRpcLogsChunked({ recipient, schemaUID: gasFishSchemaUid }, client, fromBlock).catch(
          () => [] as RawAttestedLog[],
        )
      : Promise.resolve([] as RawAttestedLog[]),
  ]);
  return [...eventLogs, ...supporterLogs, ...gasFishLogs];
}

export async function fetchIssuedLogsViaRpc(
  attester: Address,
  client: PublicClient,
  fromBlock = EAS_DEPLOY_BLOCK,
): Promise<RawAttestedLog[]> {
  return queryRpcLogsChunked({ attester, schemaUID: BADGE_SCHEMA_UID }, client, fromBlock);
}

async function fetchLogsWithFallback(
  bsFn: () => Promise<RawAttestedLog[]>,
  rpcFn: (fromBlock?: bigint) => Promise<RawAttestedLog[]>,
  client: PublicClient,
  prefer: LogSource = "blockscout",
): Promise<{ logs: RawAttestedLog[]; source: LogSource; fallbackReason?: string }> {
  if (prefer === "rpc") return { logs: await rpcFn(), source: "rpc" };
  try {
    const bs = await bsFn();
    try {
      const latest = await client.getBlockNumber();
      const from = latest > RPC_LOG_RANGE_LIMIT - 1n ? latest - (RPC_LOG_RANGE_LIMIT - 1n) : 0n;
      const recent = await rpcFn(from > EAS_DEPLOY_BLOCK ? from : EAS_DEPLOY_BLOCK);
      const known = new Set(bs.map((l) => l.uid.toLowerCase()));
      for (const l of recent) if (!known.has(l.uid.toLowerCase())) bs.push(l);
    } catch {
      /* 補完に失敗しても Blockscout の結果だけで続行 */
    }
    return { logs: bs, source: "blockscout" };
  } catch (err) {
    const logs = await rpcFn();
    return { logs, source: "rpc", fallbackReason: (err as Error).message };
  }
}

export async function fetchAttestedLogs(
  recipient: Address,
  client: PublicClient,
  prefer: LogSource = "blockscout",
): Promise<{ logs: RawAttestedLog[]; source: LogSource; fallbackReason?: string }> {
  return fetchLogsWithFallback(
    () => fetchAttestedLogsViaBlockscout(recipient),
    (from) => fetchAttestedLogsViaRpc(recipient, client, from),
    client,
    prefer,
  );
}

export async function fetchIssuedLogs(
  attester: Address,
  client: PublicClient,
  prefer: LogSource = "blockscout",
): Promise<{ logs: RawAttestedLog[]; source: LogSource; fallbackReason?: string }> {
  return fetchLogsWithFallback(
    () => fetchIssuedLogsViaBlockscout(attester),
    (from) => fetchIssuedLogsViaRpc(attester, client, from),
    client,
    prefer,
  );
}

async function hydrateBadgesFromLogs(
  logs: RawAttestedLog[],
  client: PublicClient,
  match: (att: { recipient: Address; attester: Address }) => boolean,
  nowSecOverride?: number,
): Promise<Badge[]> {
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
    const schemaLower = att.schema.toLowerCase();
    const gasFishSchemaUid = getGasFishSchemaUid();
    const gasFishRelayAddr = getGasFishRelayAddress();
    const isSupporter = schemaLower === SUPPORTER_SCHEMA_UID.toLowerCase();
    const isEvent = schemaLower === BADGE_SCHEMA_UID.toLowerCase();
    const isGasFish =
      !!gasFishSchemaUid &&
      !!gasFishRelayAddr &&
      schemaLower === gasFishSchemaUid.toLowerCase() &&
      att.attester.toLowerCase() === gasFishRelayAddr.toLowerCase();
    if (!isEvent && !isSupporter && !isGasFish) continue;
    if (!match(att)) continue;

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
    let supporter: SupporterBadgeData | null = null;
    let gasfish: GasFishBadgeData | null = null;
    if (isSupporter) {
      try {
        supporter = decodeSupporterData(att.data);
      } catch {
        supporter = null;
      }
    } else if (isGasFish) {
      try {
        gasfish = decodeGasFishData(att.data);
      } catch {
        gasfish = null;
      }
    } else {
      try {
        data = decodeBadgeData(att.data);
      } catch {
        data = null;
      }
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
      badgeType: isSupporter ? "supporter" : isGasFish ? "gasfish" : "event",
      supporter,
      gasfish,
      data,
      rawData: att.data,
      txHash: log.txHash,
      blockNumber: log.blockNumber,
    });
  }
  badges.sort((a, b) => (a.time === b.time ? 0 : a.time > b.time ? -1 : 1));
  return badges;
}

/** 受取人アドレスのログ UID から EAS.getAttestation を読み、バッジ情報に組み立てる。 */
export async function loadBadges(
  recipient: Address,
  client: PublicClient,
  prefer: LogSource = "blockscout",
  /** 現在時刻（Unix 秒）。省略時は端末時刻。テスト用。 */
  nowSecOverride?: number,
): Promise<{ badges: Badge[]; source: LogSource; fallbackReason?: string }> {
  const { logs, source, fallbackReason } = await fetchAttestedLogs(recipient, client, prefer);
  const badges = await hydrateBadgesFromLogs(
    logs,
    client,
    (att) => att.recipient.toLowerCase() === recipient.toLowerCase(),
    nowSecOverride,
  );
  return { badges, source, fallbackReason };
}

/** 発行者アドレスの直接発行（attester）ログからバッジ情報に組み立てる。 */
export async function loadIssuedBadges(
  attester: Address,
  client: PublicClient,
  prefer: LogSource = "blockscout",
  nowSecOverride?: number,
): Promise<{ badges: Badge[]; source: LogSource; fallbackReason?: string }> {
  const { logs, source, fallbackReason } = await fetchIssuedLogs(attester, client, prefer);
  const badges = await hydrateBadgesFromLogs(
    logs,
    client,
    (att) => att.attester.toLowerCase() === attester.toLowerCase(),
    nowSecOverride,
  );
  return { badges, source, fallbackReason };
}
