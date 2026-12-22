# Phase B: 42 Chain メインネット（EVM 421018）デプロイ手順書（Runbook）

- 対象リポジトリ: `ymaxpeople/eas-42-badge-app`
- 対象ネットワーク: **42 Chain メインネット EVM 421018（native `infinite_421018-1`、単位 42）**。テストネット 421018001 と取り違えないこと。
- 状態: **準備完了・未実行**。本書の手順でメインネットへ送信したトランザクションはまだ 1 件もない。
- 署名・送信は **ユーザー本人のウォレット**で行う。開発側は秘密鍵・シードフレーズを扱わない・受け取らない・作らない。

---

## 0. 事前確認（2026-12-23 JST）

| 項目 | 結果 | 確認時刻 (JST) |
|---|---|---|
| https://42chain.org/docs | 200。「Mainnet, live `infinite_421018-1`」、EVM Chain ID 421018、RPC `evm.infinitedrive.xyz`。トップに Last updated 表記なし | 2026-12-23 07:30 |
| 下位ページ Last updated | /docs/protocol/fees, /docs/get-started/connect, /docs/build/applications いずれも **November 22, 2026**（前回 12/22 から変更なし） | 2026-12-23 07:30〜07:31 |
| /docs/fees, /docs/connect | 404（正しいパスは /docs/protocol/fees, /docs/get-started/connect） | 同上 |
| https://42chain.org/console/events | **「No events published yet.」**（告知中のアップグレード・障害なし） | 2026-12-23 07:30 |
| メインネット RPC `https://evm.infinitedrive.xyz` | chainId `0x66c9a` = **421018**、block 5,034,382、baseFeePerGas **5 gwei**、eth_gasPrice **5.625 gwei**、block gasLimit **10,000,000** | 2026-12-23 07:30 |

**デプロイ当日にもう一度**、docs / Network events / RPC の chainId を確認してから実行する。

---

## 1. 用意するもの

1. **メインネット専用の新規アカウント**（MetaMask 等で新規作成。普段使い・資産の多いウォレットとは分ける）
   - 推奨残高: **0.3〜0.5 42**。
     - デプロイ 6 tx の見込み: 約 **0.0507 42**（eth_gasPrice 5.625 gwei 時点）。
     - 残りはそのままリレイヤー運転資金（任意）に使える。
   - **nonce 0（一度も送信していない）新規アカウント**を推奨。CREATE アドレスが事前計算でき、リハーサル結果と照合できる（スクリプトは nonce 0 以外だと停止する。承知のうえで続ける場合のみ `PHASE_B_ALLOW_NONZERO_NONCE=true`）。
   - スマートコントラクトウォレット（code あり）は不可。
2. アドレス（公開情報）だけを控える。**秘密鍵・シードは誰にも渡さない・ファイルやチャットに貼らない。**
3. 手元の PC に Foundry（forge 1.8.5 で検証）と Node.js 20+。

---

## 2. デプロイする 6 トランザクションとガス実測

順番は固定（同じアカウントから nonce 0→5）。

| # | 内容 | gasUsed（実測） | 費用 @5.625 gwei | 費用 @5 gwei |
|---|---|---|---|---|
| 1 | `SchemaRegistry` デプロイ | 641,922 | 0.00361081125 42 | 0.0032096100 42 |
| 2 | `EAS(schemaRegistry)` デプロイ | 4,157,563 | 0.023386291875 42 | 0.0207878150 42 |
| 3 | `EIP712Proxy(eas, "EIP712Proxy")` デプロイ | 2,292,775 | 0.012896859375 42 | 0.0114638750 42 |
| 4 | イベントバッジスキーマ登録 `string eventName,string category,string description`（resolver なし, revocable=true） | 139,395 | 0.000784096875 42 | 0.0006969750 42 |
| 5 | サポーターバッジスキーマ登録 `uint8 tier,uint256 amountWei,uint32 donationCount,uint256 cumulativeWei`（resolver なし, revocable=false） | 142,438 | 0.00080121375 42 | 0.0007121900 42 |
| 6 | `OwnerlessDonationRelayPool` デプロイ | 1,646,990 | 0.00926431875 42 | 0.0082349500 42 |
| | **合計** | **9,021,083** | **0.050743591875 42** | **0.0451054150 42** |

- gasUsed は、メインネットをフォークしたローカル anvil（chainId 421018）に同じスクリプトを実行して得た receipt の値。テストネットの過去実測（#1〜#4）とも一致。
- 1 件ごとの gas はブロック上限 10,000,000 未満。
- ウォレットが提示する手数料上限（maxFeePerGas）は eth_gasPrice より高く設定されることがある。forge のメインネット dry-run では maxFee 12.35 gwei が提示され、その場合の上限見積もりは合計約 0.1452 42（gasLimit 合計 11,758,033 ベース）。実際の支払いは使用ガス × 実効ガス価格で、差額は戻る。残高 0.3 42 以上あれば十分。

### デプロイされる設定（承認済みパラメータ）

| 項目 | 値 |
|---|---|
| minDonation | 0.01 42 |
| tier しきい値 | Tier1 ≥ 0.01 / Tier2 ≥ 0.1 / Tier3 ≥ 1 42 |
| maxGasPrice / baseFeeMultiplier | 20 gwei / 2 |
| maxReimbursementPerTx | 0.02 42 |
| dailyBudget | 0.05 42 / 日 |
| maxDeadlineWindow | 3,600 秒（1 時間） |
| maxDataBytes | 1,024 bytes |

プールは owner / withdraw / upgrade を持たない。デプロイ後、デプロイしたアカウントにも特別な権限は残らない。

### スキーマ UID（事前に確定している値）

EAS のスキーマ UID は内容から決まるため、メインネットでもテストネットと同じ値になる。

- イベントバッジ: `0x6fcfbd6e5d89582d2b56649925660fa75009b904b5876782711295ad48947610`
- サポーターバッジ: `0x01fbd1808750e06c57e9b6aee087e2c08bc065c716e71e27e4ae1e703ad76b82`

---

## 3. 事前リハーサル（読み取りのみ・送信なし）

リポジトリ直下から:

```bash
cd contracts
forge build
# メインネットに対する dry-run（--broadcast を付けない = 送信しない）
forge script script/DeployMainnet.s.sol:DeployMainnet \
  --rpc-url https://evm.infinitedrive.xyz \
  --sender <デプロイ用アカウントのアドレス>
```

- `--sender` にはアドレスだけを渡す。秘密鍵は不要。
- 出力の `deployer nonce before: 0`、6 つのアドレス、2 つのスキーマ UID、`All post-deploy checks passed.` を確認する。
- nonce 0 のアカウントなら、表示される 4 アドレスは本番で実際に作られるアドレスと一致する（CREATE は送信者と nonce で決まる）。
- スクリプトの安全装置:
  - chainId が 421018 以外なら停止（リハーサル用に `PHASE_B_ALLOW_CHAIN_ID=<id>` を明示した場合のみ続行）。
  - `--broadcast` 時は `PHASE_B_EXPECTED_DEPLOYER=<署名アカウントのアドレス>` が必須で、`--sender` と一致しなければ停止。
  - デプロイ後の検証（bytecode、EAS→Registry、Proxy→EAS、EIP-712 ドメイン、スキーマ内容と revocable、Pool の全 immutable、CREATE アドレス）に 1 つでも不一致があれば revert。

---

## 4. 本番デプロイ（ユーザー本人が署名）

> **ここから先はメインネットへの送信です。実行前にユーザーの明示的な了承を得ること。**

### 方法 A: Foundry CLI ＋ ハードウェアウォレット（推奨）

Ledger:

```bash
cd contracts
PHASE_B_EXPECTED_DEPLOYER=<デプロイ用アカウントのアドレス> \
forge script script/DeployMainnet.s.sol:DeployMainnet \
  --rpc-url https://evm.infinitedrive.xyz \
  --sender <デプロイ用アカウントのアドレス> \
  --ledger --slow --broadcast
```

Trezor の場合は `--ledger` を `--trezor` に置き換える。

- `--slow` で 1 件ずつ確定を待ってから次を送る（nonce 順を保証）。
- ハードウェアウォレットの画面に出る宛先・データ・chainId 421018 を確認して承認する（6 回）。

### 方法 A': ハードウェアウォレットがない場合

- `--interactive` は端末で秘密鍵の入力を求める方式。**画面共有中や履歴が残る環境では使わない**。使う場合も自分の PC の端末にだけ入力し、ファイルには保存しない。
- 暗号化 keystore（`cast wallet import <名前> --interactive` で作成）を `--account <名前>` で使う方法もある。

### 方法 B: ブラウザの MetaMask で操作したい場合

CLI を使わず MetaMask 上でクリックして進めたい場合は、**ローカルだけで動くデプロイ用ページ**（127.0.0.1 でのみ配信、6 つのトランザクションを順番に MetaMask へ提示し、各 tx の確定後に次を出す）を次の作業として用意できる。希望があれば知らせてほしい。

### 途中で失敗した場合

- `--slow` のため、失敗した tx より前は確定済み、それ以降は未送信になる。
- `contracts/broadcast/DeployMainnet.s.sol/421018/run-latest.json` で送信済み tx を確認する。
- 同じアカウントで最初から再実行すると nonce が進んでいるためアドレスが変わる。再実行前に状況を共有して判断する（スクリプトは nonce 0 以外を停止させる）。

---

## 5. デプロイ後の検証（読み取り専用）

スクリプト出力の「Verifier command」をそのまま使うか、次を実行する（リポジトリ直下）:

```bash
npx tsx scripts/verify-mainnet-deploy.ts \
  --registry <SchemaRegistry> --eas <EAS> --proxy <EIP712Proxy> --pool <OwnerlessDonationRelayPool> \
  --event-schema <eventSchemaUid> --supporter-schema <supporterSchemaUid>
```

JSON ファイルでも指定できる（`--file mainnet-deploy.json`、キー名は `SchemaRegistry` / `EAS` / `EIP712Proxy` / `OwnerlessDonationRelayPool` / `eventSchemaUid` / `supporterSchemaUid`）。

確認内容（すべて eth_call 等の読み取り。送信なし）:

- chainId = 421018
- 4 コントラクトの bytecode が空でないこと、ローカルビルド成果物と一致すること（immutable 部分を除く）
- `EAS.getSchemaRegistry()` = SchemaRegistry、`EIP712Proxy.getEAS()` = EAS
- EIP712Proxy のドメイン: name `EIP712Proxy`、version `1.4.0`、chainId 421018、verifyingContract = Proxy
- 2 スキーマが登録済みで、文字列・resolver なし・revocable（true / false）・UID が期待値どおり
- Pool の immutable: eas, eip712Proxy, badgeSchemaUid, supporterSchemaUid, minDonation, tier2/3, maxGasPrice, baseFeeMultiplier, maxReimbursementPerTx, dailyBudget, maxDeadlineWindow, maxDataBytes
- Pool への直接送金（calldata なし／あり）が `DirectTransferNotAllowed` で revert すること

`結果: ALL PASS` なら成功。最後に **Phase C 設定用サマリー**が出力されるので保存する。

検証ツールの動作確認（2026-12-23）: メインネット fork 上のリハーサル結果、および Phase A のテストネット実デプロイ（`--expect-chain-id 421018001`）に対して、いずれも 41/41 PASS。

任意: エクスプローラー https://scan.infinitedrive.xyz で 4 コントラクトのソースコード検証（Blockscout）。

---

## 6. Phase C への引き継ぎチェックリスト

- [ ] 6 tx すべての tx hash と receipt（status 成功、gasUsed）を記録
- [ ] 検証 CLI が ALL PASS
- [ ] Phase C 設定用サマリー（4 アドレス・2 UID）を保存
- [ ] エクスプローラーでアドレスと tx を確認
- [ ] アプリのメインネット設定（chainId 421018、単位 42、メインネット用の表示）へ反映（Phase C、push・公開はユーザー確認後）

---

## 7. デプロイ後のリレイヤー運用（任意）

- 「寄付プール無料枠」（ユーザーは署名だけ、ガス代はプールが払い戻し）を動かす場合のみ、リレイヤーが必要。全員が自己負担で直接発行する運用なら不要。
- リレイヤーはパーミッションレスで、特別な権限はない。立て替えたガス代は同じ tx 内でプールから払い戻される（実費以下）。
- リレイヤー用アカウントは少額だけ入れた専用アカウントにし、秘密鍵はリレイヤーを動かす環境でのみ管理する（開発側は鍵を扱わない）。
- 既存の `scripts/relay.ts` のプール対応は Phase C 以降で整備する。

---

## 8. 関連ファイル

| ファイル | 内容 |
|---|---|
| `contracts/script/DeployMainnet.s.sol` | 6 tx デプロイスクリプト（事前・事後検証つき） |
| `scripts/verify-mainnet-deploy.ts` / `scripts/verifyMainnetDeployCore.ts` | 読み取り専用の検証 CLI とロジック |
| `tests/verify-mainnet-deploy.test.ts` | 検証ロジックの単体テスト（モック RPC） |
