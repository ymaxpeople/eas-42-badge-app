# OwnerlessDonationRelayPool（Phase A: ローカル実装・検証）

所有者なし・変更不可の寄付＆ガス代補助プール。テストネット／メインネットへは未デプロイ。

## ビルド・テスト
```bash
cd contracts
forge build
forge test -vv
```
依存（vendored, MIT）: forge-std, OpenZeppelin Contracts 5.3.0, ethereum-attestation-service/eas-contracts (e6e9702)。
コンパイラ設定は EAS デプロイ資材と同じ solc 0.8.29 / paris / optimizer 1,000,000 runs。

## ローカル anvil E2E ガス計測
```bash
anvil --port 18666 --gas-limit 10000000 --block-base-fee-per-gas 5000000000 &
cd contracts && ../node_modules/.bin/tsx script/e2e-measure.ts
```
anvil 既定の公開テスト鍵のみ使用。各 tx 前に `anvil_setNextBlockBaseFeePerGas` で basefee を 5 gwei に固定する。
直近の結果: `script/e2e-measure-result.txt`。

## 払い戻しガス見積もり
`gas = 21000 + calldata gas + CALL_OVERHEAD_GAS(5300) + (gasStart - gasleft) + POST_MEASUREMENT_GAS(11000)`
実費を超えないよう控えめに設定（リレイヤーの利益を出さない）。
