// SPDX-License-Identifier: MIT
pragma solidity 0.8.29;

import { Script, console2 } from "forge-std/Script.sol";
import { VmSafe } from "forge-std/Vm.sol";
import { IEAS, Attestation } from "eas-contracts/IEAS.sol";
import { ISchemaRegistry, SchemaRecord } from "eas-contracts/ISchemaRegistry.sol";
import { ISchemaResolver } from "eas-contracts/resolver/ISchemaResolver.sol";
import { OwnerlessGasFishRelay } from "../src/OwnerlessGasFishRelay.sol";

/// @title DeployGasFishTestnet
/// @notice 42 Chain テストネット（EVM 421018001）の既存 SchemaRegistry / EAS を使い、
///         Gas FISH 連動バッジのスキーマ登録（revocable=false）と OwnerlessGasFishRelay のデプロイを行うスクリプト。
///
/// 安全装置:
///   - block.chainid == 421018001 以外では停止（ローカル fork リハーサル用に GAS_FISH_ALLOW_CHAIN_ID で明示許可した場合のみ続行）。
///   - --broadcast は本タスクの範囲外。実行する場合はユーザー承認後に行うこと。このスクリプトは秘密鍵を読まない。
///   - 宛先は GAS_FISH_BURNS_ADDRESS / GAS_FISH_INTERNAL_ADDRESS 環境変数で指定できる。未指定時はテストネット用の
///     決定的なモック EOA（実際の Gas FISH アドレスではない）を使う。
contract DeployGasFishTestnet is Script {
    uint256 public constant TESTNET_CHAIN_ID = 421018001;

    address public constant TESTNET_SCHEMA_REGISTRY = 0xc0Cf33a5514D45aE46729bEdD4edcB3ad97972CC;
    address public constant TESTNET_EAS = 0xc1e5e6d5d7A9eF0B3534847b701102A6Bd5a5305;

    string public constant GAS_FISH_SCHEMA = "uint8 targetId,uint256 amountWei,uint32 contributionCount,uint256 cumulativeWei";
    uint256 public constant MIN_AMOUNT = 0.1 ether;

    /// @dev テストネットのドライラン専用モック宛先（実在の Gas FISH アドレスではない）。
    address public constant MOCK_BURNS = 0x00000000000000000000000000000000B0420000;
    address public constant MOCK_INTERNAL = 0x00000000000000000000000000000000142e0001;

    error WrongChain(uint256 actual, uint256 allowedOverride);
    error MissingCode(address target);
    error RegistryMismatch(address actual);
    error PostDeployCheckFailed(string what);

    struct Deployed {
        bytes32 schemaUid;
        OwnerlessGasFishRelay relay;
        address burns;
        address internalOps;
    }

    function run() external returns (Deployed memory d) {
        uint256 allowed = vm.envOr("GAS_FISH_ALLOW_CHAIN_ID", uint256(0));
        if (block.chainid != TESTNET_CHAIN_ID && block.chainid != allowed) revert WrongChain(block.chainid, allowed);
        if (vm.isContext(VmSafe.ForgeContext.ScriptBroadcast)) {
            console2.log("WARNING: --broadcast requested. Broadcasting requires explicit user approval.");
        }

        if (TESTNET_SCHEMA_REGISTRY.code.length == 0) revert MissingCode(TESTNET_SCHEMA_REGISTRY);
        if (TESTNET_EAS.code.length == 0) revert MissingCode(TESTNET_EAS);
        address reg = address(IEAS(TESTNET_EAS).getSchemaRegistry());
        if (reg != TESTNET_SCHEMA_REGISTRY) revert RegistryMismatch(reg);

        d.burns = vm.envOr("GAS_FISH_BURNS_ADDRESS", MOCK_BURNS);
        d.internalOps = vm.envOr("GAS_FISH_INTERNAL_ADDRESS", MOCK_INTERNAL);

        console2.log("chainId:", block.chainid);
        console2.log("sender:", msg.sender);
        console2.log("burns (targetId 0):", d.burns);
        console2.log("internal (targetId 1):", d.internalOps);

        vm.startBroadcast();
        d.schemaUid =
            ISchemaRegistry(TESTNET_SCHEMA_REGISTRY).register(GAS_FISH_SCHEMA, ISchemaResolver(address(0)), false);
        d.relay = new OwnerlessGasFishRelay(
            IEAS(TESTNET_EAS), d.schemaUid, payable(d.burns), payable(d.internalOps), MIN_AMOUNT
        );
        vm.stopBroadcast();

        _verify(d);
        _report(d);
    }

    function _verify(Deployed memory d) internal view {
        SchemaRecord memory rec = ISchemaRegistry(TESTNET_SCHEMA_REGISTRY).getSchema(d.schemaUid);
        _require(rec.uid == d.schemaUid, "schema exists");
        _require(!rec.revocable, "schema non-revocable");
        _require(address(rec.resolver) == address(0), "schema resolver 0");
        _require(keccak256(bytes(rec.schema)) == keccak256(bytes(GAS_FISH_SCHEMA)), "schema string");
        _require(address(d.relay.eas()) == TESTNET_EAS, "relay eas");
        _require(d.relay.schemaUid() == d.schemaUid, "relay schema");
        _require(d.relay.burnsAddress() == d.burns, "relay burns");
        _require(d.relay.internalAddress() == d.internalOps, "relay internal");
        _require(d.relay.minAmountWei() == MIN_AMOUNT, "relay min");
        _require(address(d.relay).balance == 0, "relay balance 0");
    }

    function _require(bool ok, string memory what) internal pure {
        if (!ok) revert PostDeployCheckFailed(what);
    }

    function _report(Deployed memory d) internal pure {
        console2.log("");
        console2.log("=== Gas FISH relay deploy result (simulation unless --broadcast) ===");
        console2.log("OwnerlessGasFishRelay:", address(d.relay));
        console2.log("gasFishSchemaUid:");
        console2.logBytes32(d.schemaUid);
        console2.log("Post-deploy checks passed.");
    }
}
