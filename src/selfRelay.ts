import { decodeEventLog, encodeEventTopics, type Address, type Hex } from "viem";
import { OWNERLESS_POOL_ABI, POOL_PARAMS, type PoolStatus } from "./pool";

/**
 * 発行者本人が自分のウォレットで寄付プール（OwnerlessDonationRelayPool）へ委任署名を提出し、
 * 同じ tx 内でガス代の払い戻しを受ける「セルフ中継」用の純粋ロジック。
 *
 * コントラクト仕様（contracts/src/OwnerlessDonationRelayPool.sol、変更不可）:
 *  - relayAttestByDelegation のみ（まとめて発行用の関数はない）。msg.sender == tx.origin の EOA のみ。
 *  - schema は badgeSchemaUid のみ。deadline は now < deadline <= now + maxDeadlineWindowSec（3600）。
 *  - data <= maxDataBytes（1024）、data.value == 0。
 *  - プール残高 0 または本日の残予算 0 のときは tx 全体が revert（発行もされない）。
 *  - 払い戻し = 推定ガス × min(tx.gasprice, min(basefee + 1 gwei, maxGasPriceWei 20 gwei))。
 *    1 件上限 0.02、本日残予算、プール残高で頭打ち。ガス単価が高くても revert はしない（払い戻しが減るだけ）。
 *  - 払い戻し先は msg.sender。attester と同一であることは禁止されていない（セルフ中継が可能）。
 */

export const POOL_MAX_PRIORITY_FEE_WEI = 1_000_000_000n; // MAX_PRIORITY_FEE_WEI = 1 gwei
export const POOL_MAX_GAS_PRICE_WEI = 20_000_000_000n; // maxGasPriceWei = 20 gwei（メインネット実測値）
export const SELF_RELAY_DEADLINE_SEC = POOL_PARAMS.defaultDeadlineWindowSec; // 1800

export const ATTESTATION_RELAYED_ABI = [
  {
    name: "AttestationRelayed",
    type: "event",
    anonymous: false,
    inputs: [
      { name: "uid", type: "bytes32", indexed: true },
      { name: "attester", type: "address", indexed: true },
      { name: "relayer", type: "address", indexed: true },
      { name: "reimbursedWei", type: "uint256", indexed: false },
    ],
  },
] as const;

export const ATTESTATION_RELAYED_TOPIC0 = encodeEventTopics({
  abi: ATTESTATION_RELAYED_ABI,
  eventName: "AttestationRelayed",
})[0] as Hex;

/** プール ABI に AttestationRelayed を足したもの（イベント解析用）。 */
export const SELF_RELAY_POOL_ABI = [...OWNERLESS_POOL_ABI, ...ATTESTATION_RELAYED_ABI] as const;

export type SelfRelayBlockReason =
  | "bulk"
  | "status-unavailable"
  | "pool-empty"
  | "daily-exhausted"
  | "data-too-long"
  | "wallet-empty";

export type SelfRelayEligibility =
  | { ok: true; partialWarning: boolean }
  | { ok: false; reason: SelfRelayBlockReason };

/**
 * セルフ中継を実行してよいかを判定する。
 *  - 残高・残予算が 0 なら tx が revert するため止める。
 *  - 残高・残予算が 1 回分の見込み払い戻しに満たない場合は、部分払い戻しになるだけで tx は成功するため警告のみ。
 */
export function evaluateSelfRelayEligibility(input: {
  status: PoolStatus | null | undefined;
  dataBytes: number;
  bulk: boolean;
  walletBalanceWei: bigint | null;
}): SelfRelayEligibility {
  if (input.bulk) return { ok: false, reason: "bulk" };
  if (!input.status) return { ok: false, reason: "status-unavailable" };
  const s = input.status;
  if (s.balanceWei === 0n) return { ok: false, reason: "pool-empty" };
  if (s.remainingTodayWei === 0n) return { ok: false, reason: "daily-exhausted" };
  if (input.dataBytes > POOL_PARAMS.maxDataBytes) return { ok: false, reason: "data-too-long" };
  if (input.walletBalanceWei !== null && input.walletBalanceWei === 0n) return { ok: false, reason: "wallet-empty" };
  const est = POOL_PARAMS.estimatedRelayGas * (s.effectiveGasPriceCapWei > 0n ? s.effectiveGasPriceCapWei : 0n);
  const partialWarning = est > 0n && (s.balanceWei < est || s.remainingTodayWei < est);
  return { ok: true, partialWarning };
}

/** 署名期限（秒）。プールの上限（3600 秒）を超えないよう 1800〜3600 に収める。 */
export function selfRelayDeadline(blockTimestamp: bigint, windowSec: number = SELF_RELAY_DEADLINE_SEC): bigint {
  const max = POOL_PARAMS.maxDeadlineWindowSec;
  const w = Math.min(Math.max(Math.floor(windowSec) || SELF_RELAY_DEADLINE_SEC, 60), max);
  return blockTimestamp + BigInt(w);
}

export type FeePlan = {
  /** EIP-1559 形式で指定する手数料。 */
  maxFeePerGas: bigint;
  maxPriorityFeePerGas: bigint;
  /** 実際に支払う見込みのガス単価（basefee + priority）。 */
  expectedGasPriceWei: bigint;
  /** 払い戻し計算に使われるガス単価の見込み = min(expected, effectiveCap)。 */
  reimbursedGasPriceWei: bigint;
  /** ガス単価が払い戻し上限を超えるため、差額が自己負担になる見込み。 */
  reimbursementCapped: boolean;
};

/**
 * 42 Chain 向けの安全な手数料設定。
 *  - priority は min(ネットワーク提示値, 1 gwei) に抑える（払い戻し上限が basefee + 1 gwei のため）。
 *  - maxFee = basefee × 2 + priority（basefee 上昇への余裕）。ただし 20 gwei を上限にする。
 *    basefee + priority が 20 gwei を超える場合は取り込まれなくなるので、その場合だけ 20 gwei 上限を外す。
 */
export function planSelfRelayFees(input: {
  baseFeePerGas: bigint | null;
  gasPrice: bigint;
  networkPriorityFeeWei?: bigint | null;
  effectiveGasPriceCapWei?: bigint | null;
  maxGasPriceWei?: bigint;
}): FeePlan {
  const maxPrice = input.maxGasPriceWei ?? POOL_MAX_GAS_PRICE_WEI;
  const base = input.baseFeePerGas ?? (input.gasPrice > 0n ? input.gasPrice : 0n);
  const suggested = input.networkPriorityFeeWei ?? null;
  let priority = suggested !== null && suggested > 0n ? suggested : POOL_MAX_PRIORITY_FEE_WEI / 2n;
  if (priority > POOL_MAX_PRIORITY_FEE_WEI) priority = POOL_MAX_PRIORITY_FEE_WEI;

  let maxFee = base * 2n + priority;
  if (maxFee > maxPrice) maxFee = maxPrice;
  const minIncludable = base + priority;
  if (maxFee < minIncludable) maxFee = minIncludable;

  const expected = base + priority;
  const cap = input.effectiveGasPriceCapWei && input.effectiveGasPriceCapWei > 0n
    ? input.effectiveGasPriceCapWei
    : (() => {
        const c = base + POOL_MAX_PRIORITY_FEE_WEI;
        return c < maxPrice ? c : maxPrice;
      })();
  const reimbursed = expected < cap ? expected : cap;
  return {
    maxFeePerGas: maxFee,
    maxPriorityFeePerGas: priority,
    expectedGasPriceWei: expected,
    reimbursedGasPriceWei: reimbursed,
    reimbursementCapped: expected > cap,
  };
}

export type RelayLog = { address: string; topics: readonly Hex[]; data: Hex };

/** レシートのログから AttestationRelayed を探し、UID と払い戻し額を返す。 */
export function parseAttestationRelayed(
  logs: readonly RelayLog[],
  poolAddress: Address,
): { uid: Hex; attester: Address; relayer: Address; reimbursedWei: bigint } | null {
  for (const l of logs) {
    if (l.address.toLowerCase() !== poolAddress.toLowerCase()) continue;
    if ((l.topics[0] ?? "").toLowerCase() !== ATTESTATION_RELAYED_TOPIC0.toLowerCase()) continue;
    try {
      const d = decodeEventLog({
        abi: ATTESTATION_RELAYED_ABI,
        data: l.data,
        topics: l.topics as [Hex, ...Hex[]],
      });
      const a = d.args as { uid: Hex; attester: Address; relayer: Address; reimbursedWei: bigint };
      return { uid: a.uid, attester: a.attester, relayer: a.relayer, reimbursedWei: a.reimbursedWei };
    } catch {
      return null;
    }
  }
  return null;
}

/** セルフ中継の実質負担 = 支払ったガス代 − 払い戻し（負にはしない）。 */
export function netCostWei(feePaidWei: bigint, reimbursedWei: bigint): bigint {
  return feePaidWei > reimbursedWei ? feePaidWei - reimbursedWei : 0n;
}
