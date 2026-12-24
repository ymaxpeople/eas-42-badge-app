import { readdirSync, readFileSync, statSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { LANGS, setLang, t, type Lang } from "../src/i18n";
import { ja } from "../src/locales/ja";
import { en } from "../src/locales/en";
import { es } from "../src/locales/es";
import { zhCN } from "../src/locales/zh-CN";
import { issueActionKeys, poolByteLimitBlock, renderErrorNotice, type IssueMode } from "../src/ui";
import { evaluateBadgeByteCount } from "../src/pool";

const DICTS: Record<Lang, unknown> = { ja, en, es, "zh-CN": zhCN };

function lookup(dict: unknown, key: string): unknown {
  let cur: unknown = dict;
  for (const part of key.split(".")) {
    if (cur && typeof cur === "object" && part in (cur as object)) cur = (cur as Record<string, unknown>)[part];
    else return undefined;
  }
  return cur;
}

function srcFiles(dir: string): string[] {
  const out: string[] = [];
  for (const name of readdirSync(dir)) {
    const p = path.join(dir, name);
    if (statSync(p).isDirectory()) {
      if (name !== "locales") out.push(...srcFiles(p));
    } else if (/\.ts$/.test(name)) out.push(p);
  }
  return out;
}

/** 呼び出し t( ... ) / tp( ... ) の引数部分を（対応する括弧まで）取り出す。 */
function callArgs(src: string): string[] {
  const args: string[] = [];
  const re = /\btp?\(/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(src))) {
    let depth = 1;
    let i = m.index + m[0].length;
    const start = i;
    let quote: string | null = null;
    for (; i < src.length && depth > 0; i++) {
      const c = src[i];
      if (quote) {
        if (c === "\\") i++;
        else if (c === quote) quote = null;
        continue;
      }
      if (c === '"' || c === "'" || c === "\u0060") quote = c;
      else if (c === "(") depth++;
      else if (c === ")") depth--;
    }
    args.push(src.slice(start, i - 1));
  }
  return args;
}

describe("i18n: src/ の t(...) が使うキーは 4 言語すべてに存在する", () => {
  const files = srcFiles(path.resolve(__dirname, "../src"));
  const literal = new Map<string, Set<string>>();
  const prefixes = new Set<string>();
  const BT = "\u0060";
  for (const f of files) {
    const src = readFileSync(f, "utf8");
    for (const a of callArgs(src)) {
      for (const q of a.matchAll(/"([A-Za-z][\w-]*(?:\.[\w-]+)+)"/g)) {
        if (!literal.has(q[1])) literal.set(q[1], new Set());
        literal.get(q[1])!.add(path.basename(f));
      }
      const tpl = new RegExp(BT + "([\\w-]+(?:\\.[\\w-]+)*)\\.\\$\\{", "g");
      for (const q of a.matchAll(tpl)) prefixes.add(q[1]);
    }
    for (const q of src.matchAll(/\bkey:\s*"([a-z][\w-]*(?:\.[\w-]+)+)"/g)) {
      if (!literal.has(q[1])) literal.set(q[1], new Set());
      literal.get(q[1])!.add(path.basename(f));
    }
  }

  it("走査対象のキーが十分に見つかる", () => {
    expect(files.length).toBeGreaterThan(5);
    expect(literal.size).toBeGreaterThan(200);
  });

  it("リテラルのキーは ja / en / es / zh-CN すべてで文字列として定義されている（preview.eventPlaceholder の生露出の回帰防止）", () => {
    const missing: string[] = [];
    for (const [key, where] of literal) {
      for (const lang of LANGS) {
        const v = lookup(DICTS[lang], key);
        // 複数形キー（tp）は { one, other } のオブジェクト
        const plural = !!v && typeof v === "object" && typeof (v as Record<string, unknown>).one === "string" && typeof (v as Record<string, unknown>).other === "string";
        if (typeof v !== "string" && !plural) missing.push(key + " (" + lang + ") <- " + [...where].join(","));
      }
    }
    expect(missing).toEqual([]);
  });

  it("テンプレートキー（例: theme.v）の接頭辞は 4 言語すべてに存在する", () => {
    expect(prefixes.size).toBeGreaterThan(0);
    for (const p of prefixes) for (const lang of LANGS) expect(lookup(DICTS[lang], p), p + " (" + lang + ")").toBeTypeOf("object");
  });

  it("preview.eventPlaceholder は 4 言語で定義済み", () => {
    for (const lang of LANGS) {
      setLang(lang, false);
      expect(t("preview.eventPlaceholder")).not.toBe("preview.eventPlaceholder");
    }
    setLang("ja", false);
  });
});

describe("発行ボタン（CTA）: 無料枠モード P", () => {
  it("mode P は署名系かつ無料枠用のラベルキーを使う（直接発行ラベルに落ちない）", () => {
    const p = issueActionKeys("P");
    expect(p.single).toBe("issue.actionPool");
    expect(p.bulk).toBe("bulk.actionPool");
    expect(p.single).not.toBe(issueActionKeys("A").single);
    expect(issueActionKeys("B").single).toBe("issue.actionSigned");
    expect(issueActionKeys("A").single).toBe("issue.actionDirect");
  });

  it("mode P のラベルは 4 言語で解決され、直接発行ラベルと異なる", () => {
    for (const lang of LANGS) {
      setLang(lang, false);
      for (const k of Object.values(issueActionKeys("P"))) expect(t(k), k + " " + lang).not.toBe(k);
      expect(t(issueActionKeys("P").single)).not.toBe(t(issueActionKeys("A").single));
    }
    setLang("ja", false);
  });

  it("main.ts の issueAction は issueActionKeys と poolByteLimitBlock を使う", () => {
    const src = readFileSync(path.resolve(__dirname, "../src/main.ts"), "utf8");
    const body = src.slice(src.indexOf("function issueAction("), src.indexOf("function syncIssue("));
    expect(body).toContain("issueActionKeys(state.mode)");
    expect(body).toContain("poolByteLimitBlock(state.mode");
  });

  const over = evaluateBadgeByteCount({ eventName: "测试徽章", category: "活动", description: "中".repeat(320) });
  const ok = evaluateBadgeByteCount({ eventName: "42 Chain 勉強会", category: "参加", description: "" });

  it("mode P で 1,024 バイト超過なら disabled と理由（文字を減らす／自己負担の直接発行）を返す", () => {
    expect(over.level).toBe("over");
    for (const lang of LANGS) {
      setLang(lang, false);
      const block = poolByteLimitBlock("P", over);
      expect(block?.disabled).toBe(true);
      expect(block?.reason).toBe(t("pool.bytesOverAction"));
      expect(block?.reason).not.toBe("pool.bytesOverAction");
    }
    setLang("ja", false);
  });

  it("超過していなければ止めない。直接発行（A）と運営依頼（B）には 1,024 バイト上限を適用しない", () => {
    expect(ok.level).not.toBe("over");
    expect(poolByteLimitBlock("P", ok)).toBeNull();
    for (const m of ["A", "B"] as IssueMode[]) expect(poolByteLimitBlock(m, over)).toBeNull();
  });
});

describe("寄付画面の残高不足エラー", () => {
  const err = new Error("insufficient funds for gas * price + value");
  it("通常（発行画面）は署名モード切替ボタンを出す", () => {
    expect(renderErrorNotice(err)).toContain('data-action="switch-mode"');
  });
  it("寄付画面では署名モード切替ボタン・署名モード案内を出さず、残高不足の案内だけを出す（メインネットではテストネット Faucet 案内を出さない）", () => {
    for (const lang of LANGS) {
      setLang(lang, false);
      const html = renderErrorNotice(err, { allowSwitchMode: false, context: "donate" });
      expect(html).toContain('data-error-code="insufficient-funds"');
      expect(html).not.toContain("switch-mode");
      expect(html).not.toContain(t("error.switchToSigned"));
      expect(html).toContain(t("error.insufficientBodyDonate"));
      expect(html).not.toContain(t("error.insufficientBody"));
      expect(html).not.toContain("testnet-faucet");
      expect(html).not.toContain("TEST42");
    }
    setLang("ja", false);
  });
});

describe("実行前の確認と取り消しモーダルの文言（ソース回帰）", () => {
  const src = readFileSync(path.resolve(__dirname, "../src/main.ts"), "utf8");
  it("mode P の実行前確認は専用文言 presubmit.payerPool / onFailPool を使う", () => {
    const start = src.indexOf("function renderPreSubmit(");
    const body = src.slice(start, src.indexOf("// ====", start));
    expect(body).toContain('t("presubmit.payerPool")');
    expect(body).toContain('t("presubmit.onFailPool")');
    for (const lang of LANGS) {
      setLang(lang, false);
      expect(t("presubmit.payerPool")).not.toBe(t("presubmit.payerSigned"));
    }
    setLang("ja", false);
  });
  it("取り消しモーダルは kind: revoke と対象バッジを渡し、issueForm を参照しない", () => {
    expect(src).toContain('renderPoolDeadlineSelect("sel-deadline-r", { kind: "revoke", badge: b })');
    const body = src.slice(src.indexOf("function renderPoolDeadlineSelect("), src.indexOf("function renderPoolRelayPanel("));
    const revokeBranch = body.slice(body.indexOf('if (ctx.kind === "revoke")'), body.indexOf("} else {"));
    expect(revokeBranch).toContain("pool.revokeSignHumanSummary");
    expect(revokeBranch).not.toContain("issueForm");
  });
});
