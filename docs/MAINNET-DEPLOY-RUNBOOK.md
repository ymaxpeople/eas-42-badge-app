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
     - デプロイ 8 tx の見込み: 約 **0.0559 42**（eth_gasPrice 5.625 gwei 時点）。
     - 残りはそのままリレイヤー運転資金（任意）に使える。
   - **nonce 0（一度も送信していない）新規アカウント**を推奨。CREATE アドレスが事前計算でき、リハーサル結果と照合できる（スクリプトは nonce 0 以外だと停止する。承知のうえで続ける場合のみ `PHASE_B_ALLOW_NONZERO_NONCE=true`）。
   - スマートコントラクトウォレット（code あり）は不可。
2. アドレス（公開情報）だけを控える。**秘密鍵・シードは誰にも渡さない・ファイルやチャットに貼らない。**
3. 手元の PC に Foundry（forge 1.8.5 で検証）と Node.js 20+。

---

## 2. デプロイする 8 トランザクションとガス実測

順番は固定（同じアカウントから nonce 0→7）。#7・#8 は Gas FISH 送金連動バッジ（PR #14）の追加分。

| # | 内容 | gasUsed（実測） | 費用 @5.625 gwei | 費用 @5 gwei |
|---|---|---|---|---|
| 1 | `SchemaRegistry` デプロイ | 641,922 | 0.00361081125 42 | 0.0032096100 42 |
| 2 | `EAS(schemaRegistry)` デプロイ | 4,157,563 | 0.023386291875 42 | 0.0207878150 42 |
| 3 | `EIP712Proxy(eas, "EIP712Proxy")` デプロイ | 2,292,775 | 0.012896859375 42 | 0.0114638750 42 |
| 4 | イベントバッジスキーマ登録 `string eventName,string category,string description`（resolver なし, revocable=true） | 139,395 | 0.000784096875 42 | 0.0006969750 42 |
| 5 | サポーターバッジスキーマ登録 `uint8 tier,uint256 amountWei,uint32 donationCount,uint256 cumulativeWei`（resolver なし, revocable=false） | 142,438 | 0.00080121375 42 | 0.0007121900 42 |
| 6 | `OwnerlessDonationRelayPool` デプロイ | 1,658,510 | 0.00932911875 42 | 0.0082925500 42 |
| 7 | Gas FISH 連動バッジスキーマ登録 `uint8 targetId,uint256 amountWei,uint32 contributionCount,uint256 cumulativeWei`（resolver なし, revocable=false） | 142,540 | 0.0008017875 42 | 0.0007127000 42 |
| 8 | `OwnerlessGasFishRelay` デプロイ（Burns and distributions / Internal operations の公式メインネット宛先, 最低 0.1 42） | 757,225 | 0.004259390625 42 | 0.0037861250 42 |
| | **合計** | **9,932,368** | **0.0558695700 42** | **0.0496618400 42** |

- gasUsed は、メインネットをフォークしたローカル anvil（chainId 421018）上でローカル MetaMask デプロイ UI のブラウザ E2E（`npm run test:deploy-ui-e2e`）が送った 8 tx の receipt の値（2026-12-23 16:51 JST 実測、監査 H-01 / M-02 修正後）。#6 は修正前の 1,646,990 gas から +11,520 gas。#1〜#5 は従来の実測と一致し、#7 はテストネット実デプロイ時のスキーマ登録（142,540 gas）と一致。
- 1 件ごとの gas はブロック上限 10,000,000 未満。
- ウォレットが提示する手数料上限（maxFeePerGas）は eth_gasPrice より高く設定されることがある。実際の支払いは使用ガス × 実効ガス価格で、差額は戻る。残高 0.3 42 以上あれば十分。

### デプロイされる設定（承認済みパラメータ）

| 項目 | 値 |
|---|---|
| minDonation | 0.01 42 |
| tier しきい値 | Tier1 ≥ 0.01 / Tier2 ≥ 0.1 / Tier3 ≥ 1 42 |
| maxGasPrice / baseFeeMultiplier | 20 gwei / 2 |
| 払い戻し単価の上限（監査 M-02 修正後） | min(block.basefee + 1 gwei, maxGasPrice) 。`baseFeeMultiplier` は互換性のため保存されるが払い戻し計算には使わない |
| リレイヤー呼び出し元（監査 H-01 修正後） | EOA からの直接呼び出しのみ（`msg.sender == tx.origin`）。コントラクト経由は `OnlyEOARelayer` で拒否 |
| maxReimbursementPerTx | 0.02 42 |
| dailyBudget | 0.05 42 / 日 |
| maxDeadlineWindow | 3,600 秒（1 時間） |
| maxDataBytes | 1,024 bytes |

プールは owner / withdraw / upgrade を持たない。デプロイ後、デプロイしたアカウントにも特別な権限は残らない。

### Gas FISH 連動バッジ（#7・#8、承認済みパラメータ）

| 項目 | 値 |
|---|---|
| スキーマ | `uint8 targetId,uint256 amountWei,uint32 contributionCount,uint256 cumulativeWei`（resolver なし, revocable=false） |
| Burns and distributions（targetId 0） | `0xbfc5Dd3A9434BeD286853f03B353eaCde6d84F29` |
| Internal operations（targetId 1） | `0x7E99B2886e16F8aC32610b0C8542C01eE7872b12` |
| minAmountWei | 0.1 42（`100000000000000000` wei）・上限なし |

`OwnerlessGasFishRelay` は完全 Ownerless（owner / withdraw / pause なし）で、受け取った 42 を同じ tx 内で選択された宛先へ 100% 転送する。非公式・コミュニティ製のコントラクトであり、Gas FISH 運営とは関係しない。

### スキーマ UID（事前に確定している値）

EAS のスキーマ UID は内容から決まるため、メインネットでもテストネットと同じ値になる。

- イベントバッジ: `0x6fcfbd6e5d89582d2b56649925660fa75009b904b5876782711295ad48947610`
- サポーターバッジ: `0x01fbd1808750e06c57e9b6aee087e2c08bc065c716e71e27e4ae1e703ad76b82`
- Gas FISH 連動バッジ: `0x06a0f0520666fd69225b403b3f495e258cb8eca7ffdabed68ca14fb695b7ea41`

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
- 出力の `deployer nonce before: 0`、5 つのコントラクトアドレス、3 つのスキーマ UID、Gas FISH の 2 宛先（`0xbfc5…4F29` / `0x7E99…2b12`）、`deployer nonce before/after: 0 8`、`All post-deploy checks passed.` を確認する。
- nonce 0 のアカウントなら、表示される 5 アドレスは本番で実際に作られるアドレスと一致する（CREATE は送信者と nonce で決まる）。
- スクリプトの安全装置:
  - chainId が 421018 以外なら停止（リハーサル用に `PHASE_B_ALLOW_CHAIN_ID=<id>` を明示した場合のみ続行）。
  - `--broadcast` 時は `PHASE_B_EXPECTED_DEPLOYER=<署名アカウントのアドレス>` が必須で、`--sender` と一致しなければ停止。
  - デプロイ後の検証（bytecode、EAS→Registry、Proxy→EAS、EIP-712 ドメイン、スキーマ内容と revocable、Pool の全 immutable、Gas FISH スキーマと OwnerlessGasFishRelay の全 immutable、CREATE アドレス）に 1 つでも不一致があれば revert。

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
- ハードウェアウォレットの画面に出る宛先・データ・chainId 421018 を確認して承認する（8 回）。

### 方法 A': ハードウェアウォレットがない場合

- `--interactive` は端末で秘密鍵の入力を求める方式。**画面共有中や履歴が残る環境では使わない**。使う場合も自分の PC の端末にだけ入力し、ファイルには保存しない。
- 暗号化 keystore（`cast wallet import <名前> --interactive` で作成）を `--account <名前>` で使う方法もある。

### 方法 B: ブラウザの MetaMask でクリックして署名する（CLI 署名を使わない場合の推奨手順）

ローカル専用のデプロイ UI を使う。ページは自分の PC の `127.0.0.1` でのみ配信され、外部には公開されない。署名は MetaMask の中だけで行われ、秘密鍵・シードフレーズを入力・共有することはない。

1. `contracts/` で `forge build` を実行する（成果物が無いとページが `forge build` を案内する）。
2. リポジトリ直下で起動する:

   ```bash
   npm run deploy:mainnet-ui
   # ポートを変える場合: PORT=4300 npm run deploy:mainnet-ui
   ```

3. MetaMask 拡張機能のあるブラウザで **http://127.0.0.1:4242/** を開く。
4. 「MetaMask に接続」を押す。ネットワークが 42 Chain メインネット（421018）でなければ「42 Chain メインネットに切り替え／追加」を押す（追加時の RPC は `https://evm.infinitedrive.xyz`、エクスプローラーは `https://scan.infinitedrive.xyz`、通貨記号 42）。
5. 接続アカウント・残高・nonce を確認する。残高が 0.15 42 未満、または開始時の nonce が 0 以外なら警告が出る。
6. ステップ 1〜8 を上から順に「MetaMask で署名・送信」→ MetaMask で内容を確認して承認する。各ステップの確定後に、アドレスまたはスキーマ UID とエクスプローラーへのリンクが表示される。
   - ステップ 6 では承認済みパラメータ（最低寄付 0.01 42、1 日予算 0.05 42、Tier 0.01 / 0.1 / 1 42、期限上限 3600 秒、データ上限 1024 バイト、ガス単価上限 20 gwei、baseFee 倍率 2、1 tx 払い戻し上限 0.02 42）が画面に表示される。
   - ステップ一覧の上の「デプロイ前の確認」とステップ 8 のカードに、Gas FISH 公式メインネット 2 宛先（Burns and distributions `0xbfc5Dd3A9434BeD286853f03B353eaCde6d84F29` / Internal operations `0x7E99B2886e16F8aC32610b0C8542C01eE7872b12`）と最低 0.1 42 が表示される。
7. 8 ステップ完了後、「結果 JSON をダウンロード（mainnet-deploy-result.json）」を押し、ダウンロードしたファイルをリポジトリ直下に置いて、画面に表示される検証コマンドを実行する（「5. デプロイ後の検証」）。

   ```bash
   npx tsx scripts/verify-mainnet-deploy.ts --file mainnet-deploy-result.json
   ```

再開と復旧:

- 進捗（アドレス・スキーマ UID・tx hash・送信済みで未確定の tx）はブラウザの localStorage に保存される。再読み込みしても消えず、未確定の tx は再読み込み後に自動で確認される。
- ブラウザを変えた場合などは、各ステップの「手動で入力して再開」から、デプロイ済みアドレスまたはスキーマ UID を入力できる。アドレスにコードが無い場合や、スキーマ UID が想定値と違う場合は保存しない。
- 「進捗をリセット」で保存内容を消去できる（オンチェーンの状態は変わらない）。
- 進捗を保存したアカウントと別のアカウントを接続すると、送信ボタンが無効になる。
- 使い終わったら、起動した端末で Ctrl+C を押してサーバーを止める。

この UI は、メインネットをフォークしたローカル anvil（chainId 421018）上で、MetaMask の代わりにモックプロバイダを使ったブラウザ E2E（`npm run test:deploy-ui-e2e`）で 8 tx すべてを実行し、出力 JSON（`gasFishSchemaUid` / `OwnerlessGasFishRelay` を含む）を検証 CLI にかけて 56/56 PASS を確認済み（2026-12-23 15:18 JST）。ステップ 3 後とステップ 6 後の再読み込みで進捗が保持されることも確認。実際の MetaMask 拡張機能での操作は未確認。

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
  --event-schema <eventSchemaUid> --supporter-schema <supporterSchemaUid> \
  --gas-fish-relay <OwnerlessGasFishRelay> --gas-fish-schema <gasFishSchemaUid>
```

JSON ファイルでも指定できる（`--file mainnet-deploy.json`、キー名は `SchemaRegistry` / `EAS` / `EIP712Proxy` / `OwnerlessDonationRelayPool` / `eventSchemaUid` / `supporterSchemaUid` / `OwnerlessGasFishRelay` / `gasFishSchemaUid`）。

確認内容（すべて eth_call 等の読み取り。送信なし）:

- chainId = 421018
- 5 コントラクトの bytecode が空でないこと、ローカルビルド成果物と一致すること（immutable 部分を除く）
- `EAS.getSchemaRegistry()` = SchemaRegistry、`EIP712Proxy.getEAS()` = EAS
- EIP712Proxy のドメイン: name `EIP712Proxy`、version `1.4.0`、chainId 421018、verifyingContract = Proxy
- 3 スキーマ（イベント・サポーター・Gas FISH）が登録済みで、文字列・resolver なし・revocable（true / false / false）・UID が期待値どおり
- Pool の immutable: eas, eip712Proxy, badgeSchemaUid, supporterSchemaUid, minDonation, tier2/3, maxGasPrice, baseFeeMultiplier, maxReimbursementPerTx, dailyBudget, maxDeadlineWindow, maxDataBytes
- Gas FISH スキーマ UID が `0x06a0f052…ea41` と一致すること
- OwnerlessGasFishRelay の immutable: eas, schemaUid, burnsAddress（`0xbfc5Dd3A9434BeD286853f03B353eaCde6d84F29`）, internalAddress（`0x7E99B2886e16F8aC32610b0C8542C01eE7872b12`）, minAmountWei（0.1 42）、残高 0
- Pool および OwnerlessGasFishRelay への直接送金（calldata なし／あり）が `DirectTransferNotAllowed` で revert すること

`結果: ALL PASS` なら成功。最後に **Phase C 設定用サマリー**が出力されるので保存する。

検証ツールの動作確認（2026-12-23）: メインネット fork 上のリハーサル結果、および Phase A のテストネット実デプロイ（`--expect-chain-id 421018001`）に対して、いずれも 41/41 PASS。8 tx 構成への拡張後は、メインネット fork 上の E2E 結果に対して 56/56 PASS（2026-12-23 15:18 JST）。

任意: エクスプローラー https://scan.infinitedrive.xyz で 4 コントラクトのソースコード検証（Blockscout）。

---

## 6. Phase C への引き継ぎチェックリスト

- [ ] 8 tx すべての tx hash と receipt（status 成功、gasUsed）を記録
- [ ] 検証 CLI が ALL PASS
- [ ] Phase C 設定用サマリー（5 アドレス・3 UID）を保存
- [ ] エクスプローラーでアドレスと tx を確認
- [ ] アプリのメインネット設定（chainId 421018、単位 42、メインネット用の表示）へ反映（Phase C、push・公開はユーザー確認後）

### Phase C 実施結果（2026-12-23 JST、ローカルブランチ `feat/mainnet-phase-c`、push 前）

- [x] エクスプローラー（https://scan.infinitedrive.xyz）で 5 コントラクトのソースコードを Verify（`forge verify-contract --verifier blockscout`、solc 0.8.29 / paris / optimizer 1,000,000 runs）。5 件とも `is_verified: true`
  - SchemaRegistry: https://scan.infinitedrive.xyz/address/0xaf81bDB835bbF913C36b663B4fbE1aa9Be0Fc254
  - EAS: https://scan.infinitedrive.xyz/address/0x7db560dF15f8ceDF6D80F5d3a4F4A2A5B8068246
  - EIP712Proxy: https://scan.infinitedrive.xyz/address/0x41e788f079322b94e4906Ea6e554F943D694aBEd
  - OwnerlessDonationRelayPool: https://scan.infinitedrive.xyz/address/0x9146543cDaEf52160E023d7206551390C99b0054
  - OwnerlessGasFishRelay: https://scan.infinitedrive.xyz/address/0xba1F1eA3Fd2858c1c7A7Bc69CA2910B0F0AEEA35
  - Blockscout の詳細表示は `is_partially_verified: true`（`bytecode_hash = none` のためメタデータ照合が完全一致にならない）。デプロイ済みバイトコードは immutable 部分を除きローカルビルドと一致。
- [x] アプリの既定接続先をメインネット（chainId 421018、単位 42、`https://evm.infinitedrive.xyz`、`https://scan.infinitedrive.xyz`）へ変更。`VITE_NETWORK=testnet` でテストネット設定に戻せる
- [x] 4 言語の表示（識別帯・タイトル・単位・ネットワーク名・フッター）をメインネット向けに変更。メインネットではテストネット Faucet の案内を出さない
- [ ] push・PR・GitHub Pages 公開（ユーザー確認後）

---

## 7. デプロイ後のリレイヤー運用（任意）

- 「寄付プール無料枠」（ユーザーは署名だけ、ガス代はプールが払い戻し）を動かす場合のみ、リレイヤーが必要。全員が自己負担で直接発行する運用なら不要。
- リレイヤーはパーミッションレスで、特別な権限はない。ただし監査 H-01 修正後は EOA からの直接呼び出しのみ受け付ける（スマートコントラクトウォレットや中継コントラクト経由は `OnlyEOARelayer` で拒否）。立て替えたガス代は同じ tx 内でプールから払い戻される（実費以下）。
- リレイヤー用アカウントは少額だけ入れた専用アカウントにし、秘密鍵はリレイヤーを動かす環境でのみ管理する（開発側は鍵を扱わない）。
- 既存の `scripts/relay.ts` のプール対応は Phase C 以降で整備する。
- 運用上の前提（日次予算の枯渇グリーフィング、EOA 限定リレイヤー、`baseFeeMultiplier`、calldata ガスの前提など）は README の「寄付プール・Gas FISH リレイの運用上の前提」にまとめている。デプロイ済みコントラクトは変更しない。

---

## 8. 関連ファイル

| ファイル | 内容 |
|---|---|
| `contracts/script/DeployMainnet.s.sol` | 8 tx デプロイスクリプト（事前・事後検証つき） |
| `scripts/verify-mainnet-deploy.ts` / `scripts/verifyMainnetDeployCore.ts` | 読み取り専用の検証 CLI とロジック |
| `tests/verify-mainnet-deploy.test.ts` | 検証ロジックの単体テスト（モック RPC） |
| `tools/mainnet-deploy/` | ローカル専用 MetaMask デプロイ UI（`server.ts`、`public/`、`deployPlan.ts`、`artifactLoader.ts`、フォーク E2E `e2e-anvil-fork.ts`）。本番ビルドには含まれない |
| `tests/mainnet-deploy-ui.test.ts` | デプロイ UI の計画・成果物読み込み・結果 JSON の単体テスト |
