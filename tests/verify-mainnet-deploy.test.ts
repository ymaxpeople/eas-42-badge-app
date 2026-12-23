import { describe, expect, it } from "vitest";
import {
  encodeAbiParameters,
  encodeErrorResult,
  encodeFunctionResult,
  parseAbi,
  toFunctionSelector,
  type Address,
  type Hex,
} from "viem";
import {
  compareBytecode,
  EXPECTED_EVENT_SCHEMA_UID,
  EXPECTED_SUPPORTER_SCHEMA_UID,
  EXPECTED_GAS_FISH_SCHEMA_UID,
  EXPECTED_GAS_FISH_BURNS,
  EXPECTED_GAS_FISH_INTERNAL,
  extractRevertData,
  parseArgs,
  phaseCSummary,
  verifyDeployment,
  type DeployAddresses,
  type ReadOnlyRpc,
} from "../scripts/verifyMainnetDeployCore";

const REGISTRY = "0x1111111111111111111111111111111111111111" as Address;
const EAS = "0x2222222222222222222222222222222222222222" as Address;
const PROXY = "0x3333333333333333333333333333333333333333" as Address;
const POOL = "0x4444444444444444444444444444444444444444" as Address;
const GF_RELAY = "0x5555555555555555555555555555555555555555" as Address;

const ADDRS: DeployAddresses = {
  registry: REGISTRY,
  eas: EAS,
  proxy: PROXY,
  pool: POOL,
  eventSchemaUid: EXPECTED_EVENT_SCHEMA_UID,
  supporterSchemaUid: EXPECTED_SUPPORTER_SCHEMA_UID,
  gasFishSchemaUid: EXPECTED_GAS_FISH_SCHEMA_UID,
  gasFishRelay: GF_RELAY,
};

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
const GF_ABI = parseAbi([
  "function eas() view returns (address)",
  "function schemaUid() view returns (bytes32)",
  "function burnsAddress() view returns (address)",
  "function internalAddress() view returns (address)",
  "function minAmountWei() view returns (uint256)",
]);
const ERRORS = parseAbi(["error DirectTransferNotAllowed()"]);

interface MockState {
  chainId: bigint;
  codes: Record<string, Hex>;
  easRegistry: Address;
  proxyEas: Address;
  domain: { name: string; version: string; chainId: bigint; verifyingContract: Address };
  schemas: Record<string, { uid: Hex; resolver: Address; revocable: boolean; schema: string }>;
  pool: Record<string, Address | Hex | bigint>;
  gasFish: Record<string, Address | Hex | bigint>;
  balances: Record<string, bigint>;
  transfer: "revert-direct" | "revert-other" | "success";
}

const ZERO = "0x0000000000000000000000000000000000000000" as Address;

function goodState(): MockState {
  return {
    chainId: 421018n,
    codes: {
      [REGISTRY]: "0x60016002",
      [EAS]: "0x60016002",
      [PROXY]: "0x60016002",
      [POOL]: "0x60016002",
      [GF_RELAY]: "0x60016002",
    },
    easRegistry: REGISTRY,
    proxyEas: EAS,
    domain: { name: "EIP712Proxy", version: "1.4.0", chainId: 421018n, verifyingContract: PROXY },
    schemas: {
      [EXPECTED_EVENT_SCHEMA_UID]: {
        uid: EXPECTED_EVENT_SCHEMA_UID,
        resolver: ZERO,
        revocable: true,
        schema: "string eventName,string category,string description",
      },
      [EXPECTED_SUPPORTER_SCHEMA_UID]: {
        uid: EXPECTED_SUPPORTER_SCHEMA_UID,
        resolver: ZERO,
        revocable: false,
        schema: "uint8 tier,uint256 amountWei,uint32 donationCount,uint256 cumulativeWei",
      },
      [EXPECTED_GAS_FISH_SCHEMA_UID]: {
        uid: EXPECTED_GAS_FISH_SCHEMA_UID,
        resolver: ZERO,
        revocable: false,
        schema: "uint8 targetId,uint256 amountWei,uint32 contributionCount,uint256 cumulativeWei",
      },
    },
    gasFish: {
      eas: EAS,
      schemaUid: EXPECTED_GAS_FISH_SCHEMA_UID,
      burnsAddress: EXPECTED_GAS_FISH_BURNS,
      internalAddress: EXPECTED_GAS_FISH_INTERNAL,
      minAmountWei: 10n ** 17n,
    },
    balances: {},
    pool: {
      eas: EAS,
      eip712Proxy: PROXY,
      badgeSchemaUid: EXPECTED_EVENT_SCHEMA_UID,
      supporterSchemaUid: EXPECTED_SUPPORTER_SCHEMA_UID,
      minDonationWei: 10n ** 16n,
      tier2ThresholdWei: 10n ** 17n,
      tier3ThresholdWei: 10n ** 18n,
      maxGasPriceWei: 20n * 10n ** 9n,
      baseFeeMultiplier: 2n,
      maxReimbursementPerTxWei: 2n * 10n ** 16n,
      dailyBudgetWei: 5n * 10n ** 16n,
      maxDeadlineWindowSec: 3600n,
      maxDataBytes: 1024n,
    },
    transfer: "revert-direct",
  };
}

function sel(sig: string): string {
  return toFunctionSelector(sig);
}

function mockRpc(s: MockState): ReadOnlyRpc & { calls: string[] } {
  const calls: string[] = [];
  return {
    calls,
    async getChainId() {
      calls.push("eth_chainId");
      return s.chainId;
    },
    async getCode(a) {
      calls.push("eth_getCode");
      return s.codes[a] ?? "0x";
    },
    async getBalance(a) {
      calls.push("eth_getBalance");
      return s.balances[a] ?? 0n;
    },
    async call(tx) {
      calls.push("eth_call");
      const to = tx.to;
      const data = tx.data;
      if (!data || data === "0x" || data === "0x12345678") {
        if (to !== POOL && to !== GF_RELAY) throw new Error("unexpected call");
        if (s.transfer === "success") return "0x";
        if (s.transfer === "revert-other") {
          const e: any = new Error("execution reverted");
          e.data = "0xdeadbeef";
          throw e;
        }
        const e: any = new Error("execution reverted");
        e.data = encodeErrorResult({ abi: ERRORS, errorName: "DirectTransferNotAllowed" });
        throw e;
      }
      const selector = data.slice(0, 10);
      if (to === EAS && selector === sel("getSchemaRegistry()")) {
        return encodeFunctionResult({ abi: EAS_ABI, functionName: "getSchemaRegistry", result: s.easRegistry });
      }
      if (to === PROXY && selector === sel("getEAS()")) {
        return encodeFunctionResult({ abi: PROXY_ABI, functionName: "getEAS", result: s.proxyEas });
      }
      if (to === PROXY && selector === sel("eip712Domain()")) {
        return encodeFunctionResult({
          abi: PROXY_ABI,
          functionName: "eip712Domain",
          result: ["0x0f", s.domain.name, s.domain.version, s.domain.chainId, s.domain.verifyingContract, ("0x" + "00".repeat(32)) as Hex, []],
        });
      }
      if (to === REGISTRY && selector === sel("getSchema(bytes32)")) {
        const uid = ("0x" + data.slice(10, 74)).toLowerCase();
        const rec = s.schemas[uid] ?? { uid: ("0x" + "00".repeat(32)) as Hex, resolver: ZERO, revocable: false, schema: "" };
        return encodeAbiParameters(
          [{ type: "tuple", components: [{ type: "bytes32" }, { type: "address" }, { type: "bool" }, { type: "string" }] }],
          [[rec.uid, rec.resolver, rec.revocable, rec.schema]],
        );
      }
      if (to === POOL) {
        for (const [fn, v] of Object.entries(s.pool)) {
          if (selector === sel(fn + "()")) {
            return encodeFunctionResult({ abi: POOL_ABI, functionName: fn as never, result: v as never });
          }
        }
      }
      if (to === GF_RELAY) {
        for (const [fn, v] of Object.entries(s.gasFish)) {
          if (selector === sel(fn + "()")) {
            return encodeFunctionResult({ abi: GF_ABI, functionName: fn as never, result: v as never });
          }
        }
      }
      throw new Error("unmocked call " + to + " " + selector);
    },
  };
}

function failed(report: { checks: { id: string; status: string }[] }): string[] {
  return report.checks.filter((c) => c.status === "FAIL").map((c) => c.id);
}

describe("verify-mainnet-deploy: 引数解析", () => {
  const base = [
    "--registry", REGISTRY, "--eas", EAS, "--proxy", PROXY, "--pool", POOL,
    "--event-schema", EXPECTED_EVENT_SCHEMA_UID, "--supporter-schema", EXPECTED_SUPPORTER_SCHEMA_UID,
    "--gas-fish-relay", GF_RELAY, "--gas-fish-schema", EXPECTED_GAS_FISH_SCHEMA_UID,
  ];
  it("フラグ形式を解析し、既定 RPC はメインネット", () => {
    const p = parseArgs(base);
    expect(p.addresses.registry).toBe(REGISTRY.replace("0x1111", "0x1111"));
    expect(p.addresses.pool.toLowerCase()).toBe(POOL);
    expect(p.rpcUrl).toBe("https://evm.infinitedrive.xyz");
    expect(p.expectedChainId).toBe(421018n);
  });
  it("--key=value 形式と別名（--schema-registry 等）を受け付ける", () => {
    const p = parseArgs([
      "--schema-registry=" + REGISTRY, "--eas=" + EAS, "--eip712-proxy=" + PROXY, "--pool=" + POOL,
      "--badge-schema=" + EXPECTED_EVENT_SCHEMA_UID, "--supporter-schema=" + EXPECTED_SUPPORTER_SCHEMA_UID,
      "--gas-fish-relay=" + GF_RELAY, "--gasfish-schema=" + EXPECTED_GAS_FISH_SCHEMA_UID,
      "--rpc-url=http://127.0.0.1:18577", "--expect-chain-id=421018001", "--no-bytecode-compare", "--json",
    ]);
    expect(p.addresses.registry.toLowerCase()).toBe(REGISTRY);
    expect(p.rpcUrl).toBe("http://127.0.0.1:18577");
    expect(p.expectedChainId).toBe(421018001n);
    expect(p.artifactsDir).toBeNull();
    expect(p.json).toBe(true);
  });
  it("JSON ファイル（DeployMainnet 出力と同じキー名）を読み込める", () => {
    const file = JSON.stringify({
      SchemaRegistry: REGISTRY, EAS, EIP712Proxy: PROXY, OwnerlessDonationRelayPool: POOL,
      eventSchemaUid: EXPECTED_EVENT_SCHEMA_UID, supporterSchemaUid: EXPECTED_SUPPORTER_SCHEMA_UID,
      OwnerlessGasFishRelay: GF_RELAY, gasFishSchemaUid: EXPECTED_GAS_FISH_SCHEMA_UID,
    });
    const p = parseArgs(["--file", "x.json"], () => file);
    expect(p.addresses.proxy.toLowerCase()).toBe(PROXY);
    expect(p.addresses.supporterSchemaUid).toBe(EXPECTED_SUPPORTER_SCHEMA_UID);
    expect(p.addresses.gasFishRelay.toLowerCase()).toBe(GF_RELAY);
    expect(p.addresses.gasFishSchemaUid).toBe(EXPECTED_GAS_FISH_SCHEMA_UID);
  });
  it("不足・不正アドレス・重複・不明オプションを拒否する", () => {
    expect(() => parseArgs(base.slice(0, 4))).toThrow(/不足/);
    expect(() => parseArgs(base.slice(0, 6))).toThrow(/gasFishRelay/);
    expect(() => parseArgs([...base.slice(0, 13), POOL, ...base.slice(14)])).toThrow(/重複/);
    expect(() => parseArgs([...base.slice(0, 1), "0x123", ...base.slice(2)])).toThrow(/アドレス形式/);
    expect(() => parseArgs([...base.slice(0, 3), REGISTRY, ...base.slice(4)])).toThrow(/重複/);
    expect(() => parseArgs([...base, "--broadcast"])).toThrow(/不明なオプション/);
  });
});

describe("verify-mainnet-deploy: 検証ロジック（モック RPC）", () => {
  it("すべて正しい場合は ALL PASS", async () => {
    const r = await verifyDeployment(mockRpc(goodState()), ADDRS, { artifactsDir: null });
    expect(failed(r)).toEqual([]);
    expect(r.ok).toBe(true);
    expect(r.checks.filter((c) => c.status === "PASS").length).toBeGreaterThanOrEqual(30);
  });

  it("chainId が 421018 以外なら FAIL", async () => {
    const s = goodState();
    s.chainId = 421018001n;
    const r = await verifyDeployment(mockRpc(s), ADDRS);
    expect(failed(r)).toContain("chainId");
  });

  it("bytecode が空のアドレスは FAIL", async () => {
    const s = goodState();
    s.codes[POOL] = "0x";
    const r = await verifyDeployment(mockRpc(s), ADDRS);
    expect(failed(r)).toContain("code:OwnerlessDonationRelayPool");
  });

  it("EAS / Proxy の参照先が違うと FAIL", async () => {
    const s = goodState();
    s.easRegistry = POOL;
    s.proxyEas = REGISTRY;
    const r = await verifyDeployment(mockRpc(s), ADDRS);
    expect(failed(r)).toEqual(expect.arrayContaining(["EAS.getSchemaRegistry", "EIP712Proxy.getEAS"]));
  });

  it("EIP-712 ドメインの name / chainId 不一致を検出", async () => {
    const s = goodState();
    s.domain.name = "Other";
    s.domain.chainId = 1n;
    const r = await verifyDeployment(mockRpc(s), ADDRS);
    expect(failed(r)).toEqual(expect.arrayContaining(["EIP712Proxy.domain.name", "EIP712Proxy.domain.chainId"]));
  });

  it("サポータースキーマが revocable なら FAIL", async () => {
    const s = goodState();
    s.schemas[EXPECTED_SUPPORTER_SCHEMA_UID]!.revocable = true;
    const r = await verifyDeployment(mockRpc(s), ADDRS);
    expect(failed(r)).toEqual(["schema:supporter:revocable"]);
  });

  it("スキーマ文字列・resolver の不一致、未登録スキーマを検出", async () => {
    const s = goodState();
    s.schemas[EXPECTED_EVENT_SCHEMA_UID]!.schema = "string eventName";
    s.schemas[EXPECTED_EVENT_SCHEMA_UID]!.resolver = POOL;
    const r = await verifyDeployment(mockRpc(s), ADDRS);
    expect(failed(r)).toEqual(expect.arrayContaining(["schema:event:string", "schema:event:resolver"]));

    const s2 = goodState();
    delete s2.schemas[EXPECTED_EVENT_SCHEMA_UID];
    const r2 = await verifyDeployment(mockRpc(s2), ADDRS);
    expect(failed(r2)).toContain("schema:event:exists");
  });

  it("指定したスキーマ UID が期待値と違えば FAIL", async () => {
    const r = await verifyDeployment(mockRpc(goodState()), { ...ADDRS, eventSchemaUid: ("0x" + "ab".repeat(32)) as Hex });
    expect(failed(r)).toContain("schema:event:uid");
  });

  it("Pool の immutable パラメータ不一致を個別に検出", async () => {
    const s = goodState();
    s.pool.dailyBudgetWei = 10n ** 18n;
    s.pool.maxDataBytes = 2048n;
    s.pool.eip712Proxy = EAS;
    const r = await verifyDeployment(mockRpc(s), ADDRS);
    expect(failed(r).sort()).toEqual(["pool.dailyBudgetWei", "pool.eip712Proxy", "pool.maxDataBytes"]);
  });

  it("Gas FISH スキーマが revocable、または文字列不一致なら FAIL", async () => {
    const s = goodState();
    s.schemas[EXPECTED_GAS_FISH_SCHEMA_UID]!.revocable = true;
    const r = await verifyDeployment(mockRpc(s), ADDRS, { artifactsDir: null });
    expect(failed(r)).toEqual(["schema:gasFish:revocable"]);
    const s2 = goodState();
    s2.schemas[EXPECTED_GAS_FISH_SCHEMA_UID]!.schema = "uint8 targetId";
    const r2 = await verifyDeployment(mockRpc(s2), ADDRS, { artifactsDir: null });
    expect(failed(r2)).toEqual(["schema:gasFish:string"]);
  });

  it("OwnerlessGasFishRelay の bytecode が無ければ FAIL", async () => {
    const s = goodState();
    s.codes[GF_RELAY] = "0x";
    const r = await verifyDeployment(mockRpc(s), ADDRS, { artifactsDir: null });
    expect(failed(r)).toContain("code:OwnerlessGasFishRelay");
  });

  it("OwnerlessGasFishRelay の immutable（宛先・最低額・EAS・スキーマ）不一致を個別に検出", async () => {
    const s = goodState();
    s.gasFish.burnsAddress = EXPECTED_GAS_FISH_INTERNAL;
    s.gasFish.internalAddress = EXPECTED_GAS_FISH_BURNS;
    s.gasFish.minAmountWei = 10n ** 16n;
    s.gasFish.eas = PROXY;
    s.gasFish.schemaUid = EXPECTED_SUPPORTER_SCHEMA_UID;
    const r = await verifyDeployment(mockRpc(s), ADDRS, { artifactsDir: null });
    expect(failed(r).sort()).toEqual([
      "gasFishRelay.burnsAddress",
      "gasFishRelay.eas",
      "gasFishRelay.internalAddress",
      "gasFishRelay.minAmountWei",
      "gasFishRelay.schemaUid",
    ]);
  });

  it("OwnerlessGasFishRelay に残高が残っていれば FAIL", async () => {
    const s = goodState();
    s.balances[GF_RELAY] = 1n;
    const r = await verifyDeployment(mockRpc(s), ADDRS, { artifactsDir: null });
    expect(failed(r)).toEqual(["gasFishRelay.balance"]);
  });

  it("直接送金が成功する、または別理由の revert なら FAIL", async () => {
    const s = goodState();
    s.transfer = "success";
    const r = await verifyDeployment(mockRpc(s), ADDRS);
    expect(failed(r).sort()).toEqual([
      "gasFishRelay.directTransferReverts",
      "gasFishRelay.fallbackTransferReverts",
      "pool.directTransferReverts",
      "pool.fallbackTransferReverts",
    ]);

    const s2 = goodState();
    s2.transfer = "revert-other";
    const r2 = await verifyDeployment(mockRpc(s2), ADDRS);
    expect(failed(r2).sort()).toEqual([
      "gasFishRelay.directTransferReverts",
      "gasFishRelay.fallbackTransferReverts",
      "pool.directTransferReverts",
      "pool.fallbackTransferReverts",
    ]);
  });

  it("読み取り専用: モックに対して読み取りメソッドしか呼ばない", async () => {
    const m = mockRpc(goodState());
    await verifyDeployment(m, ADDRS);
    expect(new Set(m.calls)).toEqual(new Set(["eth_chainId", "eth_getCode", "eth_call", "eth_getBalance"]));
  });
});

describe("verify-mainnet-deploy: 補助関数", () => {
  it("compareBytecode は immutable 部分を無視して比較する", () => {
    const art = { object: "0x6001000000006002" as Hex, immutableReferences: { "1": [{ start: 2, length: 3 }] } };
    expect(compareBytecode("0x6001abcdef006002" as Hex, art).match).toBe(true);
    expect(compareBytecode("0x6003abcdef006002" as Hex, art).match).toBe(false);
    expect(compareBytecode("0x6001abcdef0060" as Hex, art).match).toBe(false);
  });

  it("extractRevertData は入れ子の cause からも取り出す", () => {
    const e: any = new Error("outer");
    e.cause = { data: "0x3ee6509d" };
    expect(extractRevertData(e)).toBe("0x3ee6509d");
    expect(extractRevertData({ data: { data: "0x3ee6509d" } })).toBe("0x3ee6509d");
  });

  it("Phase C サマリーに 5 アドレスと 3 UID を含む", () => {
    const out = phaseCSummary(ADDRS);
    for (const v of [REGISTRY, EAS, PROXY, POOL, GF_RELAY, EXPECTED_EVENT_SCHEMA_UID, EXPECTED_SUPPORTER_SCHEMA_UID, EXPECTED_GAS_FISH_SCHEMA_UID]) {
      expect(out.toLowerCase()).toContain(v.toLowerCase());
    }
  });
});
