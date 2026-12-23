import { defineChain, type Address, type Chain, type Hex } from "viem";

/**
 * 42 Chain のネットワーク設定。
 *
 * Phase C（2026-12-23）: 既定の接続先を **メインネット（EVM chainId 421018）** にした。
 * テストネット（421018001）はビルド時に `VITE_NETWORK=testnet` を指定した場合だけ使う。
 *
 * 出典:
 * - メインネット 5 コントラクト・3 スキーマ: 2026-12-23 JST にメインネットへデプロイ（deployer 0x9798a060…7b725）。
 *   読み取り専用検証 56/56 PASS、エクスプローラー https://scan.infinitedrive.xyz でソースコード Verify 済み（is_verified: true）。
 * - テストネット EAS 3 コントラクト: /workspace/eas-42/deploy-out/testnet/addresses.json（eas-contracts e6e9702, Semver 1.4.0）
 * - テストネット イベントバッジスキーマ UID: 2026-12-08 JST に SchemaRegistry.getSchema を RPC で読み取り
 * - テストネット サポータースキーマ UID / OwnerlessDonationRelayPool: 2026-12-22 JST にテストネットへデプロイ・検証済み
 */
export const TESTNET_CHAIN_ID = 421018001;
export const TESTNET_CHAIN_ID_HEX = "0x19183991" as const;
export const MAINNET_CHAIN_ID = 421018;
export const MAINNET_CHAIN_ID_HEX = "0x66c9a" as const;

export type NetworkName = "mainnet" | "testnet";

interface NetworkConfig {
  network: NetworkName;
  chainId: number;
  chainIdHex: `0x${string}`;
  nativeSymbol: "42" | "TEST42";
  nativeName: string;
  chainName: string;
  explorerName: string;
  rpcUrls: readonly [string];
  explorerUrl: string;
  schemaRegistry: Address;
  eas: Address;
  eip712Proxy: Address;
  pool: Address;
  eventSchemaUid: Hex;
  supporterSchemaUid: Hex;
  gasFishSchemaUid: Hex;
  gasFishRelay: Address;
  /** EAS コントラクトのデプロイブロック。ログ走査の開始点。 */
  easDeployBlock: bigint;
}

/** テストネット（421018001）の設定。 */
export const TESTNET_CONFIG: NetworkConfig = {
  network: "testnet",
  chainId: TESTNET_CHAIN_ID,
  chainIdHex: TESTNET_CHAIN_ID_HEX,
  nativeSymbol: "TEST42",
  nativeName: "Test 42",
  chainName: "Infinite Drive Testnet",
  explorerName: "Infinite Drive Testnet Scan",
  rpcUrls: ["https://evm-rpc-testnet.infinitedrive.xyz"],
  explorerUrl: "https://testnet-scan.infinitedrive.xyz",
  schemaRegistry: "0xc0Cf33a5514D45aE46729bEdD4edcB3ad97972CC",
  eas: "0xc1e5e6d5d7A9eF0B3534847b701102A6Bd5a5305",
  eip712Proxy: "0x691925696765C41057D7f64e2b165B6109f79D8E",
  pool: "0x5629df1A14381CD5205d35989D84154Dc384EdB9",
  eventSchemaUid: "0x6fcfbd6e5d89582d2b56649925660fa75009b904b5876782711295ad48947610",
  supporterSchemaUid: "0x01fbd1808750e06c57e9b6aee087e2c08bc065c716e71e27e4ae1e703ad76b82",
  gasFishSchemaUid: "0x06a0f0520666fd69225b403b3f495e258cb8eca7ffdabed68ca14fb695b7ea41",
  gasFishRelay: "0x5BA14e42fd479537bf23E73Cf625FecDaae593f1",
  easDeployBlock: 4_996_434n,
};

/** メインネット（421018）の設定。2026-12-23 デプロイ・検証済み。 */
export const MAINNET_CONFIG: NetworkConfig = {
  network: "mainnet",
  chainId: MAINNET_CHAIN_ID,
  chainIdHex: MAINNET_CHAIN_ID_HEX,
  nativeSymbol: "42",
  nativeName: "42",
  chainName: "42 Chain Mainnet",
  explorerName: "42 Chain Scan",
  rpcUrls: ["https://evm.infinitedrive.xyz"],
  explorerUrl: "https://scan.infinitedrive.xyz",
  schemaRegistry: "0xaf81bDB835bbF913C36b663B4fbE1aa9Be0Fc254",
  eas: "0x7db560dF15f8ceDF6D80F5d3a4F4A2A5B8068246",
  eip712Proxy: "0x41e788f079322b94e4906Ea6e554F943D694aBEd",
  pool: "0x9146543cDaEf52160E023d7206551390C99b0054",
  eventSchemaUid: "0x6fcfbd6e5d89582d2b56649925660fa75009b904b5876782711295ad48947610",
  supporterSchemaUid: "0x01fbd1808750e06c57e9b6aee087e2c08bc065c716e71e27e4ae1e703ad76b82",
  gasFishSchemaUid: "0x06a0f0520666fd69225b403b3f495e258cb8eca7ffdabed68ca14fb695b7ea41",
  gasFishRelay: "0xba1F1eA3Fd2858c1c7A7Bc69CA2910B0F0AEEA35",
  // EAS 作成 tx 0x8acd23eb…4a3f29954a の receipt（blockNumber 5044013）
  easDeployBlock: 5_044_013n,
};

const viteEnv = (import.meta as { env?: Record<string, string | undefined> }).env ?? {};

/** `VITE_NETWORK=testnet` のときだけテストネット。それ以外・未指定はメインネット。 */
export function resolveNetwork(raw: string | undefined): NetworkName {
  return (raw ?? "").trim().toLowerCase() === "testnet" ? "testnet" : "mainnet";
}

export const NETWORK: NetworkName = resolveNetwork(viteEnv.VITE_NETWORK);
export const IS_MAINNET = NETWORK === "mainnet";
const NET: NetworkConfig = IS_MAINNET ? MAINNET_CONFIG : TESTNET_CONFIG;

/** 接続先ネットワークの EVM chainId（既定 421018）。 */
export const CHAIN_ID = NET.chainId;
export const CHAIN_ID_HEX = NET.chainIdHex;
/** ネイティブトークン単位（メインネット "42" / テストネット "TEST42"）。 */
export const NATIVE_SYMBOL: "42" | "TEST42" = NET.nativeSymbol;

export const RPC_URLS = NET.rpcUrls;
export const EXPLORER_URL = NET.explorerUrl;
export const BLOCKSCOUT_API_URL = `${NET.explorerUrl}/api`;

export const EAS_ADDRESS = NET.eas;
export const SCHEMA_REGISTRY_ADDRESS = NET.schemaRegistry;
export const EIP712_PROXY_ADDRESS = NET.eip712Proxy;

export const BADGE_SCHEMA_UID = NET.eventSchemaUid;
export const BADGE_SCHEMA_STRING = "string eventName,string category,string description";

/** サポーターバッジスキーマ（取り消し不可、言語非依存の数値のみ）。 */
export const SUPPORTER_SCHEMA_UID = NET.supporterSchemaUid;
export const SUPPORTER_SCHEMA_STRING =
  "uint8 tier,uint256 amountWei,uint32 donationCount,uint256 cumulativeWei";

/** 所有者なし寄付＆ガス代補助プール。 */
export const OWNERLESS_POOL_ADDRESS = NET.pool;

/** Gas FISH 送金連動バッジスキーマ（取り消し不可・無期限・言語非依存）。 */
export const GAS_FISH_SCHEMA_STRING =
  "uint8 targetId,uint256 amountWei,uint32 contributionCount,uint256 cumulativeWei";

const rawGasFishSchema = (viteEnv.VITE_GAS_FISH_SCHEMA_UID ?? "").trim();
const rawGasFishRelay = (viteEnv.VITE_GAS_FISH_RELAY_ADDRESS ?? "").trim();

/** Gas FISH スキーマ UID（VITE_GAS_FISH_SCHEMA_UID で上書き可能）。 */
export const GAS_FISH_SCHEMA_UID: Hex | "" = /^0x[0-9a-fA-F]{64}$/.test(rawGasFishSchema)
  ? (rawGasFishSchema as Hex)
  : NET.gasFishSchemaUid;

/** Gas FISH 所有者なし中継コントラクト（VITE_GAS_FISH_RELAY_ADDRESS で上書き可能）。 */
export const OWNERLESS_GAS_FISH_RELAY_ADDRESS: Address | "" = /^0x[0-9a-fA-F]{40}$/.test(rawGasFishRelay)
  ? (rawGasFishRelay as Address)
  : NET.gasFishRelay;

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

/** EAS コントラクトのデプロイブロック。ログ走査の開始点。 */
export const EAS_DEPLOY_BLOCK = NET.easDeployBlock;

/** RPC の eth_getLogs 制限: [from, to] の距離は最大 10000 ブロック（メインネット・テストネットとも）。 */
export const RPC_LOG_RANGE_LIMIT = 10_000n;

export const appChain: Chain = defineChain({
  id: CHAIN_ID,
  name: NET.chainName,
  nativeCurrency: { name: NET.nativeName, symbol: NATIVE_SYMBOL, decimals: 18 },
  rpcUrls: { default: { http: [...RPC_URLS] } },
  blockExplorers: { default: { name: NET.explorerName, url: EXPLORER_URL } },
});

/**
 * テストネット（421018001）固定の Chain。Node 側の補助スクリプト（リレイヤー・フォーク E2E・スクリーンショット）は
 * これまでどおりテストネット用なので、こちらを使う。アプリ本体は appChain を使う。
 */
export const testnetChain: Chain = defineChain({
  id: TESTNET_CHAIN_ID,
  name: TESTNET_CONFIG.chainName,
  nativeCurrency: { name: TESTNET_CONFIG.nativeName, symbol: TESTNET_CONFIG.nativeSymbol, decimals: 18 },
  rpcUrls: { default: { http: [...TESTNET_CONFIG.rpcUrls] } },
  blockExplorers: { default: { name: TESTNET_CONFIG.explorerName, url: TESTNET_CONFIG.explorerUrl } },
});

/** テストネットのコントラクトアドレス（補助スクリプト・テストネット読み取りテスト用）。 */
export const TESTNET_EAS_ADDRESS = TESTNET_CONFIG.eas;
export const TESTNET_EIP712_PROXY_ADDRESS = TESTNET_CONFIG.eip712Proxy;
export const TESTNET_SCHEMA_REGISTRY_ADDRESS = TESTNET_CONFIG.schemaRegistry;
export const TESTNET_OWNERLESS_POOL_ADDRESS = TESTNET_CONFIG.pool;

/** テストネット RPC（補助スクリプト用）。 */
export const TESTNET_RPC_URLS = TESTNET_CONFIG.rpcUrls;

export const walletAddChainParams = {
  chainId: CHAIN_ID_HEX,
  chainName: NET.chainName,
  nativeCurrency: { name: NET.nativeName, symbol: NATIVE_SYMBOL, decimals: 18 },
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
