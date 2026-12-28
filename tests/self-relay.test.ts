import { describe, expect, it } from "vitest";
import { encodeAbiParameters, encodeEventTopics, type Address, type Hex } from "viem";
import {
  ATTESTATION_RELAYED_ABI,
  ATTESTATION_RELAYED_TOPIC0,
  evaluateSelfRelayEligibility,
  netCostWei,
  parseAttestationRelayed,
  planSelfRelayFees,
  selfRelayDeadline,
  POOL_MAX_PRIORITY_FEE_WEI,
  POOL_MAX_GAS_PRICE_WEI,
} from "../src/selfRelay";
import type { PoolStatus } from "../src/pool";
import { issueActionKeys, poolByteLimitBlock, renderModeSelect } from "../src/ui";
import { ja } from "../src/locales/ja";
import { en } from "../src/locales/en";
import { es } from "../src/locales/es";
import { zhCN } from "../src/locales/zh-CN";

const GWEI = 1_000_000_000n;
const POOL = "0x9146543cDaEf52160E023d7206551390C99b0054" as Address;

function status(p: Partial<PoolStatus> = {}): PoolStatus {
  return {
    balanceWei: 2_000_000_000_000_000_000n,
    budgetWei: 50_000_000_000_000_000n,
    spentTodayWei: 0n,
    remainingTodayWei: 50_000_000_000_000_000n,
    effectiveGasPriceCapWei: 6n * GWEI,
    dayIndex: 20815n,
    ...p,
  };
}

describe("self-relay eligibility", () => {
  it("allows when pool has balance and daily budget", () => {
    expect(evaluateSelfRelayEligibility({ status: status(), dataBytes: 200, bulk: false, walletBalanceWei: 10n ** 18n })).toEqual({
      ok: true,
      partialWarning: false,
    });
  });
  it("blocks empty pool, exhausted daily budget, missing status, bulk, long data, empty wallet", () => {
    expect(evaluateSelfRelayEligibility({ status: status({ balanceWei: 0n }), dataBytes: 10, bulk: false, walletBalanceWei: 1n })).toEqual({ ok: false, reason: "pool-empty" });
    expect(evaluateSelfRelayEligibility({ status: status({ remainingTodayWei: 0n }), dataBytes: 10, bulk: false, walletBalanceWei: 1n })).toEqual({ ok: false, reason: "daily-exhausted" });
    expect(evaluateSelfRelayEligibility({ status: null, dataBytes: 10, bulk: false, walletBalanceWei: 1n })).toEqual({ ok: false, reason: "status-unavailable" });
    expect(evaluateSelfRelayEligibility({ status: status(), dataBytes: 10, bulk: true, walletBalanceWei: 1n })).toEqual({ ok: false, reason: "bulk" });
    expect(evaluateSelfRelayEligibility({ status: status(), dataBytes: 1025, bulk: false, walletBalanceWei: 1n })).toEqual({ ok: false, reason: "data-too-long" });
    expect(evaluateSelfRelayEligibility({ status: status(), dataBytes: 1024, bulk: false, walletBalanceWei: 1n }).ok).toBe(true);
    expect(evaluateSelfRelayEligibility({ status: status(), dataBytes: 10, bulk: false, walletBalanceWei: 0n })).toEqual({ ok: false, reason: "wallet-empty" });
    // 未接続（残高不明）は止めない（接続後に判定）
    expect(evaluateSelfRelayEligibility({ status: status(), dataBytes: 10, bulk: false, walletBalanceWei: null }).ok).toBe(true);
  });
  it("warns (does not block) when balance or remaining budget is below one estimated relay", () => {
    const est = 528_390n * 6n * GWEI;
    expect(evaluateSelfRelayEligibility({ status: status({ balanceWei: est - 1n }), dataBytes: 10, bulk: false, walletBalanceWei: 1n })).toEqual({ ok: true, partialWarning: true });
    expect(evaluateSelfRelayEligibility({ status: status({ remainingTodayWei: est - 1n }), dataBytes: 10, bulk: false, walletBalanceWei: 1n })).toEqual({ ok: true, partialWarning: true });
  });
});

describe("self-relay deadline", () => {
  it("defaults to 30 minutes and never exceeds the 1 hour pool window", () => {
    expect(selfRelayDeadline(1000n)).toBe(2800n);
    expect(selfRelayDeadline(1000n, 3600)).toBe(4600n);
    expect(selfRelayDeadline(1000n, 7200)).toBe(4600n);
    expect(selfRelayDeadline(1000n, 86400 * 3)).toBe(4600n);
  });
});

describe("self-relay fee plan (42 Chain)", () => {
  it("caps priority at 1 gwei and keeps maxFee within 20 gwei on current mainnet fees", () => {
    // 2026-12-28 メインネット実測: basefee 5 gwei, eth_maxPriorityFeePerGas 0.625 gwei, 払い戻し上限 6 gwei
    const p = planSelfRelayFees({ baseFeePerGas: 5n * GWEI, gasPrice: 5_625_000_000n, networkPriorityFeeWei: 625_000_000n, effectiveGasPriceCapWei: 6n * GWEI });
    expect(p.maxPriorityFeePerGas).toBe(625_000_000n);
    expect(p.maxPriorityFeePerGas).toBeLessThanOrEqual(POOL_MAX_PRIORITY_FEE_WEI);
    expect(p.maxFeePerGas).toBe(10n * GWEI + 625_000_000n);
    expect(p.maxFeePerGas).toBeLessThanOrEqual(POOL_MAX_GAS_PRICE_WEI);
    expect(p.expectedGasPriceWei).toBe(5_625_000_000n);
    expect(p.reimbursementCapped).toBe(false);
  });
  it("lowers an excessive network priority suggestion to 1 gwei", () => {
    const p = planSelfRelayFees({ baseFeePerGas: 5n * GWEI, gasPrice: 8n * GWEI, networkPriorityFeeWei: 3n * GWEI, effectiveGasPriceCapWei: 6n * GWEI });
    expect(p.maxPriorityFeePerGas).toBe(POOL_MAX_PRIORITY_FEE_WEI);
    expect(p.expectedGasPriceWei).toBe(6n * GWEI);
    expect(p.reimbursementCapped).toBe(false);
  });
  it("caps maxFee at 20 gwei when basefee is moderate, but stays includable when basefee is high", () => {
    const mid = planSelfRelayFees({ baseFeePerGas: 195n * GWEI / 10n, gasPrice: 195n * GWEI / 10n, networkPriorityFeeWei: GWEI });
    expect(mid.maxFeePerGas).toBe(205n * GWEI / 10n); // basefee 19.5 + priority 1 gwei（取り込まれる最低額）
    expect(mid.reimbursementCapped).toBe(true);
    const high = planSelfRelayFees({ baseFeePerGas: 25n * GWEI, gasPrice: 25n * GWEI, networkPriorityFeeWei: GWEI });
    expect(high.maxFeePerGas).toBeGreaterThanOrEqual(25n * GWEI + GWEI);
    expect(high.reimbursementCapped).toBe(true);
  });
  it("falls back to gasPrice when basefee is unavailable and uses 0.5 gwei priority when none is suggested", () => {
    const p = planSelfRelayFees({ baseFeePerGas: null, gasPrice: 5n * GWEI, networkPriorityFeeWei: null });
    expect(p.maxPriorityFeePerGas).toBe(POOL_MAX_PRIORITY_FEE_WEI / 2n);
    expect(p.maxFeePerGas).toBe(10n * GWEI + POOL_MAX_PRIORITY_FEE_WEI / 2n);
  });
});

describe("AttestationRelayed parsing", () => {
  const uid = ("0x" + "ab".repeat(32)) as Hex;
  const attester = "0x1111111111111111111111111111111111111111" as Address;
  function log(addr: string, reimbursed: bigint) {
    const topics = encodeEventTopics({ abi: ATTESTATION_RELAYED_ABI, eventName: "AttestationRelayed", args: { uid, attester, relayer: attester } }) as Hex[];
    const data = encodeAbiParameters([{ type: "uint256" }], [reimbursed]);
    return { address: addr, topics, data };
  }
  it("extracts uid and reimbursed wei from the pool log (self-relay: attester == relayer)", () => {
    const r = parseAttestationRelayed([{ address: "0x0000000000000000000000000000000000000001", topics: [ATTESTATION_RELAYED_TOPIC0], data: "0x" }, log(POOL.toLowerCase(), 2_500_000_000_000_000n)], POOL);
    expect(r).not.toBeNull();
    expect(r!.uid).toBe(uid);
    expect(r!.relayer.toLowerCase()).toBe(attester);
    expect(r!.reimbursedWei).toBe(2_500_000_000_000_000n);
  });
  it("returns null when the pool did not emit the event", () => {
    expect(parseAttestationRelayed([log("0x0000000000000000000000000000000000000002", 1n)], POOL)).toBeNull();
  });
  it("computes net cost without going negative", () => {
    expect(netCostWei(3_000n, 2_500n)).toBe(500n);
    expect(netCostWei(2_000n, 2_500n)).toBe(0n);
  });
});

describe("self-relay UI option and locales", () => {
  it("renders the self-relay radio and disables it with a reason", () => {
    const html = renderModeSelect({ name: "mode", value: "S", balance: 1n, pool: { enabled: true, disabled: false }, selfRelay: { enabled: true, disabled: false } });
    expect(html).toContain('value="S"');
    expect(html).toContain('id="mode-s"');
    expect(html).toContain("checked");
    const off = renderModeSelect({ name: "mode", value: "A", balance: 1n, selfRelay: { enabled: true, disabled: true, reason: "bulk-only" } });
    expect(off).toContain("bulk-only");
    expect(off).toMatch(/value="S"[^>]*disabled/);
  });
  it("uses self-relay action labels and applies the 1,024 byte limit", () => {
    expect(issueActionKeys("S").single).toBe("pool.selfAction");
    expect(poolByteLimitBlock("S", { level: "over" })?.disabled).toBe(true);
  });
  it("has all self-relay keys in ja / en / es / zh-CN", () => {
    const keys = Object.keys(ja.pool).filter((k) => k.startsWith("self"));
    expect(keys.length).toBeGreaterThanOrEqual(14);
    for (const dict of [en, es, zhCN]) {
      for (const k of keys) {
        const v = (dict.pool as Record<string, string>)[k];
        expect(typeof v, k).toBe("string");
        expect(v.length, k).toBeGreaterThan(0);
      }
    }
  });
});
