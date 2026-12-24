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
  appChain,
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
    chain: appChain,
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

/** 一部のバッジ種別（サポーター / Gas FISH）のログが、Blockscout と RPC の両方で取得できなかったときに入る。 */
export type PartialBadgeKind = "supporter" | "gasfish";

export type AttestedLogsResult = {
  logs: RawAttestedLog[];
  source: LogSource;
  fallbackReason?: string;
  /** 取得できなかったバッジ種別。空なら全種別を取得できた。 */
  partialFailures: PartialBadgeKind[];
};

type LogBatch = { logs: RawAttestedLog[]; partialFailures: PartialBadgeKind[] };

type ExtraSchema = { kind: PartialBadgeKind; schemaUid: Hex };

/** 受取人ログで、イベントバッジに加えて取得するスキーマ（サポーター・Gas FISH）。 */
function extraRecipientSchemas(): ExtraSchema[] {
  const out: ExtraSchema[] = [{ kind: "supporter", schemaUid: SUPPORTER_SCHEMA_UID }];
  const gf = getGasFishSchemaUid();
  if (gf) out.push({ kind: "gasfish", schemaUid: gf });
  return out;
}

/** Blockscout (Etherscan 互換) API で受取人の Attested ログを取得。範囲制限なしで一括取得できる。 */
export async function fetchAttestedLogsViaBlockscout(
  recipient: Address,
  apiUrl = BLOCKSCOUT_API_URL,
): Promise<RawAttestedLog[]> {
  return (await fetchAttestedBatchViaBlockscout(recipient, apiUrl)).logs;
}

async function fetchAttestedBatchViaBlockscout(recipient: Address, apiUrl = BLOCKSCOUT_API_URL): Promise<LogBatch> {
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
  const extras = extraRecipientSchemas();
  // イベントバッジの取得失敗は throw して呼び出し側の RPC フォールバックに任せる。
  // 追加スキーマの失敗は握り潰さず、どの種別が取れなかったかを返す（呼び出し側でもう一方の取得元を試す）。
  const [eventLogs, ...extraResults] = await Promise.all([
    queryBlockscoutLogs(mk(BADGE_SCHEMA_UID), apiUrl),
    ...extras.map((e) =>
      queryBlockscoutLogs(mk(e.schemaUid), apiUrl).then(
        (logs) => ({ logs, ok: true }),
        () => ({ logs: [] as RawAttestedLog[], ok: false }),
      ),
    ),
  ]);
  const partialFailures = extras.filter((_, i) => !extraResults[i].ok).map((e) => e.kind);
  return { logs: [...eventLogs, ...extraResults.flatMap((r) => r.logs)], partialFailures };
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

/** RPC eth_getLogs の分割取得を同時に走らせる最大数（RPC に負荷をかけすぎない上限）。 */
export const RPC_LOG_CONCURRENCY = 4;

/** 同時実行数を limit に抑えつつ items を処理し、結果を入力と同じ順序で返す。1 件でも失敗したら reject。 */
export async function mapWithConcurrency<T, R>(
  items: readonly T[],
  limit: number,
  fn: (item: T, index: number) => Promise<R>,
): Promise<R[]> {
  const results: R[] = new Array(items.length);
  let next = 0;
  const workers = Array.from({ length: Math.max(1, Math.min(limit, items.length)) }, async () => {
    while (next < items.length) {
      const i = next++;
      results[i] = await fn(items[i], i);
    }
  });
  await Promise.all(workers);
  return results;
}

async function queryRpcLogsChunked(
  args: { recipient?: Address; attester?: Address; schemaUID: Hex },
  client: PublicClient,
  fromBlock = EAS_DEPLOY_BLOCK,
): Promise<RawAttestedLog[]> {
  const latest = await client.getBlockNumber();
  const step = RPC_LOG_RANGE_LIMIT - 1n;
  const ranges: { from: bigint; to: bigint }[] = [];
  for (let from = fromBlock; from <= latest; from += step + 1n) {
    let to = from + step;
    if (to > latest) to = latest;
    ranges.push({ from, to });
  }
  // 10,000 ブロックずつを最大 RPC_LOG_CONCURRENCY 並列で取得（直列だとチェーンが伸びるほど遅い）。
  // 429 などは viem の http トランスポートの再試行（既定 3 回・指数バックオフ）に任せる。
  const chunks = await mapWithConcurrency(ranges, RPC_LOG_CONCURRENCY, ({ from, to }) =>
    client.getLogs({
      address: EAS_ADDRESS,
      event: ATTESTED_EVENT,
      args,
      fromBlock: from,
      toBlock: to,
    }) as Promise<Log<bigint, number, false, typeof ATTESTED_EVENT>[]>,
  );
  const out: RawAttestedLog[] = [];
  for (const logs of chunks) {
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
  return (await fetchAttestedBatchViaRpc(recipient, client, fromBlock)).logs;
}

async function fetchAttestedBatchViaRpc(
  recipient: Address,
  client: PublicClient,
  fromBlock = EAS_DEPLOY_BLOCK,
): Promise<LogBatch> {
  const extras = extraRecipientSchemas();
  const [eventLogs, ...extraResults] = await Promise.all([
    queryRpcLogsChunked({ recipient, schemaUID: BADGE_SCHEMA_UID }, client, fromBlock),
    ...extras.map((e) =>
      queryRpcLogsChunked({ recipient, schemaUID: e.schemaUid }, client, fromBlock).then(
        (logs) => ({ logs, ok: true }),
        () => ({ logs: [] as RawAttestedLog[], ok: false }),
      ),
    ),
  ]);
  const partialFailures = extras.filter((_, i) => !extraResults[i].ok).map((e) => e.kind);
  return { logs: [...eventLogs, ...extraResults.flatMap((r) => r.logs)], partialFailures };
}

export async function fetchIssuedLogsViaRpc(
  attester: Address,
  client: PublicClient,
  fromBlock = EAS_DEPLOY_BLOCK,
): Promise<RawAttestedLog[]> {
  return queryRpcLogsChunked({ attester, schemaUID: BADGE_SCHEMA_UID }, client, fromBlock);
}

function mergeLogs(base: RawAttestedLog[], extra: RawAttestedLog[]): void {
  const known = new Set(base.map((l) => l.uid.toLowerCase()));
  for (const l of extra) if (!known.has(l.uid.toLowerCase())) base.push(l);
}

async function recentFromBlock(client: PublicClient): Promise<bigint> {
  const latest = await client.getBlockNumber();
  const from = latest > RPC_LOG_RANGE_LIMIT - 1n ? latest - (RPC_LOG_RANGE_LIMIT - 1n) : 0n;
  return from > EAS_DEPLOY_BLOCK ? from : EAS_DEPLOY_BLOCK;
}

/**
 * 片方の取得元で取れなかった追加スキーマを、もう片方の取得元で取り直す。
 * 取り直せたものは logs に合流し、両方で取れなかった種別だけを partialFailures に残す。
 */
async function recoverPartial(
  batch: LogBatch,
  logs: RawAttestedLog[],
  retry: (schemaUid: Hex) => Promise<RawAttestedLog[]>,
): Promise<PartialBadgeKind[]> {
  if (batch.partialFailures.length === 0) return [];
  const extras = extraRecipientSchemas();
  const remaining: PartialBadgeKind[] = [];
  await Promise.all(
    batch.partialFailures.map(async (kind) => {
      const schema = extras.find((e) => e.kind === kind);
      if (!schema) return;
      try {
        mergeLogs(logs, await retry(schema.schemaUid));
      } catch {
        remaining.push(kind);
      }
    }),
  );
  return remaining.sort();
}

async function fetchLogsWithFallback(
  bsFn: () => Promise<LogBatch>,
  rpcFn: (fromBlock?: bigint) => Promise<LogBatch>,
  client: PublicClient,
  prefer: LogSource = "blockscout",
  rpcOne?: (schemaUid: Hex, fromBlock?: bigint) => Promise<RawAttestedLog[]>,
  bsOne?: (schemaUid: Hex) => Promise<RawAttestedLog[]>,
): Promise<AttestedLogsResult> {
  if (prefer === "rpc") {
    const rpc = await rpcFn();
    let partialFailures = rpc.partialFailures;
    if (bsOne && partialFailures.length > 0) partialFailures = await recoverPartial(rpc, rpc.logs, (u) => bsOne(u));
    return { logs: rpc.logs, source: "rpc", partialFailures };
  }
  try {
    const bs = await bsFn();
    let partialFailures = bs.partialFailures;
    if (rpcOne && partialFailures.length > 0) {
      // Blockscout で取れなかった種別だけ RPC で全期間取り直す
      partialFailures = await recoverPartial(bs, bs.logs, (u) => rpcOne(u));
    }
    try {
      const from = await recentFromBlock(client);
      const recent = await rpcFn(from);
      mergeLogs(bs.logs, recent.logs);
    } catch {
      /* 補完に失敗しても Blockscout の結果だけで続行 */
    }
    return { logs: bs.logs, source: "blockscout", partialFailures };
  } catch (err) {
    const rpc = await rpcFn();
    let partialFailures = rpc.partialFailures;
    if (bsOne && partialFailures.length > 0) partialFailures = await recoverPartial(rpc, rpc.logs, (u) => bsOne(u));
    return { logs: rpc.logs, source: "rpc", fallbackReason: (err as Error).message, partialFailures };
  }
}

export async function fetchAttestedLogs(
  recipient: Address,
  client: PublicClient,
  prefer: LogSource = "blockscout",
): Promise<AttestedLogsResult> {
  const mkBs = (schemaUid: Hex) => {
    const params = new URLSearchParams({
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
    return queryBlockscoutLogs(params);
  };
  return fetchLogsWithFallback(
    () => fetchAttestedBatchViaBlockscout(recipient),
    (from) => fetchAttestedBatchViaRpc(recipient, client, from),
    client,
    prefer,
    (schemaUid, from) => queryRpcLogsChunked({ recipient, schemaUID: schemaUid }, client, from),
    (schemaUid) => mkBs(schemaUid),
  );
}

export async function fetchIssuedLogs(
  attester: Address,
  client: PublicClient,
  prefer: LogSource = "blockscout",
): Promise<AttestedLogsResult> {
  return fetchLogsWithFallback(
    async () => ({ logs: await fetchIssuedLogsViaBlockscout(attester), partialFailures: [] }),
    async (from) => ({ logs: await fetchIssuedLogsViaRpc(attester, client, from), partialFailures: [] }),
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
): Promise<{ badges: Badge[]; source: LogSource; fallbackReason?: string; partialFailures: PartialBadgeKind[] }> {
  const { logs, source, fallbackReason, partialFailures } = await fetchAttestedLogs(recipient, client, prefer);
  const badges = await hydrateBadgesFromLogs(
    logs,
    client,
    (att) => att.recipient.toLowerCase() === recipient.toLowerCase(),
    nowSecOverride,
  );
  return { badges, source, fallbackReason, partialFailures };
}

/** 発行者アドレスの直接発行（attester）ログからバッジ情報に組み立てる。 */
export async function loadIssuedBadges(
  attester: Address,
  client: PublicClient,
  prefer: LogSource = "blockscout",
  nowSecOverride?: number,
): Promise<{ badges: Badge[]; source: LogSource; fallbackReason?: string; partialFailures: PartialBadgeKind[] }> {
  const { logs, source, fallbackReason, partialFailures } = await fetchIssuedLogs(attester, client, prefer);
  const badges = await hydrateBadgesFromLogs(
    logs,
    client,
    (att) => att.attester.toLowerCase() === attester.toLowerCase(),
    nowSecOverride,
  );
  return { badges, source, fallbackReason, partialFailures };
}
