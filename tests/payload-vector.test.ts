import { describe, expect, it } from "vitest";
import { recoverProxyAttestSigner, type ProxyDomain } from "../src/eip712";
import { decodeBadgeData } from "../src/schema";

// 実テストネットの肩代わり発行 tx 0x333f0bf2…34f3 の calldata から取り出した値（公開データ）
const DOMAIN: ProxyDomain = {
  name: "EIP712Proxy",
  version: "1.4.0",
  chainId: 421018001,
  verifyingContract: "0x691925696765C41057D7f64e2b165B6109f79D8E",
};
const SIG = ("0xdd466ff1b17ef9d9c1fc337392dd62865dc92a0a4bd2ae197ee9de9bc31bb785" +
  "50ee442bef882fb19c2a41964ade80c4cbb24d2bffa20feb4049d5477b0fc0cd" + "1c") as `0x${string}`;
const DATA = ("0x" +
  "0000000000000000000000000000000000000000000000000000000000000060" +
  "00000000000000000000000000000000000000000000000000000000000000a0" +
  "00000000000000000000000000000000000000000000000000000000000000e0" +
  "000000000000000000000000000000000000000000000000000000000000000a" + "54657374204576656e74".padEnd(64, "0") +
  "0000000000000000000000000000000000000000000000000000000000000004" + "74657374".padEnd(64, "0") +
  "0000000000000000000000000000000000000000000000000000000000000022" +
  "4761736c6573732064656c656761746564206174746573746174696f6e207465" +
  "7374".padEnd(64, "0")) as `0x${string}`;

describe("実テストネットの肩代わり発行の署名ベクトル", () => {
  it("proxy の EIP-712 で署名者 = attester 0x598d… を復元できる", async () => {
    expect(decodeBadgeData(DATA).eventName).toBe("Test Event");
    const signer = await recoverProxyAttestSigner(
      DOMAIN,
      {
        attester: "0x598d7dF0dD3aDe8c045376755B4CDbC6Ec10B9Db",
        schema: "0x6fcfbd6e5d89582d2b56649925660fa75009b904b5876782711295ad48947610",
        recipient: "0x598d7dF0dD3aDe8c045376755B4CDbC6Ec10B9Db",
        expirationTime: 0n,
        revocable: true,
        refUID: ("0x" + "00".repeat(32)) as `0x${string}`,
        data: DATA,
        value: 0n,
        deadline: 1797296592n,
      },
      SIG,
    );
    expect(signer).toBe("0x598d7dF0dD3aDe8c045376755B4CDbC6Ec10B9Db");
  });
});
