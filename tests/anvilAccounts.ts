/**
 * anvil のデフォルト mnemonic（世界中で公開されているテスト専用の値）から、テスト用アカウントを導出する。
 * 秘密鍵リテラルをソースに直接書かないためのヘルパー。実資金のある鍵ではない。
 */
import { mnemonicToAccount } from "viem/accounts";

export const ANVIL_MNEMONIC = "test test test test test test test test test test test junk";

export function anvilAccount(index: number) {
  return mnemonicToAccount(ANVIL_MNEMONIC, { addressIndex: index });
}
