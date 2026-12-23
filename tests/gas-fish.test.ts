import { afterEach, describe, expect, it } from "vitest";
import { encodeAbiParameters, encodeEventTopics, parseEther, zeroHash, type Address, type Hex } from "viem";
import {
  DEFAULT_GAS_FISH_MIN_WEI,
  GAS_FISH_MAINNET_ADDRESSES,
  GAS_FISH_PRESETS,
  GAS_FISH_TARGET_LABELS,
  OWNERLESS_GAS_FISH_RELAY_ABI,
  TARGET_BURNS,
  TARGET_INTERNAL,
  decodeGasFishContributedLog,
  decodeGasFishData,
  gasFishTargetLabel,
  isMainnetOfficialTargetAddress,
  parseGasFishInput,
  parseRouteFromHash,
  parseTabAttr,
  tabToHash,
} from "../src/gasFish";
import { getGasFishRelayAddress, getGasFishSchemaUid, setRuntimeGasFishOverride } from "../src/chain";
import { AppError } from "../src/errors";
import { classifyError, renderBadgeCard, renderErrorNotice } from "../src/ui";
import { gasFishEmblemSvg, renderCertificateCard } from "../src/cert";
import { setLang } from "../src/i18n";
import { ja } from "../src/locales/ja";
import { en } from "../src/locales/en";
import { es } from "../src/locales/es";
import { zhCN } from "../src/locales/zh-CN";
import type { Badge } from "../src/badges";

afterEach(() => {
  setLang("ja", false);
  setRuntimeGasFishOverride(null);
});

describe("Gas FISH 定数・宛先判定", () => {
  it("targetId 0/1 と英語ラベル・プリセットが確定仕様と一致する", () => {
    expect(TARGET_BURNS).toBe(0);
    expect(TARGET_INTERNAL).toBe(1);
    expect(GAS_FISH_TARGET_LABELS[0]).toBe("Burns and distributions");
    expect(GAS_FISH_TARGET_LABELS[1]).toBe("Internal operations");
    expect(gasFishTargetLabel(0)).toBe("Burns and distributions");
    expect(gasFishTargetLabel(1)).toBe("Internal operations");
    expect(gasFishTargetLabel(2)).toBeNull();
    expect(GAS_FISH_PRESETS).toEqual(["0.1", "1", "5"]);
  });

  it("メインネット公式アドレスとテストネット模擬アドレスを区別する", () => {
    expect(isMainnetOfficialTargetAddress(0, "0xbfc5Dd3A9434BeD286853f03B353eaCde6d84F29")).toBe(true);
    expect(isMainnetOfficialTargetAddress(0, "0xbfc5dd3a9434bed286853f03b353eacde6d84f29")).toBe(true);
    expect(isMainnetOfficialTargetAddress(1, "0x7E99B2886e16F8aC32610b0C8542C01eE7872b12")).toBe(true);
    expect(isMainnetOfficialTargetAddress(0, "0x00000000000000000000000000000000b0420000")).toBe(false);
    expect(isMainnetOfficialTargetAddress(1, "0x00000000000000000000000000000000142e0001")).toBe(false);
  });
});

describe("Gas FISH 金額パース・バリデーション", () => {
  it("空文字・不正文字列・全角数字・負数・指数表記・カンマ・19桁小数を拒否する", () => {
    expect(parseGasFishInput("")).toEqual({ ok: false, reason: "empty" });
    expect(parseGasFishInput("   ")).toEqual({ ok: false, reason: "empty" });
    for (const bad of ["abc", "０.１", "１", "-0.1", "1e2", "1,000", "0.1234567890123456789", ".5"]) {
      expect(parseGasFishInput(bad), bad).toEqual({ ok: false, reason: "invalid" });
    }
  });

  it("最低額 0.1 未満を belowMin とし、0.1 以上・上限なしで受け付ける", () => {
    expect(parseGasFishInput("0")).toEqual({ ok: false, reason: "belowMin" });
    expect(parseGasFishInput("0.09")).toEqual({ ok: false, reason: "belowMin" });
    expect(parseGasFishInput("0.099999999999999999")).toEqual({ ok: false, reason: "belowMin" });
    expect(parseGasFishInput("0.1")).toEqual({ ok: true, wei: DEFAULT_GAS_FISH_MIN_WEI });
    expect(parseGasFishInput("1000000")).toEqual({ ok: true, wei: parseEther("1000000") });
  });

  it("コントラクトから読み取った minAmountWei に追従する", () => {
    const customMin = parseEther("0.25");
    expect(parseGasFishInput("0.1", customMin)).toEqual({ ok: false, reason: "belowMin" });
    expect(parseGasFishInput("0.25", customMin)).toEqual({ ok: true, wei: customMin });
  });
});

describe("Gas FISH ABI デコード・イベントログデコード", () => {
  it("スキーマデータ (uint8,uint256,uint32,uint256) を正しくデコードする", () => {
    const encoded = encodeAbiParameters(
      [{ type: "uint8" }, { type: "uint256" }, { type: "uint32" }, { type: "uint256" }],
      [1, parseEther("0.5"), 3, parseEther("1.6")],
    );
    expect(decodeGasFishData(encoded)).toEqual({
      targetId: 1,
      amountWei: parseEther("0.5"),
      contributionCount: 3,
      cumulativeWei: parseEther("1.6"),
    });
  });

  it("GasFishContributed イベントログをデコードし無関係なログを無視する", () => {
    const relay = "0x1111111111111111111111111111111111111111" as Address;
    const contributor = "0x2222222222222222222222222222222222222222" as Address;
    const dest = GAS_FISH_MAINNET_ADDRESSES[0];
    const uid = ("0x" + "ab".repeat(32)) as Hex;
    const topics = encodeEventTopics({
      abi: OWNERLESS_GAS_FISH_RELAY_ABI,
      eventName: "GasFishContributed",
      args: { contributor, targetId: 0, destination: dest },
    }) as Hex[];
    const data = encodeAbiParameters(
      [{ type: "uint256" }, { type: "uint32" }, { type: "uint256" }, { type: "bytes32" }],
      [parseEther("0.1"), 2, parseEther("0.2"), uid],
    );

    const dec = decodeGasFishContributedLog(
      [
        { address: "0x9999999999999999999999999999999999999999", data: "0x", topics: [] },
        { address: relay, data, topics },
      ],
      relay,
    );
    expect(dec).not.toBeNull();
    expect(dec!.contributor.toLowerCase()).toBe(contributor.toLowerCase());
    expect(dec!.targetId).toBe(0);
    expect(dec!.destination.toLowerCase()).toBe(dest.toLowerCase());
    expect(dec!.amountWei).toBe(parseEther("0.1"));
    expect(dec!.contributionCount).toBe(2);
    expect(dec!.cumulativeWei).toBe(parseEther("0.2"));
    expect(dec!.attestationUid).toBe(uid);
  });
});

describe("5 タブと URL ハッシュ対応（GF-N7 リロード復元）", () => {
  it("全 5 タブが固有のハッシュへ写像され、#/donate や #/give が #/issue に落ちない", () => {
    expect(tabToHash("home")).toBe("#/");
    expect(tabToHash("issue")).toBe("#/issue");
    expect(tabToHash("view")).toBe("#/view");
    expect(tabToHash("donate")).toBe("#/donate");
    expect(tabToHash("give")).toBe("#/give");

    expect(parseRouteFromHash("#/")).toEqual({ tab: "home", addr: null });
    expect(parseRouteFromHash("#/issue")).toEqual({ tab: "issue", addr: null });
    expect(parseRouteFromHash("#/donate")).toEqual({ tab: "donate", addr: null });
    expect(parseRouteFromHash("#/give")).toEqual({ tab: "give", addr: null });
    expect(parseRouteFromHash("#/view")).toEqual({ tab: "view", addr: null });
    expect(parseRouteFromHash("#/view/0xbfc5Dd3A9434BeD286853f03B353eaCde6d84F29")).toEqual({
      tab: "view",
      addr: "0xbfc5Dd3A9434BeD286853f03B353eaCde6d84F29",
    });

    expect(parseTabAttr("give")).toBe("give");
    expect(parseTabAttr("donate")).toBe("donate");
    expect(parseTabAttr("unknown")).toBe("home");
  });
});

describe("Gas FISH エラー分類と #/give 専用表示", () => {
  it("AmountBelowMinimum / InvalidTarget / ForwardFailed を正しく分類する", () => {
    expect(classifyError(new Error("execution reverted: custom error AmountBelowMinimum(90000000000000000, 100000000000000000)"))).toBe("give-below-min");
    expect(classifyError(new Error("execution reverted: custom error InvalidTarget(2)"))).toBe("invalid-target");
    expect(classifyError(new Error("ForwardFailed(0x0, 100)"))).toBe("tx-failed");
    expect(classifyError(new Error("ContributionCountOverflow()"))).toBe("tx-failed");
  });

  it("context: give + allowSwitchMode: false では署名モード切替ボタンを出さず、専用文言を出す", () => {
    const html = renderErrorNotice(new Error("insufficient funds for gas * price + value"), {
      allowSwitchMode: false,
      context: "give",
    });
    expect(html).not.toContain('data-action="switch-mode"');
    expect(html).toContain("残高が足りません");
    expect(html).toContain("送金額とガス代の合計");

    const rej = renderErrorNotice({ code: 4001, message: "User rejected" }, { allowSwitchMode: false, context: "give" });
    expect(rej).toContain("送金もバッジ発行も行われていません");

    const minErr = renderErrorNotice(new AppError("give-below-min", "below min", { min: "0.1" }), {
      allowSwitchMode: false,
      context: "give",
    });
    expect(minErr).toContain("最低送金額未満です");

    const tgtErr = renderErrorNotice(new AppError("invalid-target", "bad target"), {
      allowSwitchMode: false,
      context: "give",
    });
    expect(tgtErr).toContain("送金先が正しくありません");
  });
});

describe("Gas FISH バッジカード・紋章・技術情報", () => {
  const sampleGasFishBadge: Badge = {
    uid: ("0x" + "cd".repeat(32)) as Hex,
    recipient: "0x2222222222222222222222222222222222222222" as Address,
    easAttester: "0x1111111111111111111111111111111111111111" as Address,
    issuer: "0x1111111111111111111111111111111111111111" as Address,
    delegatedViaProxy: false,
    time: 1_798_000_000n,
    expirationTime: 0n,
    revocationTime: 0n,
    revoked: false,
    expired: false,
    status: "valid",
    revocable: false,
    refUID: zeroHash,
    badgeType: "gasfish",
    gasfish: {
      targetId: 0,
      amountWei: parseEther("0.1"),
      contributionCount: 2,
      cumulativeWei: parseEther("1.1"),
    },
    data: null,
    rawData: "0x",
    txHash: ("0x" + "ef".repeat(32)) as Hex,
    blockNumber: 5_000_000n,
  };

  it("紋章 SVG は左右 2 本の太い横線を持ち、サポーター目盛りと干渉しない", () => {
    const svg = gasFishEmblemSvg();
    expect(svg).toContain('cert-seal--gasfish');
    expect(svg).toContain('y1="32"');
    expect(svg).toContain('y2="32"');
  });

  it("カードに種別 Gas FISH・英語宛先タグ・メタ行・取り消し不可・非公式注記があり、取消ボタンがない", () => {
    const html = renderBadgeCard(sampleGasFishBadge, {
      account: sampleGasFishBadge.issuer, // 発行者本人でも revocable=false のため取消ボタンは出ない
      allowMute: true,
    });
    expect(html).toContain('data-cert-type="gasfish"');
    expect(html).toContain('data-badge-type="gasfish"');
    expect(html).toContain("Gas FISH");
    expect(html).toContain("Burns and distributions");
    expect(html).toContain("送金 0.1 TEST42 ・ 2 回目 ・ 累計 1.1 TEST42");
    expect(html).toContain("取り消し不可");
    expect(html).toContain("非公式・コミュニティ製");
    expect(html).not.toContain("data-revoke-open");
    expect(html).toContain("data-mute-uid");
  });

  it("未知の targetId でも崩れず 不明（targetId N）と表示する", () => {
    const unknownBadge: Badge = {
      ...sampleGasFishBadge,
      gasfish: { ...sampleGasFishBadge.gasfish!, targetId: 99 },
    };
    const html = renderBadgeCard(unknownBadge, { account: null });
    expect(html).toContain("不明（targetId 99）");
  });

  it("プレビューカードに送金先行を表示できる", () => {
    const html = renderCertificateCard({
      kind: "preview",
      badgeType: "gasfish",
      eventName: "Gas FISH 貢献バッジ",
      category: "Gas FISH",
      gasFishSentTo: "送金先：Internal operations",
      certNo: "PREVIEW",
      recipient: "0x…",
      issuedDate: "送信後に確定",
      status: "preview",
    });
    expect(html).toContain('data-cert-type="gasfish"');
    expect(html).toContain("送金先：Internal operations");
  });
});

describe("環境設定・未設定フォールバック・停止注記不在チェック", () => {
  it("ランタイム上書きで設定済み・未設定を安全に切り替えられる", () => {
    setRuntimeGasFishOverride({ relayAddress: "", schemaUid: "" });
    expect(getGasFishRelayAddress()).toBeNull();
    expect(getGasFishSchemaUid()).toBeNull();

    const addr = "0x1111111111111111111111111111111111111111" as Address;
    const uid = ("0x" + "12".repeat(32)) as Hex;
    setRuntimeGasFishOverride({ relayAddress: addr, schemaUid: uid });
    expect(getGasFishRelayAddress()).toBe(addr);
    expect(getGasFishSchemaUid()).toBe(uid);
  });

  it("2026-12-17 以降の停止注記が 4 言語のどこにも含まれていない", () => {
    for (const dict of [ja, en, es, zhCN]) {
      const json = JSON.stringify(dict);
      expect(json).not.toMatch(new RegExp("2026-12-17|12/17"));
    }
  });
});
