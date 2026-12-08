/**
 * まとめて発行（bulk）の入力解析・検証・結果 CSV。DOM に触れない純粋関数。
 *
 * 入力: 受取アドレスのリスト（1 行 1 件、または address 列を持つ CSV）。バッジの内容・有効期限は全員共通。
 * 検証: 形式（0x + 40 桁の 16 進）/ チェックサム（大文字小文字が混在する場合のみ検証）/ ゼロアドレス / 重複。
 *       エラー行があるときは発行できない（黙って捨てない）。件数が上限を超える場合もエラー。
 */
import { getAddress, isAddress, type Address, type Hex } from "viem";
import { txUrl } from "./chain";

/**
 * 1 回（1 トランザクション）あたりの件数の上限。
 *
 * 根拠（docs/BULK.md、scripts/measure-batch-gas.ts の実測）:
 *  - このチェーンのブロックガス上限は 10,000,000（eth_getBlockByNumber の gasLimit）。1 トランザクションはこれを超えられない。
 *  - multiAttestByDelegation の実測: 1 件あたり約 200k + 715 ガス × データ長（バイト）。
 *    例: 短い内容（データ 288 バイト）で約 0.40M ガス/件 → 18 件で 7.27M（上限の 73%）。
 *    説明を 1000 文字まで書くと（データ 1568 バイト）約 1.3M ガス/件 → 5 件程度しか入らない。
 *  - そのため「内容の長さに応じて下がる上限」にする。ブロックの 75%（7.5M）を予算にして余裕を残す。
 *  - もうひとつの上限は運用面: 署名は 1 件ごとに必要なので、1 回の作業で署名する回数が多すぎない 20 件を絶対上限にする。
 */
export const MAX_BATCH_SIZE = 20;
export const BLOCK_GAS_LIMIT = 10_000_000;
export const BATCH_GAS_BUDGET = 7_500_000;
export const GAS_BASE = 50_000;
export const GAS_PER_ITEM = 200_000;
export const GAS_PER_DATA_BYTE = 715;

/** n 件・データ長 dataBytes（abi.encode 後のバイト数）のときのガスの目安（multiAttestByDelegation）。 */
export function estimateBatchGas(n: number, dataBytes: number): number {
  return GAS_BASE + n * (GAS_PER_ITEM + GAS_PER_DATA_BYTE * dataBytes);
}

/** この内容（データ長）で 1 回に発行できる最大件数（1〜MAX_BATCH_SIZE）。 */
export function maxBatchFor(dataBytes: number): number {
  const per = GAS_PER_ITEM + GAS_PER_DATA_BYTE * dataBytes;
  return Math.max(1, Math.min(MAX_BATCH_SIZE, Math.floor((BATCH_GAS_BUDGET - GAS_BASE) / per)));
}

export type RowErrorCode = "no-address" | "format" | "checksum" | "zero" | "duplicate";

export type BulkRow = {
  /** 入力上の行番号（1 始まり、空行・ヘッダー行も数える） */
  line: number;
  raw: string;
  /** 正規化（チェックサム付き）アドレス。形式エラーのときは無し */
  address?: Address;
  error?: { code: RowErrorCode; /** duplicate のとき、最初に出てきた行 */ firstLine?: number };
};

export type BatchErrorCode = "empty" | "tooMany" | "hasRowErrors";

export type BulkParse = {
  rows: BulkRow[];
  /** 発行対象（エラーのない行のアドレス。入力順） */
  valid: Address[];
  counts: { total: number; ok: number; error: number; duplicate: number };
  hasHeader: boolean;
  delimiter: string | null;
  /** バッチ全体のエラー（発行不可の理由）。無ければ null */
  batchError: BatchErrorCode | null;
};

const ADDR_RE = /^0x[0-9a-fA-F]{40}$/;
const ZERO = "0x0000000000000000000000000000000000000000";
const HEADER_NAMES = ["address", "addr", "recipient", "wallet", "wallet_address", "walletaddress", "アドレス", "宛先", "受取人", "受け取る人のアドレス", "dirección", "direccion", "destinatario"];

function detectDelimiter(lines: string[]): string | null {
  const sample = lines.filter((l) => l.trim() !== "").slice(0, 5);
  for (const d of ["\t", ",", ";"]) if (sample.some((l) => l.includes(d))) return d;
  return null;
}

/** 1 行を CSV として分割する（ダブルクォート対応。改行を含むセルは非対応）。 */
export function splitCsvLine(line: string, delimiter: string): string[] {
  const out: string[] = [];
  let cur = "";
  let q = false;
  for (let i = 0; i < line.length; i++) {
    const c = line[i];
    if (q) {
      if (c === '"') {
        if (line[i + 1] === '"') {
          cur += '"';
          i++;
        } else q = false;
      } else cur += c;
    } else if (c === '"') q = true;
    else if (c === delimiter) {
      out.push(cur);
      cur = "";
    } else cur += c;
  }
  out.push(cur);
  return out.map((s) => s.trim());
}

const stripQuotes = (s: string) => s.trim().replace(/^["']+|["']+$/g, "").trim();

export function parseBulkInput(text: string, max = MAX_BATCH_SIZE): BulkParse {
  const lines = text.replace(/^\uFEFF/, "").split(/\r\n|\r|\n/);
  const delimiter = detectDelimiter(lines);
  let addrCol = -1;
  let headerLine = -1;
  if (delimiter) {
    // ヘッダー行: 最初の非空行のセルのどれかが既知のヘッダー名なら、その列を使う
    const firstIdx = lines.findIndex((l) => l.trim() !== "");
    if (firstIdx >= 0) {
      const cells = splitCsvLine(lines[firstIdx], delimiter).map((c) => stripQuotes(c).toLowerCase());
      const col = cells.findIndex((c) => HEADER_NAMES.includes(c));
      if (col >= 0 && !cells.some((c) => ADDR_RE.test(c))) {
        addrCol = col;
        headerLine = firstIdx;
      }
    }
  } else {
    const firstIdx = lines.findIndex((l) => l.trim() !== "");
    if (firstIdx >= 0 && HEADER_NAMES.includes(stripQuotes(lines[firstIdx]).toLowerCase())) headerLine = firstIdx;
  }

  const rows: BulkRow[] = [];
  const first = new Map<string, number>();
  lines.forEach((raw, idx) => {
    if (idx === headerLine || raw.trim() === "" || raw.trim().startsWith("#")) return;
    const line = idx + 1;
    let cell: string | undefined;
    if (delimiter) {
      const cells = splitCsvLine(raw, delimiter).map(stripQuotes);
      cell = addrCol >= 0 ? cells[addrCol] : (cells.find((c) => ADDR_RE.test(c)) ?? cells[0]);
    } else cell = stripQuotes(raw);
    const row: BulkRow = { line, raw: raw.trim() };
    if (!cell) {
      row.error = { code: "no-address" };
    } else if (!isAddress(cell, { strict: false })) {
      row.error = { code: "format" };
    } else {
      const mixed = cell !== cell.toLowerCase() && cell.slice(2) !== cell.slice(2).toUpperCase();
      if (mixed && !isAddress(cell, { strict: true })) row.error = { code: "checksum" };
      else {
        const addr = getAddress(cell);
        row.address = addr;
        if (addr.toLowerCase() === ZERO) row.error = { code: "zero" };
        else if (first.has(addr.toLowerCase())) row.error = { code: "duplicate", firstLine: first.get(addr.toLowerCase()) };
        else first.set(addr.toLowerCase(), line);
      }
    }
    rows.push(row);
  });

  const valid = rows.filter((r) => !r.error && r.address).map((r) => r.address!);
  const errorRows = rows.filter((r) => r.error);
  const counts = { total: rows.length, ok: valid.length, error: errorRows.length, duplicate: errorRows.filter((r) => r.error!.code === "duplicate").length };
  let batchError: BatchErrorCode | null = null;
  if (rows.length === 0) batchError = "empty";
  else if (errorRows.length > 0) batchError = "hasRowErrors";
  else if (valid.length > max) batchError = "tooMany";
  return { rows, valid, counts, hasHeader: headerLine >= 0, delimiter, batchError };
}

// ---------------------------------------------------------------- 結果 CSV

export type BulkResultRow = { recipient: Address; uid: Hex | null; status: "issued" | "failed" | "signed"; txHash: Hex | null };

/** CSV/スプレッドシートの数式インジェクション対策（= + - @ で始まるセルは先頭に ' を付ける）。 */
export function csvCell(v: string): string {
  let s = v;
  if (/^[=+\-@\t\r]/.test(s)) s = `'${s}`;
  return /[",\r\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}

/** ダウンロードする CSV の先頭に付ける UTF-8 BOM（Excel での文字化け対策。ダウンロード時だけ付ける）。 */
export const CSV_BOM = "\uFEFF";

/** 発行結果の CSV（UTF-8。BOM は含まない。ダウンロード時に CSV_BOM を先頭に付ける）。URL は Blockscout の Tx / アドレスページ。 */
export function buildResultsCsv(args: {
  rows: BulkResultRow[];
  badge: { eventName: string; category: string; description: string };
  expirationTime: bigint;
  addressUrl: (a: Address) => string;
}): string {
  const head = ["recipient", "attestation_uid", "status", "tx_hash", "tx_url", "recipient_url", "event_name", "category", "description", "expiration_unix"];
  const lines = [head.join(",")];
  for (const r of args.rows) {
    lines.push(
      [
        r.recipient,
        r.uid ?? "",
        r.status,
        r.txHash ?? "",
        r.txHash ? txUrl(r.txHash) : "",
        args.addressUrl(r.recipient),
        args.badge.eventName,
        args.badge.category,
        args.badge.description,
        args.expirationTime === 0n ? "0" : args.expirationTime.toString(),
      ]
        .map(csvCell)
        .join(","),
    );
  }
  return lines.join("\r\n") + "\r\n";
}

// ---------------------------------------------------------------- Attested ログから UID を取り出す

const ATTESTED_TOPIC0_BULK = "0x8bf46bf4cfd674fa735a3d63ec1c9ad4153f033c290341f3a588b75685141b35";

/**
 * 受取人ごとの UID を、EAS の Attested ログ（indexed recipient = topics[1]、data = uid）から取り出す。
 * ログは items の順に出るが、順序には頼らず「受取人」で突き合わせる（受取人は重複しない前提）。見つからなければ uid=null。
 */
export function extractAttestedUids(
  logs: readonly { address: string; topics: readonly Hex[]; data: Hex }[],
  recipients: readonly Address[],
  easAddress: string,
): { recipient: Address; uid: Hex | null }[] {
  const byRecipient = new Map<string, Hex>();
  for (const l of logs) {
    if (l.address.toLowerCase() !== easAddress.toLowerCase() || l.topics[0] !== ATTESTED_TOPIC0_BULK || !l.topics[1]) continue;
    byRecipient.set(("0x" + l.topics[1].slice(26)).toLowerCase(), l.data);
  }
  return recipients.map((r) => ({ recipient: r, uid: byRecipient.get(r.toLowerCase()) ?? null }));
}
