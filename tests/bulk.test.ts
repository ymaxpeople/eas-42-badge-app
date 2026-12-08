import { describe, expect, it } from "vitest";
import { getAddress, type Address, type Hex } from "viem";
import {
  BATCH_GAS_BUDGET,
  BLOCK_GAS_LIMIT,
  MAX_BATCH_SIZE,
  buildResultsCsv,
  csvCell,
  estimateBatchGas,
  extractAttestedUids,
  maxBatchFor,
  parseBulkInput,
  splitCsvLine,
} from "../src/bulk";
import {
  BATCH_PAYLOAD_TYPE,
  ZERO_BYTES32,
  batchItemMessage,
  buildBatchPayload,
  hashProxyAttest,
  parseAnyPayload,
  parseBatchPayload,
  proxyAttestTypedData,
  recoverProxyAttestSigner,
  type ProxyDomain,
} from "../src/eip712";
import { BADGE_SCHEMA_UID, EAS_ADDRESS, EIP712_PROXY_ADDRESS, TESTNET_CHAIN_ID } from "../src/chain";
import { encodeBadgeData } from "../src/schema";
import { anvilAccount } from "./anvilAccounts";

const A1 = "0x70997970C51812dc3A010C7d01b50e0d17dc79C8"; // チェックサム付き
const A2 = "0x3C44CdDdB6a900fa2b585dd299e03d12FA4293BC";
const A3 = "0x90F79bf6EB2c4f870365E785982E1f101E93b906";
const lower = (a: string) => a.toLowerCase();

describe("parseBulkInput: 1 行 1 件", () => {
  it("正常な 3 件。入力順・チェックサム形式に正規化", () => {
    const p = parseBulkInput(`${lower(A1)}\n${A2}\n${A3.toUpperCase().replace("0X", "0x")}\n`);
    expect(p.batchError).toBeNull();
    expect(p.valid).toEqual([A1, A2, A3]);
    expect(p.counts).toEqual({ total: 3, ok: 3, error: 0, duplicate: 0 });
  });
  it("空行・# コメント・CRLF・前後の空白・引用符・BOM を許容", () => {
    const p = parseBulkInput(`\uFEFF  ${A1}  \r\n\r\n# comment\r\n"${A2}"\r\n`);
    expect(p.valid).toEqual([A1, A2]);
    expect(p.rows.map((r) => r.line)).toEqual([1, 4]);
  });
  it("空入力は empty", () => {
    expect(parseBulkInput("").batchError).toBe("empty");
    expect(parseBulkInput(" \n\n# only comment").batchError).toBe("empty");
  });
  it("形式エラー（短い・長い・0x なし・16 進でない）は行ごとに format", () => {
    const p = parseBulkInput([A1.slice(0, 40), A1 + "00", A1.slice(2), "0x" + "g".repeat(40), "hello"].join("\n"));
    expect(p.rows.map((r) => r.error?.code)).toEqual(["format", "format", "format", "format", "format"]);
    expect(p.batchError).toBe("hasRowErrors");
    expect(p.valid).toEqual([]);
  });
  it("大文字小文字が混在してチェックサムが合わないものは checksum。全小文字・全大文字は OK", () => {
    const flipped = "0x" + A1.slice(2).split("").map((c) => (/[a-f]/.test(c) ? c.toUpperCase() : /[A-F]/.test(c) ? c.toLowerCase() : c)).join("");
    expect(parseBulkInput(flipped).rows[0].error?.code).toBe("checksum");
    expect(parseBulkInput(lower(A1)).rows[0].error).toBeUndefined();
    expect(parseBulkInput("0x" + A1.slice(2).toUpperCase()).rows[0].error).toBeUndefined();
  });
  it("ゼロアドレスは zero", () => {
    const p = parseBulkInput(`0x${"0".repeat(40)}\n${A1}`);
    expect(p.rows[0].error?.code).toBe("zero");
    expect(p.valid).toEqual([A1]);
  });
  it("重複（大文字小文字違いも同一扱い）は 2 件目以降が duplicate、firstLine を持つ", () => {
    const p = parseBulkInput(`${A1}\n${A2}\n${lower(A1)}\n${A1}`);
    expect(p.rows.map((r) => r.error?.code)).toEqual([undefined, undefined, "duplicate", "duplicate"]);
    expect(p.rows[2].error?.firstLine).toBe(1);
    expect(p.counts).toEqual({ total: 4, ok: 2, error: 2, duplicate: 2 });
    expect(p.batchError).toBe("hasRowErrors");
  });
  it("上限超過は tooMany（エラー行が無い場合のみ）", () => {
    const many = Array.from({ length: 4 }, (_, i) => "0x" + (i + 1).toString(16).padStart(40, "0")).join("\n");
    expect(parseBulkInput(many, 3).batchError).toBe("tooMany");
    expect(parseBulkInput(many, 4).batchError).toBeNull();
  });
});

describe("parseBulkInput: CSV", () => {
  it("address 列のあるヘッダー付き CSV。他の列は無視", () => {
    const p = parseBulkInput(`name,address,note\nAlice,${A1},x\nBob,${A2},"y,z"\n`);
    expect(p.hasHeader).toBe(true);
    expect(p.delimiter).toBe(",");
    expect(p.valid).toEqual([A1, A2]);
    expect(p.rows.map((r) => r.line)).toEqual([2, 3]); // 行番号は元の入力のもの
  });
  it("ヘッダー名は address / recipient / wallet / アドレス / dirección などを認識（大文字小文字不問）", () => {
    for (const h of ["Address", "RECIPIENT", "wallet", "アドレス", "Dirección"]) {
      const p = parseBulkInput(`id;${h}\n1;${A1}`);
      expect(p.valid, h).toEqual([A1]);
    }
  });
  it("タブ区切り（スプレッドシートからの貼り付け）", () => {
    const p = parseBulkInput(`address\tname\n${A1}\tA\n${A2}\tB`);
    expect(p.delimiter).toBe("\t");
    expect(p.valid).toEqual([A1, A2]);
  });
  it("ヘッダー無しの CSV は、各行で最初にアドレスに見えるセルを使う", () => {
    const p = parseBulkInput(`Alice,${A1}\nBob,${A2}`);
    expect(p.hasHeader).toBe(false);
    expect(p.valid).toEqual([A1, A2]);
  });
  it("ヘッダー列のセルが空・不正な行はエラー", () => {
    const p = parseBulkInput(`address,name\n,Alice\nnotanaddress,Bob\n${A1},C`);
    expect(p.rows.map((r) => r.error?.code)).toEqual(["no-address", "format", undefined]);
  });
  it("引用符つきセル・セル内のカンマ・二重引用符", () => {
    expect(splitCsvLine(`"a,b",c,"d ""q"" e"`, ",")).toEqual(["a,b", "c", 'd "q" e']);
  });
});

describe("上限（ガス）モデル", () => {
  it("ブロックガス上限 10M・予算 7.5M・絶対上限 20", () => {
    expect(BLOCK_GAS_LIMIT).toBe(10_000_000);
    expect(BATCH_GAS_BUDGET).toBeLessThan(BLOCK_GAS_LIMIT);
    expect(MAX_BATCH_SIZE).toBe(20);
  });
  it("短い内容（288 バイト）は 18 件、最大長の内容（1568 バイト）は 5 件に下がる", () => {
    expect(maxBatchFor(288)).toBe(18);
    expect(maxBatchFor(576)).toBe(12);
    expect(maxBatchFor(1568)).toBe(5);
    expect(maxBatchFor(100_000)).toBe(1);
  });
  it("実測（フォーク）に対して見積もりが小さすぎない（±3%）", () => {
    // scripts/measure-batch-gas.ts の実測: 288 バイトで N=1:449,703 / N=8:3,256,071 / N=18:7,268,238 / N=20:8,071,067
    for (const [n, measured] of [[1, 449_703], [8, 3_256_071], [18, 7_268_238], [20, 8_071_067]] as const) {
      const est = estimateBatchGas(n, 288);
      expect(est / measured).toBeGreaterThan(0.97);
      expect(est / measured).toBeLessThan(1.03);
    }
  });
  it("上限件数の見積もりは予算 7.5M 以内（データが大きく 1 件でも超える場合を除く）で、ブロック上限 10M を超えない", () => {
    for (const bytes of [200, 288, 576, 1000, 1568, 2000]) {
      const g = estimateBatchGas(maxBatchFor(bytes), bytes);
      expect(g).toBeLessThanOrEqual(BATCH_GAS_BUDGET);
      expect(g).toBeLessThan(BLOCK_GAS_LIMIT);
    }
  });
});

describe("結果 CSV", () => {
  const rows = [
    { recipient: A1 as Address, uid: ("0x" + "ab".repeat(32)) as Hex, status: "issued" as const, txHash: ("0x" + "cd".repeat(32)) as Hex },
    { recipient: A2 as Address, uid: null, status: "failed" as const, txHash: null },
  ];
  it("ヘッダー・CRLF・Blockscout の URL・数式インジェクション対策・カンマ引用", () => {
    const csv = buildResultsCsv({
      rows,
      badge: { eventName: '=HYPERLINK("http://x")', category: "a,b", description: "line1\nline2" },
      expirationTime: 0n,
      addressUrl: (a) => `https://testnet-scan.infinitedrive.xyz/address/${a}`,
    });
    const lines = csv.split("\r\n");
    expect(lines[0]).toBe("recipient,attestation_uid,status,tx_hash,tx_url,recipient_url,event_name,category,description,expiration_unix");
    expect(lines[1]).toContain(`${A1},0x${"ab".repeat(32)},issued,0x${"cd".repeat(32)},https://testnet-scan.infinitedrive.xyz/tx/0x${"cd".repeat(32)}`);
    expect(csv).toContain(`"'=HYPERLINK(""http://x"")"`); // 先頭に ' を付け、二重引用符をエスケープ
    expect(csv).toContain('"a,b"');
    expect(csv).toContain('"line1\nline2"');
    expect(csv.endsWith("\r\n")).toBe(true);
  });
  it("csvCell は = + - @ で始まるセルを無害化する", () => {
    for (const v of ["=1+1", "+1", "-1", "@SUM(A1)"]) expect(csvCell(v).startsWith("'")).toBe(true);
    expect(csvCell("plain")).toBe("plain");
  });
});

describe("extractAttestedUids", () => {
  const pad = (a: string) => ("0x" + "0".repeat(24) + a.slice(2).toLowerCase()) as Hex;
  const TOPIC = "0x8bf46bf4cfd674fa735a3d63ec1c9ad4153f033c290341f3a588b75685141b35" as Hex;
  const log = (to: string, uid: string, addr = EAS_ADDRESS) => ({ address: addr, topics: [TOPIC, pad(to), pad(EIP712_PROXY_ADDRESS), BADGE_SCHEMA_UID] as Hex[], data: uid as Hex });
  it("受取人で突き合わせる（ログの順序に依存しない）。無い受取人は null、他コントラクトのログは無視", () => {
    const u1 = "0x" + "11".repeat(32);
    const u2 = "0x" + "22".repeat(32);
    const out = extractAttestedUids([log(A2, u2), log(A1, u1), log(A3, "0x" + "33".repeat(32), "0x000000000000000000000000000000000000dEaD")], [A1, A2, A3] as Address[], EAS_ADDRESS);
    expect(out).toEqual([{ recipient: A1, uid: u1 }, { recipient: A2, uid: u2 }, { recipient: A3, uid: null }]);
  });
});

describe("まとめて発行ペイロード（署名は 1 件ごと）", () => {
  const signer = anvilAccount(1);
  const domain: ProxyDomain = { name: "EAS-Proxy", version: "1.4.0", chainId: TESTNET_CHAIN_ID, verifyingContract: EIP712_PROXY_ADDRESS };
  const badge = { eventName: "Bulk Test", category: "attendance", description: "test" };
  const data = encodeBadgeData(badge);
  const deadline = 1_900_000_000n;
  async function make(recipients: Address[]) {
    const items = [];
    for (const recipient of recipients) {
      const message = { attester: signer.address, schema: BADGE_SCHEMA_UID, recipient, expirationTime: 0n, revocable: true, refUID: ZERO_BYTES32, data, value: 0n, deadline };
      const signature = await signer.signTypedData(proxyAttestTypedData(domain, message) as never);
      items.push({ message, signature });
    }
    return buildBatchPayload({ domain, attester: signer.address, schema: BADGE_SCHEMA_UID, deadline, items, badge, now: new Date("2026-12-08T00:00:00Z") });
  }
  it("N 件 = N 個の署名。各署名は異なり、それぞれ attester に復元される", async () => {
    const p = await make([A1, A2, A3] as Address[]);
    expect(p.type).toBe(BATCH_PAYLOAD_TYPE);
    expect(p.items).toHaveLength(3);
    expect(new Set(p.items.map((i) => i.signature.r + i.signature.s)).size).toBe(3);
    for (let i = 0; i < 3; i++) {
      const m = batchItemMessage(p, i);
      const sig = ("0x" + p.items[i].signature.r.slice(2) + p.items[i].signature.s.slice(2) + p.items[i].signature.v.toString(16)) as Hex;
      expect(getAddress(await recoverProxyAttestSigner(domain, m, sig))).toBe(getAddress(signer.address));
    }
  });
  it("別の受取人のメッセージでは署名者が復元されない（受取人のすり替えを検出）", async () => {
    const p = await make([A1, A2] as Address[]);
    const m = { ...batchItemMessage(p, 0), recipient: A3 as Address };
    const it0 = p.items[0].signature;
    const sig = ("0x" + it0.r.slice(2) + it0.s.slice(2) + it0.v.toString(16)) as Hex;
    expect(getAddress(await recoverProxyAttestSigner(domain, m, sig))).not.toBe(getAddress(signer.address));
    expect(hashProxyAttest(domain, m)).not.toBe(hashProxyAttest(domain, batchItemMessage(p, 0)));
  });
  it("JSON を往復でき、parseAnyPayload が attest-batch と判別する", async () => {
    const p = await make([A1, A2] as Address[]);
    const back = parseAnyPayload(JSON.parse(JSON.stringify(p)));
    expect(back.kind).toBe("attest-batch");
    expect(parseBatchPayload(JSON.parse(JSON.stringify(p))).items).toHaveLength(2);
  });
  it("不正なペイロードを拒否: 空 items / 署名の使い回し / 不正な v / 型違い", async () => {
    const p = await make([A1, A2] as Address[]);
    const j = JSON.parse(JSON.stringify(p));
    expect(() => parseBatchPayload({ ...j, items: [] })).toThrow(/items/);
    const dup = JSON.parse(JSON.stringify(p));
    dup.items[1] = { ...dup.items[0] };
    expect(() => parseBatchPayload(dup)).toThrow(/重複/);
    const badV = JSON.parse(JSON.stringify(p));
    badV.items[0].signature.v = 5;
    expect(() => parseBatchPayload(badV)).toThrow(/signature\.v/);
    expect(() => parseBatchPayload({ ...j, type: "nope" })).toThrow(/type/);
    const badAddr = JSON.parse(JSON.stringify(p));
    badAddr.items[0].recipient = "0x123";
    expect(() => parseBatchPayload(badAddr)).toThrow(/recipient/);
  });
});
