/**
 * レビュー指摘対応（chore/review-hardening）の単体テスト。ネットワーク不要。
 *  - #4 サポーター / Gas FISH ログ取得失敗を握り潰さない（RPC フォールバック・partialFailures）
 *  - #7b HTML エスケープの共通化（& < > " ' の 5 文字）
 *  - #7c RPC 分割ログ取得の上限付き並列化（順序保持・同時実行数）
 *  - #7a CSP（インラインスクリプトなし・外部 theme-init.js）
 */
import { readFileSync } from "node:fs";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { PublicClient } from "viem";
import {
  fetchAttestedLogs,
  fetchAttestedLogsViaRpc,
  mapWithConcurrency,
  RPC_LOG_CONCURRENCY,
} from "../src/badges";
import {
  EAS_DEPLOY_BLOCK,
  SUPPORTER_SCHEMA_UID,
  getGasFishSchemaUid,
} from "../src/chain";
import { escapeHtml } from "../src/escape";
import { esc } from "../src/ui";
import { LANGS, setLang, t } from "../src/i18n";

const RECIPIENT = "0x000000000000000000000000000000000000dEaD" as const;
const GASFISH = getGasFishSchemaUid();

type Kind = "event" | "supporter" | "gasfish";
function kindOf(schema: string | undefined): Kind {
  const s = (schema ?? "").toLowerCase();
  if (s === SUPPORTER_SCHEMA_UID.toLowerCase()) return "supporter";
  if (GASFISH && s === GASFISH.toLowerCase()) return "gasfish";
  return "event";
}
const uidFor = (kind: Kind, n = 1) => ("0x" + { event: "e", supporter: "5", gasfish: "6" }[kind].repeat(62) + String(n).padStart(2, "0")) as `0x${string}`;

/** Blockscout API のモック。fail に入れた種別は HTTP 429 を返す。 */
function mockBlockscout(opts: { fail?: Kind[]; logs?: Partial<Record<Kind, number>>; failAll?: boolean }) {
  const calls: Kind[] = [];
  vi.stubGlobal("fetch", async (url: string) => {
    const topic3 = new URL(url).searchParams.get("topic3") ?? "";
    const kind = kindOf(topic3);
    calls.push(kind);
    if (opts.failAll || opts.fail?.includes(kind)) return new Response("rate limited", { status: 429 });
    const n = opts.logs?.[kind] ?? 0;
    const result = Array.from({ length: n }, (_, i) => ({
      data: uidFor(kind, i + 1),
      topics: ["0x00", "0x" + "0".repeat(24) + RECIPIENT.slice(2), "0x" + "0".repeat(64), topic3],
      blockNumber: "0x10",
      transactionHash: "0x" + "a".repeat(64),
    }));
    return new Response(JSON.stringify(result.length ? { status: "1", message: "OK", result } : { status: "0", message: "No logs found", result: [] }), {
      status: 200,
      headers: { "content-type": "application/json" },
    });
  });
  return calls;
}

/** RPC クライアントのモック。fail に入れた種別の getLogs は失敗する。 */
function mockRpc(opts: { fail?: Kind[]; logs?: Partial<Record<Kind, number>>; latest?: bigint; delayMs?: number }) {
  const calls: { kind: Kind; from: bigint; to: bigint }[] = [];
  let inFlight = 0;
  let maxInFlight = 0;
  const client = {
    getBlockNumber: async () => opts.latest ?? EAS_DEPLOY_BLOCK + 100n,
    getLogs: async ({ args, fromBlock, toBlock }: { args: { schemaUID: string }; fromBlock: bigint; toBlock: bigint }) => {
      const kind = kindOf(args.schemaUID);
      calls.push({ kind, from: fromBlock, to: toBlock });
      inFlight++;
      maxInFlight = Math.max(maxInFlight, inFlight);
      try {
        if (opts.delayMs) await new Promise((r) => setTimeout(r, opts.delayMs));
        if (opts.fail?.includes(kind)) throw new Error("RPC 429");
        // ログは最初のチャンクだけに 1 件ずつ返す（範囲ごとに UID を変える）
        const n = fromBlock === EAS_DEPLOY_BLOCK ? (opts.logs?.[kind] ?? 0) : 0;
        return Array.from({ length: n }, (_, i) => ({
          args: { uid: uidFor(kind, i + 1), recipient: RECIPIENT, attester: RECIPIENT },
          blockNumber: fromBlock,
          transactionHash: "0x" + "b".repeat(64),
        }));
      } finally {
        inFlight--;
      }
    },
  } as unknown as PublicClient;
  return { client, calls, maxInFlight: () => maxInFlight };
}

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("#4 サポーター / Gas FISH ログ取得失敗を握り潰さない", () => {
  it("前提: Gas FISH スキーマが設定されている", () => {
    expect(GASFISH).toBeTruthy();
  });

  it("すべて成功すれば partialFailures は空", async () => {
    mockBlockscout({ logs: { event: 1, supporter: 1, gasfish: 1 } });
    const { client } = mockRpc({ logs: {} });
    const r = await fetchAttestedLogs(RECIPIENT, client);
    expect(r.source).toBe("blockscout");
    expect(r.partialFailures).toEqual([]);
    expect(r.logs).toHaveLength(3);
  });

  it("Blockscout のサポーター取得が 429 → RPC で取り直し、サポーターのログが欠けない", async () => {
    mockBlockscout({ fail: ["supporter"], logs: { event: 1, gasfish: 1 } });
    const { client, calls } = mockRpc({ logs: { supporter: 1 } });
    const r = await fetchAttestedLogs(RECIPIENT, client);
    expect(r.source).toBe("blockscout");
    expect(r.partialFailures).toEqual([]);
    expect(r.logs.map((l) => l.uid.toLowerCase())).toContain(uidFor("supporter").toLowerCase());
    // 取り直しは失敗した種別だけ
    expect(calls.some((c) => c.kind === "supporter" && c.from === EAS_DEPLOY_BLOCK)).toBe(true);
  });

  it("Blockscout と RPC の両方で Gas FISH が失敗 → partialFailures に gasfish（空配列にしない）", async () => {
    mockBlockscout({ fail: ["gasfish"], logs: { event: 1, supporter: 1 } });
    const { client } = mockRpc({ fail: ["gasfish"], logs: { event: 1 } });
    const r = await fetchAttestedLogs(RECIPIENT, client);
    expect(r.partialFailures).toEqual(["gasfish"]);
    expect(r.logs).toHaveLength(2);
  });

  it("Blockscout 全体が失敗 → RPC フォールバック。RPC でもサポーターが失敗し Blockscout の種別取得も失敗なら partialFailures", async () => {
    mockBlockscout({ failAll: true });
    const { client } = mockRpc({ fail: ["supporter"], logs: { event: 1, gasfish: 1 } });
    const r = await fetchAttestedLogs(RECIPIENT, client, "blockscout");
    expect(r.source).toBe("rpc");
    expect(r.partialFailures).toEqual(["supporter"]);
  });

  it("prefer=rpc でサポーターが失敗 → Blockscout で取り直す", async () => {
    mockBlockscout({ logs: { supporter: 1 } });
    const { client } = mockRpc({ fail: ["supporter"], logs: { event: 1, gasfish: 1 } });
    const r = await fetchAttestedLogs(RECIPIENT, client, "rpc");
    expect(r.source).toBe("rpc");
    expect(r.partialFailures).toEqual([]);
    expect(r.logs.map((l) => l.uid.toLowerCase())).toContain(uidFor("supporter").toLowerCase());
  });

  it("警告文言が 4 言語すべてにある", () => {
    for (const lang of LANGS) {
      setLang(lang, false);
      for (const key of ["home.partialTitle", "home.partialBody", "view.partialTitle", "view.partialBody"]) {
        const v = t(key);
        expect(v, `${lang} ${key}`).not.toBe(key);
        expect(v.length).toBeGreaterThan(3);
      }
    }
    setLang("ja", false);
  });
});

describe("#7c RPC 分割ログ取得の上限付き並列化", () => {
  it("mapWithConcurrency は同時実行数を limit 以下に抑え、結果を入力順で返す", async () => {
    let inFlight = 0;
    let max = 0;
    const items = Array.from({ length: 11 }, (_, i) => i);
    const out = await mapWithConcurrency(items, 3, async (x) => {
      inFlight++;
      max = Math.max(max, inFlight);
      await new Promise((r) => setTimeout(r, (11 - x) * 2));
      inFlight--;
      return x * 10;
    });
    expect(out).toEqual(items.map((x) => x * 10));
    expect(max).toBeLessThanOrEqual(3);
    expect(max).toBeGreaterThan(1);
  });

  it("mapWithConcurrency は 1 件でも失敗したら reject する", async () => {
    await expect(
      mapWithConcurrency([1, 2, 3], 2, async (x) => {
        if (x === 2) throw new Error("boom");
        return x;
      }),
    ).rejects.toThrow("boom");
  });

  it("queryRpcLogsChunked: 10,000 ブロックずつに分割し、最大 RPC_LOG_CONCURRENCY 並列、結果はブロック順", async () => {
    const chunks = 10;
    const latest = EAS_DEPLOY_BLOCK + 10_000n * BigInt(chunks) - 1n;
    const seen: { from: bigint; to: bigint }[] = [];
    let inFlight = 0;
    let max = 0;
    const client = {
      getBlockNumber: async () => latest,
      getLogs: async ({ args, fromBlock, toBlock }: { args: { schemaUID: string }; fromBlock: bigint; toBlock: bigint }) => {
        if (kindOf(args.schemaUID) !== "event") return [];
        seen.push({ from: fromBlock, to: toBlock });
        inFlight++;
        max = Math.max(max, inFlight);
        // 後ろのチャンクほど早く返す（完了順ではなく範囲順に並ぶことを確認）
        await new Promise((r) => setTimeout(r, Number((latest - fromBlock) / 10_000n) + 1));
        inFlight--;
        const idx = Number((fromBlock - EAS_DEPLOY_BLOCK) / 10_000n);
        return [{ args: { uid: uidFor("event", idx), recipient: RECIPIENT, attester: RECIPIENT }, blockNumber: fromBlock, transactionHash: null }];
      },
    } as unknown as PublicClient;
    const logs = await fetchAttestedLogsViaRpc(RECIPIENT, client);
    expect(seen).toHaveLength(chunks);
    expect(seen.every((r) => r.to - r.from === 9_999n || r.to === latest)).toBe(true);
    expect(max).toBeLessThanOrEqual(RPC_LOG_CONCURRENCY);
    expect(max).toBeGreaterThan(1);
    const blocks = logs.map((l) => l.blockNumber as bigint);
    expect(blocks).toEqual([...blocks].sort((a, b) => (a < b ? -1 : a > b ? 1 : 0)));
    expect(logs).toHaveLength(chunks);
  });
});

describe("#7b HTML エスケープの共通化", () => {
  it("escapeHtml と ui.ts の esc() は & < > \" ' の 5 文字をエスケープする", () => {
    const input = `<a href="x" data-y='z'>&</a>`;
    const expected = "&lt;a href=&quot;x&quot; data-y=&#39;z&#39;&gt;&amp;&lt;/a&gt;";
    expect(escapeHtml(input)).toBe(expected);
    expect(esc(input)).toBe(expected);
  });

  it("null / undefined は空文字、数値は文字列化", () => {
    expect(escapeHtml(null)).toBe("");
    expect(escapeHtml(undefined)).toBe("");
    expect(esc(42)).toBe("42");
  });
});

describe("#7a CSP", () => {
  const html = readFileSync(new URL("../index.html", import.meta.url), "utf8");
  it("CSP meta があり、script-src は 'self' のみ、インラインスクリプトがない", () => {
    expect(html).toMatch(/http-equiv="Content-Security-Policy"/);
    expect(html).toMatch(/script-src 'self';/);
    expect(html).not.toMatch(/script-src[^;]*unsafe-inline/);
    const scripts = [...html.matchAll(/<script\b([^>]*)>([\s\S]*?)<\/script>/g)];
    expect(scripts.length).toBeGreaterThan(0);
    for (const m of scripts) {
      expect(m[1]).toMatch(/src=/);
      expect(m[2].trim()).toBe("");
    }
    expect(html).toContain('src="./theme-init.js"');
  });
});
