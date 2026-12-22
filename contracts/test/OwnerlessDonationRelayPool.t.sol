// SPDX-License-Identifier: MIT
pragma solidity 0.8.29;

import { Vm } from "forge-std/Vm.sol";
import { PoolTestBase, Reenterer, RevertingReceiver } from "./PoolTestBase.sol";
import { OwnerlessDonationRelayPool } from "../src/OwnerlessDonationRelayPool.sol";
import { IEAS, Attestation } from "eas-contracts/IEAS.sol";
import { ISchemaRegistry } from "eas-contracts/ISchemaRegistry.sol";
import { ISchemaResolver } from "eas-contracts/resolver/ISchemaResolver.sol";
import { SchemaRegistry } from "eas-contracts/SchemaRegistry.sol";
import { EAS } from "eas-contracts/EAS.sol";
import { EIP712Proxy, DelegatedProxyAttestationRequest, DelegatedProxyRevocationRequest } from "eas-contracts/eip712/proxy/EIP712Proxy.sol";

contract OwnerlessDonationRelayPoolTest is PoolTestBase {
    // -----------------------------------------------------------------
    // Constructor / immutability
    // -----------------------------------------------------------------
    function test_constructor_setsDefaults() public view {
        assertEq(address(pool.eas()), address(eas));
        assertEq(address(pool.eip712Proxy()), address(proxy));
        assertEq(pool.badgeSchemaUid(), badgeSchema);
        assertEq(pool.supporterSchemaUid(), supporterSchema);
        assertEq(pool.minDonationWei(), 0.01 ether);
        assertEq(pool.tier2ThresholdWei(), 0.1 ether);
        assertEq(pool.tier3ThresholdWei(), 1 ether);
        assertEq(pool.maxGasPriceWei(), 20 gwei);
        assertEq(pool.baseFeeMultiplier(), 2);
        assertEq(pool.maxReimbursementPerTxWei(), 0.02 ether);
        assertEq(pool.dailyBudgetWei(), 0.05 ether);
        assertEq(pool.maxDeadlineWindowSec(), 3600);
        assertEq(pool.maxDataBytes(), 1024);
    }

    function test_constructor_rejectsZeroAddresses() public {
        OwnerlessDonationRelayPool.Config memory c = defaultConfig();
        c.eas = IEAS(address(0));
        vm.expectRevert(OwnerlessDonationRelayPool.ZeroAddress.selector);
        new OwnerlessDonationRelayPool(c);
        c = defaultConfig();
        c.eip712Proxy = EIP712Proxy(payable(address(0)));
        vm.expectRevert(OwnerlessDonationRelayPool.ZeroAddress.selector);
        new OwnerlessDonationRelayPool(c);
    }

    function test_constructor_rejectsEOADependencies() public {
        OwnerlessDonationRelayPool.Config memory c = defaultConfig();
        c.eas = IEAS(address(0x1234));
        vm.expectRevert(OwnerlessDonationRelayPool.InvalidConfiguration.selector);
        new OwnerlessDonationRelayPool(c);
    }

    function test_constructor_rejectsBadParams() public {
        OwnerlessDonationRelayPool.Config memory c = defaultConfig();
        c.minDonationWei = 0;
        vm.expectRevert(OwnerlessDonationRelayPool.InvalidConfiguration.selector);
        new OwnerlessDonationRelayPool(c);

        c = defaultConfig();
        c.tier2ThresholdWei = c.minDonationWei - 1;
        vm.expectRevert(OwnerlessDonationRelayPool.InvalidConfiguration.selector);
        new OwnerlessDonationRelayPool(c);

        c = defaultConfig();
        c.tier3ThresholdWei = c.tier2ThresholdWei - 1;
        vm.expectRevert(OwnerlessDonationRelayPool.InvalidConfiguration.selector);
        new OwnerlessDonationRelayPool(c);

        c = defaultConfig();
        c.baseFeeMultiplier = 0;
        vm.expectRevert(OwnerlessDonationRelayPool.InvalidConfiguration.selector);
        new OwnerlessDonationRelayPool(c);

        c = defaultConfig();
        c.maxDeadlineWindowSec = 0;
        vm.expectRevert(OwnerlessDonationRelayPool.InvalidConfiguration.selector);
        new OwnerlessDonationRelayPool(c);

        c = defaultConfig();
        c.maxDataBytes = 0;
        vm.expectRevert(OwnerlessDonationRelayPool.InvalidConfiguration.selector);
        new OwnerlessDonationRelayPool(c);

        c = defaultConfig();
        c.dailyBudgetWei = 0;
        vm.expectRevert(OwnerlessDonationRelayPool.InvalidConfiguration.selector);
        new OwnerlessDonationRelayPool(c);

        c = defaultConfig();
        c.badgeSchemaUid = bytes32(0);
        vm.expectRevert(OwnerlessDonationRelayPool.InvalidConfiguration.selector);
        new OwnerlessDonationRelayPool(c);

        c = defaultConfig();
        c.supporterSchemaUid = c.badgeSchemaUid;
        vm.expectRevert(OwnerlessDonationRelayPool.InvalidConfiguration.selector);
        new OwnerlessDonationRelayPool(c);
    }

    function test_constructor_rejectsRevocableSupporterSchema() public {
        OwnerlessDonationRelayPool.Config memory c = defaultConfig();
        c.supporterSchemaUid = badgeSchema; // revocable = true
        c.badgeSchemaUid = supporterSchema;
        vm.expectRevert(OwnerlessDonationRelayPool.SupporterSchemaMustBeNonRevocable.selector);
        new OwnerlessDonationRelayPool(c);

        c = defaultConfig();
        c.supporterSchemaUid = keccak256("unregistered");
        vm.expectRevert(OwnerlessDonationRelayPool.SupporterSchemaMustBeNonRevocable.selector);
        new OwnerlessDonationRelayPool(c);
    }

    function test_noOwnerOrAdminSelectors() public {
        string[10] memory sigs = [
            "owner()", "withdraw()", "withdraw(uint256)", "pause()", "unpause()", "transferOwnership(address)",
            "upgradeTo(address)", "renounceOwnership()", "setDailyBudgetWei(uint256)", "destroy()"
        ];
        for (uint256 i; i < sigs.length; i++) {
            (bool ok,) = address(pool).call(abi.encodeWithSignature(sigs[i]));
            assertFalse(ok, sigs[i]);
        }
        (bool ok2,) = address(pool).call(abi.encodeWithSignature("withdraw(address)", donor));
        assertFalse(ok2);
    }

    // -----------------------------------------------------------------
    // Direct transfers rejected
    // -----------------------------------------------------------------
    function test_receive_reverts() public {
        vm.deal(donor, 1 ether);
        vm.prank(donor);
        (bool ok, bytes memory ret) = address(pool).call{ value: 0.5 ether }("");
        assertFalse(ok);
        assertEq(bytes4(ret), OwnerlessDonationRelayPool.DirectTransferNotAllowed.selector);
        assertEq(address(pool).balance, 0);
    }

    function test_fallback_withValue_reverts() public {
        vm.prank(donor);
        (bool ok, bytes memory ret) = address(pool).call{ value: 0.5 ether }(hex"deadbeef");
        assertFalse(ok);
        assertEq(bytes4(ret), OwnerlessDonationRelayPool.DirectTransferNotAllowed.selector);
    }

    function test_fallback_withoutValue_reverts() public {
        (bool ok, bytes memory ret) = address(pool).call(hex"deadbeef");
        assertFalse(ok);
        assertEq(bytes4(ret), OwnerlessDonationRelayPool.DirectTransferNotAllowed.selector);
    }

    // -----------------------------------------------------------------
    // donate()
    // -----------------------------------------------------------------
    function _checkSupporter(bytes32 uid, address who, uint8 tier, uint256 amount, uint32 count, uint256 cum) internal view {
        Attestation memory a = eas.getAttestation(uid);
        assertEq(a.uid, uid);
        assertEq(a.schema, supporterSchema);
        assertEq(a.recipient, who);
        assertEq(a.attester, address(pool));
        assertFalse(a.revocable);
        assertEq(a.expirationTime, 0);
        assertEq(a.refUID, bytes32(0));
        (uint8 t, uint256 amt, uint32 c, uint256 cu) = abi.decode(a.data, (uint8, uint256, uint32, uint256));
        assertEq(t, tier);
        assertEq(amt, amount);
        assertEq(c, count);
        assertEq(cu, cum);
    }

    function test_donate_tier1() public {
        vm.prank(donor);
        bytes32 uid = pool.donate{ value: 0.01 ether }();
        _checkSupporter(uid, donor, 1, 0.01 ether, 1, 0.01 ether);
        assertEq(address(pool).balance, 0.01 ether);
    }

    function test_donate_tier2_and_tier3() public {
        vm.prank(donor);
        bytes32 u2 = pool.donate{ value: 0.1 ether }();
        _checkSupporter(u2, donor, 2, 0.1 ether, 1, 0.1 ether);
        vm.prank(donor);
        bytes32 u3 = pool.donate{ value: 1 ether }();
        _checkSupporter(u3, donor, 3, 1 ether, 2, 1.1 ether);
    }

    function test_donate_tierBoundaries() public {
        vm.prank(donor);
        _checkSupporter(pool.donate{ value: 0.1 ether - 1 }(), donor, 1, 0.1 ether - 1, 1, 0.1 ether - 1);
        vm.prank(donor);
        _checkSupporter(pool.donate{ value: 1 ether - 1 }(), donor, 2, 1 ether - 1, 2, 1.1 ether - 2);
        vm.prank(donor);
        _checkSupporter(pool.donate{ value: 1 ether }(), donor, 3, 1 ether, 3, 2.1 ether - 2);
    }

    function test_donate_emitsEvent() public {
        vm.prank(donor);
        vm.recordLogs();
        bytes32 uid = pool.donate{ value: 0.2 ether }();
        Vm.Log[] memory logs = vm.getRecordedLogs();
        bool found;
        for (uint256 i; i < logs.length; i++) {
            if (logs[i].emitter == address(pool) && logs[i].topics[0] == keccak256("Donated(address,bytes32,uint8,uint256,uint32,uint256)")) {
                found = true;
                assertEq(address(uint160(uint256(logs[i].topics[1]))), donor);
                assertEq(logs[i].topics[2], uid);
                (uint8 t, uint256 amt, uint32 c, uint256 cu) = abi.decode(logs[i].data, (uint8, uint256, uint32, uint256));
                assertEq(t, 2); assertEq(amt, 0.2 ether); assertEq(c, 1); assertEq(cu, 0.2 ether);
            }
        }
        assertTrue(found);
    }

    function test_donate_repeated_incrementsCountAndCumulative() public {
        for (uint32 i = 1; i <= 4; i++) {
            vm.prank(donor);
            bytes32 uid = pool.donate{ value: 0.05 ether }();
            emit log_named_uint("i", i);
            _checkSupporter(uid, donor, 1, 0.05 ether, i, uint256(0.05 ether) * i);
        }
        (uint32 c, uint256 cum) = pool.donorStats(donor);
        assertEq(c, 4);
        assertEq(cum, 0.2 ether);
        // other donor independent
        (c, cum) = pool.donorStats(address(0x77));
        assertEq(c, 0); assertEq(cum, 0);
    }

    function test_donate_belowMinimum_reverts() public {
        vm.prank(donor);
        vm.expectRevert(abi.encodeWithSelector(OwnerlessDonationRelayPool.DonationBelowMinimum.selector, 0.01 ether - 1, 0.01 ether));
        pool.donate{ value: 0.01 ether - 1 }();

        vm.prank(donor);
        vm.expectRevert(abi.encodeWithSelector(OwnerlessDonationRelayPool.DonationBelowMinimum.selector, 0, 0.01 ether));
        pool.donate{ value: 0 }();
    }

    function test_donate_atomicWhenAttestFails() public {
        // 取り消し不可スキーマに revocable=false で発行するが、resolver が拒否するスキーマを supporter にすると attest が失敗する。
        // ここでは EAS を「常に失敗する」モックに差し替えて検証する。
        FailingEAS failing = new FailingEAS();
        OwnerlessDonationRelayPool.Config memory c = defaultConfig();
        // constructor は eas.getSchemaRegistry() を呼ぶので、mock 側で本物の registry を返す
        failing.setRegistry(address(registry));
        c.eas = IEAS(address(failing));
        OwnerlessDonationRelayPool p = new OwnerlessDonationRelayPool(c);
        vm.prank(donor);
        vm.expectRevert(bytes("attest failed"));
        p.donate{ value: 1 ether }();
        assertEq(address(p).balance, 0);
        (uint32 cnt, uint256 cum) = p.donorStats(donor);
        assertEq(cnt, 0); assertEq(cum, 0);
    }

    function testFuzz_donate_tiers(uint256 amount) public {
        amount = bound(amount, 0, 50 ether);
        vm.deal(donor, 100 ether);
        vm.prank(donor);
        if (amount < MIN_DONATION) {
            vm.expectRevert(abi.encodeWithSelector(OwnerlessDonationRelayPool.DonationBelowMinimum.selector, amount, MIN_DONATION));
            pool.donate{ value: amount }();
            return;
        }
        bytes32 uid = pool.donate{ value: amount }();
        uint8 expected = amount >= TIER3 ? 3 : amount >= TIER2 ? 2 : 1;
        _checkSupporter(uid, donor, expected, amount, 1, amount);
    }
}

contract FailingEAS {
    address public registry;
    function setRegistry(address r) external { registry = r; }
    function getSchemaRegistry() external view returns (address) { return registry; }
    fallback() external { revert("attest failed"); }
}
