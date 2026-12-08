import { decodeAbiParameters, encodeAbiParameters, encodePacked, keccak256, type Address, type Hex } from "viem";
import { BADGE_SCHEMA_STRING } from "./chain";

/**
 * バッジスキーマ "string eventName,string category,string description" のデータ符号化。
 * EAS の SchemaEncoder と同じく abi.encode(string, string, string)。
 */
export const BADGE_FIELDS = ["eventName", "category", "description"] as const;
export type BadgeField = (typeof BADGE_FIELDS)[number];

export type BadgeData = Record<BadgeField, string>;

const PARAMS = [{ type: "string" }, { type: "string" }, { type: "string" }] as const;

export type SchemaFieldDef = { type: string; name: string };

/** EAS のスキーマ文字列（"type name,type name,..."）をパースする。 */
export function parseSchemaString(schema: string): SchemaFieldDef[] {
  return schema
    .split(",")
    .map((s) => s.trim())
    .filter(Boolean)
    .map((part) => {
      const m = part.match(/^(\S+)\s+(\S+)$/);
      if (!m) throw new Error(`スキーマ文字列を解釈できません: "${part}"`);
      return { type: m[1], name: m[2] };
    });
}

/** オンチェーンのスキーマ文字列が、アプリが想定する 3 つの string フィールドと一致するか。 */
export function isExpectedBadgeSchema(schema: string): boolean {
  const defs = parseSchemaString(schema);
  return (
    defs.length === BADGE_FIELDS.length &&
    defs.every((d, i) => d.type === "string" && d.name === BADGE_FIELDS[i])
  );
}

export function assertExpectedBadgeSchema(schema: string): void {
  if (!isExpectedBadgeSchema(schema)) {
    throw new Error(
      `スキーマが想定と異なります。想定: "${BADGE_SCHEMA_STRING}" / オンチェーン: "${schema}"`,
    );
  }
}

export function encodeBadgeData(badge: BadgeData): Hex {
  return encodeAbiParameters(PARAMS, [badge.eventName, badge.category, badge.description]);
}

export function decodeBadgeData(data: Hex): BadgeData {
  const [eventName, category, description] = decodeAbiParameters(PARAMS, data);
  return { eventName, category, description };
}

/** SchemaRegistry の UID = keccak256(abi.encodePacked(schema, resolver, revocable)) */
export function computeSchemaUid(schema: string, resolver: Address, revocable: boolean): Hex {
  return keccak256(encodePacked(["string", "address", "bool"], [schema, resolver, revocable]));
}
