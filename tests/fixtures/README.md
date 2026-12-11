# テスト用フィクスチャ

単体テスト（`npm test`）が、EIP-712 の定義やスキーマをソース・実データと照合するために読むファイルです。
以前は開発環境のローカルパス（`/workspace/eas-42/...`）を直接読んでいたため、ほかの環境や CI ではテストが失敗しました。
どの環境でも同じテストが走るように、ここにコピーしてリポジトリに含めています。

| ファイル | 出典 |
|---|---|
| `eas-contracts/EIP712Proxy.sol` | [ethereum-attestation-service/eas-contracts](https://github.com/ethereum-attestation-service/eas-contracts) `e6e9702`（MIT License） |
| `eas-contracts/SchemaRegistry.sol` | 同上（MIT License） |
| `openzeppelin/EIP712.sol` | [OpenZeppelin/openzeppelin-contracts](https://github.com/OpenZeppelin/openzeppelin-contracts) `v5.3.0`（MIT License） |
| `deploy/Deploy.s.sol` | テストネットへの EAS デプロイに使ったスクリプト（バッジスキーマ文字列の定義元） |
| `delegated/attest-typed-data.json` | テストネットで実際に使われた EIP712Proxy の Attest 型付きデータ（署名は含みません） |
| `delegated/revoke-typed-data.json` | テストネットで実際に使われた EIP712Proxy の Revoke 型付きデータ（署名は含みません） |
