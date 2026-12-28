import { describe, expect, it } from "vitest";
import { hashDomain, type Address, type Hex, type PublicClient } from "viem";
import {
  ZERO_BYTES32,
  buildBatchPayload,
  buildPayload,
  proxyAttestTypedData,
  type AnyPayload,
  type ProxyAttestMessage,
  type ProxyDomain,
} from "../src/eip712";
import { encodeBadgeData } from "../src/schema";
import {
  MAINNET_CHAIN_ID,
  MAINNET_CONFIG,
  TESTNET_CHAIN_ID,
  TESTNET_CONFIG,
} from "../src/chain";
import {
  RELAY_MAINNET,
  RELAY_TESTNET,
  relayNetworkForChainId,
  relayNetworkForPayload,
  resolveRelayerKeyFile,
  verifyAny,
} from "../scripts/relayCore";
import { anvilAccount } from "./anvilAccounts";

const DOMAIN_TYPES = {
  EIP712Domain: [
    { name: "name", type: "string" },
    { name: "version", type: "string" },
    { name: "chainId", type: "uint256" },
    { name: "verifyingContract", type: "address" },
  ],
} as const;

const signer = anvilAccount(1);
const recipient = anvilAccount(2).address;
const badge = { eventName: "Relay Mainnet Test", category: "test", description: "dry-run unit test" };
const data = encodeBadgeData(badge);

type NetCfg = { chainId: number; proxy: Address; schema: Hex };

const MAIN: NetCfg = { chainId: MAINNET_CHAIN_ID, proxy: MAINNET_CONFIG.eip712Proxy, schema: MAINNET_CONFIG.eventSchemaUid };
const TEST: NetCfg = { chainId: TESTNET_CHAIN_ID, proxy: TESTNET_CONFIG.eip712Proxy, schema: TESTNET_CONFIG.eventSchemaUid };

function domainFor(cfg: NetCfg, proxy: Address = cfg.proxy): ProxyDomain {
  return { name: "EIP712Proxy", version: "1.4.0", chainId: cfg.chainId, verifyingContract: proxy };
}

function message(cfg: NetCfg, schema: Hex = cfg.schema): ProxyAttestMessage {
  return {
    attester: signer.address,
    schema,
    recipient,
    expirationTime: 0n,
    revocable: true,
    refUID: ZERO_BYTES32,
    data,
    value: 0n,
    deadline: 0n,
  };
}

async function attestPayload(cfg: NetCfg, opts: { proxy?: Address; schema?: Hex } = {}): Promise<AnyPayload> {
  const domain = domainFor(cfg, opts.proxy ?? cfg.proxy);
  const m = message(cfg, opts.schema ?? cfg.schema);
  const signature = await signer.signTypedData(proxyAttestTypedData(domain, m) as never);
  return { kind: "attest", payload: buildPayload({ domain, message: m, signature, badge }) };
}

async function batchPayload(cfg: NetCfg): Promise<AnyPayload> {
  const domain = domainFor(cfg);
  const m = message(cfg);
  const signature = await signer.signTypedData(proxyAttestTypedData(domain, m) as never);
  return {
    kind: "attest-batch",
    payload: buildBatchPayload({ domain, attester: signer.address, schema: cfg.schema, deadline: 0n, items: [{ message: m, signature }], badge }),
  };
}

/** 指定ネットワークの EIP712Proxy を模した読み取り専用クライアント。読まれたアドレスを記録する。 */
function mockClient(rpcChainId: number, deployed: NetCfg) {
  const reads: string[] = [];
  const sep = hashDomain({
    domain: { name: "EIP712Proxy", version: "1.4.0", chainId: BigInt(deployed.chainId), verifyingContract: deployed.proxy },
    types: DOMAIN_TYPES,
  });
  const client = {
    reads,
    async getChainId() {
      return rpcChainId;
    },
    async getBlock() {
      return { timestamp: 1_800_000_000n };
    },
    async readContract({ address, functionName }: { address: Address; functionName: string }) {
      reads.push(address);
      if (address.toLowerCase() !== deployed.proxy.toLowerCase()) throw new Error("returned no data (no contract at address)");
      if (functionName === "eip712Domain") {
        return ["0x0f", "EIP712Proxy", "1.4.0", BigInt(deployed.chainId), deployed.proxy, "0x" + "00".repeat(32), []];
      }
      if (functionName === "getDomainSeparator") return sep;
      throw new Error(`unexpected ${functionName}`);
    },
  };
  return client as unknown as PublicClient & { reads: string[] };
}

describe("リレイヤーのネットワーク設定", () => {
  it("chainId 421018 はメインネット設定、421018001 はテストネット設定に解決される", () => {
    expect(relayNetworkForChainId(421018)).toBe(RELAY_MAINNET);
    expect(relayNetworkForChainId(421018001)).toBe(RELAY_TESTNET);
    expect(RELAY_MAINNET.eip712ProxyAddress).toBe(MAINNET_CONFIG.eip712Proxy);
    expect(RELAY_MAINNET.easAddress).toBe(MAINNET_CONFIG.eas);
    expect(RELAY_MAINNET.defaultRpcUrl).toBe(MAINNET_CONFIG.rpcUrls[0]);
    expect(RELAY_MAINNET.nativeSymbol).toBe("42");
    expect(RELAY_MAINNET.chain.id).toBe(421018);
    expect(RELAY_TESTNET.eip712ProxyAddress).toBe(TESTNET_CONFIG.eip712Proxy);
    expect(RELAY_TESTNET.defaultRpcUrl).toBe(TESTNET_CONFIG.rpcUrls[0]);
    expect(RELAY_TESTNET.nativeSymbol).toBe("TEST42");
    expect(RELAY_TESTNET.chain.id).toBe(421018001);
  });

  it("未対応の chainId は null / 例外", async () => {
    expect(relayNetworkForChainId(1)).toBeNull();
    const p = await attestPayload(MAIN);
    (p.payload.domain as { chainId: number }).chainId = 1;
    expect(() => relayNetworkForPayload(p)).toThrow(/未対応の chainId 1/);
  });
});

describe("verifyAny: メインネット / テストネット", () => {
  it("メインネット（421018）の発行ペイロードはメインネット RPC で検証 OK", async () => {
    const client = mockClient(MAINNET_CHAIN_ID, MAIN);
    const v = await verifyAny(await attestPayload(MAIN), client);
    expect(v.errors).toEqual([]);
    expect(v.signer.toLowerCase()).toBe(signer.address.toLowerCase());
    expect(v.digestDomainSeparator).toBe(v.onchainDomainSeparator);
    expect(client.reads.every((a) => a.toLowerCase() === MAINNET_CONFIG.eip712Proxy.toLowerCase())).toBe(true);
  });

  it("メインネット（421018）のまとめて発行ペイロードも検証 OK", async () => {
    const v = await verifyAny(await batchPayload(MAIN), mockClient(MAINNET_CHAIN_ID, MAIN));
    expect(v.errors).toEqual([]);
    expect(v.digestDomainSeparator).toBe(v.onchainDomainSeparator);
  });

  it("テストネット（421018001）の発行・まとめて発行ペイロードは従来どおり検証 OK（回帰）", async () => {
    const a = await verifyAny(await attestPayload(TEST), mockClient(TESTNET_CHAIN_ID, TEST));
    expect(a.errors).toEqual([]);
    const b = await verifyAny(await batchPayload(TEST), mockClient(TESTNET_CHAIN_ID, TEST));
    expect(b.errors).toEqual([]);
  });

  it("メインネットのペイロードをテストネット RPC に向けると拒否", async () => {
    const v = await verifyAny(await attestPayload(MAIN), mockClient(TESTNET_CHAIN_ID, TEST));
    expect(v.errors.join("\n")).toMatch(/RPC の chainId が 421018001.*ペイロードの chainId 421018.*一致しません/);
  });

  it("テストネットのペイロードをメインネット RPC に向けると拒否", async () => {
    const v = await verifyAny(await attestPayload(TEST), mockClient(MAINNET_CHAIN_ID, MAIN));
    expect(v.errors.join("\n")).toMatch(/RPC の chainId が 421018.*ペイロードの chainId 421018001.*一致しません/);
  });

  it("メインネットのペイロードで verifyingContract がテストネット proxy なら拒否", async () => {
    const p = await attestPayload(MAIN, { proxy: TESTNET_CONFIG.eip712Proxy });
    const v = await verifyAny(p, mockClient(MAINNET_CHAIN_ID, MAIN));
    expect(v.errors.join("\n")).toMatch(/domain\.verifyingContract が 42 Chain メインネット の EIP712Proxy/);
  });

  it("テストネットのペイロードで verifyingContract がメインネット proxy なら拒否", async () => {
    const p = await attestPayload(TEST, { proxy: MAINNET_CONFIG.eip712Proxy });
    const v = await verifyAny(p, mockClient(TESTNET_CHAIN_ID, TEST));
    expect(v.errors.join("\n")).toMatch(/domain\.verifyingContract が 42 Chain テストネット の EIP712Proxy/);
  });

  it("未対応 chainId のペイロードは明確なエラー", async () => {
    const p = await attestPayload(MAIN);
    (p.payload.domain as { chainId: number }).chainId = 1;
    const v = await verifyAny(p, mockClient(MAINNET_CHAIN_ID, MAIN));
    expect(v.errors.join("\n")).toMatch(/未対応の chainId 1/);
  });

  it("スキーマ UID が違う発行ペイロードは拒否", async () => {
    const p = await attestPayload(MAIN, { schema: ("0x" + "11".repeat(32)) as Hex });
    const v = await verifyAny(p, mockClient(MAINNET_CHAIN_ID, MAIN));
    expect(v.errors.join("\n")).toMatch(/schema が 42 Chain メインネット のバッジスキーマ/);
  });
});

describe("リレイヤー鍵ファイルの選択", () => {
  const def = "/home/box/secrets/eas-42-relayer.key";
  it("メインネットでは既定のテストネット鍵ファイルへフォールバックしない", () => {
    for (const rpcUrl of ["https://evm.infinitedrive.xyz", "http://127.0.0.1:8545"]) {
      expect(
        resolveRelayerKeyFile({ chainId: MAINNET_CHAIN_ID, rpcUrl, defaultTestnetKeyFile: def, defaultTestnetKeyExists: true }),
      ).toBeUndefined();
    }
  });

  it("メインネットでも RELAYER_KEY_FILE が明示されていればそれを使う", () => {
    expect(
      resolveRelayerKeyFile({
        chainId: MAINNET_CHAIN_ID,
        rpcUrl: "https://evm.infinitedrive.xyz",
        envKeyFile: "/keys/mainnet-relayer.key",
        defaultTestnetKeyFile: def,
        defaultTestnetKeyExists: true,
      }),
    ).toBe("/keys/mainnet-relayer.key");
  });

  it("テストネット（ローカル以外）は従来どおり既定の鍵ファイルを使える", () => {
    expect(
      resolveRelayerKeyFile({ chainId: TESTNET_CHAIN_ID, rpcUrl: "https://evm-rpc-testnet.infinitedrive.xyz", defaultTestnetKeyFile: def, defaultTestnetKeyExists: true }),
    ).toBe(def);
    expect(
      resolveRelayerKeyFile({ chainId: TESTNET_CHAIN_ID, rpcUrl: "http://127.0.0.1:8545", defaultTestnetKeyFile: def, defaultTestnetKeyExists: true }),
    ).toBeUndefined();
  });
});
