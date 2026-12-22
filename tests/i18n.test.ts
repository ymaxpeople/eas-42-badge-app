import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ja } from "../src/locales/ja";
import { en } from "../src/locales/en";
import { es } from "../src/locales/es";
import { zhCN } from "../src/locales/zh-CN";
import { parseExpiration } from "../src/expiry";


/** ネストした辞書を "a.b.c" → string に平らにする。 */
function flatten(o: unknown, prefix = "", out: Record<string, string> = {}): Record<string, string> {
  for (const [k, v] of Object.entries(o as Record<string, unknown>)) {
    const key = prefix ? `${prefix}.${k}` : k;
    if (typeof v === "string") out[key] = v;
    else flatten(v, key, out);
  }
  return out;
}
const F = { ja: flatten(ja), en: flatten(en), es: flatten(es), "zh-CN": flatten(zhCN) };
const varsOf = (s: string) => [...s.matchAll(/\{(\w+)(?::html)?\}/g)].map((m) => m[0]).sort();

describe("辞書（ja / en / es）", () => {
  it("3 言語とも同じキーを持つ", () => {
    const jk = Object.keys(F.ja).sort();
    expect(jk.length).toBeGreaterThan(300); // 230（基本）+ bulk
    expect(Object.keys(F.en).sort()).toEqual(jk);
    expect(Object.keys(F.es).sort()).toEqual(jk);
    expect(Object.keys(F["zh-CN"]).sort()).toEqual(jk);
  });

  it("空文字の値が無い（ja の「—」だけは意図的）", () => {
    for (const lang of ["ja", "en", "es", "zh-CN"] as const) {
      for (const [k, v] of Object.entries(F[lang])) expect(v.length, `${lang}:${k}`).toBeGreaterThan(0);
    }
  });

  it("{変数} の名前（と :html の付き方）が全言語で一致する", () => {
    for (const k of Object.keys(F.ja)) {
      expect(varsOf(F.en[k]), `en:${k}`).toEqual(varsOf(F.ja[k]));
      expect(varsOf(F.es[k]), `es:${k}`).toEqual(varsOf(F.ja[k]));
      expect(varsOf(F["zh-CN"][k]), `zh-CN:${k}`).toEqual(varsOf(F.ja[k]));
    }
  });

  it("複数形のキーは one/other の両方がある", () => {
    for (const d of [ja, en, es, zhCN]) {
      expect(typeof d.view.summary.one).toBe("string");
      expect(typeof d.view.summary.other).toBe("string");
      expect(typeof d.mode.deadlineOption.one).toBe("string");
      expect(typeof d.mode.deadlineOption.other).toBe("string");
    }
  });

  it("en / es に日本語の文字が混ざっていない（言語名の ja だけは例外）", () => {
    const cjk = /[\u3040-\u30ff\u3400-\u9fff]/;
    for (const lang of ["en", "es"] as const) {
      for (const [k, v] of Object.entries(F[lang])) {
        if (k === "lang.name.ja" || k === "lang.name.zh-CN") continue;
        expect(cjk.test(v), `${lang}:${k} = ${v}`).toBe(false);
      }
    }
  });

  it("辞書内の HTML タグは <strong> と <span class=\"mono\"> だけ（想定外のタグを入れない）", () => {
    for (const lang of ["ja", "en", "es", "zh-CN"] as const) {
      for (const [k, v] of Object.entries(F[lang])) {
        const tags = [...v.matchAll(/<\/?([a-z]+)[^>]*>/g)].map((m) => m[1]);
        for (const tg of tags) expect(["strong", "span"], `${lang}:${k}`).toContain(tg);
      }
    }
  });

  it("辞書に載っているステータス語は 3 言語で異なる（コピペ漏れの検出）", () => {
    for (const k of ["status.valid", "status.expired", "status.revoked", "tabs.issue", "view.search"]) {
      expect(new Set([F.ja[k], F.en[k], F.es[k], F["zh-CN"][k]]).size, k).toBe(4);
    }
  });
});

describe("expiry の検証エラーコード（画面はコードから辞書を引く）", () => {
  const NOW = 1_796_700_000;
  it("コードを返し、日本語の error も従来どおり残す", () => {
    const past = parseExpiration("2020-01-01T00:00", NOW);
    expect(past).toMatchObject({ ok: false, code: "past" });
    if (!past.ok) expect(past.error).toMatch(/過去/);
    expect(parseExpiration("abc", NOW)).toMatchObject({ ok: false, code: "format" });
    expect(parseExpiration("2026-02-30T10:00", NOW)).toMatchObject({ ok: false, code: expect.stringMatching(/invalid|unparsable/) });
  });
});

describe("言語の判定と保存・日時整形（モジュールを読み直して検証）", () => {
  const store = new Map<string, string>();
  const setItem = vi.fn((k: string, v: string) => void store.set(k, v));

  function stubEnv(opts: { saved?: string; languages?: string[] }) {
    store.clear();
    setItem.mockClear();
    if (opts.saved) store.set("eas42.lang", opts.saved);
    vi.stubGlobal("localStorage", { getItem: (k: string) => store.get(k) ?? null, setItem });
    vi.stubGlobal("navigator", { languages: opts.languages ?? [], language: opts.languages?.[0] });
  }
  const load = async () => {
    vi.resetModules();
    return await import("../src/i18n");
  };

  beforeEach(() => vi.unstubAllGlobals());
  afterEach(() => vi.unstubAllGlobals());

  it("localStorage が最優先（ブラウザ設定より強い）", async () => {
    stubEnv({ saved: "es", languages: ["en-US", "ja"] });
    expect((await load()).detectLang()).toBe("es");
  });

  it("保存が無ければ navigator.languages を先頭から前方一致で選ぶ", async () => {
    stubEnv({ languages: ["fr-FR", "es-MX", "ja"] });
    expect((await load()).detectLang()).toBe("es");
    stubEnv({ languages: ["en-GB"] });
    expect((await load()).detectLang()).toBe("en");
    stubEnv({ languages: ["zh-CN"] });
    expect((await load()).detectLang()).toBe("zh-CN");
    stubEnv({ languages: ["zh"] });
    expect((await load()).detectLang()).toBe("zh-CN");
  });

  it("どれにも当たらなければ ja", async () => {
    stubEnv({ languages: ["fr-FR", "de"] });
    expect((await load()).detectLang()).toBe("ja");
    stubEnv({ languages: [] });
    expect((await load()).detectLang()).toBe("ja");
  });

  it("不正な保存値は無視して navigator に進む", async () => {
    stubEnv({ saved: "xx", languages: ["en"] });
    expect((await load()).detectLang()).toBe("en");
  });

  it("起動時の自動判定では保存しない。setLang(..., true)（スイッチャー操作）のときだけ保存する", async () => {
    stubEnv({ languages: ["en-US"] });
    const i = await load();
    expect(i.getLang()).toBe("en");
    expect(setItem).not.toHaveBeenCalled();
    i.setLang("es", false); // 他タブの変更の反映など、保存しない切り替え
    expect(setItem).not.toHaveBeenCalled();
    i.setLang("ja", true);
    expect(setItem).toHaveBeenCalledTimes(1);
    expect(setItem).toHaveBeenCalledWith("eas42.lang", "ja");
  });

  it("setLang はリスナーを呼び、同じ言語なら何もしない", async () => {
    stubEnv({ languages: ["ja"] });
    const i = await load();
    const fn = vi.fn();
    i.onLangChange(fn);
    i.setLang("ja", true);
    expect(fn).not.toHaveBeenCalled();
    i.setLang("en", false);
    expect(fn).toHaveBeenCalledWith("en");
  });

  it("localStorage が例外を投げても動く（プライベートモード）", async () => {
    vi.stubGlobal("localStorage", {
      getItem: () => {
        throw new Error("denied");
      },
      setItem: () => {
        throw new Error("denied");
      },
    });
    vi.stubGlobal("navigator", { languages: ["es"], language: "es" });
    const i = await load();
    expect(i.getLang()).toBe("es");
    expect(() => i.setLang("en", true)).not.toThrow();
  });

  it("fmtTime は 3 言語とも末尾が ' JST'（Intl の GMT+9 は使わない）。0 は —", async () => {
    stubEnv({ languages: ["ja"] });
    const i = await load();
    const ts = 1796700000n; // 2026-12-08 12:00 UTC+9 付近
    const out: Record<string, string> = {};
    for (const l of ["ja", "en", "es"] as const) {
      i.setLang(l, false);
      out[l] = i.fmtTime(ts);
      expect(out[l].endsWith(" JST"), out[l]).toBe(true);
      expect(out[l]).not.toMatch(/GMT/);
    }
    expect(out.ja).toMatch(/^\d{4}\/\d{2}\/\d{2} \d{2}:\d{2} JST$/);
    expect(out.en).toMatch(/^[A-Z][a-z]{2} \d{1,2}, \d{4}, \d{2}:\d{2} JST$/);
    expect(out.es).toMatch(/^\d{1,2} [a-záéíóú]+\.? \d{4}, \d{2}:\d{2} JST$/);
    // 同じ時刻（分まで）を指している
    const hm = (s: string) => s.match(/(\d{2}:\d{2}) JST$/)![1];
    expect(hm(out.en)).toBe(hm(out.ja));
    expect(hm(out.es)).toBe(hm(out.ja));
    expect(i.fmtTime(0n)).toBe("—");
  });

  it("t は {変数} を自動エスケープし、:html は素通し。欠けたキーはキー名を返す", async () => {
    stubEnv({ languages: ["en"] });
    const i = await load();
    expect(i.t("card.stateExpired", { time: "<b>x</b>" })).toContain("&lt;b&gt;x&lt;/b&gt;");
    expect(i.t("signed.summaryRecipient", { recipient: "<a>ok</a>" })).toContain("<a>ok</a>");
    expect(i.t("no.such.key")).toBe("no.such.key");
  });

  it("tp は Intl.PluralRules で複数形を選ぶ（件数は変数 n）", async () => {
    stubEnv({ languages: ["en"] });
    const i = await load();
    const one = i.tp("view.summary", 1, { valid: 1, expired: 0, revoked: 0 });
    const many = i.tp("view.summary", 3, { valid: 1, expired: 1, revoked: 1 });
    expect(one).toBe(en.view.summary.one.replace("{n}", "1").replace("{valid}", "1").replace("{expired}", "0").replace("{revoked}", "0"));
    expect(many).toContain("3");
    expect(one).not.toBe(many);
  });

  it("オンチェーンの値（イベント名・カテゴリ・説明）は言語を切り替えても変わらない", async () => {
    stubEnv({ languages: ["ja"] });
    const i = await load();
    const ui = await import("../src/ui");
    const badge = {
      uid: ("0x" + "ab".repeat(32)) as `0x${string}`,
      recipient: "0x70997970C51812dc3A010C7d01b50e0d17dc79C8",
      easAttester: "0x3C44CdDdB6a900fa2b585dd299e03d12FA4293BC",
      issuer: "0x3C44CdDdB6a900fa2b585dd299e03d12FA4293BC",
      delegatedViaProxy: false,
      time: 1796700000n,
      expirationTime: 0n,
      revocationTime: 0n,
      revoked: false,
      expired: false,
      status: "valid",
      revocable: true,
      refUID: ("0x" + "00".repeat(32)) as `0x${string}`,
      rawData: "0x",
      txHash: undefined,
      data: { eventName: "Cardano Meetup 東京 <1>", category: "attendance", description: "Attended the event" },
    } as unknown as import("../src/badges").Badge;
    for (const l of ["ja", "en", "es"] as const) {
      i.setLang(l, false);
      const h = ui.renderBadgeCard(badge, { account: null });
      expect(h).toContain("Cardano Meetup 東京 &lt;1&gt;");
      expect(h).toContain(">attendance<");
      expect(h).toContain("Attended the event");
      expect(h).toContain(badge.uid);
      expect(h).toContain(badge.recipient);
    }
    // 状態バッジ・ボタンなどの UI 文言は言語に追従する
    i.setLang("es", false);
    expect(ui.renderStatusBadge("expired")).toContain("Caducada");
    i.setLang("en", false);
    expect(ui.renderStatusBadge("expired")).toContain("Expired");
  });
});
