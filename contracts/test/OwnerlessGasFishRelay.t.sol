// SPDX-License-Identifier: MIT
pragma solidity 0.8.29;

import { Test, Vm } from "forge-std/Test.sol";
import { SchemaRegistry } from "eas-contracts/SchemaRegistry.sol";
import { ISchemaRegistry } from "eas-contracts/ISchemaRegistry.sol";
import { EAS } from "eas-contracts/EAS.sol";
import { IEAS, Attestation } from "eas-contracts/IEAS.sol";
import { ISchemaResolver } from "eas-contracts/resolver/ISchemaResolver.sol";
import { OwnerlessGasFishRelay } from "../src/OwnerlessGasFishRelay.sol";

// ---------------------------------------------------------------------------
// Attack helpers
// ---------------------------------------------------------------------------
/// @dev 宛先として登録され、42 を受け取った瞬間に relay.contribute へ再入を試みる。
contract GasFishReenterer {
    OwnerlessGasFishRelay public relay;
    uint256 public reentryAttempts;
    uint256 public reentryFailures;
    bytes public lastRevertData;
    bool public active;

    function setRelay(OwnerlessGasFishRelay r) external {
        relay = r;
    }

    function setActive(bool a) external {
        active = a;
    }

    function contribute(uint8 targetId) external payable returns (bytes32) {
        return relay.contribute{ value: msg.value }(targetId);
    }

    receive() external payable {
        if (!active) return;
        reentryAttempts++;
        (bool ok, bytes memory ret) = address(relay).call{ value: 0.1 ether }(abi.encodeCall(OwnerlessGasFishRelay.contribute, (1)));
        if (!ok) {
            reentryFailures++;
            lastRevertData = ret;
        }
    }
}

contract GasFishRevertingReceiver {
    receive() external payable {
        revert("no thanks");
    }
}

contract OwnerlessGasFishRelayTest is Test {
    SchemaRegistry registry;
    EAS eas;
    OwnerlessGasFishRelay relay;

    bytes32 schema;

    address payable burns = payable(address(0xB0123));
    address payable internalOps = payable(address(0x17E12));
    address alice = address(0xA11CE);
    address bob = address(0xB0B);

    uint256 constant MIN = 0.1 ether;
    string constant SCHEMA = "uint8 targetId,uint256 amountWei,uint32 contributionCount,uint256 cumulativeWei";

    event GasFishContributed(
        address indexed contributor,
        uint8 indexed targetId,
        address indexed destination,
        uint256 amountWei,
        uint32 contributionCount,
        uint256 cumulativeWei,
        bytes32 attestationUid
    );

    function setUp() public {
        vm.warp(1_800_000_000);
        registry = new SchemaRegistry();
        eas = new EAS(ISchemaRegistry(address(registry)));
        schema = registry.register(SCHEMA, ISchemaResolver(address(0)), false);
        relay = new OwnerlessGasFishRelay(IEAS(address(eas)), schema, burns, internalOps, MIN);
        vm.deal(alice, 100 ether);
        vm.deal(bob, 100 ether);
    }

    // -----------------------------------------------------------------
    // helpers
    // -----------------------------------------------------------------
    function _contribute(address who, uint8 targetId, uint256 amount) internal returns (bytes32 uid) {
        vm.prank(who);
        uid = relay.contribute{ value: amount }(targetId);
    }

    function _decode(bytes32 uid)
        internal
        view
        returns (uint8 targetId, uint256 amountWei, uint32 count, uint256 cumulative, Attestation memory a)
    {
        a = eas.getAttestation(uid);
        (targetId, amountWei, count, cumulative) = abi.decode(a.data, (uint8, uint256, uint32, uint256));
    }

    function _assertBadge(
        bytes32 uid,
        address recipient,
        uint8 expTarget,
        uint256 expAmount,
        uint32 expCount,
        uint256 expCumulative
    ) internal view {
        (uint8 t, uint256 amt, uint32 c, uint256 cum, Attestation memory a) = _decode(uid);
        assertEq(a.uid, uid, "uid");
        assertTrue(uid != bytes32(0), "uid nonzero");
        assertEq(a.schema, schema, "schema");
        assertEq(a.recipient, recipient, "recipient");
        assertEq(a.attester, address(relay), "attester is relay");
        assertEq(a.expirationTime, 0, "no expiration");
        assertEq(a.revocationTime, 0, "not revoked");
        assertFalse(a.revocable, "non-revocable");
        assertEq(a.refUID, bytes32(0), "no ref");
        assertEq(t, expTarget, "targetId");
        assertEq(amt, expAmount, "amountWei");
        assertEq(c, expCount, "contributionCount");
        assertEq(cum, expCumulative, "cumulativeWei");
    }

    // -----------------------------------------------------------------
    // Constructor
    // -----------------------------------------------------------------
    function test_constructor_setsImmutables() public view {
        assertEq(address(relay.eas()), address(eas));
        assertEq(relay.schemaUid(), schema);
        assertEq(relay.burnsAddress(), burns);
        assertEq(relay.internalAddress(), internalOps);
        assertEq(relay.minAmountWei(), MIN);
        assertEq(relay.TARGET_BURNS(), 0);
        assertEq(relay.TARGET_INTERNAL(), 1);
        assertEq(relay.destinationOf(0), burns);
        assertEq(relay.destinationOf(1), internalOps);
        assertEq(address(relay).balance, 0);
    }

    function test_destinationOf_rejectsInvalidTarget() public {
        vm.expectRevert(abi.encodeWithSelector(OwnerlessGasFishRelay.InvalidTarget.selector, uint8(2)));
        relay.destinationOf(2);
    }

    function test_constructor_rejectsZeroEas() public {
        vm.expectRevert(OwnerlessGasFishRelay.ZeroAddress.selector);
        new OwnerlessGasFishRelay(IEAS(address(0)), schema, burns, internalOps, MIN);
    }

    function test_constructor_rejectsZeroBurns() public {
        vm.expectRevert(OwnerlessGasFishRelay.ZeroAddress.selector);
        new OwnerlessGasFishRelay(IEAS(address(eas)), schema, payable(address(0)), internalOps, MIN);
    }

    function test_constructor_rejectsZeroInternal() public {
        vm.expectRevert(OwnerlessGasFishRelay.ZeroAddress.selector);
        new OwnerlessGasFishRelay(IEAS(address(eas)), schema, burns, payable(address(0)), MIN);
    }

    function test_constructor_rejectsDuplicateDestinations() public {
        vm.expectRevert(OwnerlessGasFishRelay.InvalidConfiguration.selector);
        new OwnerlessGasFishRelay(IEAS(address(eas)), schema, burns, burns, MIN);
    }

    function test_constructor_rejectsZeroSchema() public {
        vm.expectRevert(OwnerlessGasFishRelay.InvalidConfiguration.selector);
        new OwnerlessGasFishRelay(IEAS(address(eas)), bytes32(0), burns, internalOps, MIN);
    }

    function test_constructor_rejectsZeroMinAmount() public {
        vm.expectRevert(OwnerlessGasFishRelay.InvalidConfiguration.selector);
        new OwnerlessGasFishRelay(IEAS(address(eas)), schema, burns, internalOps, 0);
    }

    function test_constructor_rejectsEoaEas() public {
        vm.expectRevert(OwnerlessGasFishRelay.InvalidConfiguration.selector);
        new OwnerlessGasFishRelay(IEAS(address(0x1234)), schema, burns, internalOps, MIN);
    }

    function test_constructor_rejectsUnknownSchema() public {
        vm.expectRevert(OwnerlessGasFishRelay.GasFishSchemaMustBeNonRevocable.selector);
        new OwnerlessGasFishRelay(IEAS(address(eas)), keccak256("nope"), burns, internalOps, MIN);
    }

    function test_constructor_rejectsRevocableSchema() public {
        bytes32 rev = registry.register(SCHEMA, ISchemaResolver(address(0)), true);
        vm.expectRevert(OwnerlessGasFishRelay.GasFishSchemaMustBeNonRevocable.selector);
        new OwnerlessGasFishRelay(IEAS(address(eas)), rev, burns, internalOps, MIN);
    }

    // -----------------------------------------------------------------
    // contribute
    // -----------------------------------------------------------------
    function test_contribute_burns_exactMinimum() public {
        uint256 before = burns.balance;
        vm.expectEmit(true, true, true, false, address(relay));
        emit GasFishContributed(alice, 0, burns, MIN, 1, MIN, bytes32(0));
        bytes32 uid = _contribute(alice, 0, MIN);

        assertEq(burns.balance - before, MIN, "100% forwarded to burns");
        assertEq(internalOps.balance, 0, "internal untouched");
        assertEq(address(relay).balance, 0, "relay holds nothing");
        _assertBadge(uid, alice, 0, MIN, 1, MIN);
        assertEq(relay.contributionCount(alice), 1);
        assertEq(relay.cumulativeWei(alice), MIN);
        assertEq(relay.totalForwardedWei(0), MIN);
        assertEq(relay.totalContributions(), 1);
    }

    function test_contribute_internal_exactMinimum() public {
        bytes32 uid = _contribute(alice, 1, MIN);
        assertEq(internalOps.balance, MIN, "100% forwarded to internal");
        assertEq(burns.balance, 0, "burns untouched");
        assertEq(address(relay).balance, 0);
        _assertBadge(uid, alice, 1, MIN, 1, MIN);
        assertEq(relay.totalForwardedWei(1), MIN);
    }

    function test_contribute_burns_largerAmount() public {
        uint256 amt = 12.345 ether;
        bytes32 uid = _contribute(alice, 0, amt);
        assertEq(burns.balance, amt);
        assertEq(address(relay).balance, 0);
        _assertBadge(uid, alice, 0, amt, 1, amt);
    }

    function test_contribute_internal_largerAmount() public {
        uint256 amt = 1_000_000 ether;
        vm.deal(alice, amt);
        bytes32 uid = _contribute(alice, 1, amt);
        assertEq(internalOps.balance, amt);
        assertEq(address(relay).balance, 0);
        _assertBadge(uid, alice, 1, amt, 1, amt);
    }

    function test_contribute_emitsFullEvent() public {
        vm.recordLogs();
        bytes32 uid = _contribute(alice, 1, 0.5 ether);
        Vm.Log[] memory logs = vm.getRecordedLogs();
        bytes32 sig = keccak256("GasFishContributed(address,uint8,address,uint256,uint32,uint256,bytes32)");
        bool found;
        for (uint256 i; i < logs.length; i++) {
            if (logs[i].emitter == address(relay) && logs[i].topics[0] == sig) {
                found = true;
                assertEq(address(uint160(uint256(logs[i].topics[1]))), alice);
                assertEq(uint256(logs[i].topics[2]), 1);
                assertEq(address(uint160(uint256(logs[i].topics[3]))), internalOps);
                (uint256 amt, uint32 c, uint256 cum, bytes32 evUid) =
                    abi.decode(logs[i].data, (uint256, uint32, uint256, bytes32));
                assertEq(amt, 0.5 ether);
                assertEq(c, 1);
                assertEq(cum, 0.5 ether);
                assertEq(evUid, uid);
            }
        }
        assertTrue(found, "event emitted");
    }

    function test_contribute_multipleAcrossBothTargets() public {
        bytes32 u1 = _contribute(alice, 0, MIN);
        bytes32 u2 = _contribute(alice, 1, 0.4 ether);
        bytes32 u3 = _contribute(alice, 0, 1 ether);
        bytes32 u4 = _contribute(alice, 1, 2 ether);

        assertTrue(u1 != u2 && u2 != u3 && u3 != u4 && u1 != u3 && u1 != u4 && u2 != u4, "every contribution issues a new badge");
        uint256 total = MIN + 0.4 ether + 1 ether + 2 ether;
        _assertBadge(u1, alice, 0, MIN, 1, MIN);
        _assertBadge(u2, alice, 1, 0.4 ether, 2, MIN + 0.4 ether);
        _assertBadge(u3, alice, 0, 1 ether, 3, MIN + 0.4 ether + 1 ether);
        _assertBadge(u4, alice, 1, 2 ether, 4, total);

        (uint32 c, uint256 cum) = relay.contributorStats(alice);
        assertEq(c, 4);
        assertEq(cum, total);
        assertEq(burns.balance, MIN + 1 ether);
        assertEq(internalOps.balance, 0.4 ether + 2 ether);
        assertEq(relay.totalForwardedWei(0), MIN + 1 ether);
        assertEq(relay.totalForwardedWei(1), 0.4 ether + 2 ether);
        assertEq(relay.totalContributions(), 4);
        assertEq(address(relay).balance, 0);
    }

    function test_contribute_countsArePerContributor() public {
        _contribute(alice, 0, MIN);
        _contribute(alice, 0, MIN);
        bytes32 ub = _contribute(bob, 1, 3 ether);
        _assertBadge(ub, bob, 1, 3 ether, 1, 3 ether);
        assertEq(relay.contributionCount(alice), 2);
        assertEq(relay.contributionCount(bob), 1);
        assertEq(relay.totalContributions(), 3);
    }

    function testFuzz_contribute_forwardsAll(uint8 targetId, uint96 amount) public {
        targetId = uint8(bound(targetId, 0, 1));
        uint256 amt = bound(amount, MIN, 1_000_000 ether);
        vm.deal(alice, amt);
        address dest = targetId == 0 ? burns : internalOps;
        uint256 before = dest.balance;
        bytes32 uid = _contribute(alice, targetId, amt);
        assertEq(dest.balance - before, amt);
        assertEq(address(relay).balance, 0);
        _assertBadge(uid, alice, targetId, amt, 1, amt);
    }

    // -----------------------------------------------------------------
    // Reverts
    // -----------------------------------------------------------------
    function test_contribute_revertsBelowMinimum_zero() public {
        vm.prank(alice);
        vm.expectRevert(abi.encodeWithSelector(OwnerlessGasFishRelay.AmountBelowMinimum.selector, 0, MIN));
        relay.contribute{ value: 0 }(0);
    }

    function test_contribute_revertsBelowMinimum_oneWeiShort() public {
        vm.prank(alice);
        vm.expectRevert(abi.encodeWithSelector(OwnerlessGasFishRelay.AmountBelowMinimum.selector, MIN - 1, MIN));
        relay.contribute{ value: MIN - 1 }(1);
        assertEq(relay.contributionCount(alice), 0);
    }

    function test_contribute_revertsInvalidTarget() public {
        vm.startPrank(alice);
        vm.expectRevert(abi.encodeWithSelector(OwnerlessGasFishRelay.InvalidTarget.selector, uint8(2)));
        relay.contribute{ value: 1 ether }(2);
        vm.expectRevert(abi.encodeWithSelector(OwnerlessGasFishRelay.InvalidTarget.selector, uint8(255)));
        relay.contribute{ value: 1 ether }(255);
        vm.stopPrank();
        assertEq(burns.balance + internalOps.balance, 0);
    }

    function test_directTransfer_receive_reverts() public {
        vm.prank(alice);
        (bool ok, bytes memory ret) = address(relay).call{ value: 1 ether }("");
        assertFalse(ok);
        assertEq(bytes4(ret), OwnerlessGasFishRelay.DirectTransferNotAllowed.selector);
        assertEq(address(relay).balance, 0);
    }

    function test_directTransfer_fallback_reverts() public {
        vm.prank(alice);
        (bool ok, bytes memory ret) = address(relay).call{ value: 1 ether }(hex"deadbeef");
        assertFalse(ok);
        assertEq(bytes4(ret), OwnerlessGasFishRelay.DirectTransferNotAllowed.selector);

        // calldata なし・value なしの fallback も拒否
        vm.prank(alice);
        (ok, ret) = address(relay).call(hex"deadbeef");
        assertFalse(ok);
        assertEq(bytes4(ret), OwnerlessGasFishRelay.DirectTransferNotAllowed.selector);
        assertEq(address(relay).balance, 0);
    }

    function test_contribute_revertsWhenDestinationRejects() public {
        GasFishRevertingReceiver bad = new GasFishRevertingReceiver();
        OwnerlessGasFishRelay r =
            new OwnerlessGasFishRelay(IEAS(address(eas)), schema, payable(address(bad)), internalOps, MIN);
        vm.prank(alice);
        vm.expectRevert(
            abi.encodeWithSelector(OwnerlessGasFishRelay.ForwardFailed.selector, address(bad), uint256(1 ether))
        );
        r.contribute{ value: 1 ether }(0);
        assertEq(r.contributionCount(alice), 0, "state rolled back");
        assertEq(address(r).balance, 0);

        // もう一方の宛先が拒否する場合
        OwnerlessGasFishRelay r2 =
            new OwnerlessGasFishRelay(IEAS(address(eas)), schema, burns, payable(address(bad)), MIN);
        vm.prank(alice);
        vm.expectRevert(
            abi.encodeWithSelector(OwnerlessGasFishRelay.ForwardFailed.selector, address(bad), uint256(1 ether))
        );
        r2.contribute{ value: 1 ether }(1);
    }

    function test_contribute_reentrancyBlocked() public {
        GasFishReenterer attacker = new GasFishReenterer();
        OwnerlessGasFishRelay r =
            new OwnerlessGasFishRelay(IEAS(address(eas)), schema, payable(address(attacker)), internalOps, MIN);
        attacker.setRelay(r);
        attacker.setActive(true);
        vm.deal(address(attacker), 1 ether);

        vm.prank(address(attacker));
        bytes32 uid = attacker.contribute{ value: MIN }(0);

        assertEq(attacker.reentryAttempts(), 1, "reentry attempted");
        assertEq(attacker.reentryFailures(), 1, "reentry reverted");
        assertEq(
            bytes4(attacker.lastRevertData()), OwnerlessGasFishRelay.ReentrancyGuardReentrantCall.selector, "guard error"
        );
        assertEq(r.contributionCount(address(attacker)), 1, "counted once");
        assertEq(r.totalContributions(), 1);
        assertEq(address(attacker).balance, 1 ether, "balance unchanged: sent MIN, received MIN back");
        assertEq(address(r).balance, 0);
        Attestation memory a = eas.getAttestation(uid);
        assertEq(a.attester, address(r), "attester is relay");
        assertEq(a.recipient, address(attacker));
        assertFalse(a.revocable);
        (uint8 t, uint256 amt, uint32 c, uint256 cum) = abi.decode(a.data, (uint8, uint256, uint32, uint256));
        assertEq(t, 0);
        assertEq(amt, MIN);
        assertEq(c, 1);
        assertEq(cum, MIN);
    }

    // -----------------------------------------------------------------
    // Ownerless guarantees
    // -----------------------------------------------------------------
    function test_noOwnerWithdrawPauseFunctions() public {
        string[16] memory sigs = [
            "owner()",
            "admin()",
            "getOwner()",
            "transferOwnership(address)",
            "renounceOwnership()",
            "withdraw()",
            "withdraw(address)",
            "withdraw(uint256)",
            "withdrawAll()",
            "pause()",
            "unpause()",
            "paused()",
            "upgradeTo(address)",
            "upgradeToAndCall(address,bytes)",
            "setDestination(uint8,address)",
            "selfdestruct(address)"
        ];
        for (uint256 i; i < sigs.length; i++) {
            (bool ok,) = address(relay).call(abi.encodeWithSignature(sigs[i]));
            assertFalse(ok, sigs[i]);
        }
        // 失敗した呼び出しのあとでも残高は 0 のまま
        assertEq(address(relay).balance, 0);
    }
}
