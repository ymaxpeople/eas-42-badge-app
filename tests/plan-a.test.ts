import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { setLang } from "../src/i18n";
import { renderCertificateCard, renderCertSkeleton, renderSampleCertificateCard, shortUid } from "../src/cert";
import { renderBadgePreview } from "../src/preview";
import { mergeIssuedBadges, readIssuedHistory, recordIssuedBadge } from "../src/history";
import type { Badge } from "../src/badges";

const ISSUER = "0x3C44CdDdB6a900fa2b585dd299e03d12FA4293BC" as const;
const RECIPIENT = "0x70997970C51812dc3A010C7d01b50e0d17dc79C8" as const;
const UID_1 = ("0xf263" + "ab".repeat(28) + "00f3c" + "0") as `0x${string}`;

describe("案A 証明書バッジカード (src/cert.ts)", () => {
  afterEach(() => setLang("ja", false));

  it("shortUid は 0x + 先頭4桁…末尾3桁 に短縮する", () => {
    expect(shortUid("0xf263000000000000000000000000000000000000000000000000000000000f3c")).toBe("0xf263…f3c");
    expect(shortUid("SAMPLE-0001")).toBe("SAMPLE-0001");
  });

  it("サンプルカードは 4 言語で固定ラベルとサンプル表記を切り替える", () => {
    const expected: Record<"ja" | "en" | "es" | "zh-CN", [string, string, string]> = {
      ja: ["42 バッジ", "サンプル", "秋の勉強会"],
      en: ["42 Badge", "Sample", "Autumn Study Session"],
      es: ["42 Insignia", "Muestra", "Taller de otoño"],
      "zh-CN": ["42 徽章", "示例", "秋季学习会"],
    };
    for (const lang of ["ja", "en", "es", "zh-CN"] as const) {
      setLang(lang, false);
      const html = renderSampleCertificateCard();
      for (const word of expected[lang]) expect(html).toContain(word);
      expect(html).toContain("No. SAMPLE-0001");
      expect(html).toContain('data-cert-kind="sample"');
    }
  });

  it("発行プレビューは証明書カードと同一構造で No. PREVIEW と data-pv を持つ", () => {
    setLang("ja", false);
    const html = renderBadgePreview({
      eventName: "42 Chain Meetup",
      category: "attendance",
      description: "",
      recipient: RECIPIENT,
      recipientCount: null,
      expiration: "2027-01-01",
      issuer: ISSUER,
    });
    expect(html).toContain('data-cert-kind="preview"');
    expect(html).toContain("No. PREVIEW");
    expect(html).toContain('data-pv="event"');
    expect(html).toContain('data-pv="category"');
    expect(html).toContain("42 Chain Meetup");
  });

  it("長いイベント名には文字サイズ縮小クラスが付く", () => {
    const longEn = renderCertificateCard({
      kind: "issued",
      eventName: "International Infinite Improbability Drive Developer Workshop 2026",
      category: "attendance",
      certNo: shortUid(UID_1),
      recipient: RECIPIENT,
      issuedDate: "2026-12-22",
      status: "valid",
    });
    expect(longEn).toContain("cert-title--xs");
    expect(longEn).toContain("International Infinite Improbability Drive Developer Workshop 2026");
  });

  it("読み込み中スケルトンは aria-busy と読み上げ文言を持つ", () => {
    setLang("zh-CN", false);
    const sk = renderCertSkeleton(2);
    expect(sk).toContain('aria-busy="true"');
    expect(sk).toContain("正在加载徽章");
    expect(sk.match(/cert-skeleton/g)?.length).toBe(2);
  });
});

describe("発行履歴の端末保存とオンチェーン統合 (src/history.ts)", () => {
  const store = new Map<string, string>();
  beforeEach(() => {
    store.clear();
    vi.stubGlobal("localStorage", {
      getItem: (k: string) => store.get(k) ?? null,
      setItem: (k: string, v: string) => void store.set(k, v),
    });
  });
  afterEach(() => vi.unstubAllGlobals());

  it("オンチェーン取得分と端末内履歴を UID で重複排除し、Proxy 署名分を補完する", () => {
    const onchainUid = ("0x" + "11".repeat(32)) as `0x${string}`;
    const onchain: Badge[] = [
      {
        uid: onchainUid,
        recipient: RECIPIENT,
        easAttester: ISSUER,
        issuer: ISSUER,
        delegatedViaProxy: false,
        time: 1796700100n,
        expirationTime: 0n,
        revocationTime: 0n,
        revoked: false,
        expired: false,
        status: "valid",
        revocable: true,
        refUID: ("0x" + "00".repeat(32)) as `0x${string}`,
        data: { eventName: "Direct Event", category: "attendance", description: "" },
        rawData: "0x",
        txHash: null,
        blockNumber: 1n,
      },
    ];
    // 同じ UID のローカル記録（重複排除されるべき）
    recordIssuedBadge({
      uid: onchainUid,
      issuer: ISSUER,
      recipient: RECIPIENT,
      eventName: "Direct Event",
      category: "attendance",
      description: "",
      time: 1796700100,
      expirationTime: 0,
      delegatedViaProxy: false,
    });
    // Proxy 経由の署名済みローカル記録（補完されるべき）
    recordIssuedBadge({
      issuer: ISSUER,
      recipient: RECIPIENT,
      eventName: "Proxy Event",
      category: "staff",
      description: "",
      time: 1796700200,
      expirationTime: 0,
      delegatedViaProxy: true,
      pendingSignature: true,
    });

    const local = readIssuedHistory(ISSUER);
    expect(local.length).toBe(2);

    const merged = mergeIssuedBadges(onchain, local, 1796700300);
    expect(merged.length).toBe(2);
    // 新しい順（Proxy Event が先）
    expect(merged[0].badge.data?.eventName).toBe("Proxy Event");
    expect(merged[0].source).toBe("local");
    expect(merged[0].pendingSignature).toBe(true);
    expect(merged[1].badge.data?.eventName).toBe("Direct Event");
    expect(merged[1].source).toBe("onchain");
  });
});
