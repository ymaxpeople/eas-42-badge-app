import { defineChain, type Address, type Chain, type Hex } from "viem";

/**
 * 42 Chain テストネット（EVM chainId 421018001）専用の設定。
 * このアプリはテストネットのみを対象とし、メインネットの設定は持たない。
 *
 * 出典:
 * - EAS 3 コントラクト: /workspace/eas-42/deploy-out/testnet/addresses.json（eas-contracts e6e9702, Semver 1.4.0）
 * - スキーマ UID / スキーマ文字列: 2026-12-08 JST に SchemaRegistry.getSchema を RPC で読み取り
 * - EIP712Proxy のドメイン (name="EIP712Proxy", version="1.4.0"): 同日に getName()/version()/eip712Domain() を RPC で読み取り
 */
export const TESTNET_CHAIN_ID = 421018001;
export const TESTNET_CHAIN_ID_HEX = "0x19183991" as const;

export const RPC_URLS = ["https://evm-rpc-testnet.infinitedrive.xyz"] as const;
export const EXPLORER_URL = "https://testnet-scan.infinitedrive.xyz";
export const BLOCKSCOUT_API_URL = "https://testnet-scan.infinitedrive.xyz/api";

export const EAS_ADDRESS = "0xc1e5e6d5d7A9eF0B3534847b701102A6Bd5a5305" as Address;
export const SCHEMA_REGISTRY_ADDRESS = "0xc0Cf33a5514D45aE46729bEdD4edcB3ad97972CC" as Address;
export const EIP712_PROXY_ADDRESS = "0x691925696765C41057D7f64e2b165B6109f79D8E" as Address;

export const BADGE_SCHEMA_UID =
  "0x6fcfbd6e5d89582d2b56649925660fa75009b904b5876782711295ad48947610" as Hex;
export const BADGE_SCHEMA_STRING = "string eventName,string category,string description";

/** EAS コントラクトのデプロイブロック（作成 tx 0x1415abfe…c27e, 2026-12-07 23:18 JST）。ログ走査の開始点。 */
export const EAS_DEPLOY_BLOCK = 4_996_434n;

/** テストネット RPC の eth_getLogs 制限: [from, to] の距離は最大 10000 ブロック。 */
export const RPC_LOG_RANGE_LIMIT = 10_000n;

export const testnetChain: Chain = defineChain({
  id: TESTNET_CHAIN_ID,
  name: "Infinite Drive Testnet",
  nativeCurrency: { name: "Test 42", symbol: "TEST42", decimals: 18 },
  rpcUrls: { default: { http: [...RPC_URLS] } },
  blockExplorers: { default: { name: "Infinite Drive Testnet Scan", url: EXPLORER_URL } },
});

export const walletAddChainParams = {
  chainId: TESTNET_CHAIN_ID_HEX,
  chainName: "Infinite Drive Testnet",
  nativeCurrency: { name: "Test 42", symbol: "TEST42", decimals: 18 },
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
