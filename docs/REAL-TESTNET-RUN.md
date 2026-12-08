# 実テストネットでの実行記録（42 testnet, chainId 421018001）

ユーザー承認（2026-12-08 12:22 JST「取り消し機能や有効期限などを足して、テストネットで仕上げて」）のもと、
UI を実ブラウザ（headless Chrome + ウォレットのモック。署名・送信は Node 側の鍵に橋渡し）で操作して、
発行（直接 / 署名のみ）・閲覧・取り消し（直接 / 署名のみ）・期限切れ表示を **実テストネットで 2 回** 通した記録です。
鍵は記録・コミットしていません（秘密鍵ファイルのパスのみ参照）。`CONFIRM_REAL_BROADCAST=USER_APPROVED` ガード、
送信前のシミュレーション、毎回の最新 nonce、手数料上限 0.05 TEST42 を使用。テスト用の非個人情報のみ（"EAS Badge Test A (direct)" など）。

- 発行者（直接発行・直接取り消し・リレイヤー）: デプロイヤーウォレット `0xBa8b97c7728f8517F97309ad46c53E2330c196a1`
- 署名のみの発行・取り消しの署名者（issuer）: `0x598d7dF0dD3aDe8c045376755B4CDbC6Ec10B9Db`（残高 0 の専用鍵。署名だけでガス代なし）
- EAS `0xc1e5e6d5d7A9eF0B3534847b701102A6Bd5a5305` / EIP712Proxy `0x691925696765C41057D7f64e2b165B6109f79D8E`
- スキーマ UID `0x6fcfbd6e5d89582d2b56649925660fa75009b904b5876782711295ad48947610`
- 署名のみの操作（3, 6）は、署名者が作った署名データを `npm run relay`（リレイヤー）が送信。EAS 上の attester は EIP712Proxy になり、
  本当の発行者は `proxy.getAttester(uid)` で読む（閲覧画面はこちらを表示）。
- 各 Tx は receipt.status = success をこの文書の生成時に RPC で再確認済み。表の「時刻」はブロックのタイムスタンプ（JST）。

## 実行 1（リデザイン前の UI）

UI リデザイン前のバージョンで実施。

| # | 操作 | Tx ハッシュ（全桁） | ブロック | 時刻 | to | ガス | 手数料 (TEST42) |
|---|---|---|---|---|---|---|---|
| 1 | 直接発行（期限なし） | `0x6287e61e82025f81bbef6a88b6fa52a66b7eab3949d6e4876fc2057b3e61ba8b` | 5005340 | 2026-12-08 12:42:46 JST | EAS | 406831 | 0.0022884244 |
| 2 | 有効期限つき直接発行 | `0xb3c65b057bc2c49e69ce692bbb8dd6b3a2b09816f62d5e1c198fe2d0ebafb3bf` | 5005342 | 2026-12-08 12:42:56 JST | EAS | 406949 | 0.0022890881 |
| 3 | 肩代わり発行（relayer が attestByDelegation） | `0x3d0c05e6230073153a58efd68cecd69d5e14b9feab280fc8cec8967f066f5327` | 5005344 | 2026-12-08 12:43:07 JST | EIP712Proxy | 466392 | 0.0026234550 |
| 5 | 直接取り消し | `0x9079d86a51ca65969e719363720d7aa9552dc829fe20aa9920ae1e78c93a863e` | 5005346 | 2026-12-08 12:43:17 JST | EAS | 83632 | 0.0004704300 |
| 6 | 肩代わり取り消し（relayer が revokeByDelegation） | `0x33a4ec3e1cbc255665640ddbe269e3a763ed52529a69baa7eb45c1781362a04a` | 5005349 | 2026-12-08 12:43:33 JST | EIP712Proxy | 119752 | 0.0006736050 |

- UID A（直接・期限なし → 直接取り消し）: `0x76b09a77ae61f41d69e84e17cd87691235b698271c4637ddc085fede4128d8ef`
- UID B（署名のみ・リレイヤー送信 → 署名のみで取り消し）: `0x0c4bc61b4ec35b006ecc184cbafa23618e945d2068a9cb5a2b1da9156281935c`
- UID C（期限つき・直接 → 期限切れ表示）: `0x98be5d2c3bb9baac2e40452a1d07d5f471d369665eb030b29aecce9d5b5f4c00`
- 手数料の合計: **0.0083450025 TEST42**
- 残高: 9.649193728750 → 9.640848726250 TEST42
- 期限切れ表示の確認: C は期限前 `valid` → 期限後 `expired`（期限 2026/12/8 12:48:00 JST、確認 2026-12-08 12:48:24 JST）

## 実行 2（リデザイン後の UI）

デザイン仕様（3 ステップ・ダイアログ・状態バッジ）を実装した UI で実施。ja のみ（i18n 追加前）。

| # | 操作 | Tx ハッシュ（全桁） | ブロック | 時刻 | to | ガス | 手数料 (TEST42) |
|---|---|---|---|---|---|---|---|
| 1 | 直接発行（期限なし） | `0x42c6120a44d3951610af81b766639f8db4c15bb2b94f71dbe7a96f55d71441c9` | 5005509 | 2026-12-08 12:57:32 JST | EAS | 406831 | 0.0022884244 |
| 2 | 有効期限つき直接発行 | `0xfc2d7218b83f5cb5f1170356f8f2ce2d5bd080327f66b98e4ccd1df07459b4f0` | 5005511 | 2026-12-08 12:57:43 JST | EAS | 406949 | 0.0022890881 |
| 3 | 肩代わり発行（relayer が attestByDelegation） | `0x1bc29558aa793968d18cc956cddf6374789a2bbc35e70b759e875db8db878533` | 5005513 | 2026-12-08 12:57:53 JST | EIP712Proxy | 466392 | 0.0026234550 |
| 5 | 直接取り消し | `0xa52fa58ed864adec84dc6c5be22ae85c656e57d3b6a99530d6740623f7bccac3` | 5005515 | 2026-12-08 12:58:04 JST | EAS | 83632 | 0.0004704300 |
| 6 | 肩代わり取り消し（relayer が revokeByDelegation） | `0xcb8f576c8ac1c4cbacffc2667b4b0cb4956d570517df3bd7414c704afcb5e3b3` | 5005518 | 2026-12-08 12:58:19 JST | EIP712Proxy | 119752 | 0.0006736050 |

- UID A（直接・期限なし → 直接取り消し）: `0xfcbc10b741dfeb44e2aaca462fd29b3354a97d0889cc277e3bfe7a164d5d9c29`
- UID B（署名のみ・リレイヤー送信 → 署名のみで取り消し）: `0xecbbbf18188f2f7fbc3b077c7e0325edc2b3837e4d5236c3a2f3927dedab6d45`
- UID C（期限つき・直接 → 期限切れ表示）: `0xf263e8255537ddde44dbcf604afdc05025465f747470ea3afe360c516ef84f3c`
- 手数料の合計: **0.0083450025 TEST42**
- 残高: 9.640848726250 → 9.632503723750 TEST42
- 期限切れ表示の確認: C は期限前 `valid` → 期限後 `expired`（期限 2026/12/08 13:00 JST、確認 2026-12-08 13:00:24 JST）

## 合計

- 10 Tx、手数料合計 **0.0166900050 TEST42**

## 補足

- 言語切り替え（ja / en / es）の実装後は、実チェーンへの送信は行っていません。i18n は anvil フォーク上の E2E
  （`scripts/e2e-ui.ts`、`scripts/shot-i18n.ts`）とユニットテストで検証しました（Tx の流れ・ID・data 属性は変更なし）。
- 実行 1・2 とも、フォーク（anvil）でリハーサルしてから実チェーンで実行しています。
- スクリーンショット: `/workspace/eas-42-badge-app-shots/v2/real-testnet-flow/`（実行 2）、`/workspace/eas-42-badge-app-shots/v2-real-flow-before-restyle/`（実行 1）。

## まとめて発行（bulk）の実行記録 — 2026-12-08 15:51 JST

ユーザー承認（2026-12-08 15:23 JST「まとめて発行を作る」）のもと、まとめて発行を UI（headless Chrome + モックウォレット）で実テストネットに **1 バッチ（5 件）** 送りました（`scripts/e2e-bulk-ui.ts`、TARGET=real）。
先に anvil フォーク（ブロックガス上限 10M）で同じ操作をリハーサル済み。**デプロイヤーは使っていません**（リレイヤー専用ウォレットのみ）。鍵は記録・コミットしていません。

- 署名者（発行者・残高 0 の専用鍵）: `0x598d7dF0dD3aDe8c045376755B4CDbC6Ec10B9Db` — **ウォレットの署名ダイアログは 5 回**（受取人 5 人 = 5 署名。ガス代なし）
- リレイヤー（tx 送信者）: `0x80D14aD710bfB01d2814f38f4CCd8971232bA91a`（専用ウォレット）
- 受取人: その場で生成した使い捨てアドレス（鍵は保存せず破棄。個人情報なし）。バッジ内容はテスト用の文言のみ（"Bulk Badge Test (EAS 42)" / test / "bulk issuance test - non-personal test text"、有効期限なし）
- 送信前に `relay --dry-run`（検証 + シミュレーション）→ 送信。`CONFIRM_REAL_BROADCAST=USER_APPROVED` 使用。

| 操作 | Tx ハッシュ（全桁） | ブロック | 時刻 | to | ガス | ガス価格 | 手数料 (TEST42) |
|---|---|---|---|---|---|---|---|
| まとめて発行 5 件（`multiAttestByDelegation`） | `0x07b8568fd58963be4a1d0eb1fff7443b2ff2ef38e90de6f81ff447a1690ea85f` | 5007496 | 2026-12-08 15:51:09 JST | EIP712Proxy | 2,167,766（1 件あたり約 433,553） | 5.625 gwei | 0.01219368375 |

- 状態: RPC の receipt で `success`。`Attested` ログ 5 件。各 UID の `EAS.getAttestation`（recipient・schema・未取り消し）と `proxy.getAttester(uid)` = 署名者を RPC で独立に確認。Blockscout（https://testnet-scan.infinitedrive.xyz/tx/0x07b8568fd58963be4a1d0eb1fff7443b2ff2ef38e90de6f81ff447a1690ea85f）にも反映済み。
- 手数料の合計（この実行）: **0.01219368375 TEST42**（上限 0.05 TEST42 以内）。リレイヤー残高: 0.5 → 0.48780631625 TEST42（15:52 JST、減少 = tx のガス代と一致）。

| # | 受取人 | UID |
|---|---|---|
| 1 | `0x9CE608315B559Ab5D1577A2BE7a24D66E1fa6F43` | `0x6eaecef1df506ce06183b5c7f4de3be64d4f5100e7a67b76d5ebce9c7cc373c8` |
| 2 | `0xeb3f6d7065b80DFBbaF1223e5C1F83fE0b5a4b94` | `0xaf85a29ecfa847c9be006303b18c9799531e0326043bd7da028968d0f0f8706b` |
| 3 | `0x36Da1fD14420D69DD93ec5Dc62ed220393080B07` | `0x8e36a0a56b4c37951ebc070f1cc5f84117095d86ff324605c01b9cc54e22bc3d` |
| 4 | `0x35d05c4B0702702473a0Ab3F463131F2c1CCc0d9` | `0x5a8c1e9845bb5c8fc49426fe83ad208701f7a8ccbe55218e7ae76f3176e157e0` |
| 5 | `0xC210AA1CDF271EE99F584171ea8fBfD180BA9305` | `0x93d96b33c68e3311c22eb1068a7d4747d4fd9120ae811432ef502687758dfb29` |

- 画面の結果表・CSV ダウンロード（`result.csv`）の内容が、リレイヤー出力・チェーン上の値と一致することを E2E で確認（スクリーンショット: `/workspace/eas-42-badge-app-shots/v3/`）。
- 通算（この文書の全実行）: 10 Tx + 1 Tx（まとめて発行）。デプロイヤーの手数料は上の「合計」のまま（0.0166900050 TEST42）。
