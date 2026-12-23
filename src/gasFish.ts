import {
  decodeAbiParameters,
  decodeEventLog,
  parseEther,
  type Address,
  type Hex,
  type PublicClient,
} from "viem";

/** targetId 定数（OwnerlessGasFishRelay.sol と一致） */
export const TARGET_BURNS = 0 as const;
export const TARGET_INTERNAL = 1 as const;
export type GasFishTargetId = typeof TARGET_BURNS | typeof TARGET_INTERNAL;

/** 4 言語共通の英語ラベル（翻訳しない） */
export const GAS_FISH_TARGET_LABELS: Record<GasFishTargetId, string> = {
  [TARGET_BURNS]: "Burns and distributions",
  [TARGET_INTERNAL]: "Internal operations",
};

/** Gas FISH メインネット公式アドレス（テストネットの模擬アドレス判定に使用） */
export const GAS_FISH_MAINNET_ADDRESSES: Record<GasFishTargetId, Address> = {
  [TARGET_BURNS]: "0xbfc5Dd3A9434BeD286853f03B353eaCde6d84F29",
  [TARGET_INTERNAL]: "0x7E99B2886e16F8aC32610b0C8542C01eE7872b12",
};

export const GAS_FISH_PRESETS = ["0.1", "1", "5"] as const;
export const DEFAULT_GAS_FISH_PRESET = "0.1" as const;

/** コントラクト読み取り前の表示フォールバック（0.1 ether）。判定・表示は minAmountWei() の読み取り値を優先する。 */
export const DEFAULT_GAS_FISH_MIN_WEI = 100_000_000_000_000_000n;

export const OWNERLESS_GAS_FISH_RELAY_ABI = [
  {
    name: "contribute",
    type: "function",
    stateMutability: "payable",
    inputs: [{ name: "targetId", type: "uint8" }],
    outputs: [{ name: "attestationUid", type: "bytes32" }],
  },
  {
    name: "burnsAddress",
    type: "function",
    stateMutability: "view",
    inputs: [],
    outputs: [{ name: "", type: "address" }],
  },
  {
    name: "internalAddress",
    type: "function",
    stateMutability: "view",
    inputs: [],
    outputs: [{ name: "", type: "address" }],
  },
  {
    name: "minAmountWei",
    type: "function",
    stateMutability: "view",
    inputs: [],
    outputs: [{ name: "", type: "uint256" }],
  },
  {
    name: "destinationOf",
    type: "function",
    stateMutability: "view",
    inputs: [{ name: "targetId", type: "uint8" }],
    outputs: [{ name: "", type: "address" }],
  },
  {
    name: "contributorStats",
    type: "function",
    stateMutability: "view",
    inputs: [{ name: "contributor", type: "address" }],
    outputs: [
      { name: "count", type: "uint32" },
      { name: "cumulative", type: "uint256" },
    ],
  },
  {
    name: "GasFishContributed",
    type: "event",
    anonymous: false,
    inputs: [
      { name: "contributor", type: "address", indexed: true },
      { name: "targetId", type: "uint8", indexed: true },
      { name: "destination", type: "address", indexed: true },
      { name: "amountWei", type: "uint256", indexed: false },
      { name: "contributionCount", type: "uint32", indexed: false },
      { name: "cumulativeWei", type: "uint256", indexed: false },
      { name: "attestationUid", type: "bytes32", indexed: false },
    ],
  },
] as const;

export type GasFishContractConfig = {
  burnsAddress: Address;
  internalAddress: Address;
  minAmountWei: bigint;
};

export function gasFishTargetLabel(targetId: number): string | null {
  if (targetId === TARGET_BURNS) return GAS_FISH_TARGET_LABELS[TARGET_BURNS];
  if (targetId === TARGET_INTERNAL) return GAS_FISH_TARGET_LABELS[TARGET_INTERNAL];
  return null;
}

export function isMainnetOfficialTargetAddress(targetId: GasFishTargetId, addr: string): boolean {
  return addr.toLowerCase() === GAS_FISH_MAINNET_ADDRESSES[targetId].toLowerCase();
}

export async function fetchGasFishConfig(
  client: PublicClient,
  relayAddress: Address,
): Promise<GasFishContractConfig | null> {
  const code = await client.getCode({ address: relayAddress });
  if (!code || code === "0x") return null;
  const [burnsAddress, internalAddress, minAmountWei] = await Promise.all([
    client.readContract({ address: relayAddress, abi: OWNERLESS_GAS_FISH_RELAY_ABI, functionName: "burnsAddress" }),
    client.readContract({ address: relayAddress, abi: OWNERLESS_GAS_FISH_RELAY_ABI, functionName: "internalAddress" }),
    client.readContract({ address: relayAddress, abi: OWNERLESS_GAS_FISH_RELAY_ABI, functionName: "minAmountWei" }),
  ]);
  return { burnsAddress, internalAddress, minAmountWei };
}

export async function fetchContributorStats(
  client: PublicClient,
  contributor: Address,
  relayAddress: Address,
): Promise<{ count: number; cumulativeWei: bigint }> {
  const res = await client.readContract({
    address: relayAddress,
    abi: OWNERLESS_GAS_FISH_RELAY_ABI,
    functionName: "contributorStats",
    args: [contributor],
  });
  return { count: Number(res[0]), cumulativeWei: res[1] };
}

export type GasFishInputResult =
  | { ok: true; wei: bigint }
  | { ok: false; reason: "empty" | "invalid" | "belowMin" };

/** Gas FISH 送金額の入力文字列を検証する。最低額以上・上限なし。全角数字やカンマは不正。 */
export function parseGasFishInput(
  raw: string,
  minAmountWei: bigint = DEFAULT_GAS_FISH_MIN_WEI,
): GasFishInputResult {
  const trimmed = raw.trim();
  if (!trimmed) return { ok: false, reason: "empty" };
  if (!/^\d+(\.\d{1,18})?$/.test(trimmed)) return { ok: false, reason: "invalid" };
  let wei: bigint;
  try {
    wei = parseEther(trimmed);
  } catch {
    return { ok: false, reason: "invalid" };
  }
  if (wei < minAmountWei) return { ok: false, reason: "belowMin" };
  return { ok: true, wei };
}

export type GasFishBadgeData = {
  targetId: number;
  amountWei: bigint;
  contributionCount: number;
  cumulativeWei: bigint;
};

const GAS_FISH_SCHEMA_PARAMS = [
  { type: "uint8" },
  { type: "uint256" },
  { type: "uint32" },
  { type: "uint256" },
] as const;

export function decodeGasFishData(data: Hex): GasFishBadgeData {
  const [targetId, amountWei, contributionCount, cumulativeWei] = decodeAbiParameters(
    GAS_FISH_SCHEMA_PARAMS,
    data,
  );
  return {
    targetId: Number(targetId),
    amountWei,
    contributionCount: Number(contributionCount),
    cumulativeWei,
  };
}

export type GasFishContributedEvent = {
  contributor: Address;
  targetId: number;
  destination: Address;
  amountWei: bigint;
  contributionCount: number;
  cumulativeWei: bigint;
  attestationUid: Hex;
};

export function decodeGasFishContributedLog(
  logs: readonly { address: string; data: Hex; topics: readonly Hex[] }[],
  relayAddress: Address,
): GasFishContributedEvent | null {
  const targetAddr = relayAddress.toLowerCase();
  for (const log of logs) {
    if (log.address.toLowerCase() !== targetAddr) continue;
    try {
      const dec = decodeEventLog({
        abi: OWNERLESS_GAS_FISH_RELAY_ABI,
        data: log.data,
        topics: log.topics as [Hex, ...Hex[]],
      });
      if (dec.eventName === "GasFishContributed") {
        return {
          contributor: dec.args.contributor,
          targetId: Number(dec.args.targetId),
          destination: dec.args.destination,
          amountWei: dec.args.amountWei,
          contributionCount: Number(dec.args.contributionCount),
          cumulativeWei: dec.args.cumulativeWei,
          attestationUid: dec.args.attestationUid,
        };
      }
    } catch {
      /* ignore non-matching logs */
    }
  }
  return null;
}

/** 5 タブと URL ハッシュの対応表（GF-N7 リロード復元保証）。 */
export type AppTab = "home" | "issue" | "view" | "donate" | "give";

export const TAB_TO_HASH: Record<AppTab, string> = {
  home: "#/",
  issue: "#/issue",
  view: "#/view",
  donate: "#/donate",
  give: "#/give",
};

export function tabToHash(tab: AppTab): string {
  return TAB_TO_HASH[tab];
}

export function parseTabAttr(raw: string | undefined): AppTab {
  if (raw === "issue" || raw === "view" || raw === "donate" || raw === "give") return raw;
  return "home";
}

export function parseRouteFromHash(hash: string): { tab: AppTab; addr: string | null } {
  if (hash.startsWith("#/issue")) return { tab: "issue", addr: null };
  if (hash.startsWith("#/donate")) return { tab: "donate", addr: null };
  if (hash.startsWith("#/give")) return { tab: "give", addr: null };
  if (hash.startsWith("#/view")) {
    const m = hash.match(/^#\/view\/(0x[0-9a-fA-F]{40})$/);
    return { tab: "view", addr: m ? m[1] : null };
  }
  return { tab: "home", addr: null };
}
