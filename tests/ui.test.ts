import { beforeAll, describe, expect, it } from "vitest";
import { AppError } from "../src/errors";
import { setLang } from "../src/i18n";
import type { Badge } from "../src/badges";
import { expiryInputFromPreset, toLocalInput } from "../src/expiry";
import {
  ICON_SPRITE,
  canRevoke,
  countByStatus,
  esc,
  fmtTime,
  friendlyError,
  makeSteps,
  renderBadgeCard,
  renderErrorNotice,
  renderExpiryField,
  renderField,
  renderModeSelect,
  renderStatusBadge,
  renderTxProgress,
  renderWalletStatus,
  renderBulkFeedback,
  renderBulkResult,
} from "../src/ui";
import { CSV_BOM, buildResultsCsv, parseBulkInput } from "../src/bulk";


// Node の navigator.languages は en になるため、このファイルの日本語アサーションは明示的に ja に固定する。
beforeAll(() => setLang("ja", false));

const ISSUER = "0x3C44CdDdB6a900fa2b585dd299e03d12FA4293BC";
const OTHER = "0x70997970C51812dc3A010C7d01b50e0d17dc79C8";
const uid = ("0x" + "ab".repeat(32)) as `0x${string}`;

function badge(over: Partial<Badge> = {}): Badge {
  return {
    uid,
    recipient: OTHER,
    easAttester: ISSUER,
    issuer: ISSUER,
    delegatedViaProxy: false,
    time: 1796700000n,
    expirationTime: 0n,
    revocationTime: 0n,
    revoked: false,
    expired: false,
    status: "valid",
    revocable: true,
    refUID: ("0x" + "00".repeat(32)) as `0x${string}`,
    data: { eventName: "Test <b>Event</b>", category: "attendance", description: 'desc "x" & y' },
    rawData: "0x",
    txHash: ("0x" + "cd".repeat(32)) as `0x${string}`,
    blockNumber: 1n,
    ...over,
  };
}

describe("expiryInputFromPreset（有効期限プリセット）", () => {
  const at = (y: number, m: number, d: number, h = 10, mi = 30) => new Date(y, m - 1, d, h, mi, 0, 0);
  it("none は空文字、custom は入力値そのまま", () => {
    expect(expiryInputFromPreset("none", "2030-01-01T00:00", at(2026, 12, 8))).toBe("");
    expect(expiryInputFromPreset("custom", "2030-01-01T09:15", at(2026, 12, 8))).toBe("2030-01-01T09:15");
  });
  it("1か月・3か月・1年は現在時刻の同じ日付・時刻", () => {
    const now = at(2026, 12, 8);
    expect(expiryInputFromPreset("1m", "", now)).toBe("2027-01-08T10:30");
    expect(expiryInputFromPreset("3m", "", now)).toBe("2027-03-08T10:30");
    expect(expiryInputFromPreset("1y", "", now)).toBe("2027-12-08T10:30");
  });
  it("月末をまたぐ場合は繰り上げず、移動先の月の末日に丸める", () => {
    expect(expiryInputFromPreset("1m", "", at(2027, 1, 31))).toBe("2027-02-28T10:30");
    expect(expiryInputFromPreset("1m", "", at(2028, 1, 31))).toBe("2028-02-29T10:30"); // うるう年
    expect(expiryInputFromPreset("3m", "", at(2026, 11, 30))).toBe("2027-02-28T10:30");
    expect(expiryInputFromPreset("3m", "", at(2026, 12, 31))).toBe("2027-03-31T10:30");
    expect(expiryInputFromPreset("1y", "", at(2028, 2, 29))).toBe("2029-02-28T10:30");
  });
  it("年またぎ（11月 + 3か月 = 翌年2月）", () => {
    expect(expiryInputFromPreset("3m", "", at(2026, 11, 15))).toBe("2027-02-15T10:30");
  });
  it("toLocalInput は 0 埋めする", () => {
    expect(toLocalInput(new Date(2027, 0, 5, 3, 4))).toBe("2027-01-05T03:04");
  });
});

describe("esc / fmtTime", () => {
  it("HTML を無害化する", () => {
    expect(esc(`<img src=x onerror="a()">&`)).toBe("&lt;img src=x onerror=&quot;a()&quot;&gt;&amp;");
  });
  it("fmtTime は JST 固定で秒を出さない", () => {
    expect(fmtTime(1796701680n)).toBe("2026/12/08 12:48 JST");
    expect(fmtTime(0n)).toBe("—");
  });
});

describe("renderStatusBadge", () => {
  it.each([
    ["valid", "有効", "i-check"],
    ["expired", "期限切れ", "i-clock"],
    ["revoked", "取り消し済み", "i-ban"],
  ] as const)("%s は 文言+アイコン+data-status", (s, label, icon) => {
    const h = renderStatusBadge(s);
    expect(h).toContain(`data-status="${s}"`);
    expect(h).toContain(label);
    expect(h).toContain(`#${icon}`);
    expect(h).toContain("aria-hidden");
    expect(ICON_SPRITE).toContain(`id="${icon}"`);
  });
});

describe("renderBadgeCard", () => {
  it("取り消しボタンは発行者のウォレット接続時だけ出る（大文字小文字は無視）", () => {
    expect(renderBadgeCard(badge(), { account: ISSUER })).toContain(`data-revoke-open="${uid}"`);
    expect(renderBadgeCard(badge(), { account: ISSUER.toLowerCase() })).toContain("data-revoke-open");
    expect(renderBadgeCard(badge(), { account: OTHER })).not.toContain("data-revoke-open");
    expect(renderBadgeCard(badge(), { account: null })).not.toContain("data-revoke-open");
  });
  it("取り消し済み・取り消し不可には出ない。期限切れには出る", () => {
    expect(renderBadgeCard(badge({ status: "revoked", revocationTime: 1n }), { account: ISSUER })).not.toContain("data-revoke-open");
    expect(renderBadgeCard(badge({ revocable: false }), { account: ISSUER })).not.toContain("data-revoke-open");
    expect(renderBadgeCard(badge({ status: "expired", expirationTime: 5n }), { account: ISSUER })).toContain("data-revoke-open");
    expect(canRevoke(badge(), ISSUER)).toBe(true);
    expect(canRevoke(badge(), OTHER)).toBe(false);
  });
  it("署名のみ発行は data-revoke-sign、直接発行は data-revoke-direct（e2e 互換）", () => {
    expect(renderBadgeCard(badge({ delegatedViaProxy: true }), { account: ISSUER })).toContain(`data-revoke-sign="${uid}"`);
    expect(renderBadgeCard(badge(), { account: ISSUER })).toContain(`data-revoke-direct="${uid}"`);
  });
  it("data 属性（data-uid / data-badge-status）が残り、状態行が出る", () => {
    const v = renderBadgeCard(badge({ expirationTime: 1796701680n }), { account: null });
    expect(v).toContain(`data-uid="${uid}"`);
    expect(v).toContain(`data-badge-status="valid"`);
    expect(v).toContain("2026/12/08 12:48 JST まで有効");
    expect(renderBadgeCard(badge(), { account: null })).toContain("有効期限なし");
    expect(renderBadgeCard(badge({ status: "expired", expirationTime: 1796701680n }), { account: null })).toContain("に有効期限が切れました");
    expect(renderBadgeCard(badge({ status: "revoked", revocationTime: 1796701680n }), { account: null })).toContain("に発行者が取り消しました");
  });
  it("ユーザー入力（イベント名・説明）はエスケープされる", () => {
    const h = renderBadgeCard(badge(), { account: null });
    expect(h).not.toContain("<b>Event</b>");
    expect(h).toContain("Test &lt;b&gt;Event&lt;/b&gt;");
    expect(h).toContain("desc &quot;x&quot; &amp; y");
  });
  it("UID・Tx は技術情報（details）の中に畳まれ、主表示に「EIP712Proxy」は出ない", () => {
    const h = renderBadgeCard(badge({ delegatedViaProxy: true }), { account: null });
    const main = h.slice(0, h.indexOf('<details class="tech">')).replace(/data-uid="[^"]*"/, "");
    expect(main).not.toContain(uid);
    expect(main).not.toContain("EIP712Proxy");
    expect(h).toContain("EIP712Proxy 経由");
  });
  it("デコードできないバッジの表示", () => {
    const h = renderBadgeCard(badge({ data: null, rawData: "0xdead" }), { account: null });
    expect(h).toContain("（内容を読み取れません）");
    expect(h).toContain("0xdead");
  });
  it("countByStatus", () => {
    expect(countByStatus([{ status: "valid" }, { status: "expired" }, { status: "revoked" }, { status: "valid" }])).toEqual({ all: 4, valid: 2, expired: 1, revoked: 1 });
  });
});

describe("renderModeSelect", () => {
  it("残高 0 のとき署名側に「おすすめ」属性。直接を選んでいるとヒントを出す", () => {
    const zeroA = renderModeSelect({ name: "mode", value: "A", balance: 0n });
    expect(zeroA).toContain(`data-recommended="true"`);
    expect(zeroA).toContain("ガス代（TEST42）がありません");
    const zeroB = renderModeSelect({ name: "mode", value: "B", balance: 0n });
    expect(zeroB).toContain(`data-recommended="true"`);
    expect(zeroB).not.toContain("ガス代（TEST42）がありません");
    const rich = renderModeSelect({ name: "mode", value: "A", balance: 10n ** 18n });
    expect(rich).not.toContain("data-recommended");
    expect(renderModeSelect({ name: "mode", value: "A", balance: null })).not.toContain("data-recommended");
  });
  it("id は #mode-a / #mode-b、選択は checked、内部名称（A/B・EIP712Proxy）は見出しに出さない", () => {
    const h = renderModeSelect({ name: "mode", value: "B", balance: null });
    expect(h).toMatch(/id="mode-a"[^>]*value="A"/);
    expect(h).toMatch(/id="mode-b"[^>]*value="B"[^>]*checked/);
    expect(h).not.toContain("EIP712Proxy");
    expect(h).not.toContain("リレイヤー");
  });
});

describe("renderExpiryField / renderField", () => {
  const msg = { kind: "info" as const, html: "無期限" };
  it("プリセット5つ。custom のときだけ datetime-local を出す", () => {
    const none = renderExpiryField({ preset: "none", custom: "", message: msg });
    expect((none.match(/name="exp"/g) ?? []).length).toBe(5);
    expect(none).toContain(`id="exp-none" value="none" data-exp="none" checked`);
    expect(none).not.toContain("datetime-local");
    const custom = renderExpiryField({ preset: "custom", custom: "2030-01-01T09:00", message: msg });
    expect(custom).toContain(`type="datetime-local"`);
    expect(custom).toContain(`id="f-exp"`);
    expect(custom).toContain(`value="2030-01-01T09:00"`);
  });
  it("エラー時は data-invalid=true、メッセージは aria-live", () => {
    const h = renderExpiryField({ preset: "custom", custom: "x", message: { kind: "error", html: "過去です" } });
    expect(h).toContain(`data-invalid="true"`);
    expect(h).toContain(`id="exp-msg" aria-live="polite"`);
  });
  it("renderField は必須/任意ラベルとカウンタを出す", () => {
    const h = renderField({ id: "f-event", field: "event", label: "イベント名", required: true, control: "<input>", counter: { max: 200, value: 3 }, hint: "ヒント" });
    expect(h).toContain(`<span class="req">必須</span>`);
    expect(h).toContain("3/200");
    expect(h).toContain(`data-invalid="false"`);
    expect(renderField({ id: "a", field: "a", label: "L", optional: true, control: "" })).toContain("任意");
  });
});

describe("renderWalletStatus（5 状態）", () => {
  const base = { hasProvider: true, account: null as string | null, walletChainId: null as number | null, expectedChainId: 421018001, busy: false };
  it("1 ウォレットなし", () => expect(renderWalletStatus({ ...base, hasProvider: false })).toContain("ウォレット未検出"));
  it("2 未接続", () => {
    const h = renderWalletStatus(base);
    expect(h).toContain("ウォレットを接続");
    expect(h).toContain(`id="btn-connect"`);
  });
  it("3 接続中", () => expect(renderWalletStatus({ ...base, busy: true })).toContain("接続中…"));
  it("4 誤ネットワーク", () => expect(renderWalletStatus({ ...base, account: ISSUER, walletChainId: 1 })).toContain("ネットワーク違い"));
  it("5 正常", () => {
    const h = renderWalletStatus({ ...base, account: ISSUER, walletChainId: 421018001 });
    expect(h).toContain("pill ok");
    expect(h).toContain("ウォレットを切り替え");
    expect(h).toContain("0x3C44…93BC");
  });
});

describe("friendlyError（AppError のコードで分類。文言の正規表現には依存しない）", () => {
  it("AppError は message が日本語でも英語でもコードだけで決まる", () => {
    expect(friendlyError(new AppError("already-revoked", "any text")).code).toBe("already-revoked");
    expect(friendlyError(new AppError("already-revoked", "any text")).title).toBe("すでに取り消し済みです");
    expect(friendlyError(new AppError("not-issuer", "x")).title).toBe("このウォレットでは取り消せません");
    expect(friendlyError(new AppError("schema-mismatch", "x")).title).toBe("スキーマの確認に失敗しました");
    expect(friendlyError(new AppError("tx-failed", "x")).title).toBe("トランザクションが失敗しました");
    expect(friendlyError(new AppError("wrong-network", "x"))).toMatchObject({ title: "ネットワークが違います", action: "switch-network" });
    expect(friendlyError(new AppError("insufficient-funds", "x"))).toMatchObject({ title: "ガス代（TEST42）が足りません", action: "switch-mode" });
    expect(friendlyError(new AppError("wallet-rejected", "x"))).toMatchObject({ title: "ウォレットで拒否されました", action: "retry" });
  });
  it("日本語の文面が似ていても、コードが無ければ分類しない（unknown）", () => {
    expect(friendlyError(new Error("すでに取り消し済みです。")).code).toBe("unknown");
    expect(friendlyError(new Error("元の発行者は 0x… です。")).code).toBe("unknown");
  });
  it("ウォレットの 4001 と、viem の英語メッセージは分類する", () => {
    expect(friendlyError({ code: 4001, message: "User rejected the request." })).toMatchObject({ code: "wallet-rejected" });
    expect(friendlyError(new Error("insufficient funds for gas * price + value")).code).toBe("insufficient-funds");
    expect(friendlyError(new Error("execution reverted: AccessDenied")).code).toBe("tx-failed");
    expect(friendlyError(new Error("fetch failed")).code).toBe("network");
    expect(friendlyError(new Error("???")).title).toBe("うまくいきませんでした");
  });
  it("wallet.ts 由来のコード（接続・切り替え）は本文のみ（変数展開あり）", () => {
    expect(friendlyError(new AppError("wallet-not-found", "x")).body).toContain("MetaMask");
    expect(friendlyError(new AppError("switch-failed", "x", { chainId: 421018001 })).body).toContain("421018001");
    expect(friendlyError(new AppError("accounts-rejected", "x")).body).toBe("アカウントが拒否されました。");
    expect(friendlyError(new AppError("not-connected", "x")).body).toBe("ウォレットが接続されていません。");
  });
  it("生メッセージは details に残り、エスケープされる。switch-mode ボタンが出る", () => {
    const h = renderErrorNotice(new Error("insufficient funds <script>"));
    expect(h).toContain(`data-error="true"`);
    expect(h).toContain(`data-action="switch-mode"`);
    expect(h).toContain("エラーの詳細");
    expect(h).toContain("&lt;script&gt;");
    expect(h).not.toContain("<script>");
  });
});

describe("renderTxProgress", () => {
  it("makeSteps は index より前を done、index を active/error、後ろを pending にする", () => {
    const L = [{ label: "a" }, { label: "b" }, { label: "c" }];
    expect(makeSteps(L, 1).map((s) => s.state)).toEqual(["done", "active", "pending"]);
    expect(makeSteps(L, 2, true).map((s) => s.state)).toEqual(["done", "done", "error"]);
    const h = renderTxProgress(makeSteps([{ label: "x", subHtml: "y" }], 0));
    expect(h).toContain(`role="status"`);
    expect(h).toContain(`data-state="active"`);
    expect(h).toContain(`<span class="sub">y</span>`);
  });
});

describe("まとめて発行の画面部品", () => {
  const A1 = "0x70997970C51812dc3A010C7d01b50e0d17dc79C8";
  const A2 = "0x3C44CdDdB6a900fa2b585dd299e03d12FA4293BC";
  it("検証エラーは行番号つきで、件数の data 属性が付く。HTML は必ずエスケープされる", () => {
    const html = renderBulkFeedback(parseBulkInput(`${A1}\n${A1}\n<img src=x onerror=1>\n${A2}`), 18);
    expect(html).toContain('data-bulk-total="4"');
    expect(html).toContain('data-bulk-ok="2"');
    expect(html).toContain('data-bulk-errors="2"');
    expect(html).toContain('data-bulk-error-line="2"');
    expect(html).toContain('data-bulk-error-line="3"');
    expect(html).not.toContain("<img");
    expect(html).toContain("&lt;img");
  });
  it("上限超過は tooMany を示す", () => {
    const many = Array.from({ length: 4 }, (_, i) => "0x" + (i + 1).toString(16).padStart(40, "0")).join("\n");
    expect(renderBulkFeedback(parseBulkInput(many, 3), 3)).toContain('data-bulk-error="tooMany"');
  });
  it("結果表: 受取人ごとの UID・Blockscout リンク・CSV ボタン・未発行の行", () => {
    const html = renderBulkResult({
      txHash: ("0x" + "cd".repeat(32)) as `0x${string}`,
      rows: [
        { recipient: A1, uid, status: "issued" },
        { recipient: A2, uid: null, status: "missing" },
      ],
    });
    expect(html).toContain('data-bulk-issued="1"');
    expect(html).toContain(uid);
    expect(html).toContain("https://testnet-scan.infinitedrive.xyz/tx/0x" + "cd".repeat(32));
    expect(html).toContain(`https://testnet-scan.infinitedrive.xyz/address/${A1}`);
    expect(html).toContain("data-bulk-csv");
    expect(html).toContain('data-row-status="missing"');
  });
});

describe("レビュー対応（P2-1 / P2-4 / P2-5 / P3-12）", () => {
  const A1 = "0x70997970C51812dc3A010C7d01b50e0d17dc79C8";
  const A2 = "0x3C44CdDdB6a900fa2b585dd299e03d12FA4293BC";
  it("P2-1: CSV のヘッダー行があると、入力の行番号と表の No. がずれるので「（表の No.N）」を添える", () => {
    const html = renderBulkFeedback(parseBulkInput(`address,name\n${A1},a\nbad,b\n${A2},c`), 18);
    expect(html).toContain('data-bulk-error-line="3"');
    expect(html).toContain("（表の No.2）");
  });
  it("P2-1: 1 行 1 件（ヘッダーなし）で行番号と No. が一致するときは添えない", () => {
    const html = renderBulkFeedback(parseBulkInput(`${A1}\nbad\n${A2}`), 18);
    expect(html).toContain('data-bulk-error-line="2"');
    expect(html).not.toContain("表の No.");
  });
  it("P2-4: 結果パネルに「新しくまとめて発行」ボタン（bulk-restart）がある", () => {
    const html = renderBulkResult({ txHash: ("0x" + "cd".repeat(32)) as `0x${string}`, rows: [{ recipient: A1, uid, status: "issued" }] });
    expect(html).toContain('data-action="bulk-restart"');
    expect(html).toContain("新しくまとめて発行");
  });
  it("P2-5: BOM は U+FEFF。buildResultsCsv 自体は BOM を含まない（ダウンロード時だけ付ける）", () => {
    expect(CSV_BOM).toBe("\uFEFF");
    const csv = buildResultsCsv({ rows: [], badge: { eventName: "e", category: "c", description: "" }, expirationTime: 0n, addressUrl: (a) => a });
    expect(csv.charCodeAt(0)).not.toBe(0xfeff);
    // BOM 付きで保存しても、読み込み側（parseBulkInput）は BOM を取り除く
    expect(parseBulkInput(CSV_BOM + A1).valid).toEqual([A1]);
  });
  it("P3-12: 再開時のウォレット不一致は AppError のコードで分類され、辞書の文言（変数つき）になる", () => {
    const f = friendlyError(new AppError("bulk-resume-wallet-mismatch", "再開できません", { signer: A1, current: A2 }));
    expect(f.code).toBe("bulk-resume-wallet-mismatch");
    expect(f.title).toBe("再開できません");
    expect(f.body).toContain(A1);
    expect(f.body).toContain(A2);
  });
});
