/**
 * Phase B メインネットデプロイ計画（ローカル MetaMask デプロイ UI と単体テストで共用）。
 *
 * パラメータは contracts/script/DeployMainnet.s.sol と完全に同一にすること。
 * このファイルはブラウザ向けにバンドルされる（Node 依存なし）。
 */
import {
  decodeEventLog,
  encodeDeployData,
  encodeFunctionData,
  getAddress,
  getCreateAddress,
  isAddress,
  parseAbi,
  type Abi,
  type Address,
  type Hex,
} from "viem";

export const MAINNET_CHAIN_ID = 421018;
export const MAINNET_CHAIN_ID_HEX = "0x66c9a";
export const MAINNET_RPC_URL = "https://evm.infinitedrive.xyz";
export const MAINNET_EXPLORER_URL = "https://scan.infinitedrive.xyz";
export const LOW_BALANCE_WEI = 150_000_000_000_000_000n; // 0.15 42

export const MAINNET_ADD_CHAIN_PARAMS = {
  chainId: MAINNET_CHAIN_ID_HEX,
  chainName: "42 Chain",
  nativeCurrency: { name: "42", symbol: "42", decimals: 18 },
  rpcUrls: [MAINNET_RPC_URL],
  blockExplorerUrls: [MAINNET_EXPLORER_URL],
} as const;

export const EVENT_SCHEMA = "string eventName,string category,string description";
export const SUPPORTER_SCHEMA = "uint8 tier,uint256 amountWei,uint32 donationCount,uint256 cumulativeWei";
export const PROXY_NAME = "EIP712Proxy";
export const EXPECTED_EVENT_SCHEMA_UID =
  "0x6fcfbd6e5d89582d2b56649925660fa75009b904b5876782711295ad48947610" as Hex;
export const EXPECTED_SUPPORTER_SCHEMA_UID =
  "0x01fbd1808750e06c57e9b6aee087e2c08bc065c716e71e27e4ae1e703ad76b82" as Hex;
export const ZERO_ADDRESS = "0x0000000000000000000000000000000000000000" as Address;

/** DeployMainnet.s.sol の承認済みパラメータ（wei / 秒 / バイト）。 */
export const POOL_PARAMS = {
  minDonationWei: 10_000_000_000_000_000n, // 0.01 ether
  tier2ThresholdWei: 100_000_000_000_000_000n, // 0.1 ether
  tier3ThresholdWei: 1_000_000_000_000_000_000n, // 1 ether
  maxGasPriceWei: 20_000_000_000n, // 20 gwei
  baseFeeMultiplier: 2n,
  maxReimbursementPerTxWei: 20_000_000_000_000_000n, // 0.02 ether
  dailyBudgetWei: 50_000_000_000_000_000n, // 0.05 ether
  maxDeadlineWindowSec: 3600n, // 1 hours
  maxDataBytes: 1024n,
} as const;

export type ArtifactName = "SchemaRegistry" | "EAS" | "EIP712Proxy" | "OwnerlessDonationRelayPool";
export const ARTIFACT_NAMES: ArtifactName[] = ["SchemaRegistry", "EAS", "EIP712Proxy", "OwnerlessDonationRelayPool"];

export interface ArtifactLite {
  abi: Abi;
  bytecode: Hex;
}

export type StepKey = "registry" | "eas" | "proxy" | "eventSchema" | "supporterSchema" | "pool";
export type StepKind = "deploy" | "schema";

export interface StepDef {
  index: number; // 1..6
  key: StepKey;
  kind: StepKind;
  title: string;
  detail: string;
  artifact: ArtifactName;
}

export const STEPS: StepDef[] = [
  { index: 1, key: "registry", kind: "deploy", title: "SchemaRegistry をデプロイ", detail: "EAS のスキーマ登録先コントラクト", artifact: "SchemaRegistry" },
  { index: 2, key: "eas", kind: "deploy", title: "EAS をデプロイ", detail: "EAS(schemaRegistry)", artifact: "EAS" },
  { index: 3, key: "proxy", kind: "deploy", title: "EIP712Proxy をデプロイ", detail: 'EIP712Proxy(eas, "EIP712Proxy")', artifact: "EIP712Proxy" },
  {
    index: 4,
    key: "eventSchema",
    kind: "schema",
    title: "イベントバッジスキーマを登録",
    detail: EVENT_SCHEMA + "（resolver なし, revocable = true）",
    artifact: "SchemaRegistry",
  },
  {
    index: 5,
    key: "supporterSchema",
    kind: "schema",
    title: "サポーターバッジスキーマを登録",
    detail: SUPPORTER_SCHEMA + "（resolver なし, revocable = false）",
    artifact: "SchemaRegistry",
  },
  {
    index: 6,
    key: "pool",
    kind: "deploy",
    title: "OwnerlessDonationRelayPool をデプロイ",
    detail: "承認済みパラメータでデプロイ（owner なし）",
    artifact: "OwnerlessDonationRelayPool",
  },
];

export interface Progress {
  registry?: Address;
  eas?: Address;
  proxy?: Address;
  eventSchema?: Hex;
  supporterSchema?: Hex;
  pool?: Address;
}

export interface TxRequest {
  to?: Address;
  data: Hex;
}

const REGISTER_ABI = parseAbi(["function register(string schema, address resolver, bool revocable) returns (bytes32)"]);
const REGISTERED_EVENT_ABI = parseAbi([
  "event Registered(bytes32 indexed uid, address indexed registerer, (bytes32 uid, address resolver, bool revocable, string schema) schema)",
]);

function need<T>(v: T | undefined, label: string): T {
  if (v === undefined) throw new Error("前のステップが未完了です: " + label);
  return v;
}

/** ステップのトランザクション data（と宛先）を組み立てる。 */
export function buildStepTx(step: StepDef, artifacts: Record<ArtifactName, ArtifactLite>, p: Progress): TxRequest {
  switch (step.key) {
    case "registry":
      return { data: encodeDeployData({ abi: artifacts.SchemaRegistry.abi, bytecode: artifacts.SchemaRegistry.bytecode, args: [] }) };
    case "eas":
      return {
        data: encodeDeployData({
          abi: artifacts.EAS.abi,
          bytecode: artifacts.EAS.bytecode,
          args: [need(p.registry, "SchemaRegistry")],
        }),
      };
    case "proxy":
      return {
        data: encodeDeployData({
          abi: artifacts.EIP712Proxy.abi,
          bytecode: artifacts.EIP712Proxy.bytecode,
          args: [need(p.eas, "EAS"), PROXY_NAME],
        }),
      };
    case "eventSchema":
      return {
        to: need(p.registry, "SchemaRegistry"),
        data: encodeFunctionData({ abi: REGISTER_ABI, functionName: "register", args: [EVENT_SCHEMA, ZERO_ADDRESS, true] }),
      };
    case "supporterSchema":
      return {
        to: need(p.registry, "SchemaRegistry"),
        data: encodeFunctionData({ abi: REGISTER_ABI, functionName: "register", args: [SUPPORTER_SCHEMA, ZERO_ADDRESS, false] }),
      };
    case "pool":
      return {
        data: encodeDeployData({
          abi: artifacts.OwnerlessDonationRelayPool.abi,
          bytecode: artifacts.OwnerlessDonationRelayPool.bytecode,
          args: [
            {
              eas: need(p.eas, "EAS"),
              eip712Proxy: need(p.proxy, "EIP712Proxy"),
              badgeSchemaUid: need(p.eventSchema, "イベントバッジスキーマ"),
              supporterSchemaUid: need(p.supporterSchema, "サポーターバッジスキーマ"),
              ...POOL_PARAMS,
            },
          ],
        }),
      };
  }
}

/** デプロイ元と開始 nonce から、CREATE で作られる 4 コントラクトのアドレスを予測する。 */
export function predictCreateAddresses(deployer: Address, startNonce: number | bigint): Record<"registry" | "eas" | "proxy" | "pool", Address> {
  const n = BigInt(startNonce);
  return {
    registry: getCreateAddress({ from: deployer, nonce: n }),
    eas: getCreateAddress({ from: deployer, nonce: n + 1n }),
    proxy: getCreateAddress({ from: deployer, nonce: n + 2n }),
    pool: getCreateAddress({ from: deployer, nonce: n + 5n }),
  };
}

export interface LogLike {
  address: string;
  topics: string[];
  data: string;
}

/** SchemaRegistry の Registered イベントから UID を取り出す。 */
export function extractSchemaUid(logs: LogLike[], registry: Address): Hex | null {
  for (const log of logs) {
    if (log.address.toLowerCase() !== registry.toLowerCase()) continue;
    try {
      const ev = decodeEventLog({ abi: REGISTERED_EVENT_ABI, data: log.data as Hex, topics: log.topics as [Hex, ...Hex[]] });
      if (ev.eventName === "Registered") return (ev.args as { uid: Hex }).uid.toLowerCase() as Hex;
    } catch {
      /* 別イベント */
    }
  }
  return null;
}

/** 検証 CLI（scripts/verify-mainnet-deploy.ts --file）と互換の結果 JSON。 */
export interface ResultJson {
  network: string;
  chainId: number;
  deployer: Address | null;
  SchemaRegistry: Address;
  EAS: Address;
  EIP712Proxy: Address;
  OwnerlessDonationRelayPool: Address;
  eventSchemaUid: Hex;
  supporterSchemaUid: Hex;
  transactions: Partial<Record<StepKey, Hex>>;
  generatedAt: string;
}

export function isComplete(p: Progress): boolean {
  return STEPS.every((s) => !!p[s.key]);
}

export function buildResultJson(
  p: Progress,
  txs: Partial<Record<StepKey, Hex>>,
  deployer: Address | null,
  now: Date = new Date(),
): ResultJson {
  if (!isComplete(p)) throw new Error("6 ステップがすべて完了していません");
  return {
    network: "42 Chain Mainnet",
    chainId: MAINNET_CHAIN_ID,
    deployer,
    SchemaRegistry: getAddress(p.registry!),
    EAS: getAddress(p.eas!),
    EIP712Proxy: getAddress(p.proxy!),
    OwnerlessDonationRelayPool: getAddress(p.pool!),
    eventSchemaUid: p.eventSchema!.toLowerCase() as Hex,
    supporterSchemaUid: p.supporterSchema!.toLowerCase() as Hex,
    transactions: txs,
    generatedAt: now.toISOString(),
  };
}

export const VERIFY_COMMAND = "npx tsx scripts/verify-mainnet-deploy.ts --file mainnet-deploy-result.json";

/** 手動入力の検証。 */
export function validateManualValue(step: StepDef, value: string): { ok: true; value: string } | { ok: false; error: string } {
  const v = value.trim();
  if (step.kind === "deploy") {
    if (!isAddress(v, { strict: false })) return { ok: false, error: "アドレス形式が不正です（0x + 40 桁の 16 進）" };
    return { ok: true, value: getAddress(v) };
  }
  if (!/^0x[0-9a-fA-F]{64}$/.test(v)) return { ok: false, error: "スキーマ UID の形式が不正です（0x + 64 桁の 16 進）" };
  const uid = v.toLowerCase();
  const expected = step.key === "eventSchema" ? EXPECTED_EVENT_SCHEMA_UID : EXPECTED_SUPPORTER_SCHEMA_UID;
  if (uid !== expected) return { ok: false, error: "このスキーマの UID は " + expected + " のはずです" };
  return { ok: true, value: uid };
}
