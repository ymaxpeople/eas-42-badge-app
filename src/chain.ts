import { defineChain, type Address, type Chain, type Hex } from "viem";

/**
 * 42 Chain テストネット（EVM chainId 421018001）専用の設定（メインネット移行 Phase A）。
 * 将来メインネット（421018）へ切り替える際は NATIVE_SYMBOL やコントラクトアドレスを切替可能にする。
 *
 * 出典:
 * - EAS 3 コントラクト: /workspace/eas-42/deploy-out/testnet/addresses.json（eas-contracts e6e9702, Semver 1.4.0）
 * - イベントバッジスキーマ UID: 2026-12-08 JST に SchemaRegistry.getSchema を RPC で読み取り
 * - サポータースキーマ UID / OwnerlessDonationRelayPool: 2026-12-22 JST にテストネットへデプロイ・検証済み
 */
export const TESTNET_CHAIN_ID = 421018001;
export const TESTNET_CHAIN_ID_HEX = "0x19183991" as const;
export const MAINNET_CHAIN_ID = 421018;

/** Phase A はテストネットのみのため単位は TEST42。メインネット切替時は "42" にする。 */
export const NATIVE_SYMBOL = "TEST42" as const;
export const IS_MAINNET = false;

export const RPC_URLS = ["https://evm-rpc-testnet.infinitedrive.xyz"] as const;
export const EXPLORER_URL = "https://testnet-scan.infinitedrive.xyz";
export const BLOCKSCOUT_API_URL = "https://testnet-scan.infinitedrive.xyz/api";

export const EAS_ADDRESS = "0xc1e5e6d5d7A9eF0B3534847b701102A6Bd5a5305" as Address;
export const SCHEMA_REGISTRY_ADDRESS = "0xc0Cf33a5514D45aE46729bEdD4edcB3ad97972CC" as Address;
export const EIP712_PROXY_ADDRESS = "0x691925696765C41057D7f64e2b165B6109f79D8E" as Address;

export const BADGE_SCHEMA_UID =
  "0x6fcfbd6e5d89582d2b56649925660fa75009b904b5876782711295ad48947610" as Hex;
export const BADGE_SCHEMA_STRING = "string eventName,string category,string description";

/** Phase A サポーターバッジスキーマ（取り消し不可、言語非依存の数値のみ）。 */
export const SUPPORTER_SCHEMA_UID =
  "0x01fbd1808750e06c57e9b6aee087e2c08bc065c716e71e27e4ae1e703ad76b82" as Hex;
export const SUPPORTER_SCHEMA_STRING =
  "uint8 tier,uint256 amountWei,uint32 donationCount,uint256 cumulativeWei";

/** Phase A 所有者なし寄付＆ガス代補助プール（V1・テストネット）。 */
export const OWNERLESS_POOL_ADDRESS =
  "0x5629df1A14381CD5205d35989D84154Dc384EdB9" as Address;

/** Gas FISH 送金連動バッジスキーマ（取り消し不可・無期限・言語非依存）。 */
export const GAS_FISH_SCHEMA_STRING =
  "uint8 targetId,uint256 amountWei,uint32 contributionCount,uint256 cumulativeWei";

const viteEnv = (import.meta as { env?: Record<string, string | undefined> }).env ?? {};
const rawGasFishSchema = (viteEnv.VITE_GAS_FISH_SCHEMA_UID ?? "").trim();
const rawGasFishRelay = (viteEnv.VITE_GAS_FISH_RELAY_ADDRESS ?? "").trim();

/** Gas FISH スキーマ UID（2026-12-23 JST にテストネットへ実デプロイ・検証済み。VITE_GAS_FISH_SCHEMA_UID で上書き可能）。 */
export const GAS_FISH_SCHEMA_UID: Hex | "" = /^0x[0-9a-fA-F]{64}$/.test(rawGasFishSchema)
  ? (rawGasFishSchema as Hex)
  : ("0x06a0f0520666fd69225b403b3f495e258cb8eca7ffdabed68ca14fb695b7ea41" as Hex);

/** Gas FISH 所有者なし中継コントラクト（2026-12-23 JST にテストネットへ実デプロイ・検証済み。VITE_GAS_FISH_RELAY_ADDRESS で上書き可能）。 */
export const OWNERLESS_GAS_FISH_RELAY_ADDRESS: Address | "" = /^0x[0-9a-fA-F]{40}$/.test(rawGasFishRelay)
  ? (rawGasFishRelay as Address)
  : ("0x5BA14e42fd479537bf23E73Cf625FecDaae593f1" as Address);

export const GAS_FISH_RELAY_ADDRESS: Address | "" = OWNERLESS_GAS_FISH_RELAY_ADDRESS;

/** テスト・受け入れ確認用の上書きスロット（通常利用では null）。 */
let runtimeGasFishOverride: { relayAddress?: Address | ""; schemaUid?: Hex | "" } | null = null;

export function setRuntimeGasFishOverride(
  override: { relayAddress?: Address | ""; schemaUid?: Hex | "" } | null,
): void {
  runtimeGasFishOverride = override;
}

export function getGasFishRelayAddress(): Address | null {
  const v = runtimeGasFishOverride?.relayAddress !== undefined
    ? runtimeGasFishOverride.relayAddress
    : OWNERLESS_GAS_FISH_RELAY_ADDRESS;
  return /^0x[0-9a-fA-F]{40}$/.test(v) ? (v as Address) : null;
}

export function getGasFishSchemaUid(): Hex | null {
  const v = runtimeGasFishOverride?.schemaUid !== undefined
    ? runtimeGasFishOverride.schemaUid
    : GAS_FISH_SCHEMA_UID;
  return /^0x[0-9a-fA-F]{64}$/.test(v) ? (v as Hex) : null;
}

/** EAS コントラクトのデプロイブロック（作成 tx 0x1415abfe…c27e, 2026-12-07 23:18 JST）。ログ走査の開始点。 */
export const EAS_DEPLOY_BLOCK = 4_996_434n;

/** テストネット RPC の eth_getLogs 制限: [from, to] の距離は最大 10000 ブロック。 */
export const RPC_LOG_RANGE_LIMIT = 10_000n;

export const testnetChain: Chain = defineChain({
  id: TESTNET_CHAIN_ID,
  name: "Infinite Drive Testnet",
  nativeCurrency: { name: "Test 42", symbol: NATIVE_SYMBOL, decimals: 18 },
  rpcUrls: { default: { http: [...RPC_URLS] } },
  blockExplorers: { default: { name: "Infinite Drive Testnet Scan", url: EXPLORER_URL } },
});

export const walletAddChainParams = {
  chainId: TESTNET_CHAIN_ID_HEX,
  chainName: "Infinite Drive Testnet",
  nativeCurrency: { name: "Test 42", symbol: NATIVE_SYMBOL, decimals: 18 },
  rpcUrls: [...RPC_URLS],
  blockExplorerUrls: [EXPLORER_URL],
};

export function txUrl(hash: string): string {
  return `${EXPLORER_URL}/tx/${hash}`;
}
export function addressUrl(addr: string): string {
  return `${EXPLORER_URL}/address/${addr}`;
}
/** Blockscout は EAS の Attestation UID 専用ページを持たないため、EAS コントラクトのページへリンクする。 */
export function attestationExplorerUrl(): string {
  return `${EXPLORER_URL}/address/${EAS_ADDRESS}?tab=read_write_contract`;
}
