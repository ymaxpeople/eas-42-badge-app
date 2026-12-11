# コントリビューションガイド

eas-42-badge-app への変更・改変・レビューの提案を歓迎します。このリポジトリへの書き込み権限がなくても、フォークから Pull Request を出せます。

## 前提

- このアプリは **42 Chain テストネット専用**（EVM chainId `421018001`）です。メインネット向けの設定や接続は追加しないでください。
- Node.js 20 以上が必要です（`package.json` の `engines`）。
- ライセンスは [MIT](LICENSE) です。提案した変更も MIT ライセンスで公開されることに同意したものとします。

## 変更を提案する流れ

1. GitHub で [ymaxpeople/eas-42-badge-app](https://github.com/ymaxpeople/eas-42-badge-app) を **Fork** します。
2. 自分のフォークを clone し、作業用のブランチを作ります。

   ```bash
   git clone https://github.com/<あなたのアカウント>/eas-42-badge-app.git
   cd eas-42-badge-app
   git checkout -b fix/short-description
   ```

3. 依存関係をインストールし、変更します。

   ```bash
   npm install
   npm run dev      # 開発サーバー → http://127.0.0.1:5180/
   ```

4. テストとビルドを実行し、どちらも成功することを確認します。

   ```bash
   npm test         # 単体テスト（ネットワーク不要）
   npm run build    # 型チェック + ビルド
   ```

5. 変更をコミットして、自分のフォークに push します。
6. GitHub で、フォークのブランチから **`ymaxpeople/eas-42-badge-app` の `master`** に向けて Pull Request を開きます。何を・なぜ変えたか、どう確認したかを書いてください。

## 自動テスト（CI）

Pull Request では、GitHub Actions で `npm ci`、`npm test`、`npm run build` を自動実行する設定を追加する予定です。それまでは、Pull Request を出す前に手元でこの 3 つを実行してください。

## 任意のテスト（追加ツールが必要）

次のテストは Pull Request の必須ではありません。必要なときだけ実行してください。

- `npm run test:live` … テストネットの RPC / Blockscout への**読み取り専用**テストです。ネットワーク接続が必要で、トランザクションは送りません。
- `npm run test:fork` / `npm run test:fork-bulk` … [Foundry](https://getfoundry.sh/) の `anvil` でテストネットをフォークして行う E2E です。`anvil` のインストールと、フォーク元のテストネットへのネットワーク接続が必要です。送信先はローカルの anvil だけで、実チェーンには何も送りません。鍵は anvil の公開テスト用アカウントを使います。
- `scripts/e2e-ui.ts` などのブラウザ E2E・スクリーンショットは headless Chrome が必要です。

**実テストネットへのトランザクション送信はしないでください。** 送信には運営の承認が必要なガード（`CONFIRM_REAL_BROADCAST=USER_APPROVED`）があります。

## 秘密情報・個人情報

- 秘密鍵、シードフレーズ、`.env`、鍵ファイル（`*.key` など）、署名済みペイロード（`payload*.json`）をコミット・添付しないでください。
- リレイヤーを試すときは、環境変数 `RELAYER_KEY_FILE` で**リポジトリの外にある自分の鍵ファイル**を指定してください。
- バッジの内容はブロックチェーン上に公開されます。テストデータにも、氏名・メールアドレス・電話番号などの個人情報を入れないでください。Issue や Pull Request にも個人情報を書かないでください。

## レビュー

- レビューでは、変更の目的、テストの結果、テストネット専用であること、秘密情報が含まれていないことを確認します。
- 指摘には、追加のコミットで対応してください。
- 取り込むかどうかは、リポジトリの管理者が決めます。
