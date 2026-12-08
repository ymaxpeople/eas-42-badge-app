import type { Address, Hex, PublicClient } from "viem";
import { EIP712_PROXY_ADDRESS } from "./chain";
import { proxyAbi } from "./abi";
import { computeProxyAttestTypeHash, type ProxyDomain } from "./eip712";

export type ProxyDomainCheck = {
  domain: ProxyDomain;
  onchainDomainSeparator: Hex;
  onchainAttestTypeHash: Hex;
  localAttestTypeHash: Hex;
  typeHashMatches: boolean;
};

/** EIP712Proxy の EIP-712 ドメイン（name / version / chainId / verifyingContract）をオンチェーンから読む。 */
export async function readProxyDomain(
  client: PublicClient,
  proxy: Address = EIP712_PROXY_ADDRESS,
): Promise<ProxyDomainCheck> {
  const [[, name, version, chainId, verifyingContract], sep, typeHash] = await Promise.all([
    client.readContract({ address: proxy, abi: proxyAbi, functionName: "eip712Domain" }),
    client.readContract({ address: proxy, abi: proxyAbi, functionName: "getDomainSeparator" }),
    client.readContract({ address: proxy, abi: proxyAbi, functionName: "getAttestTypeHash" }),
  ]);
  const local = computeProxyAttestTypeHash();
  return {
    domain: {
      name,
      version,
      chainId: Number(chainId),
      verifyingContract,
    },
    onchainDomainSeparator: sep,
    onchainAttestTypeHash: typeHash,
    localAttestTypeHash: local,
    typeHashMatches: local.toLowerCase() === typeHash.toLowerCase(),
  };
}
