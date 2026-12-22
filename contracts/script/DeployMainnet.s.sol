// SPDX-License-Identifier: MIT
pragma solidity 0.8.29;

import { Script, console2 } from "forge-std/Script.sol";
import { VmSafe } from "forge-std/Vm.sol";
import { SchemaRegistry } from "eas-contracts/SchemaRegistry.sol";
import { EAS } from "eas-contracts/EAS.sol";
import { IEAS } from "eas-contracts/IEAS.sol";
import { ISchemaRegistry, SchemaRecord } from "eas-contracts/ISchemaRegistry.sol";
import { ISchemaResolver } from "eas-contracts/resolver/ISchemaResolver.sol";
import { EIP712Proxy } from "eas-contracts/eip712/proxy/EIP712Proxy.sol";
import { OwnerlessDonationRelayPool } from "../src/OwnerlessDonationRelayPool.sol";

/// @title DeployMainnet
/// @notice 42 Chain メインネット（EVM 421018）へ EAS 一式・2 スキーマ・OwnerlessDonationRelayPool を
///         6 トランザクションで順番にデプロイする Foundry スクリプト（Phase B）。
///
/// 手順（1 つの --sender アカウントから nonce 順に 6 件）:
///   1. SchemaRegistry
///   2. EAS(schemaRegistry)
///   3. EIP712Proxy(eas, "EIP712Proxy")
///   4. SchemaRegistry.register(イベントバッジスキーマ, address(0), revocable=true)
///   5. SchemaRegistry.register(サポーターバッジスキーマ, address(0), revocable=false)
///   6. OwnerlessDonationRelayPool(Config)  ※承認済みパラメータ固定
///
/// 安全装置:
///   - block.chainid == 421018 以外では停止（リハーサル用に PHASE_B_ALLOW_CHAIN_ID で別チェーンを明示許可した場合のみ続行）。
///   - --broadcast 時は PHASE_B_EXPECTED_DEPLOYER に署名アカウントのアドレスを必須指定し、--sender と一致しなければ停止。
///   - このスクリプトは秘密鍵を読まない。署名は --ledger / --trezor / --interactive などユーザー側で行う。
///   - デプロイ後に bytecode・参照関係・EIP-712 ドメイン・スキーマ内容・Pool の immutable 値を検証し、
///     1 つでも不一致なら revert する。
contract DeployMainnet is Script {
    uint256 public constant MAINNET_CHAIN_ID = 421018;

    string public constant EVENT_SCHEMA = "string eventName,string category,string description";
    string public constant SUPPORTER_SCHEMA = "uint8 tier,uint256 amountWei,uint32 donationCount,uint256 cumulativeWei";
    string public constant PROXY_NAME = "EIP712Proxy";
    string public constant PROXY_VERSION = "1.4.0";

    // 承認済みパラメータ（Phase A テストネットと同一）
    uint256 public constant MIN_DONATION = 0.01 ether;
    uint256 public constant TIER2 = 0.1 ether;
    uint256 public constant TIER3 = 1 ether;
    uint256 public constant MAX_GAS_PRICE = 20 gwei;
    uint256 public constant BASE_FEE_MULTIPLIER = 2;
    uint256 public constant MAX_REIMBURSEMENT_PER_TX = 0.02 ether;
    uint256 public constant DAILY_BUDGET = 0.05 ether;
    uint256 public constant MAX_DEADLINE_WINDOW = 1 hours;
    uint256 public constant MAX_DATA_BYTES = 1024;

    error WrongChain(uint256 actual, uint256 allowedOverride);
    error DeployerMismatch(address sender, address expected);
    error ExpectedDeployerRequired();
    error DeployerHasCode(address sender);
    error DeployerNonceNotZero(address sender, uint64 nonce);
    error PostDeployCheckFailed(string what);

    struct Deployed {
        SchemaRegistry registry;
        EAS eas;
        EIP712Proxy proxy;
        OwnerlessDonationRelayPool pool;
        bytes32 eventSchemaUid;
        bytes32 supporterSchemaUid;
        address deployer;
    }

    function run() external returns (Deployed memory d) {
        _checkChain();

        address sender = msg.sender;
        bool broadcasting = vm.isContext(VmSafe.ForgeContext.ScriptBroadcast);
        address expected = vm.envOr("PHASE_B_EXPECTED_DEPLOYER", address(0));
        if (broadcasting && expected == address(0)) revert ExpectedDeployerRequired();
        if (expected != address(0) && expected != sender) revert DeployerMismatch(sender, expected);
        if (sender.code.length != 0) revert DeployerHasCode(sender);

        uint64 nonce = vm.getNonce(sender);
        console2.log("chainId:", block.chainid);
        console2.log("deployer (sender):", sender);
        console2.log("deployer nonce before:", nonce);
        if (nonce != 0) {
            // CREATE アドレスは deployer と nonce で決まる。nonce 0 以外でも動くが、事前計算と照合できなくなる。
            if (!vm.envOr("PHASE_B_ALLOW_NONZERO_NONCE", false)) revert DeployerNonceNotZero(sender, nonce);
            console2.log("WARNING: deployer nonce is not 0; precomputed addresses will differ.");
        }

        d.deployer = sender;

        vm.startBroadcast();
        // 1. SchemaRegistry
        d.registry = new SchemaRegistry();
        // 2. EAS
        d.eas = new EAS(ISchemaRegistry(address(d.registry)));
        // 3. EIP712Proxy
        d.proxy = new EIP712Proxy(IEAS(address(d.eas)), PROXY_NAME);
        // 4. Event badge schema (revocable)
        d.eventSchemaUid =
            d.registry.register(EVENT_SCHEMA, ISchemaResolver(address(0)), true);
        // 5. Supporter badge schema (non-revocable)
        d.supporterSchemaUid =
            d.registry.register(SUPPORTER_SCHEMA, ISchemaResolver(address(0)), false);
        // 6. OwnerlessDonationRelayPool
        d.pool = new OwnerlessDonationRelayPool(
            OwnerlessDonationRelayPool.Config({
                eas: IEAS(address(d.eas)),
                eip712Proxy: d.proxy,
                badgeSchemaUid: d.eventSchemaUid,
                supporterSchemaUid: d.supporterSchemaUid,
                minDonationWei: MIN_DONATION,
                tier2ThresholdWei: TIER2,
                tier3ThresholdWei: TIER3,
                maxGasPriceWei: MAX_GAS_PRICE,
                baseFeeMultiplier: BASE_FEE_MULTIPLIER,
                maxReimbursementPerTxWei: MAX_REIMBURSEMENT_PER_TX,
                dailyBudgetWei: DAILY_BUDGET,
                maxDeadlineWindowSec: MAX_DEADLINE_WINDOW,
                maxDataBytes: MAX_DATA_BYTES
            })
        );
        vm.stopBroadcast();

        verify(d);
        _report(d, nonce);
    }

    function _checkChain() internal view {
        uint256 allowed = vm.envOr("PHASE_B_ALLOW_CHAIN_ID", uint256(0));
        if (block.chainid != MAINNET_CHAIN_ID && block.chainid != allowed) revert WrongChain(block.chainid, allowed);
        if (block.chainid != MAINNET_CHAIN_ID) {
            console2.log("WARNING: not mainnet 421018 (rehearsal override active). chainId:", block.chainid);
        }
    }

    /// @notice デプロイ結果の検証。不一致があれば revert。
    function verify(Deployed memory d) public view {
        _require(address(d.registry).code.length > 0, "registry code");
        _require(address(d.eas).code.length > 0, "eas code");
        _require(address(d.proxy).code.length > 0, "proxy code");
        _require(address(d.pool).code.length > 0, "pool code");

        _require(address(d.eas.getSchemaRegistry()) == address(d.registry), "EAS.getSchemaRegistry");
        _require(address(d.proxy.getEAS()) == address(d.eas), "EIP712Proxy.getEAS");

        (, string memory name, string memory version, uint256 cid, address vc,,) = d.proxy.eip712Domain();
        _require(keccak256(bytes(name)) == keccak256(bytes(PROXY_NAME)), "proxy domain name");
        _require(keccak256(bytes(version)) == keccak256(bytes(PROXY_VERSION)), "proxy domain version");
        _require(cid == block.chainid, "proxy domain chainId");
        _require(vc == address(d.proxy), "proxy domain verifyingContract");

        SchemaRecord memory ev = d.registry.getSchema(d.eventSchemaUid);
        _require(ev.uid == d.eventSchemaUid && d.eventSchemaUid != bytes32(0), "event schema uid");
        _require(keccak256(bytes(ev.schema)) == keccak256(bytes(EVENT_SCHEMA)), "event schema string");
        _require(address(ev.resolver) == address(0), "event schema resolver");
        _require(ev.revocable, "event schema revocable");

        SchemaRecord memory sp = d.registry.getSchema(d.supporterSchemaUid);
        _require(sp.uid == d.supporterSchemaUid && d.supporterSchemaUid != bytes32(0), "supporter schema uid");
        _require(keccak256(bytes(sp.schema)) == keccak256(bytes(SUPPORTER_SCHEMA)), "supporter schema string");
        _require(address(sp.resolver) == address(0), "supporter schema resolver");
        _require(!sp.revocable, "supporter schema non-revocable");

        OwnerlessDonationRelayPool p = d.pool;
        _require(address(p.eas()) == address(d.eas), "pool.eas");
        _require(address(p.eip712Proxy()) == address(d.proxy), "pool.eip712Proxy");
        _require(p.badgeSchemaUid() == d.eventSchemaUid, "pool.badgeSchemaUid");
        _require(p.supporterSchemaUid() == d.supporterSchemaUid, "pool.supporterSchemaUid");
        _require(p.minDonationWei() == MIN_DONATION, "pool.minDonationWei");
        _require(p.tier2ThresholdWei() == TIER2, "pool.tier2ThresholdWei");
        _require(p.tier3ThresholdWei() == TIER3, "pool.tier3ThresholdWei");
        _require(p.maxGasPriceWei() == MAX_GAS_PRICE, "pool.maxGasPriceWei");
        _require(p.baseFeeMultiplier() == BASE_FEE_MULTIPLIER, "pool.baseFeeMultiplier");
        _require(p.maxReimbursementPerTxWei() == MAX_REIMBURSEMENT_PER_TX, "pool.maxReimbursementPerTxWei");
        _require(p.dailyBudgetWei() == DAILY_BUDGET, "pool.dailyBudgetWei");
        _require(p.maxDeadlineWindowSec() == MAX_DEADLINE_WINDOW, "pool.maxDeadlineWindowSec");
        _require(p.maxDataBytes() == MAX_DATA_BYTES, "pool.maxDataBytes");
        _require(address(p).balance == 0, "pool balance");

        // CREATE アドレスの事前計算と一致すること
        _require(address(d.registry) == vm.computeCreateAddress(d.deployer, vm.getNonce(d.deployer) - 6), "create addr registry");
    }

    function _require(bool ok, string memory what) internal pure {
        if (!ok) revert PostDeployCheckFailed(what);
    }

    function _report(Deployed memory d, uint64 nonceBefore) internal view {
        console2.log("");
        console2.log("=== Phase B deploy result (simulation unless --broadcast) ===");
        console2.log("SchemaRegistry:            ", address(d.registry));
        console2.log("EAS:                       ", address(d.eas));
        console2.log("EIP712Proxy:               ", address(d.proxy));
        console2.log("OwnerlessDonationRelayPool:", address(d.pool));
        console2.log("eventSchemaUid:            ");
        console2.logBytes32(d.eventSchemaUid);
        console2.log("supporterSchemaUid:        ");
        console2.logBytes32(d.supporterSchemaUid);
        console2.log("deployer nonce before/after:", nonceBefore, vm.getNonce(d.deployer));
        console2.log("All post-deploy checks passed.");
        console2.log("");
        console2.log("Verifier command (read-only):");
        console2.log(
            string.concat(
                "npx tsx scripts/verify-mainnet-deploy.ts --registry ",
                vm.toString(address(d.registry)),
                " --eas ",
                vm.toString(address(d.eas)),
                " --proxy ",
                vm.toString(address(d.proxy)),
                " --pool ",
                vm.toString(address(d.pool))
            )
        );
        console2.log(
            string.concat(
                "  --event-schema ", vm.toString(d.eventSchemaUid), " --supporter-schema ", vm.toString(d.supporterSchemaUid)
            )
        );
    }
}
