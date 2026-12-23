import { describe, expect, it } from "vitest";
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { getAddress, decodeAbiParameters, decodeFunctionData, getCreateAddress, parseAbi, type Address, type Hex } from "viem";
import {
  ARTIFACT_NAMES,
  EVENT_SCHEMA,
  EXPECTED_EVENT_SCHEMA_UID,
  EXPECTED_SUPPORTER_SCHEMA_UID,
  MAINNET_ADD_CHAIN_PARAMS,
  POOL_PARAMS,
  STEPS,
  GAS_FISH_SCHEMA,
  GAS_FISH_BURNS_MAINNET,
  GAS_FISH_INTERNAL_MAINNET,
  GAS_FISH_MIN_AMOUNT_WEI,
  EXPECTED_GAS_FISH_SCHEMA_UID,
  SUPPORTER_SCHEMA,
  VERIFY_COMMAND,
  buildResultJson,
  buildStepTx,
  extractSchemaUid,
  isComplete,
  predictCreateAddresses,
  validateManualValue,
  type ArtifactLite,
  type ArtifactName,
} from "../tools/mainnet-deploy/deployPlan";
import { loadArtifacts } from "../tools/mainnet-deploy/artifactLoader";
import { parseArgs } from "../scripts/verifyMainnetDeployCore";

const OUT = resolve(process.cwd(), "contracts/out");
const loaded = loadArtifacts(OUT);
const haveArtifacts = loaded.ok;

function artifacts(): Record<ArtifactName, ArtifactLite> {
  const a = {} as Record<ArtifactName, ArtifactLite>;
  for (const n of ARTIFACT_NAMES) a[n] = { abi: loaded.artifacts[n]!.abi, bytecode: loaded.artifacts[n]!.bytecode };
  return a;
}

describe("mainnet-deploy: artifact loader", () => {
  it("contracts/out の 4 成果物を読み込める（forge build 済みの場合）", () => {
    if (!haveArtifacts) {
      expect(loaded.missing.length + loaded.errors.length).toBeGreaterThan(0);
      return;
    }
    for (const n of ARTIFACT_NAMES) {
      expect(loaded.artifacts[n]!.bytecode.startsWith("0x")).toBe(true);
      expect(loaded.artifacts[n]!.deployedBytecodeSize).toBeGreaterThan(0);
    }
  });

  it("成果物が無いディレクトリでは missing を返し、forge build を案内できる", () => {
    const dir = mkdtempSync(join(tmpdir(), "artifacts-"));
    const r = loadArtifacts(dir);
    expect(r.ok).toBe(false);
    expect(r.missing).toEqual(ARTIFACT_NAMES);
    rmSync(dir, { recursive: true, force: true });
  });

  it("壊れた成果物はエラーとして扱う", () => {
    const dir = mkdtempSync(join(tmpdir(), "artifacts-"));
    for (const n of ARTIFACT_NAMES) {
      mkdirSync(join(dir, n + ".sol"), { recursive: true });
      writeFileSync(join(dir, n + ".sol", n + ".json"), "{ not json");
    }
    const r = loadArtifacts(dir);
    expect(r.ok).toBe(false);
    expect(r.errors.length).toBe(ARTIFACT_NAMES.length);
    rmSync(dir, { recursive: true, force: true });
  });
});

describe("mainnet-deploy: DeployMainnet.s.sol とのパラメータ一致", () => {
  const sol = readFileSync(resolve(process.cwd(), "contracts/script/DeployMainnet.s.sol"), "utf8");
  const constStr = (name: string) => sol.match(new RegExp("string public constant " + name + ' = "([^"]*)"'))?.[1];
  const constNum = (name: string) => sol.match(new RegExp("constant " + name + " = ([^;]+);"))?.[1]?.trim();

  it("スキーマ文字列と Proxy 名が一致する", () => {
    expect(constStr("EVENT_SCHEMA")).toBe(EVENT_SCHEMA);
    expect(constStr("SUPPORTER_SCHEMA")).toBe(SUPPORTER_SCHEMA);
    expect(constStr("PROXY_NAME")).toBe("EIP712Proxy");
  });

  it("Pool パラメータが一致する", () => {
    const ether = 10n ** 18n;
    const parse = (s: string | undefined): bigint => {
      if (!s) throw new Error("constant not found");
      const m = s.match(/^([\d.]+)\s*(ether|gwei|hours)?$/);
      if (!m) throw new Error("unparsable " + s);
      const v = m[1]!;
      if (m[2] === "ether") return BigInt(Math.round(Number(v) * 1e6)) * 10n ** 12n;
      if (m[2] === "gwei") return BigInt(v) * 10n ** 9n;
      if (m[2] === "hours") return BigInt(v) * 3600n;
      return BigInt(v);
    };
    void ether;
    expect(parse(constNum("MIN_DONATION"))).toBe(POOL_PARAMS.minDonationWei);
    expect(parse(constNum("TIER2"))).toBe(POOL_PARAMS.tier2ThresholdWei);
    expect(parse(constNum("TIER3"))).toBe(POOL_PARAMS.tier3ThresholdWei);
    expect(parse(constNum("MAX_GAS_PRICE"))).toBe(POOL_PARAMS.maxGasPriceWei);
    expect(parse(constNum("BASE_FEE_MULTIPLIER"))).toBe(POOL_PARAMS.baseFeeMultiplier);
    expect(parse(constNum("MAX_REIMBURSEMENT_PER_TX"))).toBe(POOL_PARAMS.maxReimbursementPerTxWei);
    expect(parse(constNum("DAILY_BUDGET"))).toBe(POOL_PARAMS.dailyBudgetWei);
    expect(parse(constNum("MAX_DEADLINE_WINDOW"))).toBe(POOL_PARAMS.maxDeadlineWindowSec);
    expect(parse(constNum("MAX_DATA_BYTES"))).toBe(POOL_PARAMS.maxDataBytes);
  });

  it("ステップは 8 つで順序が固定", () => {
    expect(STEPS.map((s) => s.key)).toEqual([
      "registry",
      "eas",
      "proxy",
      "eventSchema",
      "supporterSchema",
      "pool",
      "gasFishSchema",
      "gasFishRelay",
    ]);
    expect(STEPS.map((s) => s.index)).toEqual([1, 2, 3, 4, 5, 6, 7, 8]);
  });

  it("Gas FISH パラメータが DeployMainnet.s.sol と一致し、公式メインネット宛先である", () => {
    expect(constStr("GAS_FISH_SCHEMA")).toBe(GAS_FISH_SCHEMA);
    const addr = (name: string) => sol.match(new RegExp("constant " + name + " = (0x[0-9a-fA-F]{40});"))?.[1]?.toLowerCase();
    expect(addr("GAS_FISH_BURNS_MAINNET")).toBe(GAS_FISH_BURNS_MAINNET.toLowerCase());
    expect(addr("GAS_FISH_INTERNAL_MAINNET")).toBe(GAS_FISH_INTERNAL_MAINNET.toLowerCase());
    expect(GAS_FISH_BURNS_MAINNET).toBe("0xbfc5Dd3A9434BeD286853f03B353eaCde6d84F29");
    expect(GAS_FISH_INTERNAL_MAINNET).toBe("0x7E99B2886e16F8aC32610b0C8542C01eE7872b12");
    expect(constNum("GAS_FISH_MIN_AMOUNT")).toBe("0.1 ether");
    expect(GAS_FISH_MIN_AMOUNT_WEI).toBe(100_000_000_000_000_000n);
    expect(ARTIFACT_NAMES).toContain("OwnerlessGasFishRelay");
  });

  it("メインネット追加パラメータが公式の接続情報と一致", () => {
    expect(MAINNET_ADD_CHAIN_PARAMS.chainId).toBe("0x66c9a");
    expect(MAINNET_ADD_CHAIN_PARAMS.rpcUrls).toEqual(["https://evm.infinitedrive.xyz"]);
    expect(MAINNET_ADD_CHAIN_PARAMS.blockExplorerUrls).toEqual(["https://scan.infinitedrive.xyz"]);
    expect(MAINNET_ADD_CHAIN_PARAMS.nativeCurrency).toEqual({ name: "42", symbol: "42", decimals: 18 });
  });
});

describe("mainnet-deploy: トランザクション組み立て", () => {
  const REG = "0x5FbDB2315678afecb367f032d93F642f64180aa3" as Address;
  const EAS = "0xe7f1725E7734CE288F8367e1Bb143E90bb3F0512" as Address;
  const PROXY = "0x9fE46736679d2D9a65F0992F2272dE9f3c7fa6e0" as Address;
  const p = { registry: REG, eas: EAS, proxy: PROXY, eventSchema: EXPECTED_EVENT_SCHEMA_UID, supporterSchema: EXPECTED_SUPPORTER_SCHEMA_UID, gasFishSchema: EXPECTED_GAS_FISH_SCHEMA_UID };

  it("Gas FISH スキーマ登録の引数（文字列・resolver 0・revocable=false）が正しい", () => {
    if (!haveArtifacts) return;
    const a = artifacts();
    const abi = parseAbi(["function register(string schema, address resolver, bool revocable) returns (bytes32)"]);
    const tx = buildStepTx(STEPS[6]!, a, p);
    expect(tx.to).toBe(REG);
    expect(decodeFunctionData({ abi, data: tx.data }).args).toEqual([GAS_FISH_SCHEMA, "0x0000000000000000000000000000000000000000", false]);
  });

  it("OwnerlessGasFishRelay の constructor 引数が公式メインネット宛先・0.1 42 と一致する", () => {
    if (!haveArtifacts) return;
    const a = artifacts();
    const tx = buildStepTx(STEPS[7]!, a, p);
    expect(tx.to).toBeUndefined();
    expect(tx.data.startsWith(a.OwnerlessGasFishRelay.bytecode)).toBe(true);
    const argsHex = ("0x" + tx.data.slice(a.OwnerlessGasFishRelay.bytecode.length)) as Hex;
    const args = decodeAbiParameters(
      [{ type: "address" }, { type: "bytes32" }, { type: "address" }, { type: "address" }, { type: "uint256" }],
      argsHex,
    );
    expect(String(args[0]).toLowerCase()).toBe(EAS.toLowerCase());
    expect(args[1]).toBe(EXPECTED_GAS_FISH_SCHEMA_UID);
    expect(String(args[2]).toLowerCase()).toBe(GAS_FISH_BURNS_MAINNET.toLowerCase());
    expect(String(args[3]).toLowerCase()).toBe(GAS_FISH_INTERNAL_MAINNET.toLowerCase());
    expect(args[4]).toBe(GAS_FISH_MIN_AMOUNT_WEI);
    expect(() => buildStepTx(STEPS[7]!, a, { ...p, gasFishSchema: undefined })).toThrow(/未完了/);
  });

  it("デプロイ tx は宛先なし、スキーマ登録は SchemaRegistry 宛て", () => {
    if (!haveArtifacts) return;
    const a = artifacts();
    expect(buildStepTx(STEPS[0]!, a, {}).to).toBeUndefined();
    expect(buildStepTx(STEPS[1]!, a, p).data.startsWith(a.EAS.bytecode)).toBe(true);
    expect(buildStepTx(STEPS[3]!, a, p).to).toBe(REG);
    expect(buildStepTx(STEPS[4]!, a, p).to).toBe(REG);
  });

  it("スキーマ登録の引数（文字列・resolver 0・revocable）が正しい", () => {
    if (!haveArtifacts) return;
    const a = artifacts();
    const abi = parseAbi(["function register(string schema, address resolver, bool revocable) returns (bytes32)"]);
    const ev = decodeFunctionData({ abi, data: buildStepTx(STEPS[3]!, a, p).data });
    expect(ev.args).toEqual([EVENT_SCHEMA, "0x0000000000000000000000000000000000000000", true]);
    const sp = decodeFunctionData({ abi, data: buildStepTx(STEPS[4]!, a, p).data });
    expect(sp.args).toEqual([SUPPORTER_SCHEMA, "0x0000000000000000000000000000000000000000", false]);
  });

  it("Pool の constructor 引数が承認済みパラメータと一致する", () => {
    if (!haveArtifacts) return;
    const a = artifacts();
    const tx = buildStepTx(STEPS[5]!, a, p);
    expect(tx.data.startsWith(a.OwnerlessDonationRelayPool.bytecode)).toBe(true);
    const argsHex = ("0x" + tx.data.slice(a.OwnerlessDonationRelayPool.bytecode.length)) as Hex;
    const [c] = decodeAbiParameters(
      [
        {
          type: "tuple",
          components: [
            { name: "eas", type: "address" },
            { name: "eip712Proxy", type: "address" },
            { name: "badgeSchemaUid", type: "bytes32" },
            { name: "supporterSchemaUid", type: "bytes32" },
            { name: "minDonationWei", type: "uint256" },
            { name: "tier2ThresholdWei", type: "uint256" },
            { name: "tier3ThresholdWei", type: "uint256" },
            { name: "maxGasPriceWei", type: "uint256" },
            { name: "baseFeeMultiplier", type: "uint256" },
            { name: "maxReimbursementPerTxWei", type: "uint256" },
            { name: "dailyBudgetWei", type: "uint256" },
            { name: "maxDeadlineWindowSec", type: "uint256" },
            { name: "maxDataBytes", type: "uint256" },
          ],
        },
      ],
      argsHex,
    ) as unknown as [Record<string, string | bigint>];
    expect(String(c.eas).toLowerCase()).toBe(EAS.toLowerCase());
    expect(String(c.eip712Proxy).toLowerCase()).toBe(PROXY.toLowerCase());
    expect(c.badgeSchemaUid).toBe(EXPECTED_EVENT_SCHEMA_UID);
    expect(c.supporterSchemaUid).toBe(EXPECTED_SUPPORTER_SCHEMA_UID);
    for (const [k, v] of Object.entries(POOL_PARAMS)) expect(c[k]).toBe(v);
  });

  it("前のステップが未完了なら組み立てを拒否する", () => {
    if (!haveArtifacts) return;
    expect(() => buildStepTx(STEPS[1]!, artifacts(), {})).toThrow(/未完了/);
    expect(() => buildStepTx(STEPS[5]!, artifacts(), { eas: EAS, proxy: PROXY })).toThrow(/未完了/);
  });

  it("CREATE アドレス予測が既知の値と一致する（anvil #1, nonce 0）", () => {
    const d = "0x70997970C51812dc3A010C7d01b50e0d17dc79C8" as Address;
    const r = predictCreateAddresses(d, 0);
    expect(r.registry).toBe(getCreateAddress({ from: d, nonce: 0n }));
    expect(r.pool).toBe(getCreateAddress({ from: d, nonce: 5n }));
    expect(r.gasFishRelay).toBe(getCreateAddress({ from: d, nonce: 7n }));
  });
});

describe("mainnet-deploy: 結果 JSON と手動入力", () => {
  const GF = getAddress("0xdc64a140aa3e981100a9beca4e685f962f0cf6c9");
  const full = {
    registry: "0x5FbDB2315678afecb367f032d93F642f64180aa3" as Address,
    eas: "0xe7f1725E7734CE288F8367e1Bb143E90bb3F0512" as Address,
    proxy: "0x9fE46736679d2D9a65F0992F2272dE9f3c7fa6e0" as Address,
    pool: "0x5FC8d32690cc91D4c39d9d3abcBD16989F875707" as Address,
    eventSchema: EXPECTED_EVENT_SCHEMA_UID,
    supporterSchema: EXPECTED_SUPPORTER_SCHEMA_UID,
    gasFishSchema: EXPECTED_GAS_FISH_SCHEMA_UID,
    gasFishRelay: GF,
  };
  void GF;

  it("結果 JSON は verify-mainnet-deploy.ts --file でそのまま読める", () => {
    const json = buildResultJson(full, { registry: ("0x" + "11".repeat(32)) as Hex }, full.registry, new Date("2026-12-23T00:00:00Z"));
    expect(json.chainId).toBe(421018);
    const parsed = parseArgs(["--file", "mainnet-deploy-result.json"], () => JSON.stringify(json));
    expect(parsed.addresses.registry).toBe(full.registry);
    expect(parsed.addresses.eas).toBe(full.eas);
    expect(parsed.addresses.proxy).toBe(full.proxy);
    expect(parsed.addresses.pool).toBe(full.pool);
    expect(parsed.addresses.eventSchemaUid).toBe(EXPECTED_EVENT_SCHEMA_UID);
    expect(parsed.addresses.supporterSchemaUid).toBe(EXPECTED_SUPPORTER_SCHEMA_UID);
    expect(parsed.addresses.gasFishSchemaUid).toBe(EXPECTED_GAS_FISH_SCHEMA_UID);
    expect(parsed.addresses.gasFishRelay).toBe(GF);
    expect(json.gasFishSchemaUid).toBe(EXPECTED_GAS_FISH_SCHEMA_UID);
    expect(VERIFY_COMMAND).toBe("npx tsx scripts/verify-mainnet-deploy.ts --file mainnet-deploy-result.json");
  });

  it("未完了なら結果 JSON を作らない", () => {
    expect(isComplete({ ...full, pool: undefined })).toBe(false);
    expect(isComplete({ ...full, gasFishRelay: undefined })).toBe(false);
    expect(isComplete({ ...full, gasFishSchema: undefined })).toBe(false);
    expect(() => buildResultJson({ ...full, pool: undefined }, {}, null)).toThrow(/完了/);
  });

  it("手動入力の形式とスキーマ UID を検証する", () => {
    expect(validateManualValue(STEPS[0]!, "0x5fbdb2315678afecb367f032d93f642f64180aa3")).toEqual({ ok: true, value: full.registry });
    expect(validateManualValue(STEPS[0]!, "0x123").ok).toBe(false);
    expect(validateManualValue(STEPS[3]!, EXPECTED_EVENT_SCHEMA_UID.toUpperCase().replace("0X", "0x")).ok).toBe(true);
    expect(validateManualValue(STEPS[3]!, EXPECTED_SUPPORTER_SCHEMA_UID).ok).toBe(false);
    expect(validateManualValue(STEPS[4]!, EXPECTED_SUPPORTER_SCHEMA_UID).ok).toBe(true);
    expect(validateManualValue(STEPS[6]!, EXPECTED_GAS_FISH_SCHEMA_UID).ok).toBe(true);
    expect(validateManualValue(STEPS[6]!, EXPECTED_SUPPORTER_SCHEMA_UID).ok).toBe(false);
    expect(validateManualValue(STEPS[5]!, EXPECTED_GAS_FISH_SCHEMA_UID).ok).toBe(false);
    expect(validateManualValue(STEPS[7]!, GF.toLowerCase())).toEqual({ ok: true, value: GF });
  });

  it("Registered ログから UID を取り出す（他コントラクトのログは無視）", () => {
    const topic0 = "0xd0b86852e21f9e5fa4bc3b0cff9757ffe243d50c4b43968a42202153d651ea5e";
    const data =
      "0x00000000000000000000000000000000000000000000000000000000000000206fcfbd6e5d89582d2b56649925660fa75009b904b5876782711295ad489476100000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000100000000000000000000000000000000000000000000000000000000000000800000000000000000000000000000000000000000000000000000000000000033737472696e67206576656e744e616d652c737472696e672063617465676f72792c737472696e67206465736372697074696f6e00000000000000000000000000";
    const log = {
      address: full.registry,
      topics: [topic0, EXPECTED_EVENT_SCHEMA_UID, "0x00000000000000000000000070997970c51812dc3a010c7d01b50e0d17dc79c8"],
      data,
    };
    expect(extractSchemaUid([{ ...log, address: full.eas }, log], full.registry)).toBe(EXPECTED_EVENT_SCHEMA_UID);
    expect(extractSchemaUid([{ ...log, topics: [topic0] }], full.registry)).toBeNull();
  });
});
