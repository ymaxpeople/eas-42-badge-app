/** Phase C: 既定接続先が 42 Chain メインネット（421018）であること。 */
import { describe, expect, it } from "vitest";
import {
  CHAIN_ID,
  CHAIN_ID_HEX,
  EAS_ADDRESS,
  EIP712_PROXY_ADDRESS,
  EXPLORER_URL,
  IS_MAINNET,
  MAINNET_CONFIG,
  NATIVE_SYMBOL,
  OWNERLESS_POOL_ADDRESS,
  RPC_URLS,
  SCHEMA_REGISTRY_ADDRESS,
  TESTNET_CONFIG,
  getGasFishRelayAddress,
  resolveNetwork,
  walletAddChainParams,
} from "../src/chain";
import { LANGS, localizeForNetwork, setLang, t } from "../src/i18n";

describe("Phase C mainnet defaults", () => {
  it("既定はメインネット", () => {
    expect(resolveNetwork(undefined)).toBe("mainnet");
    expect(resolveNetwork("")).toBe("mainnet");
    expect(resolveNetwork("mainnet")).toBe("mainnet");
    expect(resolveNetwork(" Testnet ")).toBe("testnet");
    expect(IS_MAINNET).toBe(true);
    expect(CHAIN_ID).toBe(421018);
    expect(CHAIN_ID_HEX).toBe("0x66c9a");
    expect(walletAddChainParams.chainId).toBe("0x66c9a");
    expect(NATIVE_SYMBOL).toBe("42");
    expect(RPC_URLS[0]).toBe("https://evm.infinitedrive.xyz");
    expect(EXPLORER_URL).toBe("https://scan.infinitedrive.xyz");
  });

  it("メインネットのデプロイ済みアドレス・スキーマ UID", () => {
    expect(SCHEMA_REGISTRY_ADDRESS).toBe("0xaf81bDB835bbF913C36b663B4fbE1aa9Be0Fc254");
    expect(EAS_ADDRESS).toBe("0x7db560dF15f8ceDF6D80F5d3a4F4A2A5B8068246");
    expect(EIP712_PROXY_ADDRESS).toBe("0x41e788f079322b94e4906Ea6e554F943D694aBEd");
    expect(OWNERLESS_POOL_ADDRESS).toBe("0x9146543cDaEf52160E023d7206551390C99b0054");
    expect(getGasFishRelayAddress()).toBe("0xba1F1eA3Fd2858c1c7A7Bc69CA2910B0F0AEEA35");
    expect(MAINNET_CONFIG.easDeployBlock).toBe(5_044_013n);
  });

  it("テストネット設定は保持されている", () => {
    expect(TESTNET_CONFIG.chainId).toBe(421018001);
    expect(TESTNET_CONFIG.eas).toBe("0xc1e5e6d5d7A9eF0B3534847b701102A6Bd5a5305");
    expect(TESTNET_CONFIG.nativeSymbol).toBe("TEST42");
  });

  it("4 言語ともメインネット表示になり、テストネット・TEST42 が残らない", () => {
    const keys = [
      "meta.title", "meta.description", "env.banner", "wallet.networkName", "mode.zeroBalanceHint",
      "tech.networkValue", "home.heroLead", "cert.testnet", "footer.localOnly", "error.insufficientTitle",
      "give.mockTargetNote",
    ];
    for (const lang of LANGS) {
      setLang(lang, false);
      for (const k of keys) {
        const v = t(k, { chainId: CHAIN_ID });
        expect(v, `${lang} ${k}`).not.toBe(k);
        expect(v, `${lang} ${k}: ${v}`).not.toMatch(/テストネット|Testnet|testnet|测试网|red de pruebas|TEST42/);
      }
    }
    setLang("ja", false);
    expect(t("env.banner")).toBe("メインネット（本番）です。操作には実際の 42 が使われます。");
  });

  it("テストネット向けでは辞書の文言をそのまま使う", () => {
    expect(localizeForNetwork("env.banner", "テストネット（練習用）です。", "ja", "testnet")).toBe("テストネット（練習用）です。");
    expect(localizeForNetwork("x", "ガス代（TEST42）", "ja", "mainnet")).toBe("ガス代（42）");
  });
});
