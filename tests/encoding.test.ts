import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { decodeAbiParameters } from "viem";
import {
  assertExpectedBadgeSchema,
  computeSchemaUid,
  decodeBadgeData,
  encodeBadgeData,
  isExpectedBadgeSchema,
  parseSchemaString,
} from "../src/schema";
import { BADGE_SCHEMA_STRING, BADGE_SCHEMA_UID } from "../src/chain";

const SRC = fileURLToPath(new URL("./fixtures/eas-contracts", import.meta.url));

describe("バッジデータの符号化（abi.encode(string,string,string)）", () => {
  it("テストネット既存アテステーション 0x6ad1fee4… のデータを再現する", () => {
    const encoded = encodeBadgeData({
      eventName: "Cardano Meetup Tokyo 2026",
      category: "attendance",
      description: "Attended the event",
    });
    expect(encoded).toBe(
      "0x" +
        "0000000000000000000000000000000000000000000000000000000000000060" +
        "00000000000000000000000000000000000000000000000000000000000000a0" +
        "00000000000000000000000000000000000000000000000000000000000000e0" +
        "0000000000000000000000000000000000000000000000000000000000000019" +
        Buffer.from("Cardano Meetup Tokyo 2026").toString("hex").padEnd(64, "0") +
        "000000000000000000000000000000000000000000000000000000000000000a" +
        Buffer.from("attendance").toString("hex").padEnd(64, "0") +
        "0000000000000000000000000000000000000000000000000000000000000012" +
        Buffer.from("Attended the event").toString("hex").padEnd(64, "0"),
    );
  });

  it("肩代わり発行アテステーション 0x99c86011… のデータを再現する", () => {
    const encoded = encodeBadgeData({
      eventName: "Test Event",
      category: "test",
      description: "Gasless delegated attestation test",
    });
    const [a, b, c] = decodeAbiParameters([{ type: "string" }, { type: "string" }, { type: "string" }], encoded);
    expect([a, b, c]).toEqual(["Test Event", "test", "Gasless delegated attestation test"]);
    expect(decodeBadgeData(encoded)).toEqual({
      eventName: "Test Event",
      category: "test",
      description: "Gasless delegated attestation test",
    });
  });

  it("日本語・空文字も往復できる", () => {
    const badge = { eventName: "ミートアップ 2026", category: "", description: "参加しました 🎉" };
    expect(decodeBadgeData(encodeBadgeData(badge))).toEqual(badge);
  });
});

describe("スキーマ文字列", () => {
  it("デプロイスクリプトの SCHEMA 定数と一致する", () => {
    const src = readFileSync(fileURLToPath(new URL("./fixtures/deploy/Deploy.s.sol", import.meta.url)), "utf8");
    const m = src.match(/SCHEMA\s*=\s*"([^"]+)"/);
    expect(m?.[1]).toBe(BADGE_SCHEMA_STRING);
  });

  it("パースと想定チェック", () => {
    expect(parseSchemaString(BADGE_SCHEMA_STRING)).toEqual([
      { type: "string", name: "eventName" },
      { type: "string", name: "category" },
      { type: "string", name: "description" },
    ]);
    expect(isExpectedBadgeSchema("string eventName,string category,string description")).toBe(true);
    expect(isExpectedBadgeSchema("string eventName, string category, string description")).toBe(true);
    expect(isExpectedBadgeSchema("string eventName,string category")).toBe(false);
    expect(isExpectedBadgeSchema("bytes32 eventName,string category,string description")).toBe(false);
    expect(() => assertExpectedBadgeSchema("uint256 x")).toThrow();
  });

  it("スキーマ UID = keccak256(abi.encodePacked(schema, resolver=0, revocable=true))", () => {
    expect(computeSchemaUid(BADGE_SCHEMA_STRING, "0x0000000000000000000000000000000000000000", true)).toBe(
      BADGE_SCHEMA_UID,
    );
  });

  it("SchemaRegistry の UID 計算式をソースで確認", () => {
    const src = readFileSync(`${SRC}/SchemaRegistry.sol`, "utf8");
    expect(src).toMatch(/keccak256\(abi\.encodePacked\(schemaRecord\.schema, schemaRecord\.resolver, schemaRecord\.revocable\)\)/);
  });
});
