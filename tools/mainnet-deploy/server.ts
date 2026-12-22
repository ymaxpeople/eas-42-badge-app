/**
 * Phase B: ローカル専用 MetaMask メインネットデプロイ UI サーバー。
 *
 * - 127.0.0.1 にのみ bind する（外部公開しない）。ポートは PORT 環境変数（既定 4242）。
 * - 静的ファイル（index.html / app.js / style.css）と、ローカルでバンドルした viem（/vendor/viem.js）を配信する。
 * - /api/artifacts で contracts/out の Foundry 成果物を返す。無ければ forge build を案内する。
 * - サーバー自身は署名もトランザクション送信も行わない。署名はブラウザの MetaMask でのみ行われる。
 *
 * 起動: npm run deploy:mainnet-ui
 */
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import { readFileSync, existsSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { build as esbuild } from "esbuild";
import { loadArtifacts } from "./artifactLoader";

const here = dirname(fileURLToPath(import.meta.url));
const repoRoot = resolve(here, "../..");
const publicDir = resolve(here, "public");
const outDir = resolve(process.env.FORGE_OUT_DIR ?? resolve(repoRoot, "contracts/out"));
const host = "127.0.0.1";
const port = Number(process.env.PORT ?? 4242);

async function bundle(entry: string, globalName?: string): Promise<string> {
  const r = await esbuild({
    entryPoints: [resolve(here, entry)],
    bundle: true,
    write: false,
    format: globalName ? "iife" : "esm",
    globalName,
    platform: "browser",
    target: "es2022",
    minify: false,
    legalComments: "none",
    logLevel: "silent",
  });
  return r.outputFiles[0]!.text;
}

const viemBundle = await bundle("vendor/viem-entry.ts", "Viem");
const planBundle = await bundle("deployPlan.ts");

const STATIC: Record<string, { file?: string; body?: () => string; type: string }> = {
  "/": { file: "index.html", type: "text/html; charset=utf-8" },
  "/index.html": { file: "index.html", type: "text/html; charset=utf-8" },
  "/app.js": { file: "app.js", type: "text/javascript; charset=utf-8" },
  "/style.css": { file: "style.css", type: "text/css; charset=utf-8" },
  "/vendor/viem.js": { body: () => viemBundle, type: "text/javascript; charset=utf-8" },
  "/deployPlan.js": { body: () => planBundle, type: "text/javascript; charset=utf-8" },
};

function send(res: ServerResponse, status: number, type: string, body: string) {
  res.writeHead(status, {
    "content-type": type,
    "cache-control": "no-store",
    "x-content-type-options": "nosniff",
    "referrer-policy": "no-referrer",
    "content-security-policy":
      "default-src 'self'; script-src 'self'; style-src 'self'; connect-src 'self'; img-src 'self' data:; object-src 'none'; base-uri 'none'; frame-ancestors 'none'",
  });
  res.end(body);
}

function hostAllowed(req: IncomingMessage): boolean {
  const h = (req.headers.host ?? "").toLowerCase();
  return h === "127.0.0.1:" + port || h === "localhost:" + port || h === "127.0.0.1" || h === "localhost";
}

const server = createServer((req, res) => {
  if (!hostAllowed(req)) return send(res, 403, "text/plain; charset=utf-8", "forbidden host");
  if (req.method !== "GET" && req.method !== "HEAD") return send(res, 405, "text/plain; charset=utf-8", "method not allowed");
  const url = new URL(req.url ?? "/", "http://" + host + ":" + port);

  if (url.pathname === "/api/artifacts") {
    const loaded = loadArtifacts(outDir);
    if (!loaded.ok) {
      return send(
        res,
        503,
        "application/json; charset=utf-8",
        JSON.stringify({
          ok: false,
          missing: loaded.missing,
          errors: loaded.errors,
          message:
            "Foundry のビルド成果物が見つかりません（" +
            outDir +
            "）。リポジトリの contracts/ で forge build を実行してから、このページを再読み込みしてください。",
        }),
      );
    }
    return send(res, 200, "application/json; charset=utf-8", JSON.stringify({ ok: true, artifacts: loaded.artifacts }));
  }
  if (url.pathname === "/api/health") {
    return send(res, 200, "application/json; charset=utf-8", JSON.stringify({ ok: true, artifactsReady: loadArtifacts(outDir).ok }));
  }

  const s = STATIC[url.pathname];
  if (!s) return send(res, 404, "text/plain; charset=utf-8", "not found");
  const body = s.body ? s.body() : existsSync(resolve(publicDir, s.file!)) ? readFileSync(resolve(publicDir, s.file!), "utf8") : null;
  if (body === null) return send(res, 404, "text/plain; charset=utf-8", "not found");
  return send(res, 200, s.type, body);
});

server.listen(port, host, () => {
  const loaded = loadArtifacts(outDir);
  console.log("Phase B ローカル MetaMask デプロイ UI: http://127.0.0.1:" + port + "/");
  console.log("bind: 127.0.0.1 のみ（外部からは接続できません）");
  if (!loaded.ok) {
    console.log("注意: ビルド成果物が不足しています: " + [...loaded.missing, ...loaded.errors].join(", "));
    console.log("  contracts/ で forge build を実行してください。");
  } else {
    console.log("ビルド成果物: OK（" + outDir + "）");
  }
});
