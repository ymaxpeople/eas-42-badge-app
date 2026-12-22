// SPDX-License-Identifier: MIT
pragma solidity 0.8.29;

import { Test } from "forge-std/Test.sol";
import { SchemaRegistry } from "eas-contracts/SchemaRegistry.sol";
import { ISchemaRegistry } from "eas-contracts/ISchemaRegistry.sol";
import { EAS } from "eas-contracts/EAS.sol";
import { IEAS, Attestation } from "eas-contracts/IEAS.sol";
import { ISchemaResolver } from "eas-contracts/resolver/ISchemaResolver.sol";
import {
    EIP712Proxy,
    DelegatedProxyAttestationRequest,
    DelegatedProxyRevocationRequest
} from "eas-contracts/eip712/proxy/EIP712Proxy.sol";
import { Signature } from "eas-contracts/Common.sol";
import { OwnerlessDonationRelayPool } from "../src/OwnerlessDonationRelayPool.sol";

// ---------------------------------------------------------------------------
// Attack helpers
// ---------------------------------------------------------------------------
contract Reenterer {
    OwnerlessDonationRelayPool public pool;
    bytes public payload;
    uint256 public reentryAttempts;
    uint256 public reentryFailures;
    bytes public lastRevertData;
    bool public active;

    constructor(OwnerlessDonationRelayPool p) { pool = p; }
    function setPayload(bytes calldata p) external { payload = p; active = true; }
    function relayAttest(DelegatedProxyAttestationRequest calldata r) external returns (bytes32) {
        return pool.relayAttestByDelegation(r);
    }
    function relayRevoke(DelegatedProxyRevocationRequest calldata r) external { pool.relayRevokeByDelegation(r); }
    receive() external payable {
        if (!active) return;
        reentryAttempts++;
        (bool ok, bytes memory ret) = address(pool).call(payload);
        if (!ok) { reentryFailures++; lastRevertData = ret; }
    }
}

contract RevertingReceiver {
    OwnerlessDonationRelayPool public pool;
    constructor(OwnerlessDonationRelayPool p) { pool = p; }
    function relayAttest(DelegatedProxyAttestationRequest calldata r) external returns (bytes32) {
        return pool.relayAttestByDelegation(r);
    }
    function relayRevoke(DelegatedProxyRevocationRequest calldata r) external { pool.relayRevokeByDelegation(r); }
    receive() external payable { revert("no thanks"); }
}

/// @dev 寄付を受け付けない（resolver が常に失敗する）ケースを模すための、attest が必ず失敗する EAS モックは使わず、
///      代わりに resolver 付きスキーマで失敗させる。
contract RejectingResolver {
    function attest(Attestation calldata) external pure returns (bool) { return false; }
}

// ---------------------------------------------------------------------------
// Base
// ---------------------------------------------------------------------------
abstract contract PoolTestBase is Test {
    SchemaRegistry registry;
    EAS eas;
    EIP712Proxy proxy;
    OwnerlessDonationRelayPool pool;

    bytes32 badgeSchema;
    bytes32 supporterSchema;

    uint256 constant ISSUER_PK = 0xA11CE;
    address issuer;
    address recipient = address(0xBEEF);
    address donor = address(0xD0D0);
    address relayer = address(0xAE1A7E2);

    uint256 constant MIN_DONATION = 0.01 ether;
    uint256 constant TIER2 = 0.1 ether;
    uint256 constant TIER3 = 1 ether;
    uint256 constant MAX_GAS_PRICE = 20 gwei;
    uint256 constant MAX_REIMB = 0.02 ether;
    uint256 constant DAILY = 0.05 ether;

    bytes32 constant ATTEST_TYPEHASH = 0xea02ffba7dcb45f6fc649714d23f315eef12e3b27f9a7735d8d8bf41eb2b1af1;
    bytes32 constant REVOKE_TYPEHASH = 0x78a69a78c1a55cdff5cbf949580b410778cd9e4d1ecbe6f06a7fa8dc2441b57d;

    function defaultConfig() internal view returns (OwnerlessDonationRelayPool.Config memory c) {
        c = OwnerlessDonationRelayPool.Config({
            eas: IEAS(address(eas)),
            eip712Proxy: proxy,
            badgeSchemaUid: badgeSchema,
            supporterSchemaUid: supporterSchema,
            minDonationWei: MIN_DONATION,
            tier2ThresholdWei: TIER2,
            tier3ThresholdWei: TIER3,
            maxGasPriceWei: MAX_GAS_PRICE,
            baseFeeMultiplier: 2,
            maxReimbursementPerTxWei: MAX_REIMB,
            dailyBudgetWei: DAILY,
            maxDeadlineWindowSec: 3600,
            maxDataBytes: 1024
        });
    }

    function setUp() public virtual {
        vm.warp(1_800_000_000); // fixed time
        vm.fee(5 gwei);
        vm.txGasPrice(5.625 gwei);
        issuer = vm.addr(ISSUER_PK);
        registry = new SchemaRegistry();
        eas = new EAS(ISchemaRegistry(address(registry)));
        proxy = new EIP712Proxy(IEAS(address(eas)), "EIP712Proxy");
        badgeSchema = registry.register("string eventName,string category,string description", ISchemaResolver(address(0)), true);
        supporterSchema = registry.register(
            "uint8 tier,uint256 amountWei,uint32 donationCount,uint256 cumulativeWei", ISchemaResolver(address(0)), false
        );
        pool = new OwnerlessDonationRelayPool(defaultConfig());
        vm.deal(donor, 100 ether);
        vm.deal(relayer, 10 ether);
        vm.deal(issuer, 10 ether);
    }

    function badgeData() internal pure returns (bytes memory) {
        return abi.encode(string("Solidity Workshop"), string("study"), string("badge"));
    }

    function fundPool(uint256 amount) internal {
        vm.prank(donor);
        pool.donate{ value: amount }();
    }

    function attestReq(bytes memory data, uint64 deadline, uint256 pk, address attester)
        internal
        view
        returns (DelegatedProxyAttestationRequest memory r)
    {
        r.schema = badgeSchema;
        r.data.recipient = recipient;
        r.data.expirationTime = 0;
        r.data.revocable = true;
        r.data.refUID = bytes32(0);
        r.data.data = data;
        r.data.value = 0;
        r.attester = attester;
        r.deadline = deadline;
        bytes32 structHash = keccak256(
            abi.encode(
                ATTEST_TYPEHASH, attester, badgeSchema, recipient, uint64(0), true, bytes32(0), keccak256(data), uint256(0), deadline
            )
        );
        bytes32 digest = keccak256(abi.encodePacked("\x19\x01", proxy.getDomainSeparator(), structHash));
        (uint8 v, bytes32 rr, bytes32 s) = vm.sign(pk, digest);
        r.signature = Signature({ v: v, r: rr, s: s });
    }

    function revokeReq(bytes32 uid, uint64 deadline) internal view returns (DelegatedProxyRevocationRequest memory r) {
        r.schema = badgeSchema;
        r.data.uid = uid;
        r.data.value = 0;
        r.revoker = issuer;
        r.deadline = deadline;
        bytes32 structHash = keccak256(abi.encode(REVOKE_TYPEHASH, issuer, badgeSchema, uid, uint256(0), deadline));
        bytes32 digest = keccak256(abi.encodePacked("\x19\x01", proxy.getDomainSeparator(), structHash));
        (uint8 v, bytes32 rr, bytes32 s) = vm.sign(ISSUER_PK, digest);
        r.signature = Signature({ v: v, r: rr, s: s });
    }

    function dl() internal view returns (uint64) { return uint64(block.timestamp + 1800); }
}
