// SPDX-License-Identifier: MIT
import { Vm } from "forge-std/Vm.sol";
pragma solidity 0.8.29;

import { PoolTestBase, Reenterer, RevertingReceiver } from "./PoolTestBase.sol";
import { OwnerlessDonationRelayPool } from "../src/OwnerlessDonationRelayPool.sol";
import { Attestation } from "eas-contracts/IEAS.sol";
import { DelegatedProxyAttestationRequest, DelegatedProxyRevocationRequest } from "eas-contracts/eip712/proxy/EIP712Proxy.sol";

contract RelayTest is PoolTestBase {
    function setUp() public override {
        super.setUp();
        fundPool(1 ether); // pool funded by a donation
    }

    function _relay(DelegatedProxyAttestationRequest memory r, address from) internal returns (bytes32 uid) {
        vm.prank(from, from);
        uid = pool.relayAttestByDelegation(r);
    }

    // -----------------------------------------------------------------
    // Happy paths
    // -----------------------------------------------------------------
    function test_relayAttest_happyPath() public {
        DelegatedProxyAttestationRequest memory r = attestReq(badgeData(), dl(), ISSUER_PK, issuer);
        uint256 relayerBefore = relayer.balance;
        uint256 poolBefore = address(pool).balance;

        bytes32 uid = _relay(r, relayer);

        Attestation memory a = eas.getAttestation(uid);
        assertEq(a.schema, badgeSchema);
        assertEq(a.recipient, recipient);
        assertEq(a.attester, address(proxy)); // EAS 上の attester は proxy
        assertEq(proxy.getAttester(uid), issuer); // 本来の発行者は proxy が記録
        assertTrue(a.revocable);

        uint256 reimbursed = poolBefore - address(pool).balance;
        assertGt(reimbursed, 0);
        assertEq(relayer.balance - relayerBefore, reimbursed);
        assertLe(reimbursed, MAX_REIMB);
        assertEq(pool.dailySpentWei(), reimbursed);
        emit log_named_uint("reimbursed attest", reimbursed);
    }

    function test_relayAttest_emitsEvent() public {
        DelegatedProxyAttestationRequest memory r = attestReq(badgeData(), dl(), ISSUER_PK, issuer);
        vm.recordLogs();
        bytes32 uid = _relay(r, relayer);
        Vm.Log[] memory logs = vm.getRecordedLogs();
        bool found;
        for (uint256 i; i < logs.length; i++) {
            if (logs[i].emitter == address(pool) && logs[i].topics[0] == keccak256("AttestationRelayed(bytes32,address,address,uint256)")) {
                found = true;
                assertEq(logs[i].topics[1], uid);
                assertEq(address(uint160(uint256(logs[i].topics[2]))), issuer);
                assertEq(address(uint160(uint256(logs[i].topics[3]))), relayer);
                assertGt(abi.decode(logs[i].data, (uint256)), 0);
            }
        }
        assertTrue(found);
    }

    function test_relayRevoke_happyPath_sharedBudget() public {
        DelegatedProxyAttestationRequest memory r = attestReq(badgeData(), dl(), ISSUER_PK, issuer);
        bytes32 uid = _relay(r, relayer);
        uint256 spentAfterAttest = pool.dailySpentWei();

        DelegatedProxyRevocationRequest memory rv = revokeReq(uid, dl());
        uint256 relayerBefore = relayer.balance;
        uint256 poolBefore = address(pool).balance;
        vm.prank(relayer, relayer);
        pool.relayRevokeByDelegation(rv);

        Attestation memory a = eas.getAttestation(uid);
        assertGt(a.revocationTime, 0);
        uint256 reimbursed = poolBefore - address(pool).balance;
        assertGt(reimbursed, 0);
        assertEq(relayer.balance - relayerBefore, reimbursed);
        assertEq(pool.dailySpentWei(), spentAfterAttest + reimbursed);
        emit log_named_uint("reimbursed revoke", reimbursed);
    }

    function test_relayRevoke_emitsEvent() public {
        bytes32 uid = _relay(attestReq(badgeData(), dl(), ISSUER_PK, issuer), relayer);
        DelegatedProxyRevocationRequest memory rv = revokeReq(uid, dl());
        vm.recordLogs();
        vm.prank(relayer, relayer);
        pool.relayRevokeByDelegation(rv);
        Vm.Log[] memory logs = vm.getRecordedLogs();
        bool found;
        for (uint256 i; i < logs.length; i++) {
            if (logs[i].emitter == address(pool) && logs[i].topics[0] == keccak256("RevocationRelayed(bytes32,address,address,uint256)")) {
                found = true;
                assertEq(logs[i].topics[1], uid);
                assertEq(address(uint160(uint256(logs[i].topics[2]))), issuer);
                assertEq(address(uint160(uint256(logs[i].topics[3]))), relayer);
            }
        }
        assertTrue(found);
    }

    function test_anyoneCanRelay() public {
        address stranger = address(0xCAFE);
        vm.deal(stranger, 1 ether);
        bytes32 uid = _relay(attestReq(badgeData(), dl(), ISSUER_PK, issuer), stranger);
        assertTrue(eas.isAttestationValid(uid));
    }

    // -----------------------------------------------------------------
    // Signature integrity
    // -----------------------------------------------------------------
    function test_relayAttest_badSignature_reverts_andNothingPaid() public {
        DelegatedProxyAttestationRequest memory r = attestReq(badgeData(), dl(), ISSUER_PK, issuer);
        r.data.recipient = address(0xBAD); // tamper after signing
        uint256 bal = address(pool).balance;
        vm.prank(relayer, relayer);
        vm.expectRevert();
        pool.relayAttestByDelegation(r);
        assertEq(address(pool).balance, bal);
        assertEq(pool.dailySpentWei(), 0);
    }

    function test_relayAttest_replay_reverts() public {
        DelegatedProxyAttestationRequest memory r = attestReq(badgeData(), dl(), ISSUER_PK, issuer);
        _relay(r, relayer);
        vm.prank(relayer, relayer);
        vm.expectRevert();
        pool.relayAttestByDelegation(r);
    }

    function test_relayRevoke_byNonAttester_reverts() public {
        bytes32 uid = _relay(attestReq(badgeData(), dl(), ISSUER_PK, issuer), relayer);
        DelegatedProxyRevocationRequest memory rv = revokeReq(uid, dl());
        rv.revoker = address(0xBAD);
        vm.prank(relayer, relayer);
        vm.expectRevert();
        pool.relayRevokeByDelegation(rv);
    }

    // -----------------------------------------------------------------
    // Validation
    // -----------------------------------------------------------------
    function test_relay_wrongSchema_reverts() public {
        DelegatedProxyAttestationRequest memory r = attestReq(badgeData(), dl(), ISSUER_PK, issuer);
        r.schema = supporterSchema;
        vm.prank(relayer, relayer);
        vm.expectRevert(abi.encodeWithSelector(OwnerlessDonationRelayPool.SchemaNotAllowed.selector, supporterSchema));
        pool.relayAttestByDelegation(r);

        bytes32 uid = _relay(attestReq(badgeData(), dl(), ISSUER_PK, issuer), relayer);
        DelegatedProxyRevocationRequest memory rv = revokeReq(uid, dl());
        rv.schema = supporterSchema;
        vm.prank(relayer, relayer);
        vm.expectRevert(abi.encodeWithSelector(OwnerlessDonationRelayPool.SchemaNotAllowed.selector, supporterSchema));
        pool.relayRevokeByDelegation(rv);
    }

    function test_relay_expiredDeadline_reverts() public {
        uint64 past = uint64(block.timestamp - 1);
        DelegatedProxyAttestationRequest memory r = attestReq(badgeData(), past, ISSUER_PK, issuer);
        vm.prank(relayer, relayer);
        vm.expectRevert(abi.encodeWithSelector(OwnerlessDonationRelayPool.DeadlineNotInFuture.selector, past, block.timestamp));
        pool.relayAttestByDelegation(r);

        // deadline == now も不可（厳密に未来）
        uint64 nowTs = uint64(block.timestamp);
        r = attestReq(badgeData(), nowTs, ISSUER_PK, issuer);
        vm.prank(relayer, relayer);
        vm.expectRevert(abi.encodeWithSelector(OwnerlessDonationRelayPool.DeadlineNotInFuture.selector, nowTs, block.timestamp));
        pool.relayAttestByDelegation(r);

        // deadline = 0（proxy 側では無期限扱い）も拒否
        r = attestReq(badgeData(), 0, ISSUER_PK, issuer);
        vm.prank(relayer, relayer);
        vm.expectRevert(abi.encodeWithSelector(OwnerlessDonationRelayPool.DeadlineNotInFuture.selector, uint64(0), block.timestamp));
        pool.relayAttestByDelegation(r);
    }

    function test_relay_deadlineTooFar_reverts() public {
        uint64 far = uint64(block.timestamp + 3600 + 1);
        DelegatedProxyAttestationRequest memory r = attestReq(badgeData(), far, ISSUER_PK, issuer);
        vm.prank(relayer, relayer);
        vm.expectRevert(abi.encodeWithSelector(OwnerlessDonationRelayPool.DeadlineTooFar.selector, far, block.timestamp + 3600));
        pool.relayAttestByDelegation(r);

        // ちょうど 1 時間後は許可
        uint64 ok = uint64(block.timestamp + 3600);
        _relay(attestReq(badgeData(), ok, ISSUER_PK, issuer), relayer);
    }

    function test_relayRevoke_deadlineChecks() public {
        bytes32 uid = _relay(attestReq(badgeData(), dl(), ISSUER_PK, issuer), relayer);
        uint64 past = uint64(block.timestamp - 1);
        DelegatedProxyRevocationRequest memory rvPast = revokeReq(uid, past);
        vm.prank(relayer, relayer);
        vm.expectRevert(abi.encodeWithSelector(OwnerlessDonationRelayPool.DeadlineNotInFuture.selector, past, block.timestamp));
        pool.relayRevokeByDelegation(rvPast);
        uint64 far = uint64(block.timestamp + 3601);
        DelegatedProxyRevocationRequest memory rvFar = revokeReq(uid, far);
        vm.prank(relayer, relayer);
        vm.expectRevert(abi.encodeWithSelector(OwnerlessDonationRelayPool.DeadlineTooFar.selector, far, block.timestamp + 3600));
        pool.relayRevokeByDelegation(rvFar);
    }

    /// @dev abi.encode(string,string,string) の長さをちょうど target にする（3 文字列を均等割り、足りない分は最後に詰める）。
    function _dataOfLength(uint256 target) internal pure returns (bytes memory) {
        // header: 3 offsets (96) + 3 length words (96) = 192
        uint256 content = target - 192;
        uint256 a = content / 3;
        uint256 b = content / 3;
        uint256 c = content - a - b;
        // 各文字列は 32 バイト単位にパディングされるので、32 の倍数に揃える
        a = (a / 32) * 32; b = (b / 32) * 32; c = content - a - b;
        bytes memory out = abi.encode(_rep(a), _rep(b), _rep(c));
        require(out.length == target, "len");
        return out;
    }

    function _rep(uint256 n) internal pure returns (string memory) {
        bytes memory b = new bytes(n);
        for (uint256 i; i < n; i++) b[i] = "x";
        return string(b);
    }

    function test_relay_dataExactly1024_succeeds() public {
        bytes memory d = _dataOfLength(1024);
        bytes32 uid = _relay(attestReq(d, dl(), ISSUER_PK, issuer), relayer);
        assertTrue(eas.isAttestationValid(uid));
    }

    function test_relay_dataOver1024_reverts() public {
        bytes memory d = _dataOfLength(1056);
        DelegatedProxyAttestationRequest memory r = attestReq(d, dl(), ISSUER_PK, issuer);
        vm.prank(relayer, relayer);
        vm.expectRevert(abi.encodeWithSelector(OwnerlessDonationRelayPool.DataTooLong.selector, 1056, 1024));
        pool.relayAttestByDelegation(r);
    }

    function test_relay_valueNotAllowed_reverts() public {
        DelegatedProxyAttestationRequest memory r = attestReq(badgeData(), dl(), ISSUER_PK, issuer);
        r.data.value = 1;
        vm.prank(relayer, relayer);
        vm.expectRevert(OwnerlessDonationRelayPool.ValueNotAllowed.selector);
        pool.relayAttestByDelegation(r);
    }

    function test_relay_sendingEth_reverts() public {
        DelegatedProxyAttestationRequest memory r = attestReq(badgeData(), dl(), ISSUER_PK, issuer);
        vm.deal(relayer, 1 ether);
        vm.prank(relayer, relayer);
        (bool ok,) = address(pool).call{ value: 1 }(abi.encodeCall(pool.relayAttestByDelegation, (r)));
        assertFalse(ok);
    }

    // -----------------------------------------------------------------
    // Pool balance / daily budget
    // -----------------------------------------------------------------
    function test_relay_emptyPool_reverts() public {
        OwnerlessDonationRelayPool empty = new OwnerlessDonationRelayPool(defaultConfig());
        DelegatedProxyAttestationRequest memory r = attestReq(badgeData(), dl(), ISSUER_PK, issuer);
        vm.prank(relayer, relayer);
        vm.expectRevert(OwnerlessDonationRelayPool.PoolBalanceInsufficient.selector);
        empty.relayAttestByDelegation(r);
    }

    function test_dailyBudget_exhaustion_andResetNextUtcDay() public {
        // 1 日枠を小さくして枯渇させる
        OwnerlessDonationRelayPool.Config memory c = defaultConfig();
        c.dailyBudgetWei = 0.004 ether;
        OwnerlessDonationRelayPool p = new OwnerlessDonationRelayPool(c);
        vm.prank(donor);
        p.donate{ value: 1 ether }();

        uint256 n;
        bool exhausted;
        for (uint256 i; i < 10; i++) {
            DelegatedProxyAttestationRequest memory r = attestReq(abi.encode(string("x"), string("y"), vm.toString(i)), dl(), ISSUER_PK, issuer);
            vm.prank(relayer, relayer);
            try p.relayAttestByDelegation(r) {
                n++;
            } catch (bytes memory err) {
                assertEq(bytes4(err), OwnerlessDonationRelayPool.DailyBudgetExhausted.selector);
                exhausted = true;
                break;
            }
        }
        assertTrue(exhausted, "budget never exhausted");
        assertGt(n, 0);
        (, , uint256 spent, uint256 remaining, ,) = p.poolStatus();
        assertEq(spent, 0.004 ether);
        assertEq(remaining, 0);

        // revoke も同じ枠を共有するので拒否される
        // 直前に成功した uid を取得するのは面倒なので、proxy 経由で直接発行した uid を使う
        // 同日中は revoke も DailyBudgetExhausted
        DelegatedProxyRevocationRequest memory rvDummy = revokeReq(bytes32(uint256(1)), dl());
        vm.prank(relayer, relayer);
        vm.expectRevert(abi.encodeWithSelector(OwnerlessDonationRelayPool.DailyBudgetExhausted.selector, block.timestamp / 1 days));
        p.relayRevokeByDelegation(rvDummy);

        // 同じ UTC 日の終わり直前でもまだ枯渇
        uint256 dayEnd = (block.timestamp / 1 days + 1) * 1 days - 1;
        vm.warp(dayEnd);
        DelegatedProxyAttestationRequest memory rEnd = attestReq(badgeData(), dl(), ISSUER_PK, issuer);
        vm.prank(relayer, relayer);
        vm.expectRevert(abi.encodeWithSelector(OwnerlessDonationRelayPool.DailyBudgetExhausted.selector, block.timestamp / 1 days));
        p.relayAttestByDelegation(rEnd);

        // 翌 UTC 日にリセット
        vm.warp(dayEnd + 1);
        (, , uint256 spent2, uint256 remaining2, , uint256 day2) = p.poolStatus();
        assertEq(spent2, 0);
        assertEq(remaining2, 0.004 ether);
        assertEq(day2, block.timestamp / 1 days);
        DelegatedProxyAttestationRequest memory rNext = attestReq(abi.encode(string("n"), string("d"), string("z")), dl(), ISSUER_PK, issuer);
        vm.prank(relayer, relayer);
        bytes32 uid2 = p.relayAttestByDelegation(rNext);
        assertTrue(eas.isAttestationValid(uid2));
    }

    function test_dailyBudget_partialReimbursementWhenRemainingSmall() public {
        OwnerlessDonationRelayPool.Config memory c = defaultConfig();
        c.dailyBudgetWei = 0.0035 ether; // 1 件目で大半を使い、2 件目は残り分だけ払い戻し
        OwnerlessDonationRelayPool p = new OwnerlessDonationRelayPool(c);
        vm.prank(donor);
        p.donate{ value: 1 ether }();

        DelegatedProxyAttestationRequest memory r1 = attestReq(badgeData(), dl(), ISSUER_PK, issuer);
        vm.prank(relayer, relayer);
        p.relayAttestByDelegation(r1);
        (, , uint256 spent1, uint256 rem1, ,) = p.poolStatus();
        assertGt(rem1, 0);
        assertLt(rem1, spent1);

        uint256 before = relayer.balance;
        DelegatedProxyAttestationRequest memory r2 = attestReq(abi.encode(string("b"), string("c"), string("d")), dl(), ISSUER_PK, issuer);
        vm.prank(relayer, relayer);
        p.relayAttestByDelegation(r2);
        assertEq(relayer.balance - before, rem1); // 残り枠だけ
        (, , uint256 spent2, uint256 rem2, ,) = p.poolStatus();
        assertEq(spent2, 0.0035 ether);
        assertEq(rem2, 0);
    }

    function test_poolStatus_reportsValues() public {
        (uint256 bal, uint256 budget, uint256 spent, uint256 rem, uint256 cap, uint256 day) = pool.poolStatus();
        assertEq(bal, 1 ether);
        assertEq(budget, DAILY);
        assertEq(spent, 0);
        assertEq(rem, DAILY);
        assertEq(cap, 6 gwei); // M-02: basefee 5 gwei + 1 gwei
        assertEq(day, block.timestamp / 1 days);

        vm.fee(15 gwei);
        (, , , , cap,) = pool.poolStatus();
        assertEq(cap, 16 gwei); // basefee 15 gwei + 1 gwei

        vm.fee(25 gwei);
        (, , , , cap,) = pool.poolStatus();
        assertEq(cap, 20 gwei); // 絶対上限 maxGasPriceWei

        vm.fee(0);
        (, , , , cap,) = pool.poolStatus();
        assertEq(cap, 1 gwei); // basefee 0 + 1 gwei
    }

    // -----------------------------------------------------------------
    // Gas price cap
    // -----------------------------------------------------------------
    function test_gasPriceSpike_isCapped() public {
        vm.fee(5 gwei);
        vm.txGasPrice(1000 gwei);
        uint256 before = address(pool).balance;
        _relay(attestReq(badgeData(), dl(), ISSUER_PK, issuer), relayer);
        uint256 paid = before - address(pool).balance;
        // M-02: 上限 6 gwei（basefee 5 gwei + 1 gwei）で計算される
        assertLt(paid, 600_000 * 6 gwei);
        assertGt(paid, 300_000 * 6 gwei);
        emit log_named_uint("paid at capped 6 gwei", paid);
    }

    function test_reimbursement_neverExceedsRelayerFee_underSpike() public {
        vm.fee(5 gwei);
        vm.txGasPrice(1000 gwei);
        uint256 before = relayer.balance;
        uint256 g0 = gasleft();
        DelegatedProxyAttestationRequest memory rq = attestReq(badgeData(), dl(), ISSUER_PK, issuer);
        vm.prank(relayer, relayer);
        pool.relayAttestByDelegation(rq);
        uint256 g1 = gasleft();
        uint256 received = relayer.balance - before;
        // テスト内計測は tx intrinsic を含まないので下限。実費 = (g0-g1 + intrinsic + calldata) * 1000 gwei は受取額より十分大きい
        assertLt(received, (g0 - g1) * 1000 gwei);
    }

    /// @dev 参照実装（M-02）: 上限 = min(baseFee + 1 gwei, maxGasPriceWei)、結果 = min(gasPrice, 上限)
    function _expectedCapped(uint256 baseFee, uint256 gasPrice) internal pure returns (uint256) {
        uint256 cap = MAX_GAS_PRICE;
        if (baseFee < MAX_GAS_PRICE) {
            cap = baseFee + 1 gwei;
            if (cap > MAX_GAS_PRICE) cap = MAX_GAS_PRICE;
        }
        return gasPrice < cap ? gasPrice : cap;
    }

    function _expectedCap(uint256 baseFee) internal pure returns (uint256) {
        return _expectedCapped(baseFee, type(uint256).max);
    }

    function testFuzz_cappedGasPrice(uint256 baseFee, uint256 gasPrice) public {
        // basefee / tx.gasprice は cheatcode 制約で < 2^64 の全範囲（上限付近を含む）
        baseFee = bound(baseFee, 0, type(uint64).max);
        gasPrice = bound(gasPrice, 0, type(uint64).max);
        vm.fee(baseFee);
        vm.txGasPrice(gasPrice);
        uint256 p = pool.cappedGasPrice();
        assertEq(p, _expectedCapped(baseFee, gasPrice));
        assertLe(p, gasPrice);
        assertLe(p, MAX_GAS_PRICE);
        assertLe(p, baseFee + 1 gwei);
        (, , , , uint256 statusCap,) = pool.poolStatus();
        assertEq(statusCap, _expectedCap(baseFee));
    }

    function testFuzz_cappedGasPrice_realisticRange(uint256 baseFee, uint256 gasPrice) public {
        baseFee = bound(baseFee, 0, 1000 gwei);
        gasPrice = bound(gasPrice, 0, 5000 gwei);
        vm.fee(baseFee);
        vm.txGasPrice(gasPrice);
        assertEq(pool.cappedGasPrice(), _expectedCapped(baseFee, gasPrice));
    }

    // -----------------------------------------------------------------
    // M-02: ガス単価上限 = basefee + 1 gwei（maxGasPriceWei で頭打ち）
    // -----------------------------------------------------------------
    function test_m02_cap_basefee0_is1Gwei() public {
        vm.fee(0);
        vm.txGasPrice(1000 gwei);
        assertEq(pool.cappedGasPrice(), 1 gwei);
        assertEq(pool.MAX_PRIORITY_FEE_WEI(), 1 gwei);
    }

    function test_m02_cap_basefee5Gwei_is6Gwei() public {
        vm.fee(5 gwei);
        vm.txGasPrice(1000 gwei);
        assertEq(pool.cappedGasPrice(), 6 gwei);
        // 42 Chain メインネット実測 eth_gasPrice 5.625 gwei は上限 6 gwei 以内なのでそのまま払い戻し単価になる
        vm.txGasPrice(5.625 gwei);
        assertEq(pool.cappedGasPrice(), 5.625 gwei);
    }

    function test_m02_cap_basefee19_5Gwei_is20Gwei() public {
        vm.fee(19.5 gwei);
        vm.txGasPrice(1000 gwei);
        assertEq(pool.cappedGasPrice(), 20 gwei);
    }

    function test_m02_cap_basefee25Gwei_is20Gwei() public {
        vm.fee(25 gwei);
        vm.txGasPrice(1000 gwei);
        assertEq(pool.cappedGasPrice(), 20 gwei);
    }

    function test_m02_cap_belowCap_returnsTxGasPrice() public {
        vm.fee(5 gwei);
        vm.txGasPrice(5.5 gwei);
        assertEq(pool.cappedGasPrice(), 5.5 gwei);
    }

    function test_m02_cap_extremeBasefee_noOverflow() public {
        vm.txGasPrice(type(uint64).max);
        vm.fee(type(uint64).max);
        assertEq(pool.cappedGasPrice(), MAX_GAS_PRICE);
        vm.fee(type(uint64).max - 0.5 gwei);
        assertEq(pool.cappedGasPrice(), MAX_GAS_PRICE);
        vm.fee(MAX_GAS_PRICE - 1 gwei); // 境界: ちょうど 20 gwei
        assertEq(pool.cappedGasPrice(), 20 gwei);
        vm.fee(MAX_GAS_PRICE - 1 gwei - 1);
        assertEq(pool.cappedGasPrice(), 20 gwei - 1);
    }

    function test_m02_reimbursement_priorityFeeInflation_isBounded() public {
        // 旧仕様では basefee 5 gwei * 2 = 10 gwei まで払い戻された。新仕様では 6 gwei が上限。
        vm.fee(5 gwei);
        vm.txGasPrice(5 gwei);
        uint256 b0 = address(pool).balance;
        _relay(attestReq(badgeData(), dl(), ISSUER_PK, issuer), relayer);
        uint256 paidBase = b0 - address(pool).balance;

        vm.warp(block.timestamp + 2 days); // 日次枠リセット
        vm.txGasPrice(1000 gwei); // 優先手数料を極端に積む
        b0 = address(pool).balance;
        _relay(attestReq(abi.encode(string("p"), string("q"), string("r")), dl(), ISSUER_PK, issuer), relayer);
        uint256 paidInflated = b0 - address(pool).balance;
        emit log_named_uint("paid at tx.gasprice=basefee", paidBase);
        emit log_named_uint("paid at tx.gasprice=1000 gwei", paidInflated);
        // 同じ処理内容なので、水増し後の払い戻しは basefee 時の 6/5 倍 + わずかな差以内
        // 2 件目は日次枠 SSTORE が warm 等でわずかにガスが異なるため 2% の余裕を持たせる
        assertLe(paidInflated * 5 * 100, paidBase * 6 * 102);
        assertGt(paidInflated, paidBase);
    }

    // -----------------------------------------------------------------
    // H-01: コントラクト経由のリレイは拒否
    // -----------------------------------------------------------------
    function test_h01_batchContract_relayAttest_revertsOnlyEOA() public {
        BatchRelayAttacker attacker = new BatchRelayAttacker(pool);
        DelegatedProxyAttestationRequest[] memory reqs = new DelegatedProxyAttestationRequest[](3);
        for (uint256 i; i < 3; i++) {
            reqs[i] = attestReq(abi.encode(string("a"), string("b"), vm.toString(i)), dl(), ISSUER_PK, issuer);
        }
        uint256 poolBefore = address(pool).balance;
        vm.prank(relayer, relayer); // EOA が攻撃コントラクトを呼ぶ → pool から見ると msg.sender はコントラクト
        vm.expectRevert(OwnerlessDonationRelayPool.OnlyEOARelayer.selector);
        attacker.batchAttest(reqs);
        assertEq(address(pool).balance, poolBefore);
        assertEq(pool.dailySpentWei(), 0);
        assertEq(address(attacker).balance, 0);
    }

    function test_h01_batchContract_relayRevoke_revertsOnlyEOA() public {
        bytes32 uid = _relay(attestReq(badgeData(), dl(), ISSUER_PK, issuer), relayer);
        uint256 spent = pool.dailySpentWei();
        BatchRelayAttacker attacker = new BatchRelayAttacker(pool);
        DelegatedProxyRevocationRequest[] memory reqs = new DelegatedProxyRevocationRequest[](1);
        reqs[0] = revokeReq(uid, dl());
        uint256 poolBefore = address(pool).balance;
        vm.prank(relayer, relayer);
        vm.expectRevert(OwnerlessDonationRelayPool.OnlyEOARelayer.selector);
        attacker.batchRevoke(reqs);
        assertEq(address(pool).balance, poolBefore);
        assertEq(pool.dailySpentWei(), spent);
        assertEq(eas.getAttestation(uid).revocationTime, 0);
    }

    function test_h01_directCallFromContract_reverts_evenIfOriginIsEOA() public {
        BatchRelayAttacker attacker = new BatchRelayAttacker(pool);
        DelegatedProxyAttestationRequest memory r = attestReq(badgeData(), dl(), ISSUER_PK, issuer);
        // msg.sender = 攻撃コントラクト, tx.origin = EOA relayer
        vm.prank(address(attacker), relayer);
        vm.expectRevert(OwnerlessDonationRelayPool.OnlyEOARelayer.selector);
        pool.relayAttestByDelegation(r);

        bytes32 uid = _relay(attestReq(badgeData(), dl(), ISSUER_PK, issuer), relayer);
        DelegatedProxyRevocationRequest memory rv = revokeReq(uid, dl()); // prank は次の呼び出し 1 回だけ有効なので先に作る
        vm.prank(address(attacker), relayer);
        vm.expectRevert(OwnerlessDonationRelayPool.OnlyEOARelayer.selector);
        pool.relayRevokeByDelegation(rv);
    }

    function test_h01_eoaRelayer_stillSucceeds() public {
        assertEq(relayer.code.length, 0);
        bytes32 uid = _relay(attestReq(badgeData(), dl(), ISSUER_PK, issuer), relayer);
        assertTrue(eas.isAttestationValid(uid));
        DelegatedProxyRevocationRequest memory rv = revokeReq(uid, dl());
        vm.prank(relayer, relayer);
        pool.relayRevokeByDelegation(rv);
        assertGt(eas.getAttestation(uid).revocationTime, 0);
    }

    function testFuzz_reimbursement_boundedByCaps(uint256 baseFee, uint256 gasPrice) public {
        baseFee = bound(baseFee, 0, 200 gwei);
        gasPrice = bound(gasPrice, 0, 2000 gwei);
        vm.fee(baseFee);
        vm.txGasPrice(gasPrice);
        uint256 before = address(pool).balance;
        _relay(attestReq(badgeData(), dl(), ISSUER_PK, issuer), relayer);
        uint256 paid = before - address(pool).balance;
        assertLe(paid, MAX_REIMB);
        assertLe(paid, DAILY);
        // 払い戻し単価 <= tx.gasprice
        if (gasPrice == 0) assertEq(paid, 0);
    }

    // -----------------------------------------------------------------
    // Malicious relayers
    // -----------------------------------------------------------------
    // 監査 H-01 修正後は、コントラクトからのリレイは払い戻し処理に到達する前に OnlyEOARelayer で拒否される。
    // （ETH 受け取りを拒否するコントラクト・再入攻撃コントラクトも同様に入口で拒否されるため、
    //   ReimbursementTransferFailed / ReentrancyGuard は到達不能な多層防御として残る。）
    function test_revertingReceiver_revertsCleanly() public {
        RevertingReceiver rr = new RevertingReceiver(pool);
        uint256 poolBefore = address(pool).balance;
        DelegatedProxyAttestationRequest memory r = attestReq(badgeData(), dl(), ISSUER_PK, issuer);
        vm.expectRevert(OwnerlessDonationRelayPool.OnlyEOARelayer.selector);
        rr.relayAttest(r);
        assertEq(address(pool).balance, poolBefore);
        assertEq(pool.dailySpentWei(), 0);
    }

    function test_revertingReceiver_revoke_revertsCleanly() public {
        bytes32 uid = _relay(attestReq(badgeData(), dl(), ISSUER_PK, issuer), relayer);
        RevertingReceiver rr = new RevertingReceiver(pool);
        uint256 poolBefore = address(pool).balance;
        uint256 spent = pool.dailySpentWei();
        DelegatedProxyRevocationRequest memory rv = revokeReq(uid, dl());
        vm.expectRevert(OwnerlessDonationRelayPool.OnlyEOARelayer.selector);
        rr.relayRevoke(rv);
        assertEq(address(pool).balance, poolBefore);
        assertEq(pool.dailySpentWei(), spent);
        assertEq(eas.getAttestation(uid).revocationTime, 0);
    }

    function test_reentrancy_onAttest_blocked() public {
        Reenterer attacker = new Reenterer(pool);
        DelegatedProxyAttestationRequest memory r2 = attestReq(abi.encode(string("e"), string("f"), string("g")), dl(), ISSUER_PK, issuer);
        attacker.setPayload(abi.encodeCall(pool.relayAttestByDelegation, (r2)));
        uint256 poolBefore = address(pool).balance;
        DelegatedProxyAttestationRequest memory r1 = attestReq(badgeData(), dl(), ISSUER_PK, issuer);
        vm.expectRevert(OwnerlessDonationRelayPool.OnlyEOARelayer.selector);
        attacker.relayAttest(r1);
        assertEq(attacker.reentryAttempts(), 0);
        assertEq(address(attacker).balance, 0);
        assertEq(address(pool).balance, poolBefore);
        assertEq(pool.dailySpentWei(), 0);
    }

    function test_reentrancy_onRevoke_blocked() public {
        bytes32 uid = _relay(attestReq(badgeData(), dl(), ISSUER_PK, issuer), relayer);
        Reenterer attacker = new Reenterer(pool);
        DelegatedProxyRevocationRequest memory rv = revokeReq(uid, dl());
        attacker.setPayload(abi.encodeCall(pool.relayRevokeByDelegation, (rv)));
        uint256 spentBefore = pool.dailySpentWei();
        uint256 poolBefore = address(pool).balance;
        vm.expectRevert(OwnerlessDonationRelayPool.OnlyEOARelayer.selector);
        attacker.relayRevoke(rv);
        assertEq(attacker.reentryAttempts(), 0);
        assertEq(address(pool).balance, poolBefore);
        assertEq(pool.dailySpentWei(), spentBefore);
        assertEq(eas.getAttestation(uid).revocationTime, 0);
    }
}

/// @dev 監査 H-01 の再現用: 1 tx 内で複数回 relay を呼ぶバッチコントラクト。
contract BatchRelayAttacker {
    OwnerlessDonationRelayPool public pool;
    constructor(OwnerlessDonationRelayPool p) { pool = p; }
    function batchAttest(DelegatedProxyAttestationRequest[] calldata reqs) external {
        for (uint256 i; i < reqs.length; i++) pool.relayAttestByDelegation(reqs[i]);
    }
    function batchRevoke(DelegatedProxyRevocationRequest[] calldata reqs) external {
        for (uint256 i; i < reqs.length; i++) pool.relayRevokeByDelegation(reqs[i]);
    }
    receive() external payable {}
}
