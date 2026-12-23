/**
 * Phase B メインネットデプロイ検証（読み取り専用）のコアロジック。
 *
 * - RPC へは eth_chainId / eth_getCode / eth_call / eth_getBalance などの読み取りしか行わない。
 * - 署名・送信機能は持たない（ウォレットクライアントを作らない）。
 * - CLI 本体は scripts/verify-mainnet-deploy.ts。単体テストは tests/verify-mainnet-deploy.test.ts。
 */
import { existsSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import {
  decodeErrorResult,
  decodeFunctionResult,
  encodeFunctionData,
  formatEther,
  getAddress,
  isAddress,
  isHex,
  keccak256,
  parseAbi,
  toHex,
  type Abi,
  type Address,
  type Hex,
} from "viem";

export const MAINNET_CHAIN_ID = 421018n;
export const MAINNET_RPC_URL = "https://evm.infinitedrive.xyz";
export const MAINNET_EXPLORER_URL = "https://scan.infinitedrive.xyz";

export const EVENT_SCHEMA_STRING = "string eventName,string category,string description";
export const SUPPORTER_SCHEMA_STRING = "uint8 tier,uint256 amountWei,uint32 donationCount,uint256 cumulativeWei";
/** EAS のスキーマ UID は keccak256(schema, resolver, revocable) で決まるため、チェーンが変わっても同じ値になる。 */
export const EXPECTED_EVENT_SCHEMA_UID =
  "0x6fcfbd6e5d89582d2b56649925660fa75009b904b5876782711295ad48947610" as Hex;
export const EXPECTED_SUPPORTER_SCHEMA_UID =
  "0x01fbd1808750e06c57e9b6aee087e2c08bc065c716e71e27e4ae1e703ad76b82" as Hex;

export const GAS_FISH_SCHEMA_STRING = "uint8 targetId,uint256 amountWei,uint32 contributionCount,uint256 cumulativeWei";
export const EXPECTED_GAS_FISH_SCHEMA_UID =
  "0x06a0f0520666fd69225b403b3f495e258cb8eca7ffdabed68ca14fb695b7ea41" as Hex;
/** Gas FISH 公式メインネット宛先（DeployMainnet.s.sol と同一）。 */
export const EXPECTED_GAS_FISH_BURNS = "0xbfc5Dd3A9434BeD286853f03B353eaCde6d84F29" as Address;
export const EXPECTED_GAS_FISH_INTERNAL = "0x7E99B2886e16F8aC32610b0C8542C01eE7872b12" as Address;
export const EXPECTED_GAS_FISH_MIN_AMOUNT_WEI = 100_000_000_000_000_000n; // 0.1

export const PROXY_DOMAIN_NAME = "EIP712Proxy";
export const PROXY_DOMAIN_VERSION = "1.4.0";

/** 承認済み OwnerlessDonationRelayPool パラメータ（Phase A テストネットと同一）。 */
export const EXPECTED_POOL_PARAMS = {
  minDonationWei: 10_000_000_000_000_000n, // 0.01
  tier2ThresholdWei: 100_000_000_000_000_000n, // 0.1
  tier3ThresholdWei: 1_000_000_000_000_000_000n, // 1
  maxGasPriceWei: 20_000_000_000n, // 20 gwei
  baseFeeMultiplier: 2n,
  maxReimbursementPerTxWei: 20_000_000_000_000_000n, // 0.02
  dailyBudgetWei: 50_000_000_000_000_000n, // 0.05
  maxDeadlineWindowSec: 3600n,
  maxDataBytes: 1024n,
} as const;

export const DIRECT_TRANSFER_NOT_ALLOWED_SELECTOR = "0x3ee6509d" as Hex;

export interface DeployAddresses {
  registry: Address;
  eas: Address;
  proxy: Address;
  pool: Address;
  eventSchemaUid: Hex;
  supporterSchemaUid: Hex;
  gasFishSchemaUid: Hex;
  gasFishRelay: Address;
}

/** 読み取り専用 RPC の最小インターフェース（テストではモックに差し替える）。 */
export interface ReadOnlyRpc {
  getChainId(): Promise<bigint>;
  getCode(address: Address): Promise<Hex | undefined>;
  call(tx: { to: Address; data?: Hex; value?: bigint }): Promise<Hex>;
  getBalance(address: Address): Promise<bigint>;
}

export type CheckStatus = "PASS" | "FAIL" | "WARN" | "SKIP";
export interface CheckResult {
  id: string;
  status: CheckStatus;
  detail: string;
}

const REGISTRY_ABI = parseAbi([
  "function getSchema(bytes32 uid) view returns ((bytes32 uid, address resolver, bool revocable, string schema))",
]);
const EAS_ABI = parseAbi(["function getSchemaRegistry() view returns (address)"]);
const PROXY_ABI = parseAbi([
  "function getEAS() view returns (address)",
  "function eip712Domain() view returns (bytes1 fields, string name, string version, uint256 chainId, address verifyingContract, bytes32 salt, uint256[] extensions)",
]);
const POOL_ABI = parseAbi([
  "function eas() view returns (address)",
  "function eip712Proxy() view returns (address)",
  "function badgeSchemaUid() view returns (bytes32)",
  "function supporterSchemaUid() view returns (bytes32)",
  "function minDonationWei() view returns (uint256)",
  "function tier2ThresholdWei() view returns (uint256)",
  "function tier3ThresholdWei() view returns (uint256)",
  "function maxGasPriceWei() view returns (uint256)",
  "function baseFeeMultiplier() view returns (uint256)",
  "function maxReimbursementPerTxWei() view returns (uint256)",
  "function dailyBudgetWei() view returns (uint256)",
  "function maxDeadlineWindowSec() view returns (uint256)",
  "function maxDataBytes() view returns (uint256)",
]);
const GAS_FISH_ABI = parseAbi([
  "function eas() view returns (address)",
  "function schemaUid() view returns (bytes32)",
  "function burnsAddress() view returns (address)",
  "function internalAddress() view returns (address)",
  "function minAmountWei() view returns (uint256)",
]);
const POOL_ERRORS_ABI = parseAbi([
  "error DirectTransferNotAllowed()",
  "error DonationBelowMinimum(uint256 sent, uint256 minimum)",
]);

// ---------------------------------------------------------------------------
// 引数の解析
// ---------------------------------------------------------------------------
export interface ParsedArgs {
  addresses: DeployAddresses;
  rpcUrl: string;
  expectedChainId: bigint;
  artifactsDir: string | null;
  json: boolean;
}

const FLAG_ALIASES: Record<string, keyof DeployAddresses> = {
  registry: "registry",
  "schema-registry": "registry",
  eas: "eas",
  proxy: "proxy",
  "eip712-proxy": "proxy",
  pool: "pool",
  "event-schema": "eventSchemaUid",
  "badge-schema": "eventSchemaUid",
  "supporter-schema": "supporterSchemaUid",
  "gas-fish-relay": "gasFishRelay",
  "gasfish-relay": "gasFishRelay",
  "gas-fish-schema": "gasFishSchemaUid",
  "gasfish-schema": "gasFishSchemaUid",
};

const JSON_ALIASES: Record<string, keyof DeployAddresses> = {
  registry: "registry",
  schemaRegistry: "registry",
  SchemaRegistry: "registry",
  eas: "eas",
  EAS: "eas",
  proxy: "proxy",
  eip712Proxy: "proxy",
  EIP712Proxy: "proxy",
  pool: "pool",
  ownerlessDonationRelayPool: "pool",
  OwnerlessDonationRelayPool: "pool",
  eventSchemaUid: "eventSchemaUid",
  eventSchema: "eventSchemaUid",
  badgeSchemaUid: "eventSchemaUid",
  supporterSchemaUid: "supporterSchemaUid",
  supporterSchema: "supporterSchemaUid",
  gasFishRelay: "gasFishRelay",
  ownerlessGasFishRelay: "gasFishRelay",
  OwnerlessGasFishRelay: "gasFishRelay",
  gasFishSchemaUid: "gasFishSchemaUid",
  gasFishSchema: "gasFishSchemaUid",
};

function normAddress(v: unknown, label: string): Address {
  if (typeof v !== "string" || !isAddress(v, { strict: false })) throw new Error(label + ": アドレス形式が不正です (" + String(v) + ")");
  return getAddress(v);
}
function normUid(v: unknown, label: string): Hex {
  if (typeof v !== "string" || !isHex(v) || v.length !== 66) throw new Error(label + ": bytes32 形式が不正です (" + String(v) + ")");
  return v.toLowerCase() as Hex;
}

/**
 * CLI 引数を解析する。
 *   --file deploy.json            JSON（キー名は SchemaRegistry / registry など複数表記を許容）
 *   --registry 0x.. --eas 0x.. --proxy 0x.. --pool 0x.. --event-schema 0x.. --supporter-schema 0x..
 *   --rpc-url URL                 既定 https://evm.infinitedrive.xyz
 *   --expect-chain-id N           既定 421018（ローカル fork リハーサル用）
 *   --artifacts DIR               Foundry の out ディレクトリ（既定 ./contracts/out）。bytecode 照合に使う
 *   --no-bytecode-compare         bytecode 照合をしない
 *   --json                        結果を JSON で出力
 */
export function parseArgs(argv: string[], readJson: (p: string) => string = (p) => readFileSync(p, "utf8")): ParsedArgs {
  const vals: Partial<Record<keyof DeployAddresses, string>> = {};
  let rpcUrl = MAINNET_RPC_URL;
  let expectedChainId = MAINNET_CHAIN_ID;
  let artifactsDir: string | null = resolve(process.cwd(), "contracts/out");
  let json = false;

  for (let i = 0; i < argv.length; i++) {
    const a = argv[i]!;
    if (!a.startsWith("--")) throw new Error("不明な引数: " + a);
    const eq = a.indexOf("=");
    const name = (eq >= 0 ? a.slice(2, eq) : a.slice(2)).trim();
    const inline = eq >= 0 ? a.slice(eq + 1) : undefined;
    const take = () => {
      if (inline !== undefined) return inline;
      const v = argv[++i];
      if (v === undefined) throw new Error("--" + name + " に値がありません");
      return v;
    };
    if (name === "json") json = true;
    else if (name === "no-bytecode-compare") artifactsDir = null;
    else if (name === "rpc-url") rpcUrl = take();
    else if (name === "expect-chain-id") expectedChainId = BigInt(take());
    else if (name === "artifacts") artifactsDir = resolve(take());
    else if (name === "file") {
      const obj = JSON.parse(readJson(take())) as Record<string, unknown>;
      for (const [k, v] of Object.entries(obj)) {
        const key = JSON_ALIASES[k];
        if (key) vals[key] = String(v);
      }
    } else if (FLAG_ALIASES[name]) vals[FLAG_ALIASES[name]!] = take();
    else throw new Error("不明なオプション: --" + name);
  }

  const missing = (["registry", "eas", "proxy", "pool", "eventSchemaUid", "supporterSchemaUid", "gasFishRelay", "gasFishSchemaUid"] as const).filter(
    (k) => !vals[k],
  );
  if (missing.length) throw new Error("必要な値が不足しています: " + missing.join(", "));

  const addresses: DeployAddresses = {
    registry: normAddress(vals.registry, "registry"),
    eas: normAddress(vals.eas, "eas"),
    proxy: normAddress(vals.proxy, "proxy"),
    pool: normAddress(vals.pool, "pool"),
    eventSchemaUid: normUid(vals.eventSchemaUid, "eventSchemaUid"),
    supporterSchemaUid: normUid(vals.supporterSchemaUid, "supporterSchemaUid"),
    gasFishSchemaUid: normUid(vals.gasFishSchemaUid, "gasFishSchemaUid"),
    gasFishRelay: normAddress(vals.gasFishRelay, "gasFishRelay"),
  };
  const uniq = new Set(
    [addresses.registry, addresses.eas, addresses.proxy, addresses.pool, addresses.gasFishRelay].map((x) => x.toLowerCase()),
  );
  if (uniq.size !== 5) throw new Error("5 つのコントラクトアドレスに重複があります");
  const uids = new Set([addresses.eventSchemaUid, addresses.supporterSchemaUid, addresses.gasFishSchemaUid]);
  if (uids.size !== 3) throw new Error("3 つのスキーマ UID に重複があります");
  return { addresses, rpcUrl, expectedChainId, artifactsDir, json };
}

// ---------------------------------------------------------------------------
// bytecode 照合（immutable 参照位置をマスクして比較）
// ---------------------------------------------------------------------------
export interface ArtifactBytecode {
  object: Hex;
  immutableReferences?: Record<string, { start: number; length: number }[]>;
}

export function loadArtifact(dir: string, name: string): ArtifactBytecode | null {
  const p = resolve(dir, name + ".sol", name + ".json");
  if (!existsSync(p)) return null;
  const j = JSON.parse(readFileSync(p, "utf8")) as { deployedBytecode?: ArtifactBytecode };
  return j.deployedBytecode ?? null;
}

function maskImmutables(code: string, refs: ArtifactBytecode["immutableReferences"]): string {
  const bytes = code.slice(2).toLowerCase().split("");
  for (const list of Object.values(refs ?? {})) {
    for (const { start, length } of list) {
      for (let i = start * 2; i < (start + length) * 2 && i < bytes.length; i++) bytes[i] = "0";
    }
  }
  return bytes.join("");
}

/** オンチェーン bytecode と artifact の deployedBytecode を immutable 部分を除いて比較する。 */
export function compareBytecode(onchain: Hex, art: ArtifactBytecode): { match: boolean; detail: string } {
  const a = onchain.toLowerCase();
  const b = art.object.toLowerCase();
  if (a.length !== b.length) {
    return { match: false, detail: "長さ不一致 onchain=" + (a.length - 2) / 2 + "B artifact=" + (b.length - 2) / 2 + "B" };
  }
  const ma = maskImmutables(a, art.immutableReferences);
  const mb = maskImmutables(b, art.immutableReferences);
  const size = (a.length - 2) / 2;
  if (ma !== mb) return { match: false, detail: "immutable 以外の bytecode が一致しません (" + size + " bytes)" };
  return {
    match: true,
    detail:
      size +
      " bytes 一致（immutable " +
      Object.keys(art.immutableReferences ?? {}).length +
      " 種をマスク）, onchain keccak=" +
      keccak256(onchain),
  };
}

// ---------------------------------------------------------------------------
// 検証本体
// ---------------------------------------------------------------------------
async function readFn<T>(
  rpc: ReadOnlyRpc,
  to: Address,
  abi: Abi,
  functionName: string,
  args: readonly unknown[] = [],
): Promise<T> {
  const data = encodeFunctionData({ abi, functionName, args });
  const ret = await rpc.call({ to, data });
  return decodeFunctionResult({ abi, functionName, data: ret }) as T;
}

function eqAddr(a: string, b: string) {
  return a.toLowerCase() === b.toLowerCase();
}

export interface VerifyOptions {
  expectedChainId?: bigint;
  artifactsDir?: string | null;
}

export interface VerifyReport {
  ok: boolean;
  chainId: bigint;
  checks: CheckResult[];
  poolBalanceWei: bigint | null;
  gasFishRelayBalanceWei: bigint | null;
}

export async function verifyDeployment(
  rpc: ReadOnlyRpc,
  addr: DeployAddresses,
  opts: VerifyOptions = {},
): Promise<VerifyReport> {
  const expectedChainId = opts.expectedChainId ?? MAINNET_CHAIN_ID;
  const checks: CheckResult[] = [];
  const add = (id: string, ok: boolean, detail: string) => checks.push({ id, status: ok ? "PASS" : "FAIL", detail });

  const chainId = await rpc.getChainId();
  add("chainId", chainId === expectedChainId, "RPC chainId=" + chainId + " (expected " + expectedChainId + ")");

  // 1. bytecode の有無
  const labels = ["SchemaRegistry", "EAS", "EIP712Proxy", "OwnerlessDonationRelayPool", "OwnerlessGasFishRelay"] as const;
  const addrs = [addr.registry, addr.eas, addr.proxy, addr.pool, addr.gasFishRelay] as const;
  const codes: Record<string, Hex | undefined> = {};
  for (let i = 0; i < labels.length; i++) {
    const label = labels[i]!;
    const a = addrs[i]!;
    const code = await rpc.getCode(a);
    codes[label] = code;
    const len = code && code !== "0x" ? (code.length - 2) / 2 : 0;
    add("code:" + label, len > 0, a + " bytecode " + len + " bytes");
  }

  // 1b. bytecode 照合（artifact がある場合のみ）
  if (opts.artifactsDir) {
    for (const label of labels) {
      const art = loadArtifact(opts.artifactsDir, label);
      const code = codes[label];
      if (!art || !code || code === "0x") {
        checks.push({
          id: "bytecode:" + label,
          status: "SKIP",
          detail: art ? "オンチェーン bytecode なし" : "artifact なし (" + opts.artifactsDir + ")。forge build 後に再実行するか --no-bytecode-compare",
        });
        continue;
      }
      const r = compareBytecode(code, art);
      add("bytecode:" + label, r.match, r.detail);
    }
  } else {
    checks.push({ id: "bytecode", status: "SKIP", detail: "bytecode 照合は無効 (--no-bytecode-compare)" });
  }

  // 2. 参照関係と EIP-712 ドメイン
  try {
    const reg = await readFn<Address>(rpc, addr.eas, EAS_ABI, "getSchemaRegistry");
    add("EAS.getSchemaRegistry", eqAddr(reg, addr.registry), reg + " (expected " + addr.registry + ")");
  } catch (e) {
    add("EAS.getSchemaRegistry", false, "読み取り失敗: " + summarizeError(e));
  }
  try {
    const eas = await readFn<Address>(rpc, addr.proxy, PROXY_ABI, "getEAS");
    add("EIP712Proxy.getEAS", eqAddr(eas, addr.eas), eas + " (expected " + addr.eas + ")");
  } catch (e) {
    add("EIP712Proxy.getEAS", false, "読み取り失敗: " + summarizeError(e));
  }
  try {
    const d = await readFn<readonly [Hex, string, string, bigint, Address, Hex, readonly bigint[]]>(
      rpc,
      addr.proxy,
      PROXY_ABI,
      "eip712Domain",
    );
    add("EIP712Proxy.domain.name", d[1] === PROXY_DOMAIN_NAME, JSON.stringify(d[1]));
    add("EIP712Proxy.domain.version", d[2] === PROXY_DOMAIN_VERSION, JSON.stringify(d[2]));
    add("EIP712Proxy.domain.chainId", BigInt(d[3]) === expectedChainId, String(d[3]) + " (expected " + expectedChainId + ")");
    add("EIP712Proxy.domain.verifyingContract", eqAddr(d[4], addr.proxy), d[4]);
  } catch (e) {
    add("EIP712Proxy.eip712Domain", false, "読み取り失敗: " + summarizeError(e));
  }

  // 3. スキーマ
  const schemaChecks = [
    { label: "event", uid: addr.eventSchemaUid, str: EVENT_SCHEMA_STRING, revocable: true, expectedUid: EXPECTED_EVENT_SCHEMA_UID },
    {
      label: "supporter",
      uid: addr.supporterSchemaUid,
      str: SUPPORTER_SCHEMA_STRING,
      revocable: false,
      expectedUid: EXPECTED_SUPPORTER_SCHEMA_UID,
    },
    {
      label: "gasFish",
      uid: addr.gasFishSchemaUid,
      str: GAS_FISH_SCHEMA_STRING,
      revocable: false,
      expectedUid: EXPECTED_GAS_FISH_SCHEMA_UID,
    },
  ] as const;
  for (const s of schemaChecks) {
    add("schema:" + s.label + ":uid", s.uid === s.expectedUid, s.uid + " (expected " + s.expectedUid + ")");
    try {
      // viem は struct 戻り値を名前付きオブジェクト（配列互換）で返すため、両方の形を受け付ける。
      const raw = await readFn<any>(rpc, addr.registry, REGISTRY_ABI, "getSchema", [s.uid]);
      const rec = {
        uid: String(raw.uid ?? raw[0]) as Hex,
        resolver: String(raw.resolver ?? raw[1]) as Address,
        revocable: Boolean(raw.revocable ?? raw[2]),
        schema: String(raw.schema ?? raw[3]),
      };
      add("schema:" + s.label + ":exists", rec.uid.toLowerCase() === s.uid, "record.uid=" + rec.uid);
      add("schema:" + s.label + ":string", rec.schema === s.str, JSON.stringify(rec.schema) + " (expected " + JSON.stringify(s.str) + ")");
      add("schema:" + s.label + ":resolver", eqAddr(rec.resolver, "0x0000000000000000000000000000000000000000"), rec.resolver);
      add("schema:" + s.label + ":revocable", rec.revocable === s.revocable, String(rec.revocable) + " (expected " + s.revocable + ")");
    } catch (e) {
      add("schema:" + s.label + ":read", false, "読み取り失敗: " + summarizeError(e));
    }
  }

  // 4. Pool immutables
  for (const [fn, exp] of [
    ["eas", addr.eas],
    ["eip712Proxy", addr.proxy],
  ] as const) {
    try {
      const v = await readFn<Address>(rpc, addr.pool, POOL_ABI, fn);
      add("pool." + fn, eqAddr(v, exp), v + " (expected " + exp + ")");
    } catch (e) {
      add("pool." + fn, false, "読み取り失敗: " + summarizeError(e));
    }
  }
  for (const [fn, exp] of [
    ["badgeSchemaUid", addr.eventSchemaUid],
    ["supporterSchemaUid", addr.supporterSchemaUid],
  ] as const) {
    try {
      const v = await readFn<Hex>(rpc, addr.pool, POOL_ABI, fn);
      add("pool." + fn, v.toLowerCase() === exp, v);
    } catch (e) {
      add("pool." + fn, false, "読み取り失敗: " + summarizeError(e));
    }
  }
  for (const [fn, exp] of Object.entries(EXPECTED_POOL_PARAMS)) {
    try {
      const v = BigInt(await readFn<bigint | number>(rpc, addr.pool, POOL_ABI, fn));
      add("pool." + fn, v === exp, String(v) + " (expected " + exp + ")");
    } catch (e) {
      add("pool." + fn, false, "読み取り失敗: " + summarizeError(e));
    }
  }

  // 4b. OwnerlessGasFishRelay immutables
  for (const [fn, exp] of [
    ["eas", addr.eas],
    ["burnsAddress", EXPECTED_GAS_FISH_BURNS],
    ["internalAddress", EXPECTED_GAS_FISH_INTERNAL],
  ] as const) {
    try {
      const v = await readFn<Address>(rpc, addr.gasFishRelay, GAS_FISH_ABI, fn);
      add("gasFishRelay." + fn, eqAddr(v, exp), v + " (expected " + exp + ")");
    } catch (e) {
      add("gasFishRelay." + fn, false, "読み取り失敗: " + summarizeError(e));
    }
  }
  try {
    const v = await readFn<Hex>(rpc, addr.gasFishRelay, GAS_FISH_ABI, "schemaUid");
    add("gasFishRelay.schemaUid", v.toLowerCase() === addr.gasFishSchemaUid, v + " (expected " + addr.gasFishSchemaUid + ")");
  } catch (e) {
    add("gasFishRelay.schemaUid", false, "読み取り失敗: " + summarizeError(e));
  }
  try {
    const v = BigInt(await readFn<bigint>(rpc, addr.gasFishRelay, GAS_FISH_ABI, "minAmountWei"));
    add(
      "gasFishRelay.minAmountWei",
      v === EXPECTED_GAS_FISH_MIN_AMOUNT_WEI,
      String(v) + " (expected " + EXPECTED_GAS_FISH_MIN_AMOUNT_WEI + ")",
    );
  } catch (e) {
    add("gasFishRelay.minAmountWei", false, "読み取り失敗: " + summarizeError(e));
  }

  // 5. 直接送金の拒否（eth_call によるシミュレーション。トランザクションは送らない）。
  //    value は 0 にする（value > 0 だと呼び出し元の残高不足で実行前に失敗する RPC があるため）。
  //    receive()/fallback() は value に関係なく DirectTransferNotAllowed で revert する。
  const revertChecks: [string, Address, Hex | undefined][] = [
    ["pool.directTransferReverts", addr.pool, undefined],
    ["pool.fallbackTransferReverts", addr.pool, "0x12345678"],
    ["gasFishRelay.directTransferReverts", addr.gasFishRelay, undefined],
    ["gasFishRelay.fallbackTransferReverts", addr.gasFishRelay, "0x12345678"],
  ];
  for (const [id, target, data] of revertChecks) {
    try {
      await rpc.call({ to: target, data, value: 0n });
      add(id, false, "直接送金シミュレーションが成功してしまいました（想定外）");
    } catch (e) {
      const rd = extractRevertData(e);
      let errName = "";
      if (rd && rd !== "0x") {
        try {
          errName = decodeErrorResult({ abi: POOL_ERRORS_ABI, data: rd }).errorName;
        } catch {
          errName = "";
        }
      }
      const sel = rd ? rd.slice(0, 10).toLowerCase() : "";
      const ok = errName === "DirectTransferNotAllowed" || sel === DIRECT_TRANSFER_NOT_ALLOWED_SELECTOR;
      add(
        id,
        ok,
        ok
          ? "eth_call で revert: DirectTransferNotAllowed (" + DIRECT_TRANSFER_NOT_ALLOWED_SELECTOR + ")"
          : "revert しましたが理由を特定できません: " + summarizeError(e),
      );
    }
  }

  let poolBalanceWei: bigint | null = null;
  try {
    poolBalanceWei = await rpc.getBalance(addr.pool);
    checks.push({ id: "pool.balance", status: "PASS", detail: formatEther(poolBalanceWei) + " (参考値)" });
  } catch (e) {
    checks.push({ id: "pool.balance", status: "WARN", detail: "残高取得失敗: " + summarizeError(e) });
  }
  let gasFishRelayBalanceWei: bigint | null = null;
  try {
    gasFishRelayBalanceWei = await rpc.getBalance(addr.gasFishRelay);
    add("gasFishRelay.balance", gasFishRelayBalanceWei === 0n, formatEther(gasFishRelayBalanceWei) + " 42 (expected 0)");
  } catch (e) {
    checks.push({ id: "gasFishRelay.balance", status: "WARN", detail: "残高取得失敗: " + summarizeError(e) });
  }

  const ok = checks.every((c) => c.status !== "FAIL");
  return { ok, chainId, checks, poolBalanceWei, gasFishRelayBalanceWei };
}

/** viem / JSON-RPC のエラー等から revert data を取り出す。 */
export function extractRevertData(e: unknown): Hex | undefined {
  let cur: any = e;
  for (let depth = 0; cur && depth < 8; depth++) {
    const d = cur.data;
    if (typeof d === "string" && isHex(d)) return d as Hex;
    if (d && typeof d.data === "string" && isHex(d.data)) return d.data as Hex;
    cur = cur.cause;
  }
  const msg = (e as Error)?.message ?? "";
  const m = msg.match(/0x[0-9a-fA-F]{8,}/);
  return m ? (m[0] as Hex) : undefined;
}

function summarizeError(e: unknown): string {
  const m = (e as Error)?.message ?? String(e);
  return m.split("\n")[0]!.slice(0, 200);
}

// ---------------------------------------------------------------------------
// 出力
// ---------------------------------------------------------------------------
export function formatReport(report: VerifyReport, addr: DeployAddresses, rpcUrl: string): string {
  const lines: string[] = [];
  lines.push("Phase B メインネットデプロイ検証（読み取り専用）");
  lines.push("RPC: " + rpcUrl + "  chainId: " + report.chainId);
  lines.push("");
  for (const c of report.checks) lines.push("[" + c.status + "] " + c.id + ": " + c.detail);
  const fails = report.checks.filter((c) => c.status === "FAIL").length;
  const passes = report.checks.filter((c) => c.status === "PASS").length;
  lines.push("");
  lines.push("結果: " + (report.ok ? "ALL PASS" : "FAIL " + fails + " 件") + " (PASS " + passes + " / 全 " + report.checks.length + ")");
  if (report.ok) {
    lines.push("");
    lines.push(phaseCSummary(addr, report));
  }
  return lines.join("\n");
}

export function phaseCSummary(addr: DeployAddresses, report?: VerifyReport): string {
  const note =
    report && report.chainId !== MAINNET_CHAIN_ID
      ? "// 注意: chainId " + report.chainId + " はメインネットではありません（リハーサル）\n"
      : "";
  return [
    "=== Phase C 設定用サマリー（コピー用） ===",
    "```ts",
    note + "export const MAINNET_CHAIN_ID = 421018;",
    'export const MAINNET_RPC_URLS = ["' + MAINNET_RPC_URL + '"] as const;',
    'export const MAINNET_EXPLORER_URL = "' + MAINNET_EXPLORER_URL + '";',
    'export const MAINNET_SCHEMA_REGISTRY_ADDRESS = "' + addr.registry + '";',
    'export const MAINNET_EAS_ADDRESS = "' + addr.eas + '";',
    'export const MAINNET_EIP712_PROXY_ADDRESS = "' + addr.proxy + '";',
    'export const MAINNET_OWNERLESS_POOL_ADDRESS = "' + addr.pool + '";',
    'export const MAINNET_BADGE_SCHEMA_UID = "' + addr.eventSchemaUid + '"; // ' + EVENT_SCHEMA_STRING + " (revocable)",
    'export const MAINNET_SUPPORTER_SCHEMA_UID = "' + addr.supporterSchemaUid + '"; // ' + SUPPORTER_SCHEMA_STRING + " (non-revocable)",
    'export const MAINNET_OWNERLESS_GAS_FISH_RELAY_ADDRESS = "' + addr.gasFishRelay + '";',
    'export const MAINNET_GAS_FISH_SCHEMA_UID = "' + addr.gasFishSchemaUid + '"; // ' + GAS_FISH_SCHEMA_STRING + " (non-revocable)",
    "```",
  ].join("\n");
}

/** fetch による最小の読み取り専用 JSON-RPC クライアント。 */
export function createFetchRpc(url: string): ReadOnlyRpc {
  let id = 0;
  async function req<T>(method: string, params: unknown[]): Promise<T> {
    const res = await fetch(url, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ jsonrpc: "2.0", id: ++id, method, params }),
    });
    if (!res.ok) throw new Error("RPC HTTP " + res.status);
    const j = (await res.json()) as { result?: T; error?: { code: number; message: string; data?: unknown } };
    if (j.error) {
      const err: any = new Error(method + ": " + j.error.message);
      err.data = j.error.data;
      err.code = j.error.code;
      throw err;
    }
    return j.result as T;
  }
  return {
    async getChainId() {
      return BigInt(await req<Hex>("eth_chainId", []));
    },
    async getCode(address) {
      return await req<Hex>("eth_getCode", [address, "latest"]);
    },
    async call(tx) {
      const t: Record<string, string> = { to: tx.to };
      if (tx.data) t.data = tx.data;
      if (tx.value !== undefined) t.value = toHex(tx.value);
      return await req<Hex>("eth_call", [t, "latest"]);
    },
    async getBalance(address) {
      return BigInt(await req<Hex>("eth_getBalance", [address, "latest"]));
    },
  };
}
