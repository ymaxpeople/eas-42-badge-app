/**
 * ヘッドレスブラウザ内の「モックウォレット」を Node 側の鍵に橋渡しする。
 * ブラウザ側は EIP-1193（eth_requestAccounts / eth_signTypedData_v4 / eth_sendTransaction など）を話し、
 * 署名と送信は Node 側で行う。アプリ本体は本物のウォレットと同じ経路（window.ethereum）を通る。
 *
 * 安全策:
 *  - 送信先は EAS / EIP712Proxy のみ、value は 0 のみ許可（それ以外は拒否）
 *  - ローカル以外の RPC への送信は CONFIRM_REAL_BROADCAST=USER_APPROVED が必須
 *  - 送信前に eth_call でシミュレーション、nonce は pending から取り直し、ガス価格はその場で取得
 *  - 鍵の中身は出力しない
 */
import {
  createPublicClient,
  createWalletClient,
  formatEther,
  http,
  type Address,
  type Hex,
  type LocalAccount,
} from "viem";
import type { Page } from "puppeteer-core";
import { TESTNET_EAS_ADDRESS, TESTNET_EIP712_PROXY_ADDRESS, TESTNET_CHAIN_ID, testnetChain } from "../src/chain";
import { MAX_FEE_TEST42, isLocalRpc } from "./relayCore";

export type SentTx = { label: string; from: Address; to: Address; hash: Hex; gasUsed: bigint; feeWei: bigint; blockNumber: bigint };

const MOCK_WALLET_SRC = (addr: string, chainHex: string) => `
(() => {
  const addr = ${JSON.stringify(addr)};
  const listeners = {};
  window.ethereum = {
    isMetaMask: true,
    request: async ({ method, params }) => {
      if (method === "eth_requestAccounts" || method === "eth_accounts") return [addr];
      if (method === "eth_chainId") return ${JSON.stringify(chainHex)};
      if (method === "net_version") return "421018001";
      if (method === "wallet_switchEthereumChain" || method === "wallet_addEthereumChain") return null;
      if (method === "eth_signTypedData_v4") return window.__nodeSignTyped(String(params && params[1]));
      if (method === "eth_sendTransaction") return window.__nodeSendTx(params && params[0]);
      const e = new Error("mock wallet: unsupported " + method); e.code = 4200; throw e;
    },
    on: (ev, fn) => { (listeners[ev] = listeners[ev] || []).push(fn); },
    removeListener: (ev, fn) => { listeners[ev] = (listeners[ev] || []).filter((x) => x !== fn); },
  };
})();
`;

/** 表示言語を localStorage で固定する（ブラウザの言語に依らず既存の日本語アサーションを保つ。UI_LANG=en|es で切り替え可）。 */
export async function setUiLang(page: Page, lang: string = process.env.UI_LANG ?? "ja"): Promise<void> {
  if (!lang) return; // 空文字なら固定しない
  await page.evaluateOnNewDocument(`try{localStorage.setItem("eas42.lang",${JSON.stringify(lang)})}catch(e){}`);
}

export async function installWallet(
  page: Page,
  opts: { account: LocalAccount; rpcUrl: string; labelFor: () => string; onSent: (tx: SentTx) => void; walletChainHex?: string },
) {
  const { account, rpcUrl } = opts;
  const client = createPublicClient({ chain: testnetChain, transport: http(rpcUrl) });
  const wallet = createWalletClient({ account, chain: testnetChain, transport: http(rpcUrl) });

  await page.exposeFunction("__nodeSignTyped", async (json: string) => {
    const td = JSON.parse(json) as {
      types: Record<string, { name: string; type: string }[]>;
      domain: Record<string, unknown>;
      primaryType: string;
      message: Record<string, unknown>;
    };
    const { EIP712Domain: _d, ...types } = td.types;
    const message: Record<string, unknown> = { ...td.message };
    for (const f of types[td.primaryType] ?? []) {
      if (f.type.startsWith("uint") && message[f.name] !== undefined) message[f.name] = BigInt(message[f.name] as string);
    }
    const args = {
      domain: td.domain,
      types,
      primaryType: td.primaryType,
      message,
    };
    return account.signTypedData(args as never);
  });

  await page.exposeFunction("__nodeSendTx", async (t: { from?: Address; to: Address; data: Hex; value?: Hex }) => {
    if (!isLocalRpc(rpcUrl) && process.env.CONFIRM_REAL_BROADCAST !== "USER_APPROVED") {
      throw new Error("REFUSING: CONFIRM_REAL_BROADCAST=USER_APPROVED が必要です");
    }
    if ((await client.getChainId()) !== TESTNET_CHAIN_ID) throw new Error("chainId が想定と異なります");
    if (t.from && t.from.toLowerCase() !== account.address.toLowerCase()) throw new Error("from が接続アカウントと異なります");
    const to = t.to.toLowerCase();
    if (to !== TESTNET_EAS_ADDRESS.toLowerCase() && to !== TESTNET_EIP712_PROXY_ADDRESS.toLowerCase()) throw new Error(`許可されていない送信先: ${t.to}`);
    if (t.value && BigInt(t.value) !== 0n) throw new Error("value は 0 のみ許可されています");
    // 1) シミュレーション（revert するなら送らない）
    await client.call({ account: account.address, to: t.to, data: t.data });
    // 2) ガスとガス価格、nonce はその場で取得
    const gasPrice = await client.getGasPrice();
    const gas = (await client.estimateGas({ account: account.address, to: t.to, data: t.data })) * 12n / 10n;
    if (Number(formatEther(gas * gasPrice)) > MAX_FEE_TEST42) throw new Error("想定ガス代が上限を超えています");
    const nonce = await client.getTransactionCount({ address: account.address, blockTag: "pending" });
    const hash = await wallet.sendTransaction({ to: t.to, data: t.data, value: 0n, type: "legacy", gasPrice, gas, nonce });
    const rc = await client.waitForTransactionReceipt({ hash });
    opts.onSent({
      label: opts.labelFor(),
      from: account.address,
      to: t.to,
      hash,
      gasUsed: rc.gasUsed,
      feeWei: rc.gasUsed * rc.effectiveGasPrice,
      blockNumber: rc.blockNumber,
    });
    if (rc.status !== "success") throw new Error(`tx failed: ${hash}`);
    return hash;
  });

  await setUiLang(page);
  await page.evaluateOnNewDocument(MOCK_WALLET_SRC(account.address, opts.walletChainHex ?? "0x19183991"));
}
