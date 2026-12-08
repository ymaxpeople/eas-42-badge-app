/**
 * テストネットへの読み取り専用テスト（トランザクションは送らない）。
 */
import { describe, expect, it } from "vitest";
import type { Address, Hex } from "viem";
import { fetchAttestedLogsViaBlockscout, fetchAttestedLogsViaRpc, loadBadges, makePublicClient } from "../src/badges";
import { readProxyDomain } from "../src/proxyDomain";
import { schemaRegistryAbi } from "../src/abi";
import { BADGE_SCHEMA_STRING, BADGE_SCHEMA_UID, EIP712_PROXY_ADDRESS, SCHEMA_REGISTRY_ADDRESS } from "../src/chain";

const client = makePublicClient();
const DEPLOYER = "0xBa8b97c7728f8517F97309ad46c53E2330c196a1" as Address;
const DELEGATED_RECIPIENT = "0x598d7dF0dD3aDe8c045376755B4CDbC6Ec10B9Db" as Address;
const UID_DIRECT = "0x6ad1fee46d7a27253fb16b8bab79206203e12c12a0bed9cf8597b88282f12ae4" as Hex;
const UID_DELEGATED = "0x99c860113d4fb690d326f5e3c905041a02e6e8eaaa7ea0a7681b4e7529dc4112" as Hex;

describe("live testnet (read-only)", () => {
  it("スキーマ文字列", async () => {
    const rec = await client.readContract({
      address: SCHEMA_REGISTRY_ADDRESS,
      abi: schemaRegistryAbi,
      functionName: "getSchema",
      args: [BADGE_SCHEMA_UID],
    });
    expect(rec.schema).toBe(BADGE_SCHEMA_STRING);
    expect(rec.revocable).toBe(true);
  });

  it("EIP712Proxy ドメイン", async () => {
    const d = await readProxyDomain(client);
    expect(d.domain).toEqual({
      name: "EIP712Proxy",
      version: "1.4.0",
      chainId: 421018001,
      verifyingContract: EIP712_PROXY_ADDRESS,
    });
    expect(d.onchainDomainSeparator).toBe("0x9f424a977278952c11bb771c5b5b875f5057616af9423ae613611a6fe7381d20");
    expect(d.typeHashMatches).toBe(true);
  });

  it("Blockscout API と RPC getLogs が同じ Attested ログを返す（直接発行）", async () => {
    const bs = await fetchAttestedLogsViaBlockscout(DEPLOYER);
    const rpc = await fetchAttestedLogsViaRpc(DEPLOYER, client);
    expect(bs.map((l) => l.uid.toLowerCase())).toContain(UID_DIRECT);
    expect(rpc.map((l) => l.uid.toLowerCase()).sort()).toEqual(bs.map((l) => l.uid.toLowerCase()).sort());
  });

  it("閲覧: 直接発行（取消済み）", async () => {
    const { badges } = await loadBadges(DEPLOYER, client);
    const b = badges.find((x) => x.uid.toLowerCase() === UID_DIRECT);
    expect(b).toBeDefined();
    expect(b!.revoked).toBe(true);
    expect(b!.delegatedViaProxy).toBe(false);
    expect(b!.issuer.toLowerCase()).toBe(DEPLOYER.toLowerCase());
    expect(b!.data).toEqual({ eventName: "Cardano Meetup Tokyo 2026", category: "attendance", description: "Attended the event" });
  });

  it("閲覧: 肩代わり発行は proxy.getAttester を発行者として表示", async () => {
    const { badges, source } = await loadBadges(DELEGATED_RECIPIENT, client);
    const b = badges.find((x) => x.uid.toLowerCase() === UID_DELEGATED);
    console.log("source:", source, "badges:", badges.length);
    expect(b).toBeDefined();
    expect(b!.delegatedViaProxy).toBe(true);
    expect(b!.easAttester.toLowerCase()).toBe(EIP712_PROXY_ADDRESS.toLowerCase());
    expect(b!.issuer.toLowerCase()).toBe(DELEGATED_RECIPIENT.toLowerCase());
    expect(b!.revoked).toBe(true);
    expect(b!.data?.eventName).toBe("Test Event");
  });

  it("RPC フォールバック経路でも同じ結果", async () => {
    const a = await loadBadges(DELEGATED_RECIPIENT, client, "rpc");
    const b = await loadBadges(DELEGATED_RECIPIENT, client, "blockscout");
    expect(a.source).toBe("rpc");
    expect(b.source).toBe("blockscout");
    expect(a.badges.map((x) => x.uid)).toEqual(b.badges.map((x) => x.uid));
  });

  it("存在しない受取人は 0 件", async () => {
    const { badges } = await loadBadges("0x000000000000000000000000000000000000dEaD", client);
    expect(badges).toEqual([]);
  });
});
