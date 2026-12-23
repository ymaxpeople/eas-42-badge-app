/**
 * Foundry のビルド成果物（contracts/out/<Name>.sol/<Name>.json）を読み込む。ローカルサーバー専用（Node）。
 */
import { existsSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import { keccak256, type Hex } from "viem";
import { ARTIFACT_NAMES, type ArtifactLite, type ArtifactName } from "./deployPlan";

export interface LoadedArtifacts {
  ok: boolean;
  missing: string[];
  errors: string[];
  artifacts: Partial<Record<ArtifactName, ArtifactLite & { bytecodeHash: Hex; deployedBytecodeSize: number; compiler: string | null }>>;
  outDir: string;
}

export function artifactPath(outDir: string, name: ArtifactName): string {
  return resolve(outDir, name + ".sol", name + ".json");
}

export function loadArtifacts(outDir: string): LoadedArtifacts {
  const res: LoadedArtifacts = { ok: false, missing: [], errors: [], artifacts: {}, outDir };
  for (const name of ARTIFACT_NAMES) {
    const p = artifactPath(outDir, name);
    if (!existsSync(p)) {
      res.missing.push(name);
      continue;
    }
    try {
      const j = JSON.parse(readFileSync(p, "utf8")) as {
        abi?: unknown;
        bytecode?: { object?: string; linkReferences?: Record<string, unknown> };
        deployedBytecode?: { object?: string };
        metadata?: { compiler?: { version?: string } };
      };
      const bc = j.bytecode?.object;
      if (!Array.isArray(j.abi) || typeof bc !== "string" || !/^0x[0-9a-fA-F]+$/.test(bc)) {
        res.errors.push(name + ": artifact の形式が不正です");
        continue;
      }
      if (j.bytecode?.linkReferences && Object.keys(j.bytecode.linkReferences).length > 0) {
        res.errors.push(name + ": ライブラリリンクが必要です（未対応）");
        continue;
      }
      const deployed = j.deployedBytecode?.object ?? "0x";
      res.artifacts[name] = {
        abi: j.abi as ArtifactLite["abi"],
        bytecode: bc as Hex,
        bytecodeHash: keccak256(bc as Hex),
        deployedBytecodeSize: Math.max(0, (deployed.length - 2) / 2),
        compiler: j.metadata?.compiler?.version ?? null,
      };
    } catch (e) {
      res.errors.push(name + ": 読み込み失敗 " + ((e as Error).message ?? String(e)));
    }
  }
  res.ok = res.missing.length === 0 && res.errors.length === 0;
  return res;
}
