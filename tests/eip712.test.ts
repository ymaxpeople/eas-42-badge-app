import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { hashDomain, hashTypedData, keccak256, toBytes, type Hex } from "viem";
import { anvilAccount } from "./anvilAccounts";
import {
  PROXY_ATTEST_TYPE_STRING,
  buildPayload,
  computeProxyAttestTypeHash,
  hashProxyAttest,
  joinSignature,
  parsePayload,
  payloadDomain,
  payloadMessage,
  proxyAttestTypedData,
  recoverProxyAttestSigner,
  splitSignature,
  type ProxyDomain,
} from "../src/eip712";

const PROXY_SRC = fileURLToPath(new URL("./fixtures/eas-contracts/EIP712Proxy.sol", import.meta.url));
const OZ_EIP712_SRC = fileURLToPath(new URL("./fixtures/openzeppelin/EIP712.sol", import.meta.url));

const DOMAIN: ProxyDomain = {
  name: "EIP712Proxy",
  version: "1.4.0",
  chainId: 421018001,
  verifyingContract: "0x691925696765C41057D7f64e2b165B6109f79D8E",
};
/** 2026-12-08 に getDomainSeparator() を RPC で読んだ値 */
const ONCHAIN_DOMAIN_SEPARATOR = "0x9f424a977278952c11bb771c5b5b875f5057616af9423ae613611a6fe7381d20";

describe("EIP712Proxy の EIP-712 定義（ソースとの照合）", () => {
  it("Attest typehash がソースの定数と一致する", () => {
    const src = readFileSync(PROXY_SRC, "utf8");
    const comment = src.match(/keccak256\("(Attest\([^"]+\))"\)/);
    expect(comment?.[1]).toBe(PROXY_ATTEST_TYPE_STRING);
    const konst = src.match(/ATTEST_PROXY_TYPEHASH\s*=\s*(0x[0-9a-fA-F]{64})/);
    expect(konst?.[1].toLowerCase()).toBe(computeProxyAttestTypeHash().toLowerCase());
    expect(computeProxyAttestTypeHash()).toBe("0xea02ffba7dcb45f6fc649714d23f315eef12e3b27f9a7735d8d8bf41eb2b1af1");
  });

  it("ドメイン version はコンストラクタの \"1.4.0\"", () => {
    const src = readFileSync(PROXY_SRC, "utf8");
    expect(src).toMatch(/EIP712\(name,\s*"1\.4\.0"\)/);
  });

  it("ドメイン型は OZ EIP712 の EIP712Domain(string name,string version,uint256 chainId,address verifyingContract)", () => {
    const src = readFileSync(OZ_EIP712_SRC, "utf8");
    expect(src).toContain('keccak256("EIP712Domain(string name,string version,uint256 chainId,address verifyingContract)")');
  });

  it("ドメインセパレータがオンチェーン値と一致する", () => {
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
    expect(sep).toBe(ONCHAIN_DOMAIN_SEPARATOR);
  });
});

describe("テストネットで実際に使われた型付きデータ（tests/fixtures/delegated）との照合", () => {
  const sample = JSON.parse(readFileSync(fileURLToPath(new URL("./fixtures/delegated/attest-typed-data.json", import.meta.url)), "utf8"));

  it("型定義・ドメインが同じ", () => {
    const typed = proxyAttestTypedData(DOMAIN, payloadFromSample(sample.message));
    expect(typed.types.Attest.map((f) => `${f.type} ${f.name}`)).toEqual(
      sample.types.Attest.map((f: { type: string; name: string }) => `${f.type} ${f.name}`),
    );
    expect(typed.domain).toEqual(sample.domain);
    expect(sample.primaryType).toBe("Attest");
  });

  it("digest が同じ", () => {
    const ours = hashProxyAttest(DOMAIN, payloadFromSample(sample.message));
    const theirs = hashTypedData({
      domain: sample.domain,
      types: { Attest: sample.types.Attest },
      primaryType: "Attest",
      message: {
        ...sample.message,
        expirationTime: BigInt(sample.message.expirationTime),
        value: BigInt(sample.message.value),
        deadline: BigInt(sample.message.deadline),
      },
    });
    expect(ours).toBe(theirs);
  });
});

function payloadFromSample(m: Record<string, unknown>) {
  return {
    attester: m.attester as `0x${string}`,
    schema: m.schema as Hex,
    recipient: m.recipient as `0x${string}`,
    expirationTime: BigInt(m.expirationTime as number),
    revocable: m.revocable as boolean,
    refUID: m.refUID as Hex,
    data: m.data as Hex,
    value: BigInt(m.value as number),
    deadline: BigInt(m.deadline as number),
  };
}

describe("署名とペイロード JSON", () => {
  // anvil の公開テスト鍵 #1（秘密ではない）
  const issuer = anvilAccount(1);
  const message = {
    attester: issuer.address,
    schema: "0x6fcfbd6e5d89582d2b56649925660fa75009b904b5876782711295ad48947610" as Hex,
    recipient: "0x000000000000000000000000000000000000dEaD" as `0x${string}`,
    expirationTime: 0n,
    revocable: true,
    refUID: ("0x" + "00".repeat(32)) as Hex,
    data: "0x" as Hex,
    value: 0n,
    deadline: 1_900_000_000n,
  };

  it("署名 → 復元で発行者に戻る。内容を変えると別人になる", async () => {
    const typed = proxyAttestTypedData(DOMAIN, message);
    const sig = await issuer.signTypedData(typed);
    expect((await recoverProxyAttestSigner(DOMAIN, message, sig)).toLowerCase()).toBe(issuer.address.toLowerCase());
    const tampered = { ...message, recipient: issuer.address };
    expect((await recoverProxyAttestSigner(DOMAIN, tampered, sig)).toLowerCase()).not.toBe(issuer.address.toLowerCase());
  });

  it("v/r/s 分解と結合", async () => {
    const sig = await issuer.signTypedData(proxyAttestTypedData(DOMAIN, message));
    const split = splitSignature(sig);
    expect([27, 28]).toContain(split.v);
    expect(joinSignature(split)).toBe(sig);
  });

  it("ペイロード JSON の往復と検証", async () => {
    const sig = await issuer.signTypedData(proxyAttestTypedData(DOMAIN, message));
    const payload = buildPayload({ domain: DOMAIN, message, signature: sig });
    const round = parsePayload(JSON.parse(JSON.stringify(payload)));
    expect(payloadMessage(round)).toEqual(message);
    expect(payloadDomain(round)).toEqual(DOMAIN);
    expect(joinSignature(round.signature)).toBe(sig);
  });

  it("壊れたペイロードを拒否する", () => {
    expect(() => parsePayload({})).toThrow(/ペイロード不正/);
    expect(() => parsePayload({ type: "eas-42-eip712proxy-delegated-attest", version: 1 })).toThrow(/domain/);
  });

  it("keccak の自己確認", () => {
    expect(keccak256(toBytes(PROXY_ATTEST_TYPE_STRING))).toBe(computeProxyAttestTypeHash());
  });
});
