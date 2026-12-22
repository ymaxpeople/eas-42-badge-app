import { describe, expect, it, beforeEach } from "vitest";
import { encodeAbiParameters, parseEther, zeroHash } from "viem";
import { setLang, type Lang } from "../src/i18n";
import {
  abiBadgeByteLength,
  classifyPoolAvailability,
  computeDonationTier,
  decodeSupporterData,
  evaluateBadgeByteCount,
  formatJstDateTime,
  formatJstHHMM,
  formatTokenAmount,
  nextTierDelta,
  parseDonationInput,
  POOL_PARAMS,
  relayGasLimitWithHeadroom,
} from "../src/pool";
import { renderCertificateCard, supporterEmblemSvg } from "../src/cert";
import { classifyError, renderBadgeCard, renderByteCounter, renderPoolStatusBanner } from "../src/ui";
import { muteBadge, MUTED_BADGES_KEY, partitionMutedBadges, readMutedBadges, unmuteBadge } from "../src/mute";
import type { Badge } from "../src/badges";

describe("Phase A: OwnerlessDonationRelayPool helpers (src/pool.ts)", () => {
  it("computes donation tiers with exact wei thresholds", () => {
    expect(computeDonationTier(parseEther("0.009999"))).toBe(0);
    expect(computeDonationTier(parseEther("0.01"))).toBe(1);
    expect(computeDonationTier(parseEther("0.099999"))).toBe(1);
    expect(computeDonationTier(parseEther("0.1"))).toBe(2);
    expect(computeDonationTier(parseEther("0.999999"))).toBe(2);
    expect(computeDonationTier(parseEther("1"))).toBe(3);
    expect(computeDonationTier(parseEther("42"))).toBe(3);
  });

  it("computes nextTierDelta accurately", () => {
    expect(nextTierDelta(parseEther("0.005"))).toBeNull();
    expect(nextTierDelta(parseEther("0.04"))).toEqual({ nextTier: 2, diffWei: parseEther("0.06") });
    expect(nextTierDelta(parseEther("0.25"))).toEqual({ nextTier: 3, diffWei: parseEther("0.75") });
    expect(nextTierDelta(parseEther("1"))).toBeNull();
  });

  it("validates donation input strings", () => {
    expect(parseDonationInput("")).toEqual({ ok: false, reason: "empty" });
    expect(parseDonationInput("abc")).toEqual({ ok: false, reason: "invalid" });
    expect(parseDonationInput("-1")).toEqual({ ok: false, reason: "invalid" });
    expect(parseDonationInput("0.005")).toEqual({ ok: false, reason: "belowMin" });
    expect(parseDonationInput("0.1")).toEqual({ ok: true, wei: parseEther("0.1"), tier: 2 });
  });

  it("formats token amounts up to 6 decimals without trailing zeros", () => {
    expect(formatTokenAmount(0n)).toBe("0");
    expect(formatTokenAmount(parseEther("0.01"))).toBe("0.01");
    expect(formatTokenAmount(parseEther("0.0018264"))).toBe("0.001826");
    expect(formatTokenAmount(parseEther("1.500000"))).toBe("1.5");
  });

  it("classifies poolStatus availability (available / lowWarning / daily-limit / low-balance)", () => {
    const base = {
      balanceWei: parseEther("0.05"),
      budgetWei: parseEther("0.05"),
      spentTodayWei: 0n,
      remainingTodayWei: parseEther("0.05"),
      effectiveGasPriceCapWei: 10_000_000_000n, // 10 gwei
      dayIndex: 20809n,
    };
    expect(classifyPoolAvailability(base)).toEqual({ availability: "available", lowWarning: false });
    expect(classifyPoolAvailability({ ...base, remainingTodayWei: 0n })).toEqual({ availability: "daily-limit", lowWarning: false });
    expect(classifyPoolAvailability({ ...base, balanceWei: 0n })).toEqual({ availability: "low-balance", lowWarning: false });
    expect(classifyPoolAvailability({ ...base, balanceWei: parseEther("0.001") })).toEqual({ availability: "available", lowWarning: true });
  });

  it("decodes supporter schema ABI payload", () => {
    const encoded = encodeAbiParameters(
      [{ type: "uint8" }, { type: "uint256" }, { type: "uint32" }, { type: "uint256" }],
      [2, parseEther("0.1"), 3, parseEther("0.32")],
    );
    expect(decodeSupporterData(encoded)).toEqual({
      tier: 2,
      amountWei: parseEther("0.1"),
      donationCount: 3,
      cumulativeWei: parseEther("0.32"),
    });
  });

  it("evaluates ABI-encoded byte count including 3-byte Japanese/Chinese characters", () => {
    const small = evaluateBadgeByteCount({ eventName: "勉強会", category: "参加", description: "" });
    expect(small.level).toBe("ok");
    expect(small.bytes).toBe(abiBadgeByteLength({ eventName: "勉強会", category: "参加", description: "" }));

    const huge = evaluateBadgeByteCount({ eventName: "徽章", category: "活动", description: "中".repeat(320) });
    expect(huge.level).toBe("over");
    expect(huge.bytes).toBeGreaterThan(POOL_PARAMS.maxDataBytes);
    expect(huge.overBy).toBe(huge.bytes - POOL_PARAMS.maxDataBytes);
  });

  it("adds 1.3x + 100k gas headroom for relay calls", () => {
    expect(relayGasLimitWithHeadroom(726_569n)).toBe((726_569n * 130n) / 100n + 100_000n);
  });

  it("formats JST HH:MM and date-time accurately", () => {
    // 2026-12-22 00:00:00 UTC = 2026-12-22 09:00 JST
    const utcMidnight = 1797897600;
    expect(formatJstHHMM(utcMidnight)).toBe("09:00");
    expect(formatJstDateTime(utcMidnight)).toBe("2026-12-22 09:00 JST");
  });
});

describe("Phase A: Supporter certificate card & pending relay card", () => {
  it("draws 1, 2, 3 ticks for Tiers 1-3 and 0 ticks for unexpected tiers", () => {
    expect((supporterEmblemSvg(1).match(/<line /g) ?? []).length).toBe(1);
    expect((supporterEmblemSvg(2).match(/<line /g) ?? []).length).toBe(2);
    expect((supporterEmblemSvg(3).match(/<line /g) ?? []).length).toBe(3);
    expect((supporterEmblemSvg(0).match(/<line /g) ?? []).length).toBe(0);
    expect((supporterEmblemSvg(9).match(/<line /g) ?? []).length).toBe(0);
  });

  it("renders Supporter card in 4 languages without revoke button", () => {
    const supporterBadge: Badge = {
      uid: "0x8b886c3399c9a08952f8c5edbff66630eaba6b90dd96e85c057b2e70038dd79c",
      recipient: "0xBa8b97c7728f8517F97309ad46c53E2330c196a1",
      easAttester: "0x5629df1A14381CD5205d35989D84154Dc384EdB9",
      issuer: "0x5629df1A14381CD5205d35989D84154Dc384EdB9",
      delegatedViaProxy: false,
      time: 1797936580n,
      expirationTime: 0n,
      revocationTime: 0n,
      revoked: false,
      expired: false,
      status: "valid",
      revocable: false,
      refUID: zeroHash,
      badgeType: "supporter",
      supporter: {
        tier: 2,
        amountWei: parseEther("0.1"),
        donationCount: 2,
        cumulativeWei: parseEther("0.12"),
      },
      data: null,
      rawData: "0x",
      txHash: "0x60fba68aa80d88a54af76febc19c5b4cc3bf1bf4ebe9d580c6ad9712ff1494a1",
      blockNumber: 5239571n,
    };

    const expected: Record<Lang, string[]> = {
      ja: ["サポーター", "サポーターバッジ", "ティア 2", "取り消し不可", "TEST42", "コントラクト自動発行"],
      en: ["Supporter", "Supporter Badge", "Tier 2", "Cannot be revoked", "TEST42"],
      es: ["Colaborador", "Insignia de colaborador", "Nivel 2", "No se puede revocar", "TEST42"],
      "zh-CN": ["支持者", "支持者徽章", "等级 2", "无法撤销", "TEST42"],
    };

    for (const lang of ["ja", "en", "es", "zh-CN"] as Lang[]) {
      setLang(lang, false);
      const html = renderBadgeCard(supporterBadge, { account: supporterBadge.issuer, allowMute: true });
      for (const word of expected[lang]) expect(html).toContain(word);
      expect(html).toContain('data-cert-type="supporter"');
      expect(html).not.toContain("data-revoke-open");
    }
    setLang("ja", false);
  });

  it("pending relay card never shows valid status or explorer link", () => {
    setLang("ja", false);
    const pendingBadge: Badge = {
      uid: zeroHash,
      recipient: "0xBa8b97c7728f8517F97309ad46c53E2330c196a1",
      easAttester: "0x691925696765C41057D7f64e2b165B6109f79D8E",
      issuer: "0x598d7dF0dD3aDe8c045376755B4CDbC6Ec10B9Db",
      delegatedViaProxy: true,
      time: 1797936580n,
      expirationTime: 0n,
      revocationTime: 0n,
      revoked: false,
      expired: false,
      status: "valid",
      revocable: true,
      refUID: zeroHash,
      badgeType: "event",
      data: { eventName: "リレイ待ちテスト", category: "参加", description: "" },
      rawData: "0x",
      txHash: null,
      blockNumber: 0n,
    };
    const html = renderBadgeCard(pendingBadge, { account: pendingBadge.issuer, pendingSignature: true, pendingRelay: true });
    expect(html).toContain('data-cert-status="pending"');
    expect(html).toContain("送信待ち");
    expect(html).toContain("リレイヤーが送信すると");
    expect(html).not.toContain("エクスプローラーで見る");
    expect(html).not.toContain('data-cert-status="valid"');
  });

  it("renders pool status banner & byte counter states", () => {
    setLang("ja", false);
    expect(renderPoolStatusBanner({ availability: "loading" })).toContain('data-pool-status="loading"');
    expect(renderPoolStatusBanner({ availability: "daily-limit" })).toContain("09:00 JST");
    expect(renderPoolStatusBanner({ availability: "low-balance" })).toContain('data-pool-status="low-balance"');
    expect(renderPoolStatusBanner({ availability: "error" })).toContain('data-pool-status="error"');
    const overHtml = renderByteCounter({ bytes: 1100, maxBytes: 1024, level: "over", remaining: 0, overBy: 76 }, false);
    expect(overHtml).toContain("76");
    expect(overHtml).toContain('data-byte-level="over"');
  });

  it("renders supporter preview card with PREVIEW and status preview", () => {
    setLang("ja", false);
    const html = renderCertificateCard({
      kind: "preview",
      badgeType: "supporter",
      supporterTier: 3,
      eventName: "サポーターバッジ",
      category: "サポーター",
      certNo: "PREVIEW",
      recipient: "0xBa8b97c7728f8517F97309ad46c53E2330c196a1",
      issuedDate: "2026-12-22",
      status: "preview",
    });
    expect(html).toContain("No. PREVIEW");
    expect(html).toContain('data-cert-status="preview"');
    expect(html).toContain("ティア 3");
  });
});

describe("Phase A: Local mute & custom error classification", () => {
  beforeEach(() => {
    for (const u of readMutedBadges()) unmuteBadge(u);
  });

  it("mutes, partitions, and unmutes badges case-insensitively", () => {
    const uid = "0xAbCd000000000000000000000000000000000000000000000000000000000001";
    const other = "0x0000000000000000000000000000000000000000000000000000000000000002";
    muteBadge(uid);
    expect(readMutedBadges()).toContain(uid.toLowerCase());
    const part = partitionMutedBadges([{ uid }, { uid: other }]);
    expect(part.visible.map((x) => x.uid)).toEqual([other]);
    expect(part.muted.map((x) => x.uid)).toEqual([uid]);
    unmuteBadge(uid);
    expect(readMutedBadges()).toEqual([]);
    expect(MUTED_BADGES_KEY).toBe("eas42.mutedBadges");
  });

  it("classifies OwnerlessDonationRelayPool custom errors", () => {
    expect(classifyError(new Error("DailyBudgetExhausted(20809)"))).toBe("daily-budget-exhausted");
    expect(classifyError(new Error("PoolBalanceInsufficient()"))).toBe("pool-balance-insufficient");
    expect(classifyError(new Error("DeadlineNotInFuture(1, 2)"))).toBe("deadline-expired");
    expect(classifyError(new Error("DeadlineTooFar(1, 2)"))).toBe("deadline-too-far");
    expect(classifyError(new Error("DataTooLong(1100, 1024)"))).toBe("data-too-long");
    expect(classifyError(new Error("SchemaNotAllowed(0x00)"))).toBe("schema-not-allowed");
    expect(classifyError(new Error("ReimbursementTransferFailed()"))).toBe("reimbursement-failed");
    expect(classifyError(new Error("DonationBelowMinimum(1, 10)"))).toBe("donation-below-min");
    expect(classifyError(new Error("DirectTransferNotAllowed()"))).toBe("direct-transfer-not-allowed");
  });
});
