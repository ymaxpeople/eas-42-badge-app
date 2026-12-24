/**
 * 実ネットワークへの読み取り専用テスト（トランザクションは送らない）。
 *
 * Phase C（2026-12-23）: アプリの既定接続先がメインネット（421018）になったため、メインネットを検証する。
 * テストネット時代のバッジ閲覧テスト（テストネット固有の UID）は、テストネット設定が必要なため外した。
 */
import { describe, expect, it } from "vitest";
import { loadBadges, makePublicClient } from "../src/badges";
import { readProxyDomain } from "../src/proxyDomain";
import { schemaRegistryAbi } from "../src/abi";
import {
  BADGE_SCHEMA_STRING,
  BADGE_SCHEMA_UID,
  CHAIN_ID,
  EIP712_PROXY_ADDRESS,
  GAS_FISH_SCHEMA_STRING,
  IS_MAINNET,
  SCHEMA_REGISTRY_ADDRESS,
  SUPPORTER_SCHEMA_STRING,
  SUPPORTER_SCHEMA_UID,
  getGasFishSchemaUid,
} from "../src/chain";

const client = makePublicClient();

describe("live network (read-only)", () => {
  it("接続先はメインネット（421018）", async () => {
    expect(IS_MAINNET).toBe(true);
    expect(await client.getChainId()).toBe(CHAIN_ID);
    expect(CHAIN_ID).toBe(421018);
  });

  it("3 スキーマの文字列と revocable", async () => {
    const cases = [
      [BADGE_SCHEMA_UID, BADGE_SCHEMA_STRING, true],
      [SUPPORTER_SCHEMA_UID, SUPPORTER_SCHEMA_STRING, false],
      [getGasFishSchemaUid()!, GAS_FISH_SCHEMA_STRING, false],
    ] as const;
    for (const [uid, schema, revocable] of cases) {
      const rec = await client.readContract({
        address: SCHEMA_REGISTRY_ADDRESS,
        abi: schemaRegistryAbi,
        functionName: "getSchema",
        args: [uid],
      });
      expect(rec.schema).toBe(schema);
      expect(rec.revocable).toBe(revocable);
    }
  });

  it("EIP712Proxy ドメイン（chainId 421018）", async () => {
    const d = await readProxyDomain(client);
    expect(d.domain).toEqual({
      name: "EIP712Proxy",
      version: "1.4.0",
      chainId: 421018,
      verifyingContract: EIP712_PROXY_ADDRESS,
    });
    expect(d.typeHashMatches).toBe(true);
  });

  it("存在しない受取人は 0 件（Blockscout ログ取得を含む）", async () => {
    const { badges } = await loadBadges("0x000000000000000000000000000000000000dEaD", client);
    expect(badges).toEqual([]);
  });
});
