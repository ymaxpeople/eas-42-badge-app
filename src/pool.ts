import {
  decodeAbiParameters,
  formatEther,
  parseEther,
  type Address,
  type Hex,
  type PublicClient,
} from "viem";
import { OWNERLESS_POOL_ADDRESS } from "./chain";
import { encodeBadgeData, type BadgeData } from "./schema";

/** OwnerlessDonationRelayPool の確定パラメータ（Phase A 初期値）。 */
export const POOL_PARAMS = {
  minDonationWei: 10_000_000_000_000_000n, // 0.01 TEST42
  tier2ThresholdWei: 100_000_000_000_000_000n, // 0.1 TEST42
  tier3ThresholdWei: 1_000_000_000_000_000_000n, // 1 TEST42
  maxReimbursementPerTxWei: 20_000_000_000_000_000n, // 0.02 TEST42
  dailyBudgetWei: 50_000_000_000_000_000n, // 0.05 TEST42
  maxDeadlineWindowSec: 3600, // 1 hour
  defaultDeadlineWindowSec: 1800, // 30 min
  maxDataBytes: 1024,
  warnDataBytes: 900,
  estimatedRelayGas: 528_390n,
} as const;

export const DONATION_PRESETS = ["0.01", "0.1", "1"] as const;
export const DEFAULT_DONATION_PRESET = "0.1";

export const OWNERLESS_POOL_ABI = [
  {
    name: "donate",
    type: "function",
    stateMutability: "payable",
    inputs: [],
    outputs: [{ name: "uid", type: "bytes32" }],
  },
  {
    name: "poolStatus",
    type: "function",
    stateMutability: "view",
    inputs: [],
    outputs: [
      { name: "balanceWei", type: "uint256" },
      { name: "budgetWei", type: "uint256" },
      { name: "spentTodayWei", type: "uint256" },
      { name: "remainingTodayWei", type: "uint256" },
      { name: "effectiveGasPriceCapWei", type: "uint256" },
      { name: "dayIndex", type: "uint256" },
    ],
  },
  {
    name: "donorStats",
    type: "function",
    stateMutability: "view",
    inputs: [{ name: "donor", type: "address" }],
    outputs: [
      { name: "count", type: "uint32" },
      { name: "cumulativeWei", type: "uint256" },
    ],
  },
  {
    name: "relayAttestByDelegation",
    type: "function",
    stateMutability: "nonpayable",
    inputs: [
      {
        name: "request",
        type: "tuple",
        components: [
          { name: "schema", type: "bytes32" },
          {
            name: "data",
            type: "tuple",
            components: [
              { name: "recipient", type: "address" },
              { name: "expirationTime", type: "uint64" },
              { name: "revocable", type: "bool" },
              { name: "refUID", type: "bytes32" },
              { name: "data", type: "bytes" },
              { name: "value", type: "uint256" },
            ],
          },
          {
            name: "signature",
            type: "tuple",
            components: [
              { name: "v", type: "uint8" },
              { name: "r", type: "bytes32" },
              { name: "s", type: "bytes32" },
            ],
          },
          { name: "attester", type: "address" },
          { name: "deadline", type: "uint64" },
        ],
      },
    ],
    outputs: [{ name: "uid", type: "bytes32" }],
  },
  {
    name: "relayRevokeByDelegation",
    type: "function",
    stateMutability: "nonpayable",
    inputs: [
      {
        name: "request",
        type: "tuple",
        components: [
          { name: "schema", type: "bytes32" },
          {
            name: "data",
            type: "tuple",
            components: [
              { name: "uid", type: "bytes32" },
              { name: "value", type: "uint256" },
            ],
          },
          {
            name: "signature",
            type: "tuple",
            components: [
              { name: "v", type: "uint8" },
              { name: "r", type: "bytes32" },
              { name: "s", type: "bytes32" },
            ],
          },
          { name: "revoker", type: "address" },
          { name: "deadline", type: "uint64" },
        ],
      },
    ],
    outputs: [],
  },
  {
    name: "Donated",
    type: "event",
    anonymous: false,
    inputs: [
      { name: "donor", type: "address", indexed: true },
      { name: "uid", type: "bytes32", indexed: true },
      { name: "tier", type: "uint8", indexed: false },
      { name: "amountWei", type: "uint256", indexed: false },
      { name: "donationCount", type: "uint32", indexed: false },
      { name: "cumulativeWei", type: "uint256", indexed: false },
    ],
  },
] as const;

export type PoolStatus = {
  balanceWei: bigint;
  budgetWei: bigint;
  spentTodayWei: bigint;
  remainingTodayWei: bigint;
  effectiveGasPriceCapWei: bigint;
  dayIndex: bigint;
};

export type PoolAvailability = "loading" | "available" | "daily-limit" | "low-balance" | "error";

export type PoolState = {
  availability: PoolAvailability;
  status?: PoolStatus;
  lowWarning?: boolean;
  errorMessage?: string;
};

/** プール状態から無料枠の可否を判定する（コントラクト仕様: 残0のみ拒否、残りが少なければ注意表示）。 */
export function classifyPoolAvailability(status: PoolStatus): {
  availability: "available" | "daily-limit" | "low-balance";
  lowWarning: boolean;
} {
  if (status.remainingTodayWei === 0n) {
    return { availability: "daily-limit", lowWarning: false };
  }
  if (status.balanceWei === 0n) {
    return { availability: "low-balance", lowWarning: false };
  }
  const estPerTx =
    status.effectiveGasPriceCapWei > 0n
      ? POOL_PARAMS.estimatedRelayGas * status.effectiveGasPriceCapWei
      : 0n;
  const lowWarning =
    estPerTx > 0n && (status.balanceWei < estPerTx || status.remainingTodayWei < estPerTx);
  return { availability: "available", lowWarning };
}

export async function fetchPoolStatus(
  client: PublicClient,
  poolAddress: Address = OWNERLESS_POOL_ADDRESS,
): Promise<PoolStatus> {
  const res = await client.readContract({
    address: poolAddress,
    abi: OWNERLESS_POOL_ABI,
    functionName: "poolStatus",
  });
  return {
    balanceWei: res[0],
    budgetWei: res[1],
    spentTodayWei: res[2],
    remainingTodayWei: res[3],
    effectiveGasPriceCapWei: res[4],
    dayIndex: res[5],
  };
}

export async function fetchDonorStats(
  client: PublicClient,
  donor: Address,
  poolAddress: Address = OWNERLESS_POOL_ADDRESS,
): Promise<{ count: number; cumulativeWei: bigint }> {
  const res = await client.readContract({
    address: poolAddress,
    abi: OWNERLESS_POOL_ABI,
    functionName: "donorStats",
    args: [donor],
  });
  return { count: Number(res[0]), cumulativeWei: res[1] };
}

/** 寄付額（wei）からティアを整数比較で判定する。最低額未満は 0。 */
export function computeDonationTier(wei: bigint): 0 | 1 | 2 | 3 {
  if (wei < POOL_PARAMS.minDonationWei) return 0;
  if (wei < POOL_PARAMS.tier2ThresholdWei) return 1;
  if (wei < POOL_PARAMS.tier3ThresholdWei) return 2;
  return 3;
}

/** 次のティアまでに必要な差額（wei）。Tier 3 以上または最低額未満は null。 */
export function nextTierDelta(wei: bigint): { nextTier: 2 | 3; diffWei: bigint } | null {
  const tier = computeDonationTier(wei);
  if (tier === 1) {
    return { nextTier: 2, diffWei: POOL_PARAMS.tier2ThresholdWei - wei };
  }
  if (tier === 2) {
    return { nextTier: 3, diffWei: POOL_PARAMS.tier3ThresholdWei - wei };
  }
  return null;
}

export type DonationInputResult =
  | { ok: true; wei: bigint; tier: 1 | 2 | 3 }
  | { ok: false; reason: "empty" | "invalid" | "belowMin" };

/** 寄付額の入力文字列を検証して wei とティアを返す。 */
export function parseDonationInput(raw: string): DonationInputResult {
  const trimmed = raw.trim();
  if (!trimmed) return { ok: false, reason: "empty" };
  if (!/^\d+(\.\d{1,18})?$/.test(trimmed)) return { ok: false, reason: "invalid" };
  let wei: bigint;
  try {
    wei = parseEther(trimmed);
  } catch {
    return { ok: false, reason: "invalid" };
  }
  const tier = computeDonationTier(wei);
  if (tier === 0) return { ok: false, reason: "belowMin" };
  return { ok: true, wei, tier };
}

/** 小数第 6 位まで表示し、末尾の 0 を省く（設計書 0.2）。 */
export function formatTokenAmount(wei: bigint, maxDecimals = 6): string {
  const full = formatEther(wei);
  const [intPart, fracPart = ""] = full.split(".");
  if (!fracPart || maxDecimals <= 0) return intPart;
  const sliced = fracPart.slice(0, maxDecimals).replace(/0+$/, "");
  return sliced ? `${intPart}.${sliced}` : intPart;
}

export type SupporterBadgeData = {
  tier: number;
  amountWei: bigint;
  donationCount: number;
  cumulativeWei: bigint;
};

const SUPPORTER_PARAMS = [
  { type: "uint8" },
  { type: "uint256" },
  { type: "uint32" },
  { type: "uint256" },
] as const;

export function decodeSupporterData(data: Hex): SupporterBadgeData {
  const [tier, amountWei, donationCount, cumulativeWei] = decodeAbiParameters(SUPPORTER_PARAMS, data);
  return {
    tier: Number(tier),
    amountWei,
    donationCount: Number(donationCount),
    cumulativeWei,
  };
}

/** ABI エンコード後のバイト長（コントラクトの data.length 判定と完全一致）。 */
export function abiBadgeByteLength(badge: BadgeData): number {
  const hex = encodeBadgeData(badge);
  return Math.max(0, (hex.length - 2) / 2);
}

/** UTF-8 バイト長（入力文字数の目安用）。 */
export function utf8ByteLength(text: string): number {
  return new TextEncoder().encode(text).length;
}

export type ByteCountStatus = {
  bytes: number;
  maxBytes: number;
  level: "ok" | "warn" | "over";
  remaining: number;
  overBy: number;
};

export function evaluateBadgeByteCount(badge: BadgeData): ByteCountStatus {
  const bytes = abiBadgeByteLength(badge);
  const maxBytes = POOL_PARAMS.maxDataBytes;
  if (bytes > maxBytes) {
    return { bytes, maxBytes, level: "over", remaining: 0, overBy: bytes - maxBytes };
  }
  if (bytes >= POOL_PARAMS.warnDataBytes) {
    return { bytes, maxBytes, level: "warn", remaining: maxBytes - bytes, overBy: 0 };
  }
  return { bytes, maxBytes, level: "ok", remaining: maxBytes - bytes, overBy: 0 };
}

/**
 * relayAttestByDelegation / relayRevokeByDelegation 用の gasLimit ヘッドルーム計算。
 * 払い戻しと SSTORE による見積もり不足を防ぐため 1.3 倍 + 100,000 gas を加算する。
 */
export function relayGasLimitWithHeadroom(estimatedGas: bigint): bigint {
  return (estimatedGas * 130n) / 100n + 100_000n;
}

/** UNIX 秒を JST（UTC+9）の "HH:MM" に整形する。 */
export function formatJstHHMM(unixSec: number | bigint): string {
  const ms = Number(unixSec) * 1000;
  const d = new Date(ms + 9 * 3600 * 1000);
  const hh = String(d.getUTCHours()).padStart(2, "0");
  const mm = String(d.getUTCMinutes()).padStart(2, "0");
  return `${hh}:${mm}`;
}

/** UNIX 秒を JST（UTC+9）の "YYYY-MM-DD HH:MM JST" に整形する。 */
export function formatJstDateTime(unixSec: number | bigint): string {
  const ms = Number(unixSec) * 1000;
  const d = new Date(ms + 9 * 3600 * 1000);
  const y = d.getUTCFullYear();
  const m = String(d.getUTCMonth() + 1).padStart(2, "0");
  const day = String(d.getUTCDate()).padStart(2, "0");
  const hh = String(d.getUTCHours()).padStart(2, "0");
  const mm = String(d.getUTCMinutes()).padStart(2, "0");
  return `${y}-${m}-${day} ${hh}:${mm} JST`;
}