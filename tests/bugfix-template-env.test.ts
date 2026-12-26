/**
 * バグ修正（fix/template-literal-and-gasfish-env）の回帰テスト。ネットワーク不要。
 *  - src/main.ts の残高 0 エラー文言で ${NATIVE_SYMBOL} が展開される（ダブルクォート内に残っていない）
 *  - src/ / tools/ / scripts/ の文字列リテラル（'...' / "..."）に ${...} が残っていない
 *  - scripts/shot-gas-fish.ts が DeployGasFishTestnet.s.sol の読む環境変数名
 *    （GAS_FISH_BURNS_ADDRESS / GAS_FISH_INTERNAL_ADDRESS）を渡している
 */
import { readdirSync, readFileSync, statSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import ts from "typescript";
import { describe, expect, it } from "vitest";

const ROOT = fileURLToPath(new URL("..", import.meta.url));
const INTERP = "${";

function listFiles(dir: string): string[] {
  const out: string[] = [];
  for (const name of readdirSync(dir)) {
    const p = path.join(dir, name);
    if (statSync(p).isDirectory()) out.push(...listFiles(p));
    else out.push(p);
  }
  return out;
}

/** 文字列リテラル（テンプレートリテラル以外）の中に ${ を含む箇所を "file:line" で返す。 */
function quotedInterpolations(file: string): string[] {
  const text = readFileSync(file, "utf8");
  const kind = file.endsWith(".js") ? ts.ScriptKind.JS : ts.ScriptKind.TS;
  const sf = ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true, kind);
  const hits: string[] = [];
  const visit = (n: ts.Node) => {
    if ((ts.isStringLiteral(n) || ts.isNoSubstitutionTemplateLiteral(n)) && n.text.includes(INTERP)) {
      hits.push(`${path.relative(ROOT, file)}:${sf.getLineAndCharacterOfPosition(n.getStart()).line + 1}`);
    }
    ts.forEachChild(n, visit);
  };
  visit(sf);
  return hits;
}

describe("テンプレートリテラル漏れ（${...} がクォート文字列内に残っていない）", () => {
  it("src/main.ts の残高 0 エラー文言はバッククォートで NATIVE_SYMBOL を展開する", () => {
    const main = readFileSync(path.join(ROOT, "src/main.ts"), "utf8");
    const quoted = '"insufficient funds: このウォレットのガス代（" + INTERP + "NATIVE_SYMBOL}）が 0 です。"';
    const templated = "`insufficient funds: このウォレットのガス代（" + INTERP + "NATIVE_SYMBOL}）が 0 です。`";
    expect(main.includes(quoted)).toBe(false);
    expect(main.split(templated).length - 1).toBe(3);
  });

  it("src/ / tools/ / scripts/ の文字列リテラルに ${...} が残っていない", () => {
    const files = ["src", "tools", "scripts"]
      .flatMap((d) => listFiles(path.join(ROOT, d)))
      .filter((f) => /\.(ts|js|mts|cts)$/.test(f));
    expect(files.length).toBeGreaterThan(10);
    expect(files.flatMap(quotedInterpolations)).toEqual([]);
  });
});

describe("scripts/shot-gas-fish.ts の Gas FISH デプロイ環境変数", () => {
  const shot = readFileSync(path.join(ROOT, "scripts/shot-gas-fish.ts"), "utf8");
  const deploy = readFileSync(path.join(ROOT, "contracts/script/DeployGasFishTestnet.s.sol"), "utf8");

  it("デプロイスクリプトが読む宛先環境変数名を渡している", () => {
    expect(deploy).toContain('vm.envOr("GAS_FISH_BURNS_ADDRESS"');
    expect(deploy).toContain('vm.envOr("GAS_FISH_INTERNAL_ADDRESS"');
    expect(shot).toMatch(/GAS_FISH_BURNS_ADDRESS:\s*MOCK_BURNS/);
    expect(shot).toMatch(/GAS_FISH_INTERNAL_ADDRESS:\s*MOCK_INTERNAL/);
  });

  it("デプロイスクリプトが読まない環境変数を渡していない", () => {
    const envBlock = shot.slice(shot.indexOf("const env = {"), shot.indexOf("forge script"));
    expect(envBlock.length).toBeGreaterThan(0);
    for (const unused of ["BURNS_ADDRESS: MOCK_BURNS,\n    INTERNAL", "\n    BURNS_ADDRESS", "\n    INTERNAL_ADDRESS", "TESTNET_EAS_ADDRESS", "TESTNET_SCHEMA_REGISTRY_ADDRESS", "MIN_AMOUNT_WEI"]) {
      expect(envBlock.includes(unused)).toBe(false);
    }
  });
});
