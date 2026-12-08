import { createWalletClient, custom, type Address, type WalletClient } from "viem";
import { TESTNET_CHAIN_ID, TESTNET_CHAIN_ID_HEX, testnetChain, walletAddChainParams } from "./chain";

export type EthereumProvider = {
  request: (args: { method: string; params?: unknown[] }) => Promise<unknown>;
  on?: (event: string, listener: (...args: unknown[]) => void) => void;
  removeListener?: (event: string, listener: (...args: unknown[]) => void) => void;
};

declare global {
  interface Window {
    ethereum?: EthereumProvider;
  }
}

export function getProvider(): EthereumProvider | null {
  return window.ethereum ?? null;
}

export async function connectWallet(): Promise<{
  address: Address;
  walletClient: WalletClient;
  provider: EthereumProvider;
}> {
  const provider = getProvider();
  if (!provider) {
    throw new Error("ウォレットが見つかりません。MetaMask などの EIP-1193 対応ウォレットをインストールしてください。");
  }
  const accounts = (await provider.request({ method: "eth_requestAccounts" })) as string[];
  if (!accounts?.length) throw new Error("アカウントが拒否されました。");
  await ensureChain(provider);
  const walletClient = walletClientFor(provider, accounts[0] as Address);
  return { address: accounts[0] as Address, walletClient, provider };
}

export function walletClientFor(provider: EthereumProvider, address: Address): WalletClient {
  return createWalletClient({
    account: address,
    chain: testnetChain,
    transport: custom(provider),
  });
}

export async function ensureChain(provider: EthereumProvider): Promise<void> {
  const chainId = (await provider.request({ method: "eth_chainId" })) as string;
  if (Number.parseInt(chainId, 16) === TESTNET_CHAIN_ID) return;
  try {
    await provider.request({
      method: "wallet_switchEthereumChain",
      params: [{ chainId: TESTNET_CHAIN_ID_HEX }],
    });
  } catch (err: unknown) {
    const code = (err as { code?: number })?.code;
    if (code === 4902 || code === -32603) {
      await provider.request({
        method: "wallet_addEthereumChain",
        params: [walletAddChainParams],
      });
      return;
    }
    throw new Error(`Infinite Drive テストネット（chainId ${TESTNET_CHAIN_ID}）への切り替えに失敗しました。ウォレットでチェーンを追加してください。`);
  }
}

export async function currentChainId(provider: EthereumProvider): Promise<number> {
  const chainId = (await provider.request({ method: "eth_chainId" })) as string;
  return Number.parseInt(chainId, 16);
}

export function watchWallet(
  provider: EthereumProvider,
  handlers: { accounts?: (accounts: string[]) => void; chain?: (chainIdHex: string) => void },
): () => void {
  const onAcc = (...args: unknown[]) => handlers.accounts?.(args[0] as string[]);
  const onChain = (...args: unknown[]) => handlers.chain?.(String(args[0]));
  provider.on?.("accountsChanged", onAcc);
  provider.on?.("chainChanged", onChain);
  return () => {
    provider.removeListener?.("accountsChanged", onAcc);
    provider.removeListener?.("chainChanged", onChain);
  };
}
