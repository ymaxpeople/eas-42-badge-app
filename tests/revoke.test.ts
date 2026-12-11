import { describe, expect, it } from "vitest";
import { readFileSync, existsSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { hashDomain, hashTypedData, type Hex } from "viem";
import { anvilAccount } from "./anvilAccounts";
import {
  PROXY_REVOKE_TYPE_STRING,
  buildRevokePayload,
  computeProxyRevokeTypeHash,
  hashProxyRevoke,
  joinSignature,
  parseAnyPayload,
  parseRevokePayload,
  proxyRevokeTypedData,
  recoverProxyRevokeSigner,
  revokePayloadDomain,
  revokePayloadMessage,
  type ProxyDomain,
  type ProxyRevokeMessage,
  buildPayload,
  proxyAttestTypedData,
  ZERO_BYTES32,
} from "../src/eip712";

const PROXY_SRC = fileURLToPath(new URL("./fixtures/eas-contracts/EIP712Proxy.sol", import.meta.url));
const DOMAIN: ProxyDomain = {
  name: "EIP712Proxy",
  version: "1.4.0",
  chainId: 421018001,
  verifyingContract: "0x691925696765C41057D7f64e2b165B6109f79D8E",
};
const SCHEMA = "0x6fcfbd6e5d89582d2b56649925660fa75009b904b5876782711295ad48947610" as Hex;
const UID = "0x99c860113d4fb690d326f5e3c905041a02e6e8eaaa7ea0a7681b4e7529dc4112" as Hex;

describe("Revoke の EIP-712 定義（ソースとの照合）", () => {
  it("Revoke typehash がソースの定数・コメントと一致する", () => {
    const src = readFileSync(PROXY_SRC, "utf8");
    const comment = src.match(/keccak256\("(Revoke\([^"]+\))"\)/);
    expect(comment?.[1]).toBe(PROXY_REVOKE_TYPE_STRING);
    const konst = src.match(/REVOKE_PROXY_TYPEHASH\s*=\s*(0x[0-9a-fA-F]{64})/);
    expect(konst?.[1].toLowerCase()).toBe(computeProxyRevokeTypeHash().toLowerCase());
    expect(computeProxyRevokeTypeHash()).toBe("0x78a69a78c1a55cdff5cbf949580b410778cd9e4d1ecbe6f06a7fa8dc2441b57d");
  });

  it("ソースの _verifyRevoke が abi.encode する順序と型定義が同じ", () => {
    const src = readFileSync(PROXY_SRC, "utf8");
    const block = src.slice(src.indexOf("function _verifyRevoke"));
    const enc = block.match(/abi\.encode\(([\s\S]*?)\)\s*\)\s*\)/)?.[1] ?? "";
    const fields = enc.split(",").map((x) => x.trim()).filter(Boolean);
    expect(fields).toEqual([
      "REVOKE_PROXY_TYPEHASH",
      "request.revoker",
      "request.schema",
      "data.uid",
      "data.value",
      "request.deadline",
    ]);
  });

  it("実テストネットで使われた型付きデータ（tests/fixtures/delegated/revoke-typed-data.json）と digest が一致", () => {
    const path = fileURLToPath(new URL("./fixtures/delegated/revoke-typed-data.json", import.meta.url));
    if (!existsSync(path)) return; // 別の環境ではスキップ
    const sample = JSON.parse(readFileSync(path, "utf8"));
    const msg: ProxyRevokeMessage = {
      revoker: sample.message.revoker,
      schema: sample.message.schema,
      uid: sample.message.uid,
      value: BigInt(sample.message.value),
      deadline: BigInt(sample.message.deadline),
    };
    const ours = hashProxyRevoke(DOMAIN, msg);
    const theirs = hashTypedData({
      domain: sample.domain,
      types: { Revoke: sample.types.Revoke },
      primaryType: "Revoke",
      message: msg,
    });
    expect(ours).toBe(theirs);
    expect(proxyRevokeTypedData(DOMAIN, msg).types.Revoke.map((f) => `${f.type} ${f.name}`)).toEqual(
      sample.types.Revoke.map((f: { type: string; name: string }) => `${f.type} ${f.name}`),
    );
  });

  it("実テストネットの肩代わり取り消し tx 0xffaa2a61…c166 の署名から revoker 0x598d… を復元できる", async () => {
    // calldata（公開データ）: v=28, r, s, revoker, deadline=1797296676
    const sig = ("0x33a81de4f4617c9dec6f438dd8fa59e9e18609941c9b0e07a55182f4ea6ad614" +
      "0bb067705901e296ed20ddfe1751ac5bf3bfabf6aac462bbb5332ab991f9db78" + "1c") as Hex;
    const signer = await recoverProxyRevokeSigner(
      DOMAIN,
      { revoker: "0x598d7dF0dD3aDe8c045376755B4CDbC6Ec10B9Db", schema: SCHEMA, uid: UID, value: 0n, deadline: 1797296676n },
      sig,
    );
    expect(signer).toBe("0x598d7dF0dD3aDe8c045376755B4CDbC6Ec10B9Db");
  });
});

describe("取り消しペイロード JSON", () => {
  const issuer = anvilAccount(1);
  const message: ProxyRevokeMessage = { revoker: issuer.address, schema: SCHEMA, uid: UID, value: 0n, deadline: 1_900_000_000n };

  it("署名→復元→JSON 往復", async () => {
    const sig = await issuer.signTypedData(proxyRevokeTypedData(DOMAIN, message));
    expect((await recoverProxyRevokeSigner(DOMAIN, message, sig)).toLowerCase()).toBe(issuer.address.toLowerCase());
    const payload = buildRevokePayload({ domain: DOMAIN, message, signature: sig });
    const round = parseRevokePayload(JSON.parse(JSON.stringify(payload)));
    expect(revokePayloadMessage(round)).toEqual(message);
    expect(revokePayloadDomain(round)).toEqual(DOMAIN);
    expect(joinSignature(round.signature)).toBe(sig);
  });

  it("別の UID に差し替えると署名者が変わる（元の署名者以外にはなれない）", async () => {
    const sig = await issuer.signTypedData(proxyRevokeTypedData(DOMAIN, message));
    const other = { ...message, uid: ("0x" + "11".repeat(32)) as Hex };
    expect((await recoverProxyRevokeSigner(DOMAIN, other, sig)).toLowerCase()).not.toBe(issuer.address.toLowerCase());
  });

  it("parseAnyPayload が発行 / 取り消しを判別し、不明な type と壊れた JSON を拒否", async () => {
    const sig = await issuer.signTypedData(proxyRevokeTypedData(DOMAIN, message));
    const rv = buildRevokePayload({ domain: DOMAIN, message, signature: sig });
    expect(parseAnyPayload(JSON.parse(JSON.stringify(rv))).kind).toBe("revoke");

    const am = {
      attester: issuer.address,
      schema: SCHEMA,
      recipient: "0x000000000000000000000000000000000000dEaD" as const,
      expirationTime: 1_950_000_000n,
      revocable: true,
      refUID: ZERO_BYTES32,
      data: "0x" as Hex,
      value: 0n,
      deadline: 1_900_000_000n,
    };
    const asig = await issuer.signTypedData(proxyAttestTypedData(DOMAIN, am));
    const at = buildPayload({ domain: DOMAIN, message: am, signature: asig });
    const parsed = parseAnyPayload(JSON.parse(JSON.stringify(at)));
    expect(parsed.kind).toBe("attest");
    if (parsed.kind === "attest") expect(parsed.payload.message.expirationTime).toBe("1950000000");

    expect(() => parseAnyPayload({ type: "nope" })).toThrow(/未対応の type/);
    expect(() => parseAnyPayload(null)).toThrow(/ペイロード不正/);
    expect(() => parseRevokePayload({ ...JSON.parse(JSON.stringify(rv)), message: { revoker: "x" } })).toThrow(/ペイロード不正/);
  });

  it("ドメインセパレータは発行と取り消しで共通", () => {
    const sep = hashDomain({
      domain: { ...DOMAIN, chainId: BigInt(DOMAIN.chainId) },
      types: {
        EIP712Domain: [
          { name: "name", type: "string" },
          { name: "version", type: "string" },
          { name: "chainId", type: "uint256" },
          { name: "verifyingContract", type: "address" },
        ],
      },
    });
    expect(sep).toBe("0x9f424a977278952c11bb771c5b5b875f5057616af9423ae613611a6fe7381d20");
  });
});
