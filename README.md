# 42 EAS バッジ — 発行・閲覧（テストネット専用・ローカル最小アプリ）

Infinite Drive（42 Chain）**テストネット**（EVM chainId `421018001`）にデプロイ済みの
[EAS（Ethereum Attestation Service）](https://github.com/ethereum-attestation-service/eas-contracts)
で、イベント参加バッジ（アテステーション）を **発行** し、アドレスごとに **閲覧** する Vite + TypeScript + viem の小さな Web アプリです。

- ローカルで動かす用途のみ。**GitHub への公開・デプロイはしていません**。メインネットには接続しません。
- 秘密鍵・シークレットはリポジトリに含みません（`.gitignore` 済み）。

## 接続先（出典: `/workspace/eas-42/deploy-out/testnet/addresses.json`、eas-contracts `e6e9702`, Semver 1.4.0）

| 項目 | 値 |
|---|---|
| RPC | `https://evm-rpc-testnet.infinitedrive.xyz` |
| Explorer | https://testnet-scan.infinitedrive.xyz（Blockscout v9） |
| ネイティブトークン | TEST42 |
| SchemaRegistry | `0xc0Cf33a5514D45aE46729bEdD4edcB3ad97972CC` |
| EAS | `0xc1e5e6d5d7A9eF0B3534847b701102A6Bd5a5305` |
| EIP712Proxy | `0x691925696765C41057D7f64e2b165B6109f79D8E`（EIP-712 ドメイン: name `EIP712Proxy` / version `1.4.0`） |
| バッジスキーマ UID | `0x6fcfbd6e5d89582d2b56649925660fa75009b904b5876782711295ad48947610` |
| スキーマ文字列 | `string eventName,string category,string description`（`SchemaRegistry.getSchema` で起動時・発行時に毎回照合） |

## 起動方法

```bash
cd /workspace/eas-42-badge-app
npm install          # 初回のみ
npm run dev          # 開発サーバー → http://127.0.0.1:5180/
# もしくは
npm run build && npm run preview   # → http://127.0.0.1:4180/
```

ブラウザに MetaMask など EIP-1193 対応ウォレットが必要です（アプリが「テストネットを追加／切替」を自動で要求します）。
TEST42 は公式ドキュメント外のコミュニティ Faucet（https://testnet-faucet.xenia88.xyz/）などで入手できます。

## 画面

### 1. バッジ発行（`#/issue`）

入力: イベント名 / カテゴリ / 説明 / 受取アドレス。

> ⚠️ **入力内容（イベント名・カテゴリ・説明・受取アドレス）はブロックチェーン上に公開され、誰でも読めます。個人情報（氏名・メール・電話番号など）は入れないでください。**（画面にも警告を表示しています）

- **モード A: 直接発行** … 接続中のウォレットが `EAS.attest` を送信（ガス代は発行者負担）。発行前に `simulateContract` で事前確認。
- **モード B: 署名のみ（ガス代肩代わり）** … ウォレットの `eth_signTypedData_v4` で EIP712Proxy 用の `Attest` 型に署名するだけで、トランザクションは送りません。
  署名済みペイロード（JSON）が出力されるので、**コピー／ダウンロード**してリレイヤーに渡します。
  - EIP-712 ドメイン（name / version）は **proxy からオンチェーンで読み取り**（`eip712Domain()`）、`getAttestTypeHash()` がソースの typehash と一致することも確認します。
  - `deadline` は現在ブロック時刻 + 1/3/7 日（選択）。期限切れの署名は proxy が拒否します。
  - EIP712Proxy に nonce はありません。署名の再利用は proxy が署名バイト列を記録して防ぎます（`UsedSignature`）。
  - **注意**: 肩代わり発行では EAS 上の `attester` は **proxy アドレス**になります。本当の発行者は `proxy.getAttester(uid)` です（閲覧画面はこれを表示します）。

### 2. バッジ閲覧（`#/view`）

アドレスを入力すると、そのアドレスが **recipient** のバッジスキーマのアテステーションを一覧します。
デコード済みフィールド、発行者、発行/取消日時、有効/取消済/期限切れ、UID、発行 tx への explorer リンクを表示します。

- ログ取得: まず Blockscout API（`module=logs&action=getLogs`、topic0=`Attested`, topic1=recipient, topic3=スキーマ UID）。失敗時は RPC の `eth_getLogs` に自動フォールバック。
  RPC は 1 回あたり最大 10000 ブロックの制限があるため、EAS のデプロイブロック（4,996,434）から **10000 ブロックずつ分割**して取得します。
- 状態（取消・期限）は各 UID を `EAS.getAttestation` で読み直して判定（ログだけには頼りません）。

## 署名済みペイロードを送信するリレイヤー（Node スクリプト）

```bash
# 鍵ファイル: 32 バイトの秘密鍵(16進)だけを書いたテキストファイル。リポジトリの外に置くこと（例: /home/box/secrets/relayer.key, chmod 600）
RELAYER_KEY_FILE=/home/box/secrets/relayer.key npm run relay -- payload.json --dry-run   # 検証のみ（送信しない）
RELAYER_KEY_FILE=/home/box/secrets/relayer.key CONFIRM_REAL_BROADCAST=USER_APPROVED npm run relay -- payload.json
```

- 鍵は **環境変数 `RELAYER_KEY_FILE` が指すファイル**から読みます（コード・引数・ログには出しません。`*.key` / `secrets/` / `payload*.json` は `.gitignore` 済み）。
- 送信前に必ず検証します（読み取りのみ）: chainId、proxy アドレス、ドメイン（name/version/セパレータをオンチェーンと照合）、スキーマ UID、deadline、署名者 = `message.attester`、データがスキーマでデコードできること。1 つでも NG なら送信しません。
- **ローカル（127.0.0.1 / localhost）以外の RPC へは、`CONFIRM_REAL_BROADCAST=USER_APPROVED` がないと送信しません。** 既定の RPC はテストネットなので、実テストネットに送るには必ずユーザーの承認が必要です。
- 出力: tx ハッシュ、アテステーション UID、発行者（`proxy.getAttester`）、受取、リレイヤーのアドレス、ガス代。
- `RPC_URL` で RPC を変更できます（例: anvil フォーク `http://127.0.0.1:8545`）。

## テスト

```bash
npm test             # 単体テスト（エンコード / EIP-712 / 署名ベクトル）。ネットワーク不要
npm run test:live    # 実テストネットへの読み取り専用テスト（送信なし）
npm run test:fork    # anvil で 42 テストネットをフォークして直接発行・肩代わり発行 E2E（要 foundry の anvil。実チェーンには送らない）
npm run build        # 型チェック + ビルド
npm run shot         # スクリーンショット（puppeteer-core + /usr/bin/google-chrome。発行画面は anvil フォーク :18548 を使用）
```

`npm run shot` の発行画面は、`anvil --fork-url https://evm-rpc-testnet.infinitedrive.xyz --port 18548` を起動し、
`anvil_setBalance` で anvil の公開テスト用アカウント #1（`0x7099…79C8`）に残高を入れてから実行します（実テストネットには何も送りません）。

## 構成

```
src/chain.ts       テストネット設定・アドレス・スキーマ
src/schema.ts      スキーマ文字列の解析/検証、abi.encode(string,string,string)
src/eip712.ts      EIP712Proxy の Attest 型付きデータ、署名分解、ペイロード JSON
src/proxyDomain.ts proxy のドメイン/typehash をオンチェーンから読む
src/badges.ts      Blockscout / RPC(分割) でログ取得、getAttestation で状態確認
src/wallet.ts      ウォレット接続・ネットワーク追加/切替（42-lp-manager と同じパターン）
src/main.ts        UI（発行 / 閲覧）
scripts/relay.ts   リレイヤー CLI（relayCore.ts に検証・送信ロジック）
tests/             単体 / 実テストネット読み取り / anvil フォーク E2E
```

## 制限・注意

- バッジの失効（revoke）や multi-attest、resolver 付きスキーマ（`value` ≠ 0）は未対応です。`expirationTime` は 0（無期限）、`revocable=true` 固定。
- Blockscout には EAS のアテステーション専用ページがないため、発行 tx と各アドレスへのリンクを表示します。
- 肩代わり発行の `attester` は EAS 上では proxy になるため、EAS 公式 UI（easscan）など proxy を知らないツールでは発行者が proxy に見えます。
- Blockscout の検証は現在 *partially verified*（メタデータ照合が完全一致でない）状態です。アプリの動作には影響しません。
- アプリ内の Blockscout API は CORS が許可されています（`access-control-allow-origin: *`）。将来 API が制限された場合は RPC に自動フォールバックします（速度は落ちます）。
- 発行画面は実際のウォレットで未検証です（MetaMask 等での実操作は未実施。モックウォレット + anvil フォークでの動作確認まで）。
