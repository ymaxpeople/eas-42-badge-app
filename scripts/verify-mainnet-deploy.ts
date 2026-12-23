/**
 * Phase B: メインネットデプロイ結果の読み取り専用検証 CLI。
 *
 * 使い方（リポジトリ直下で実行）:
 *   npx tsx scripts/verify-mainnet-deploy.ts \
 *     --registry 0x... --eas 0x... --proxy 0x... --pool 0x... \
 *     --event-schema 0x... --supporter-schema 0x... \
 *     --gas-fish-relay 0x... --gas-fish-schema 0x...
 *   npx tsx scripts/verify-mainnet-deploy.ts --file mainnet-deploy.json
 *
 * 署名・送信は一切行わない。終了コード: 0 = ALL PASS, 1 = FAIL あり, 2 = 引数エラー。
 */
import {
  createFetchRpc,
  formatReport,
  parseArgs,
  verifyDeployment,
} from "./verifyMainnetDeployCore";

async function main() {
  let parsed;
  try {
    parsed = parseArgs(process.argv.slice(2));
  } catch (e) {
    console.error("引数エラー: " + (e as Error).message);
    process.exit(2);
  }
  const rpc = createFetchRpc(parsed.rpcUrl);
  const report = await verifyDeployment(rpc, parsed.addresses, {
    expectedChainId: parsed.expectedChainId,
    artifactsDir: parsed.artifactsDir,
  });
  if (parsed.json) {
    console.log(
      JSON.stringify(
        {
          ...report,
          chainId: report.chainId.toString(),
          poolBalanceWei: report.poolBalanceWei?.toString() ?? null,
          gasFishRelayBalanceWei: report.gasFishRelayBalanceWei?.toString() ?? null,
          addresses: parsed.addresses,
        },
        null,
        2,
      ),
    );
  } else {
    console.log(formatReport(report, parsed.addresses, parsed.rpcUrl));
  }
  process.exit(report.ok ? 0 : 1);
}

main().catch((e) => {
  console.error("検証中にエラー: " + ((e as Error).message ?? String(e)));
  process.exit(1);
});
