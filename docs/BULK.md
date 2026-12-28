# まとめて発行（bulk）— 仕様・署名回数・上限・運用

イベント参加者など、複数の受取人に**同じ内容のバッジ**（イベント名・カテゴリ・説明・有効期限が共通）を一度に発行する機能です。
発行画面（`#/issue`）の「受け取る人: 1 人に発行 / **まとめて発行**」で切り替えます。テストネット（chainId 421018001）専用です。

## 結論: 署名は何回？

| 発行方法 | 運営者（発行者）の操作 | ガス代 | EAS 上の attester | 取り消し |
|---|---|---|---|---|
| **A. ウォレットでまとめて発行**（`EAS.multiAttest`） | ウォレットの**送信確認 1 回**（署名ダイアログは 0 回）。全員分が 1 トランザクション | 発行者が払う（TEST42 が必要） | 発行者のウォレット本人 | `EAS.revoke`（1 件ずつ） |
| **B. 署名だけして、運営に送信を依頼**（`EIP712Proxy.multiAttestByDelegation`） | **受取人の数 N と同じ回数（N 回）の署名**（`eth_signTypedData_v4`）。トランザクションは送らない | 発行者は不要。リレイヤーが 1 トランザクションで送る | EIP712Proxy（本当の発行者は `proxy.getAttester(uid)`） | `EIP712Proxy.revokeByDelegation`（1 件ずつ） |

**「署名 1 回で N 人分」は、デプロイ済みの EIP712Proxy ではできません。** eas-contracts `e6e9702` の `EIP712Proxy.sol` を確認した結果:

```solidity
struct MultiDelegatedProxyAttestationRequest {
    bytes32 schema;
    AttestationRequestData[] data;
    Signature[] signatures;   // data と同じ長さ（signatures.length == data.length）。data[j] ごとに署名が 1 つ
    address attester;
    uint64 deadline;
}
function multiAttestByDelegation(MultiDelegatedProxyAttestationRequest[] calldata multiDelegatedRequests) returns (bytes32[] memory)
```

- `data[j]` ごとに、**単発の `Attest` と同じ型付きデータ**（typehash `0xea02ffba…`、フィールド: attester / schema / recipient / expirationTime / revocable / refUID / keccak(data) / value / deadline）への署名が 1 つずつ必要です。
  署名の個数が `data` と食い違うと `InvalidLength` で revert します。
- nonce はありません（ソースのコメントにある "increasing nonces" は名残）。署名の再利用は、署名バイト列を記録して `UsedSignature` で拒否します（誰かが同じ署名を再送しても 2 回目は失敗）。
- コントラクトの再デプロイはしていません。1 回署名の方式（Merkle ルートに 1 回署名など）は新しいコントラクトが必要になります。

UX は「**N 回、順番に署名する。n / N の進捗を出す**」にしています。途中でウォレットが拒否・切断されても、**署名済みの分は保持**され、「続きから署名する」で再開できます
（「最初からやり直す」も選べます）。画面の注意書きに「署名は N 回必要です」と明示します（方法 B を選んだ時点で、貼った一覧の件数から計算）。
署名が多くて面倒な場合は、ガス代を払える運営者なら方法 A（確認 1 回）が楽です。

## 1 回あたりの最大件数（根拠）

制約になるのは**ブロックのガス上限**です。42 テストネットの `gasLimit` は **10,000,000**（RPC `eth_getBlockByNumber` で確認）。

anvil フォーク（`--gas-limit 10000000`、実チェーンと同じ状態・同じコントラクト）で `multiAttestByDelegation` のガスを実測しました（`scripts/measure-batch-gas.ts`）:

| 内容 | data | N=1 | N=2 | N=5 | N=8 | N=12 | N=18 | N=20 | N=24 |
|---|---|---|---|---|---|---|---|---|---|
| 短い（イベント名・説明が短い） | 288 B | 449,703 | – | – | 3,256,071 | – | 7,268,238 | 8,071,067 | 9,676,789 |
| 説明 300 文字 | 576 B | 655,463 | 1,262,029 | 3,082,199 | 4,902,985 | 7,331,507 | **revert（10M 超）** | – | – |
| 最大長（200 / 100 / 1000 文字） | 1,568 B | 1,364,134 | – | – | – | – | – | – | – |

- 1 件あたり（限界ガス）≒ `200,000 + 715 × data のバイト数`、固定分 ≒ 50,000（実測にフィットさせた式。`src/bulk.ts` の `estimateBatchGas`。最大長 N=1 は式で 1.37M、実測 1.364M で一致）。
  data が長いほど増えるのは、EAS が `data` を保存し、proxy が `keccak(data)` を取るため（calldata と `SSTORE` が data に比例）。
- **ガス予算は 7,500,000（ブロック上限の 75%）**。余裕を持たせる理由: 実チェーンのガス上限が変わる／他の tx と同じブロックに入る／見積もりと実測の誤差。
- 上限は**内容の長さで動的に変わります**（`maxBatchFor(dataBytes)`）: 短い内容で **18 件**、説明 300 文字で **12 件**、最大長の内容で **5 件**。さらに**絶対上限は 20 件**。
  - 絶対上限 20 は、署名ダイアログの回数（方法 B で N 回）が運営者の負担として現実的な範囲に収める運用上の理由もあります。
  - 例として、短い内容の 20 件は実測 8.07M（ブロック上限の 81%）で通りますが、予算 7.5M を超えるため UI・リレイヤーとも 18 件までにしています。
  - 24 件は 9.68M でぎりぎり通りましたが、余裕が 3% しかないため採用しません。
- 件数が上限を超えると、UI は実行ボタンを無効にして「あと N 件減らしてください（上限 M 件）」を出し、リレイヤーも検証エラーで拒否します（送信しません）。
  多い場合は**複数のバッチに分けて**ください（バッチごとに署名 N 回 + リレイヤー送信 1 回）。
- 方法 A（`EAS.multiAttest`）は 1 件あたりが安く（実測 約 350k gas/件。6 件で 2.11M）、同じ上限（動的）を使っています。

実チェーン（ガス価格 約 5.6 gwei）での手数料の目安: 5 件で約 0.012 TEST42、18 件で約 0.04 TEST42（`--max-fee` の既定 0.05 を超えない範囲）。

## 入力（貼り付け / CSV）

- テキスト欄に **1 行 1 アドレス**、または **address 列のある CSV**（ヘッダー名は address / recipient / wallet / アドレス / dirección など。カンマ・セミコロン・タブ区切り、引用符つきセル可）を貼ります。`.csv` / `.txt` のアップロードも可（ファイル内容は textarea に取り込み、1 MB まで）。
- ヘッダーなしの CSV は、各行で最初に「アドレスに見える」セルを使います。空行・`#` から始まる行・BOM・CRLF は無視します。
- 行ごとに検証し、**行番号つき**でエラーを出します（全体の件数: 「N 行 / 有効 n / エラー m」）:
  形式エラー（0x + 40 桁の 16 進でない）、**チェックサム不一致**（大文字小文字が混在していて EIP-55 に合わない。全小文字・全大文字は可）、**ゼロアドレス**、**重複**（大文字小文字違いも同一。2 件目以降をエラーにして、最初の行番号を示す）、address 列が空の行。
  エラーが 1 つでもあると実行できません（勝手に除外しません。直してください）。
- バッジの内容（イベント名・カテゴリ・説明・有効期限）は全員共通です。個人情報を入れない確認（チェックボックス）も 1 回です。

## 署名済みペイロード（方法 B）

署名後に表示・ダウンロードできる JSON（`type: eas-42-eip712proxy-delegated-attest-batch`、`version: 1`）:

```jsonc
{
  "type": "eas-42-eip712proxy-delegated-attest-batch", "version": 1,
  "chainId": 421018001, "proxy": "0x6919…9D8E",
  "domain": { "name": "EAS-Proxy", "version": "1.4.0", "chainId": 421018001, "verifyingContract": "0x6919…9D8E" },
  "schema": "0x6fcf…7610", "attester": "0x…署名者", "deadline": "…",
  "items": [ { "recipient": "0x…", "expirationTime": "0", "revocable": true, "refUID": "0x00…", "data": "0x…", "value": "0",
               "signature": { "v": 27, "r": "0x…", "s": "0x…" } }, /* 受取人ごとに 1 件・署名 1 つ */ ],
  "badge": { "eventName": "…", "category": "…", "description": "…" }, "createdAt": "…"
}
```

署名の共有部分（attester / schema / deadline）は 1 つ、受取人ごとに recipient と署名が違います。`deadline` までは運営がいつでも送信できます（署名者以外は内容を変えられません）。

## リレイヤー（`npm run relay`）

```bash
# 検証 + ガス見積もりのみ（送信しない。鍵も読まない）
npm run relay -- batch-payload.json --dry-run
# 送信。鍵は RELAYER_KEY_FILE で自分の鍵ファイル（リポジトリの外に置く）を指定する。ローカル以外の RPC は承認が必要
RELAYER_KEY_FILE=$HOME/keys/relayer.key CONFIRM_REAL_BROADCAST=USER_APPROVED npm run relay -- batch-payload.json --out batch-result.json
# ガス代の上限（既定 0.05 / tx。メインネットは 42、テストネットは TEST42）を変える場合
CONFIRM_REAL_BROADCAST=USER_APPROVED npm run relay -- batch-payload.json --max-fee 0.08
```

- 種別は JSON から自動判定（発行 / まとめて発行 / 取り消し）。まとめて発行は `multiAttestByDelegation` で **N 件を 1 トランザクション**。
- 既存のガードはそのまま: **ペイロードの chainId が 421018（メインネット）/ 421018001（テストネット）以外なら拒否し、RPC の chainId がペイロードの chainId と一致しない場合も拒否**（検証エラー、終了コード 2）、ローカル以外の RPC へは `CONFIRM_REAL_BROADCAST=USER_APPROVED` なしでは送信しない（検証より先、終了コード 3）、送信前に `eth_call` でシミュレーション、nonce とガス価格はその場で取得、1 tx 0.05（メインネットは 42、テストネットは TEST42）まで。
- バッチ特有の検証（1 件でも NG なら全体を送信しない）: 件数が動的上限以内か、**全 items の署名者 = `attester`**（すり替え・別人の署名の混入を拒否）、受取人の重複・ゼロアドレス、署名の使い回し、`expirationTime` が過去でないか、`deadline` 切れ、data がスキーマでデコードできるか、`value = 0`。
  ガスリミットは見積もり +20% だが、ブロックガス上限の 99% で頭打ち（上限を超える tx 自体が拒否されるため）。
- 送信後は `Attested` ログの受取人が `items` の順と一致することを確認し、各 UID の `proxy.getAttester(uid)` を読んで表示します（`--out` で JSON 保存）。
- 鍵はコード・引数・ログに出しません（アドレスのみ表示）。

## 発行後の画面（UID 一覧・CSV）

- 方法 A: 送信完了後すぐに結果を表示。方法 B: 運営から受け取った **tx ハッシュを貼って「結果を確認」** を押すと、画面が tx レシートの `Attested` ログを読み、
  受取人ごとの UID を表示します。確認する内容: tx が成功か、送信先が EIP712Proxy か、各 UID の `proxy.getAttester(uid)` が署名者と一致か、受取人全員分のログがあるか（足りなければ「未発行 n 件」と表示）。
- 結果の表: 番号 / 受取人（Blockscout のアドレスリンク）/ UID（コピーボタン）/ 状態。tx への Blockscout リンク（https://testnet-scan.infinitedrive.xyz/tx/…）。
- **CSV ダウンロード**（`eas-badge-bulk-result-<txの先頭8桁>.csv`、CRLF）: `recipient, attestation_uid, status, tx_hash, tx_url, recipient_url, event_name, category, description, expiration_unix`。
  `=` `+` `-` `@` で始まるセルは先頭に `'` を付けて表計算ソフトの数式として実行されないようにしています（CSV インジェクション対策）。
- 取り消しは**バッジごと**（閲覧画面の「取り消す」）です。まとめて取り消し（`multiRevokeByDelegation`）は今回は実装していません（自明ではなく、バッジごとの確認ダイアログの設計を崩すため）。

## テスト

- 単体 `tests/bulk.test.ts`（25 件）: パース・検証（行ごと・CSV・BOM・区切り・重複・ゼロ・チェックサム・形式）、上限モデルが実測と ±3% で一致、CSV 出力とインジェクション対策、`Attested` ログからの UID 抽出、ペイロードの往復・拒否。
- fork e2e `npm run test:fork-bulk`（`tests/fork-bulk-e2e.ts`、ブロックガス上限 10M の anvil フォーク）: 署名 5 個 → リレイヤー（`--dry-run`、リモート拒否 exit 3、送信、`--out`）、各 UID の `getAttestation` / `getAttester`、再送の拒否（`UsedSignature`）、
  受取人のすり替え・別人の署名・署名の使い回し・受取人の重複・deadline 切れ・誤った chainId・上限超過（件数 / 長い内容）の拒否、上限 18 件の実測（7,271,478 gas = ブロック上限の 72.7%）、直接 `EAS.multiAttest`（6 件を 1 tx）。
- UI E2E `scripts/e2e-bulk-ui.ts`（`TARGET=fork|real`）: 貼り付け・検証・CSV・アップロード・上限超過 → 署名の拒否と再開 → N 回の署名（ダイアログ回数を計測）→ 署名だけで残高ゼロの署名者がガスを使わない → リレイヤー CLI → tx ハッシュを貼る → UID 表・リンク・CSV → チェーン上の独立検証 → 言語切り替え → 直接 bulk（fork のみ）。

## 制限・注意

- 署名は N 回必要（方法 B）。1 回署名の方式はコントラクトの変更が必要。
- 1 回の上限は内容の長さで 5〜18 件（絶対上限 20）。それ以上は複数バッチ。
- 受取人の鍵・個人情報は扱いません（アドレスのみ）。入力内容はブロックチェーン上に公開されます。
- 方法 B の結果確認は、運営から tx ハッシュを受け取る手動のステップです（画面はリレイヤーと通信しません）。
- 署名のうち一部しか使われなかった場合（リレイヤーが一部だけ送るなど）は、proxy が 1 つの tx で全件を処理するため起こりません（全件成功か全件 revert）。
- 実ウォレット（MetaMask 等）での N 回署名は未検証（UI はモックウォレットで検証）。

## 実装レビュー対応（2026-12-08、UIデザイン専門ボットのレビュー `visual-finish/review.md`）

見た目は仕上げ版 CSS（`visual-finish.css`）で `src/style.css` を丸ごと置き換え、`renderBulkResult` の UID を `<span class="uid">` で包みました（UID の省略表示）。

| 項目 | 対応 |
|---|---|
| P1-1 中断中の再開で、画面の編集が黙って無視される | 中断中（「続きから署名する」が出ている間）は、ステップ 1・2 の入力欄（内容・受取人一覧・CSV ファイル・相手の切り替え・有効期限・発行方法・送信期限）とステップ 3 の実行ボタンを無効にし、上に「署名済み N 件は、下の内容で固定されています」と、固定された内容の 1 行の要約（イベント名・カテゴリ・有効期限・受取人数）を表示。受取人一覧も署名セッションの内容を表示。編集は「最初からやり直す」から |
| P2-1 行番号が CSV のヘッダー行とずれる | 入力上の行番号と表の No. が違う行のエラー文に「（表の No.N）」を付ける |
| P2-2 表全体が aria-live | `#bulk-feedback` から `aria-live` を外し、件数の要約 1 行だけを `#sr-live` に流す（入力が落ち着いてから 1 回） |
| P2-3 署名がメモリだけ（閉じると消える） | 署名の途中、または署名済みの分があり未発行のあいだ、`beforeunload` で確認を出す。発行済みの結果が出たら出さない |
| P2-4 完了後の導線 | 結果パネルに「新しくまとめて発行」ボタン（`bulk-restart` と同じ処理）。古い無効ボタンは仕上げ版 CSS が隠す |
| P2-5 結果 CSV の文字化け | ダウンロードするファイルの先頭にだけ UTF-8 BOM を付ける（`buildResultsCsv` 自体は BOM なし） |
| P2-6 | 仕上げ版 CSS |
| P3-6 「M ガス」 | 直接発行の注意書きから「（目安 約 N M ガス）」を削除 |
| P3-7 上限が見えにくい | 「現在は、1 回に N 人まで発行できます（バッジの内容が長いほど少なくなります）。」に変更（内容の長さで変わる現在の上限） |
| P3-8 やり直しに確認がない | 署名済みがあるときだけ、既存のモーダル部品（`dialog.modal`）で確認。発行済みの結果から押したときは「新しくまとめて発行を始めますか？」の文言 |
| P3-9 編集後に古い payload | 署名済みパネル（1 人／まとめて）が出ている状態で入力（内容・相手・期限・方法）が変わると、パネルと payload を消す |
| P3-11 `<html lang>` | 既に `setLang` → `applyDocumentLang()` で更新済み。UI E2E で切り替え後の `document.documentElement.lang` を確認 |
| P3-12 再開時のウォレット不一致が日本語固定 | `AppError("bulk-resume-wallet-mismatch")` ＋辞書キー `error.resumeWalletMismatchTitle/Body`（ja/en/es） |
| P3-13 住所録・カテゴリの日本語ラベル | 見送り（別タスク） |
| P3-14 スペイン語のネイティブ校正 | 見送り（公開前のレビュー事項。en/es は下書きのまま） |
