# 42 EAS バッジ — 発行・閲覧（42 Chain メインネット）

Infinite Drive（42 Chain）**メインネット**（EVM chainId `421018`）にデプロイ済みの
[EAS（Ethereum Attestation Service）](https://github.com/ethereum-attestation-service/eas-contracts)
で、イベント参加バッジ（アテステーション）を **発行** し、アドレスごとに **閲覧**、発行者が **取り消し**（有効期限つき発行にも対応）する Vite + TypeScript + viem の小さな Web アプリです。
寄付（サポーターバッジ）と Gas FISH 送金連動バッジにも対応しています。

- 既定の接続先は **メインネット（421018、単位 42）** です（Phase C、2026-12-23）。メインネットでの操作には実際の 42 が使われます。
- テストネット（421018001、単位 TEST42）向けにビルドする場合は `VITE_NETWORK=testnet` を指定します（下記）。
- ライセンスは [MIT](LICENSE) です。変更の提案・レビューのしかたは [CONTRIBUTING.md](CONTRIBUTING.md) を見てください。
- Pull Request と `master` への push では、GitHub Actions が `npm ci` → `npm test` → `npm run build` と、`contracts/` での `forge test`（Foundry）を実行します。
- **公開アプリ（42 Chain メインネット）**: https://ymaxpeople.github.io/eas-42-badge-app/（GitHub Pages、誰でも閲覧可・サインイン不要。`master` 更新時に GitHub Actions で自動デプロイ）
- 秘密鍵・シークレットはリポジトリに含みません（`.gitignore` 済み）。

## 接続先: 42 Chain メインネット（既定）

2026-12-23（JST）にメインネットへデプロイし、読み取り専用検証（56/56 PASS）とエクスプローラーでのソースコード Verify（Blockscout `is_verified: true`）を確認しました。
デプロイ手順は [`docs/MAINNET-DEPLOY-RUNBOOK.md`](docs/MAINNET-DEPLOY-RUNBOOK.md) を参照してください。

| 項目 | 値 |
|---|---|
| Chain ID | `421018`（ネイティブ `infinite_421018-1`） |
| RPC | `https://evm.infinitedrive.xyz` |
| Explorer | https://scan.infinitedrive.xyz（Blockscout） |
| ネイティブトークン | 42 |
| SchemaRegistry | [`0xaf81bDB835bbF913C36b663B4fbE1aa9Be0Fc254`](https://scan.infinitedrive.xyz/address/0xaf81bDB835bbF913C36b663B4fbE1aa9Be0Fc254) |
| EAS | [`0x7db560dF15f8ceDF6D80F5d3a4F4A2A5B8068246`](https://scan.infinitedrive.xyz/address/0x7db560dF15f8ceDF6D80F5d3a4F4A2A5B8068246) |
| EIP712Proxy | [`0x41e788f079322b94e4906Ea6e554F943D694aBEd`](https://scan.infinitedrive.xyz/address/0x41e788f079322b94e4906Ea6e554F943D694aBEd)（EIP-712 ドメイン: name `EIP712Proxy` / version `1.4.0`） |
| OwnerlessDonationRelayPool | [`0x9146543cDaEf52160E023d7206551390C99b0054`](https://scan.infinitedrive.xyz/address/0x9146543cDaEf52160E023d7206551390C99b0054) |
| OwnerlessGasFishRelay | [`0xba1F1eA3Fd2858c1c7A7Bc69CA2910B0F0AEEA35`](https://scan.infinitedrive.xyz/address/0xba1F1eA3Fd2858c1c7A7Bc69CA2910B0F0AEEA35) |
| イベントバッジスキーマ UID | `0x6fcfbd6e5d89582d2b56649925660fa75009b904b5876782711295ad48947610` |
| サポーターバッジスキーマ UID | `0x01fbd1808750e06c57e9b6aee087e2c08bc065c716e71e27e4ae1e703ad76b82` |
| Gas FISH 連動バッジスキーマ UID | `0x06a0f0520666fd69225b403b3f495e258cb8eca7ffdabed68ca14fb695b7ea41` |
| スキーマ文字列 | `string eventName,string category,string description`（`SchemaRegistry.getSchema` で起動時・発行時に毎回照合） |

<details><summary>テストネット（421018001）の設定（<code>VITE_NETWORK=testnet</code> のとき）</summary>

| 項目 | 値 |
|---|---|
| RPC | `https://evm-rpc-testnet.infinitedrive.xyz` |
| Explorer | https://testnet-scan.infinitedrive.xyz（Blockscout） |
| ネイティブトークン | TEST42 |
| SchemaRegistry | `0xc0Cf33a5514D45aE46729bEdD4edcB3ad97972CC` |
| EAS | `0xc1e5e6d5d7A9eF0B3534847b701102A6Bd5a5305` |
| EIP712Proxy | `0x691925696765C41057D7f64e2b165B6109f79D8E` |
| OwnerlessDonationRelayPool | `0x5629df1A14381CD5205d35989D84154Dc384EdB9` |
| OwnerlessGasFishRelay | `0x5BA14e42fd479537bf23E73Cf625FecDaae593f1` |

スキーマ UID は 3 種類ともメインネットと同じ値です。

</details>

## 起動方法

```bash
git clone https://github.com/ymaxpeople/eas-42-badge-app.git
cd eas-42-badge-app
npm install          # 初回のみ
npm run dev          # 開発サーバー → http://127.0.0.1:5180/
# もしくは
npm run build && npm run preview   # → http://127.0.0.1:4180/

# テストネット向けビルド（任意）
VITE_NETWORK=testnet npm run dev
```

ブラウザに MetaMask など EIP-1193 対応ウォレットが必要です（アプリが「42 Chain メインネットを追加／切替」を自動で要求します）。

`npm run build` の出力 `dist/` は静的ファイルで、`vite.config.ts` の `base: "./"` により GitHub Pages のサブパス（`/eas-42-badge-app/`）でもそのまま配信できます。GitHub Pages の有効化・公開はまだ行っていません。

## 画面（UI は UI デザイン提案書 `ui-proposal.md` の確定仕様に沿っています）

ヘッダー右にウォレット状態（未検出 / 未接続 / 接続中 / ネットワーク違い / 接続済み）、画面上部に「メインネット（本番）」の識別帯、
最下部に折りたたみの「技術情報」（ネットワーク・コントラクト・スキーマ・取得元）があります。

### 1. バッジを発行する（`#/issue`）

3 ステップの縦フローです: **① バッジの内容 → ② 発行の方法 → ③ 実行**。

- 入力: イベント名 / カテゴリ / 説明（任意） / 受け取る人のアドレス / **有効期限（任意）**。検証は入力欄を離れたときと実行時に行い、エラーは該当欄に出ます。
- **有効期限**: 「期限なし（既定）／1か月／3か月／1年／日時を指定」。選んだ結果を JST の文章で表示します（例: 「2027/01/08 12:36 JST に有効期限が切れます。発行後は変更できません」）。
  プリセットは**実行した時点の時刻**から計算します（月末は繰り上げず末日に丸め）。「日時を指定」は `datetime-local`（この端末の時刻）で、過去・60 秒未満先は拒否します。
- > ⚠️ **入力内容はブロックチェーン上に公開され、誰でも読めます。個人情報（氏名・メール・電話番号など）は入れないでください。**
  「個人情報を含んでいないことを確認しました」にチェックしないと実行ボタンは押せません（発行・署名のたびに解除されます）。
- **発行の方法（ラジオカード 2 枚）**
  - **ウォレットで直接発行** … 接続中のウォレットが `EAS.attest` を送信（ガス代は発行者負担）。送信前に `simulateContract` で確認。
  - **署名だけして、運営に送信を依頼** … `eth_signTypedData_v4` で EIP712Proxy 用の `Attest` 型に署名するだけで、トランザクションは送りません。
    完了表示は「**署名しました。まだ発行は完了していません**」。署名データ（JSON）をダウンロード／コピーして運営（リレイヤー）に渡します。
    「運営が送信できる期限」（1/3/7 日、既定 3 日）を過ぎると送信できません。
  - 接続後に残高を読み、**ガス代（42）が 0 なら署名モードを自動選択して「おすすめ」を表示**します（自分で選んだ後は上書きしません）。
  - 実装メモ: EIP-712 ドメインは proxy からオンチェーンで読み取り（`eip712Domain()`）、`getAttestTypeHash()` がソースの typehash と一致することも確認します。
    EIP712Proxy に nonce はなく、署名の再利用は proxy が署名バイト列を記録して防ぎます（`UsedSignature`）。
  - **注意**: 署名のみで発行すると EAS 上の `attester` は **proxy アドレス**になります。本当の発行者は `proxy.getAttester(uid)` です（閲覧画面はこれを発行者として表示）。
- 実行中は 4 ステップ（直接）／3 ステップ（署名）の進行表示。完了後は「このバッジを見る」「同じイベントでもう1件発行」。Tx・UID・ガス代は「技術情報」に畳んであります。
  進行・結果は state に保持しているので、ウォレットの切替などで画面が再描画されても消えません。
- 失敗時は `friendlyError()` で「何が起きたか＋どうすればよいか」に変換し、生のエラーは「エラーの詳細」に残します（ガス代不足 → 「署名モードに切り替える」ボタン）。

### 1b. まとめて発行（`#/issue` の「受け取る人: まとめて発行」）

同じ内容のバッジを複数の受取人に一度に発行します。詳細・根拠は [`docs/BULK.md`](docs/BULK.md)。

- 受取人: 1 行 1 アドレス、または address 列のある CSV を貼る（`.csv` のアップロード可）。行ごとに形式・チェックサム・ゼロアドレス・重複を検証し、行番号つきでエラーと件数を表示。エラーがあると実行できません。
- **署名の回数（正直な答え）**: デプロイ済みの EIP712Proxy の `multiAttestByDelegation` は **受取人ごとに署名が 1 つ必要**です（`signatures.length == data.length`）。
  そのため「署名のみ」方式では **N 人 → 運営者の署名は N 回**（順番に署名・進捗表示・中断しても署名済みは保持して再開可）。ガス代は不要で、リレイヤーが 1 トランザクションで送ります。
  ウォレットで直接発行する方式（`EAS.multiAttest`）なら**送信確認 1 回**（ガス代は発行者負担）。「1 回署名で N 人分」は、コントラクトを変えない限りできません。
- **1 回の上限**: ブロックガス上限 10,000,000 に対して、内容の長さで **5〜18 件**（短い内容で 18、説明 300 文字で 12、最大長で 5。絶対上限 20）。実測と式は `docs/BULK.md`。超えるときは複数バッチに分けます。
- リレイヤー: `npm run relay -- batch-payload.json [--dry-run] [--max-fee N] [--out result.json]`（従来のガードそのまま。鍵は `RELAYER_KEY_FILE` で自分の鍵ファイルを指定します）。
- 発行後: 受取人ごとの UID 一覧（Blockscout リンク）と **CSV ダウンロード**。署名のみ方式では、リレイヤーの tx ハッシュを貼ると画面がチェーンから UID を読んで検証します。
- 取り消しはバッジごと（まとめて取り消しは未実装）。

### 2. バッジを見る・取り消す（`#/view`、`#/view/0x…` で URL 共有可）

アドレスを入力（ウォレット接続は不要。接続済みなら「自分のアドレスを入れる」）すると、そのアドレスが **recipient** のバッジを一覧します。

- 件数サマリと**状態フィルタ**（すべて／有効／期限切れ／取り消し済み＋件数）。状態は**アイコン＋文言＋色＋カード左ボーダー**で表示:
  有効（緑✓）／期限切れ（グレーの時計）／取り消し済み（赤⊘）。優先順位は 取り消し済み > 期限切れ > 有効。
- 主表示はバッジ名・カテゴリ・状態・説明・状態行・発行日・発行者のみ。UID・Tx・受取人・送信方法（署名のみ／直接）は「技術情報」に畳んでいます。
- ログ取得: Blockscout API（`module=logs&action=getLogs`）。**直近 10000 ブロックは RPC でも取得して UID でマージ**（Blockscout の索引遅延対策）。Blockscout 失敗時は RPC `eth_getLogs` を 10000 ブロックずつ分割して全期間を取得。
  取得元は「技術情報」に表示します。
- 状態（取消・期限）は各 UID を `EAS.getAttestation` で読み直して判定（ログだけには頼りません）。期限は `expirationTime <= 現在時刻` で期限切れ。

### 3. 取り消し

- **「このバッジを取り消す…」は、そのバッジの発行者のウォレットを接続しているときだけ**、そのカードに表示されます（他人のバッジには出ません。取り消し済み・`revocable=false` にも出ません。期限切れには出ます）。
- クリックすると確認ダイアログ（対象の要約・「取り消しは元に戻せません」・キャンセルが初期フォーカス・赤の実行ボタン）。処理中は Esc で閉じられません。
- 取り消しの方法は**バッジの発行方法で決まります**（EAS の仕様）。
  - ウォレットから直接発行したバッジ → **`EAS.revoke`**（`msg.sender == attester` が必要。ウォレットがガス代を払う）。
  - 署名のみで発行したバッジ → EAS 上の attester は proxy なので `EAS.revoke` では取り消せません。**`EIP712Proxy.revokeByDelegation`** 用の `Revoke` 型に署名し（元の発行者のみ可能）、
    署名データ（JSON）を運営が `npm run relay` で送信します（ガス代は運営負担）。署名の有効期限は「運営が送信できる期限」。
- 直接取り消しは、実行時に最新の状態（すでに取り消し済みか／attester が接続ウォレットか）を読み直し、`simulateContract` してから送信します。成功するとダイアログを閉じて一覧を再検索し、「取り消しました」を表示します。

## 表示言語（日本語 / English / Español / 中文）

ヘッダーの言語スイッチャー（ラジオ。「日本語 / English / Español / 中文」）で切り替えます。設計は UI デザイン提案書 `ui-proposal.md` §12。

- **辞書**: `src/locales/ja.ts`（基準）、`en.ts`、`es.ts`、`zh-CN.ts`（各 624 キー。型 `Messages` で欠落をコンパイル時に検出）。ランタイムは `src/i18n.ts`（`t()` / `tp()`＝複数形 / `fmtTime()` / `setLang()`）。`{name}` は自動エスケープ、`{name:html}` は組み立て済みの安全な HTML。HTML エスケープは `src/escape.ts` の `escapeHtml()`（`& < > " '` の 5 文字）に統一しています。
- **初期言語**: `localStorage`（`eas42.lang`）→ ブラウザの言語（`navigator.languages`）→ 日本語。
- **保存はスイッチャーで選んだときだけ**（自動判定の結果は保存しません。他タブでの変更は `storage` イベントで追従）。`<html lang>`・`<title>`・meta description も切り替わります。
- **結果はデータで持ち、描画時に翻訳**: 発行結果・署名完了パネル・取り消しダイアログ・エラー・フィールドエラー・接続エラーは「モデル」を `state` に持ち、言語を切り替えると全体が描き直されて新しい言語になります（HTML 文字列を保存しません）。
- **エラーは `AppError` のコードで分類**（`src/errors.ts`。`wallet-rejected` / `insufficient-funds` / `already-revoked` / `not-issuer` / `wrong-network` / `schema-mismatch` / `tx-failed` / `network` / `not-connected` / `wallet-not-found` / `accounts-rejected` / `switch-failed` / `unknown`）。メッセージ文字列の正規表現には依存しません（ウォレットの 4001 と viem の英語メッセージのみ補助的に分類）。
- **オンチェーンの値は翻訳しません**: イベント名・カテゴリ・説明、アドレス、UID、Tx、署名データ（JSON）。
- **日時は常に JST**: `Intl.DateTimeFormat#formatToParts` で組み立て、末尾に ` JST` を付けます（Intl の短いタイムゾーン名は en/es で `GMT+9` になるため使いません）。例: ja `2026/12/08 12:36 JST` / en `Dec 8, 2026, 12:36 JST` / es `8 dic 2026, 12:36 JST`。
- **スペイン語は機械翻訳の下書きです。公開前にスペイン語ネイティブ（できれば暗号資産・ブロックチェーン用語に慣れた人）の校正が必要です**（`es.ts` の冒頭コメントに方針があります。「billetera」と「cartera」の選択など）。英語も、公開前にネイティブの確認を推奨します。
- テスト: `tests/i18n.test.ts`（全言語で同じキー・変数名、日本語の混入なし、言語判定の優先順位、保存は明示操作のみ、`fmtTime` が全言語で `JST` 終わり、複数形、オンチェーン値の不変）。
- 実ブラウザでの確認: `npx tsx scripts/shot-i18n.ts`（フォーク専用。切り替えで検証エラー・署名完了パネル・一覧・ダイアログが新しい言語になること、横スクロールなしを 31 項目アサート＋ ja/en/es × 画面 × 幅のスクリーンショット）。既存の E2E は `localStorage` で日本語に固定（`UI_LANG=en|es` で変更可）。

## 署名済みペイロード（発行・取り消し）を送信するリレイヤー（Node スクリプト）

```bash
# 鍵ファイル: 32 バイトの秘密鍵(16進)だけを書いたテキストファイル。リポジトリの外に置くこと（例: `$HOME/keys/relayer.key`, chmod 600）
RELAYER_KEY_FILE=$HOME/keys/relayer.key npm run relay -- payload.json --dry-run   # 検証のみ（送信しない）
RELAYER_KEY_FILE=$HOME/keys/relayer.key CONFIRM_REAL_BROADCAST=USER_APPROVED npm run relay -- payload.json
```

- 鍵は **環境変数 `RELAYER_KEY_FILE` が指すファイル**から読みます（コード・引数・ログには出しません。`*.key` / `secrets/` / `payload*.json` は `.gitignore` 済み）。
- **発行ペイロード**（`type: eas-42-eip712proxy-delegated-attest`）と **取り消しペイロード**（`type: eas-42-eip712proxy-delegated-revoke`）のどちらも、同じコマンドで送信します（種別は JSON から自動判定）。
- 対応ネットワークはペイロードの `domain.chainId` で決まります（`421018` = メインネット / `421018001` = テストネット。それ以外は拒否）。
- 送信前に必ず検証します（読み取りのみ）: chainId（RPC とペイロードの一致を含む）、proxy アドレス、ドメイン（name/version/セパレータをオンチェーンと照合）、スキーマ UID、deadline、署名者の復元。
  発行は署名者 = `message.attester`・データがスキーマでデコードできること・`expirationTime` が未来であること。
  取り消しは Revoke の typehash、対象 UID が存在し未取り消しであること、**`proxy.getAttester(uid)` = 署名者（元の発行者のみ）**。1 つでも NG なら送信しません。
- **ローカル（127.0.0.1 / localhost）以外の RPC へは、`CONFIRM_REAL_BROADCAST=USER_APPROVED` がないと送信しません。** このガードは検証より**先に**評価され（承認なしなら RPC を叩く前に終了コード 3）、
  `RPC_URL` を省略したときの既定の RPC はペイロードのネットワークに合わせます（メインネット 421018 なら `https://evm.infinitedrive.xyz`、テストネット 421018001 なら `https://evm-rpc-testnet.infinitedrive.xyz`）。実チェーンに送るには必ずユーザーの承認が必要です。
- 送信は 毎回 `eth_call` でシミュレーション → ガス価格をその場で取得 → nonce を pending から取得 → ガス見積もり +20% → legacy tx。1 tx あたりの上限は 0.05（メインネットは 42、テストネットは TEST42）。
- **まとめて発行ペイロード**（`type: eas-42-eip712proxy-delegated-attest-batch`）も同じコマンドで送れます（`multiAttestByDelegation`、N 件を 1 tx）。`--dry-run`（検証 + ガス見積もり、鍵は読まない）、`--max-fee <TEST42>`、`--out <file>`（結果 JSON）。テストネットで `RELAYER_KEY_FILE` 未指定のときは、開発環境の既定パスにある鍵ファイルがあればそれを使いますが、ほかの環境には存在しないため、**`RELAYER_KEY_FILE` で自分の鍵ファイルを指定してください**（表示されるのはリレイヤーのアドレスのみ）。メインネットでは既定の鍵ファイルへフォールバックせず、送信時は `RELAYER_KEY_FILE` が必須です。詳細は [`docs/BULK.md`](docs/BULK.md)。
- 出力: tx ハッシュ、UID、発行者／取り消し者、リレイヤーのアドレス、ガス代。
- `RPC_URL` で RPC を変更できます（例: anvil フォーク `http://127.0.0.1:8545`）。

## テスト

```bash
npm test             # 単体テスト（エンコード / EIP-712 / 署名ベクトル / 有効期限 / 取り消し / UI 部品・エラー分類 / 多言語辞書・言語判定・日時 / まとめて発行の検証・上限・CSV・ペイロード）。ネットワーク不要
npm run test:live    # 実メインネットへの読み取り専用テスト（送信なし）
npm run test:fork    # anvil フォーク E2E: 直接・署名のみ発行、有効期限、直接・署名のみ取り消し、各種拒否ケース、リレイヤーのガード（実チェーンには送らない）
npm run test:fork-bulk  # まとめて発行の anvil フォーク E2E（ブロックガス上限 10M。署名 N 個 → リレイヤー、異常系、上限の実測、直接 multiAttest）
npm run build        # 型チェック + ビルド
npm run shot         # （初版の）スクリーンショット
```

### UI を実際に操作する E2E（`scripts/e2e-ui.ts`）

headless Chrome（puppeteer-core）で画面を操作し、発行（直接・署名のみ）→ 閲覧 → 取り消し（直接・署名のみ）→ 期限切れ表示までを通します。
ウォレットは `window.ethereum` のモックで、**署名と送信は Node 側の鍵に橋渡し**します（`scripts/walletBridge.ts`。本物のウォレット拡張ではありません）。
橋渡し側にも安全策があります: 送信先は EAS / EIP712Proxy のみ・value は 0 のみ、ローカル以外は `CONFIRM_REAL_BROADCAST=USER_APPROVED` 必須、送信前に `eth_call`、nonce・ガス価格はその場で取得。

```bash
# リハーサル（anvil フォーク。実チェーンには何も送らない）
anvil --fork-url https://evm-rpc-testnet.infinitedrive.xyz --port 18548 --silent &
npm run build && TARGET=fork npx tsx scripts/e2e-ui.ts
# 実テストネット（要ユーザー承認。DEPLOYER_KEY_FILE=発行者ウォレット兼リレイヤー、ISSUER_KEY_FILE=署名のみの署名者）
CONFIRM_REAL_BROADCAST=USER_APPROVED TARGET=real npx tsx scripts/e2e-ui.ts
# 状態別スクリーンショット（誤ネットワーク・ウォレットなし・残高 0・検証エラー・モバイル幅・実チェーンの閲覧）
npx tsx scripts/shot-states.ts
```

まとめて発行の UI E2E: `TARGET=fork npx tsx scripts/e2e-bulk-ui.ts`（anvil を自動起動）／ `CONFIRM_REAL_BROADCAST=USER_APPROVED TARGET=real RECIPIENTS=5 npx tsx scripts/e2e-bulk-ui.ts`（署名者 = `ISSUER_KEY_FILE`、リレイヤー = `RELAYER_KEY_FILE`。受取人はその場で作る使い捨てアドレス）。`VW`/`VH`（ビューポート）、`UI_LANG` も指定可。

進捗は `relay-out/e2e-<target>-state.json`（`.gitignore` 済み）に保存され、再実行しても完了済みのステップは送り直しません。
実テストネットの実行結果（Tx ハッシュ・UID・ガス代）は [`docs/REAL-TESTNET-RUN.md`](docs/REAL-TESTNET-RUN.md) にあります。

## 構成

```
src/chain.ts       ネットワーク設定（既定メインネット、VITE_NETWORK=testnet でテストネット）・アドレス・スキーマ
src/schema.ts      スキーマ文字列の解析/検証、abi.encode(string,string,string)
src/eip712.ts      EIP712Proxy の Attest / Revoke 型付きデータ、署名分解、ペイロード JSON（発行・まとめて発行・取り消し）
src/bulk.ts        まとめて発行: 貼り付け/CSV のパース・検証、ガス上限モデル、結果 CSV、Attested ログからの UID 抽出
src/expiry.ts      有効期限の入力検証・プリセット、バッジの状態（有効/期限切れ/取り消し済み）
src/proxyDomain.ts proxy のドメイン/typehash をオンチェーンから読む
src/badges.ts      Blockscout / RPC(分割) でログ取得、getAttestation で状態確認
src/wallet.ts      ウォレット接続・ネットワーク追加/切替（42-lp-manager と同じパターン）
src/ui.ts          画面部品（HTML 文字列を返す純粋関数）・friendlyError（AppError のコードで分類）。マークアップとクラス名はここに集約
src/i18n.ts        t() / tp() / 言語判定・保存 / JST 日時 / 言語スイッチャー。辞書は src/locales/{ja,en,es,zh-CN}.ts
src/escape.ts      HTML エスケープの共通関数（ui.ts / i18n.ts / cert.ts で共用）
public/theme-init.js  初回描画前のテーマ反映（CSP `script-src 'self'` のため index.html のインラインスクリプトから外部化）
src/errors.ts      AppError（コード付きエラー。画面文言はコードから辞書で引く）
src/main.ts        画面の組み立て・状態（state）・操作（ホーム / 発行 / 閲覧 / 取り消し / 寄付 / Gas FISH。イベント委譲）
src/style.css      スタイル（CSS 変数のトークン。設計書の ui.css ＋ 末尾に実装側の小さな追加）
scripts/relay.ts   リレイヤー CLI（relayCore.ts に検証・送信ロジック。まとめて発行にも対応）
scripts/e2e-bulk-ui.ts / measure-batch-gas.ts   まとめて発行の UI E2E・ガス実測（フォーク専用）
scripts/e2e-ui.ts / walletBridge.ts / shot-states.ts / shot-i18n.ts   UI E2E・モックウォレット橋渡し・状態別／多言語スクリーンショット
tests/             単体 / 実メインネット読み取り / anvil フォーク E2E（テストネットのフォーク）
tests/fixtures/    単体テストが照合に使うソース・型付きデータ（開発環境のローカルパスに依存しないように同梱）
```

## 制限・注意

- スペイン語（と英語）は機械翻訳の下書きです。公開前にネイティブの校正が必要です（上記「表示言語」参照）。
- 取り消し・有効期限・まとめて発行は実装済みです。まとめて取り消し、resolver 付きスキーマ（`value` ≠ 0）は未対応で、`revocable=true` 固定です。
- **取り消し方法は選べません**: 直接発行 → `EAS.revoke`、署名のみ発行 → `EIP712Proxy.revokeByDelegation`（EAS の仕様で一方に決まる）。設計書の「方法ラジオ」は、取り消しダイアログでは固定の説明文にしています。
- 期限の表示判定はブラウザの現在時刻、EAS 側の判定はブロック時刻です。数秒〜ブロック間隔のずれがあり得ます。
- 署名のみの取り消しの署名は、`deadline` までの間は何度でも（誰でも）送信できますが、1 回送信されると取り消し済みになり、以降は拒否されます。
- 署名データ（JSON）を受け取った運営は、`deadline` までなら送信できます。署名者以外が内容を変えることはできません（署名検証で拒否）。
- 署名を伴う実ウォレット（MetaMask 等）での操作は**未検証**です。UI はモックウォレット（Node の鍵に橋渡し）で、フォークと実テストネットの両方を操作しました。拡張機能のダウンロード・オンボーディング自動化・有人の画面が必要で、
  脆く時間がかかるため見送りました（headful Chrome + xvfb は使えるので、実施する場合は MetaMask を別途入手して手動で通すのが現実的です）。
- Blockscout には EAS のアテステーション専用ページがないため、発行 tx と各アドレスへのリンクを表示します。
- 肩代わり発行の `attester` は EAS 上では proxy になるため、EAS 公式 UI（easscan）など proxy を知らないツールでは発行者が proxy に見えます。
- Blockscout の検証は現在 *partially verified*（メタデータ照合が完全一致でない）状態です。アプリの動作には影響しません。
- アプリ内の Blockscout API は CORS が許可されています。将来制限された場合は RPC に自動フォールバックします（速度は落ちます）。
- Phase C で `chain.ts` の `walletAddChainParams.chainName`（ウォレットに登録するネットワーク名）は「42 Chain Mainnet」にしました。
- メインネットでのエクスプローラー Verify は 5 コントラクトとも `is_verified: true` ですが、Blockscout 上の表示は *partially verified*（`bytecode_hash = none` のためメタデータ照合が完全一致にならない）です。デプロイ済みバイトコードは immutable 部分を除きローカルビルドと一致します。
- **Content-Security-Policy**: `index.html` に CSP の meta タグを置いています（`script-src 'self'`、インラインスクリプトなし）。`style` 属性を使うため `style-src` だけ `'unsafe-inline'` を許可し、フォントは Google Fonts、接続先は 42 Chain メインネット／テストネットの RPC と Blockscout に限定しています。meta タグでは指定できない `frame-ancestors` などは含まれません。
- **バッジ一覧の一部取得失敗**: サポーターバッジ・Gas FISH バッジのログが Blockscout と RPC の両方で取得できなかった場合は、「存在しない」とは扱わず、ホームの「受け取ったバッジ」と閲覧画面に「一部のバッジを取得できませんでした」という警告と再読み込みボタンを表示します（片方の取得元で失敗したときは、もう片方で取り直します）。

### 寄付プール・Gas FISH リレイの運用上の前提（デプロイ済みコントラクトは変更しない）

メインネットの 5 コントラクトは 2026-12-23 にデプロイ・Verify 済みです。`contracts/src/` を変更するとリポジトリのビルド結果が本番バイトコードと一致しなくなるため、以下は**コードを変えずに運用上の前提として記録**します（将来 v2 をデプロイする場合の検討事項）。

- **日次予算の枯渇（グリーフィング）**: `OwnerlessDonationRelayPool` のリレーはパーミッションレスで、リレイヤーに登録や許可は不要です。そのため、攻撃者が使い捨ての EOA から自分の署名（最大 `maxDataBytes` = 1024 B）を自分で relay し続けると、払い戻しとの差額程度の負担でその日の `dailyBudgetWei`（0.05 42 / 日）を消費し、正規ユーザーへのガス代補助を止められます。オーナーがいない設計なので、これを止める管理者操作はありません。`dailyBudgetWei` と `maxReimbursementPerTxWei`（0.02 42）は、被害を 1 日あたりのプール支出の上限に閉じ込めるための仕組みです。予算を使い切っても relay 自体は失敗せず、払い戻しが 0（または残り分だけ）になるだけなので、署名者本人やガス代を自腹で払うリレイヤーは引き続き送信できます。また寄付そのものには影響しません。翌日（UTC の日付境界）には予算が戻ります。
- **`msg.sender == tx.origin`（EOA 限定）**: プールのリレーは EOA からの直接呼び出しだけを受け付けます（監査 H-01 対応）。スマートアカウント（ERC-4337）や EIP-7702 で委任された EOA は `tx.origin` と一致しないためリレイヤーになれず、通常の EOA リレイヤーが必要です。
- **`baseFeeMultiplier`**: 監査 M-02 の修正後、払い戻し単価の上限は `min(block.basefee + 1 gwei, maxGasPrice)` で計算します。`baseFeeMultiplier` は払い戻し計算には使われませんが、コンストラクタ引数・immutable の互換性のために残しています（値は保存されるだけで、動作には影響しません）。
- **calldata ガスの前提**: 払い戻し額の推定に使う `_calldataGas()` は EIP-2028（非ゼロバイト 16 gas / ゼロバイト 4 gas）を前提にしています。将来 EIP-7623 のような calldata の下限ガスが導入されると、リレイヤーへの払い戻しが実費を下回る可能性があります。その場合もリレイヤーが差額を負担するだけで、プールから過大に支払われることはありません。
- **コンストラクタのスキーマ検証**: 両リレーは `rec.uid` の一致と `!rec.revocable` を確認しますが、`rec.resolver == address(0)` やスキーマ文字列までは確認しません。本番の 3 スキーマは、デプロイ後の読み取り専用検証（56/56 PASS）で resolver `0x0`・スキーマ文字列・revocable 設定が期待どおりであることを確認済みです。
- **再入ガードの実装差**: プールは OpenZeppelin の `ReentrancyGuard`、`OwnerlessGasFishRelay` は同じエラー名の自前実装を使っています。動作上の違いはありません。
