// SPDX-License-Identifier: MIT
pragma solidity 0.8.29;

import { ReentrancyGuard } from "@openzeppelin/contracts/utils/ReentrancyGuard.sol";
import { IEAS, AttestationRequest, AttestationRequestData } from "eas-contracts/IEAS.sol";
import { ISchemaRegistry, SchemaRecord } from "eas-contracts/ISchemaRegistry.sol";
import {
    EIP712Proxy,
    DelegatedProxyAttestationRequest,
    DelegatedProxyRevocationRequest
} from "eas-contracts/eip712/proxy/EIP712Proxy.sol";

/// @title OwnerlessDonationRelayPool
/// @notice 所有者なし（ownerless）・変更不可（immutable）の寄付＆ガス代補助プール。
///         - `donate()` に送られた 42 だけを受け付け、同じ tx 内で寄付者へサポーターバッジ（EAS、取り消し不可）を発行する。
///         - 誰でも（パーミッションレス）発行者の EIP-712 委任署名を `EIP712Proxy` 経由で提出でき、
///           提出者（リレイヤー）には実費を上限とするガス代をプールから払い戻す。
///         - owner / withdraw / pause / upgrade / selfdestruct は一切持たない。したがって誰も残高を引き出せない。
/// @dev 払い戻しは「実費以下」になるよう控えめに見積もる（リレイヤーが利益を抜けない設計）。
///      Checks-Effects-Interactions と ReentrancyGuard を併用する。
contract OwnerlessDonationRelayPool is ReentrancyGuard {
    // ---------------------------------------------------------------------
    // Errors
    // ---------------------------------------------------------------------
    error DirectTransferNotAllowed();
    error ZeroAddress();
    error InvalidConfiguration();
    error SupporterSchemaMustBeNonRevocable();
    error DonationBelowMinimum(uint256 sent, uint256 minimum);
    error DonationCountOverflow();
    error SchemaNotAllowed(bytes32 schema);
    error ValueNotAllowed();
    error DataTooLong(uint256 length, uint256 maximum);
    error DeadlineNotInFuture(uint64 deadline, uint256 nowTs);
    error DeadlineTooFar(uint64 deadline, uint256 maxDeadline);
    error DailyBudgetExhausted(uint256 day);
    error PoolBalanceInsufficient();
    error ReimbursementTransferFailed();
    error OnlyEOARelayer();

    // ---------------------------------------------------------------------
    // Events
    // ---------------------------------------------------------------------
    event Donated(
        address indexed donor,
        bytes32 indexed uid,
        uint8 tier,
        uint256 amountWei,
        uint32 donationCount,
        uint256 cumulativeWei
    );
    event AttestationRelayed(bytes32 indexed uid, address indexed attester, address indexed relayer, uint256 reimbursedWei);
    event RevocationRelayed(bytes32 indexed uid, address indexed revoker, address indexed relayer, uint256 reimbursedWei);

    // ---------------------------------------------------------------------
    // Gas accounting constants
    // ---------------------------------------------------------------------
    /// @notice トランザクションの intrinsic gas。
    uint256 public constant INTRINSIC_GAS = 21_000;
    /// @notice トップレベル呼び出しで関数本体の最初の `gasleft()` までに消費される分（calldata コピー＋ディスパッチ）。
    /// @dev ローカル anvil 実測: relayAttest 5,429 / relayRevoke 5,340。小さい方を下回る 5,300 を加算する。
    uint256 public constant CALL_OVERHEAD_GAS = 5_300;
    /// @notice 払い戻し額の計算後に消費される分（イベント発行・ETH 送金・return）の控えめな見積もり。
    /// @dev 計測後に発生する分（日次枠の SSTORE・ETH 送金・イベント・guard 解除）。ローカル anvil 実測（返金差引後）: 初回 relay ≈ 50.0k、2 回目以降の relayAttest ≈ 11.26k、relayRevoke ≈ 11.22k。
    ///      最小ケースを下回る 11,000 とし、超過払い戻しを防ぐ。
    uint256 public constant POST_MEASUREMENT_GAS = 11_000;
    /// @notice 払い戻し単価の上限に上乗せする優先手数料の最大値（監査 M-02 対応）。
    /// @dev 上限 = min(block.basefee + MAX_PRIORITY_FEE_WEI, maxGasPriceWei)。`baseFeeMultiplier` は互換性のため保持するが払い戻し計算には使わない。
    uint256 public constant MAX_PRIORITY_FEE_WEI = 1 gwei;

    // ---------------------------------------------------------------------
    // Immutables
    // ---------------------------------------------------------------------
    IEAS public immutable eas;
    EIP712Proxy public immutable eip712Proxy;
    bytes32 public immutable badgeSchemaUid;
    bytes32 public immutable supporterSchemaUid;

    uint256 public immutable minDonationWei;
    uint256 public immutable tier2ThresholdWei;
    uint256 public immutable tier3ThresholdWei;
    uint256 public immutable maxGasPriceWei;
    uint256 public immutable baseFeeMultiplier;
    uint256 public immutable maxReimbursementPerTxWei;
    uint256 public immutable dailyBudgetWei;
    uint256 public immutable maxDeadlineWindowSec;
    uint256 public immutable maxDataBytes;

    // ---------------------------------------------------------------------
    // Storage
    // ---------------------------------------------------------------------
    /// @notice 直近に払い戻しを行った UTC 日（block.timestamp / 1 days）。
    uint256 public currentDay;
    /// @notice `currentDay` に払い戻した累計（wei）。
    uint256 public dailySpentWei;

    mapping(address donor => uint32 count) public donationCount;
    mapping(address donor => uint256 cumulativeWei) public cumulativeDonationWei;

    /// @notice 推奨初期値（デプロイ時に別の値を渡すことも可能）。
    ///  minDonationWei 0.01 ether / tier2 0.1 ether / tier3 1 ether / maxGasPrice 20 gwei / baseFeeMultiplier 2 /
    ///  maxReimbursementPerTx 0.02 ether / dailyBudget 0.05 ether / maxDeadlineWindow 3600 s / maxDataBytes 1024
    struct Config {
        IEAS eas;
        EIP712Proxy eip712Proxy;
        bytes32 badgeSchemaUid;
        bytes32 supporterSchemaUid;
        uint256 minDonationWei;
        uint256 tier2ThresholdWei;
        uint256 tier3ThresholdWei;
        uint256 maxGasPriceWei;
        uint256 baseFeeMultiplier;
        uint256 maxReimbursementPerTxWei;
        uint256 dailyBudgetWei;
        uint256 maxDeadlineWindowSec;
        uint256 maxDataBytes;
    }

    constructor(Config memory c) {
        if (address(c.eas) == address(0) || address(c.eip712Proxy) == address(0)) revert ZeroAddress();
        if (address(c.eas).code.length == 0 || address(c.eip712Proxy).code.length == 0) revert InvalidConfiguration();
        if (c.badgeSchemaUid == bytes32(0) || c.supporterSchemaUid == bytes32(0)) revert InvalidConfiguration();
        if (c.badgeSchemaUid == c.supporterSchemaUid) revert InvalidConfiguration();
        if (c.minDonationWei == 0) revert InvalidConfiguration();
        if (c.tier2ThresholdWei < c.minDonationWei || c.tier3ThresholdWei < c.tier2ThresholdWei) {
            revert InvalidConfiguration();
        }
        if (c.maxGasPriceWei == 0 || c.baseFeeMultiplier == 0 || c.baseFeeMultiplier > 100) revert InvalidConfiguration();
        if (c.maxReimbursementPerTxWei == 0 || c.dailyBudgetWei == 0) revert InvalidConfiguration();
        if (c.maxDeadlineWindowSec == 0 || c.maxDeadlineWindowSec > 7 days) revert InvalidConfiguration();
        if (c.maxDataBytes == 0) revert InvalidConfiguration();

        // サポーターバッジは取り消し不可スキーマでなければならない。
        ISchemaRegistry registry = c.eas.getSchemaRegistry();
        SchemaRecord memory rec = registry.getSchema(c.supporterSchemaUid);
        if (rec.uid != c.supporterSchemaUid || rec.revocable) revert SupporterSchemaMustBeNonRevocable();
        SchemaRecord memory badge = registry.getSchema(c.badgeSchemaUid);
        if (badge.uid != c.badgeSchemaUid) revert InvalidConfiguration();

        eas = c.eas;
        eip712Proxy = c.eip712Proxy;
        badgeSchemaUid = c.badgeSchemaUid;
        supporterSchemaUid = c.supporterSchemaUid;
        minDonationWei = c.minDonationWei;
        tier2ThresholdWei = c.tier2ThresholdWei;
        tier3ThresholdWei = c.tier3ThresholdWei;
        maxGasPriceWei = c.maxGasPriceWei;
        baseFeeMultiplier = c.baseFeeMultiplier;
        maxReimbursementPerTxWei = c.maxReimbursementPerTxWei;
        dailyBudgetWei = c.dailyBudgetWei;
        maxDeadlineWindowSec = c.maxDeadlineWindowSec;
        maxDataBytes = c.maxDataBytes;
    }

    /// @dev 直接送金は拒否する（取引所などからの誤送金でサポーターバッジが発行されないまま資金が入るのを防ぐ）。
    receive() external payable {
        revert DirectTransferNotAllowed();
    }

    fallback() external payable {
        revert DirectTransferNotAllowed();
    }

    // ---------------------------------------------------------------------
    // Donation
    // ---------------------------------------------------------------------
    /// @notice 42 を寄付し、同じ tx で寄付者宛てのサポーターバッジを受け取る。EAS 発行が失敗すれば寄付も成立しない。
    function donate() external payable nonReentrant returns (bytes32 uid) {
        if (msg.value < minDonationWei) revert DonationBelowMinimum(msg.value, minDonationWei);

        uint8 tier = _tier(msg.value);
        uint32 prev = donationCount[msg.sender];
        if (prev == type(uint32).max) revert DonationCountOverflow();
        uint32 newCount = prev + 1;
        uint256 newCumulative = cumulativeDonationWei[msg.sender] + msg.value;
        donationCount[msg.sender] = newCount;
        cumulativeDonationWei[msg.sender] = newCumulative;

        uid = eas.attest(
            AttestationRequest({
                schema: supporterSchemaUid,
                data: AttestationRequestData({
                    recipient: msg.sender,
                    expirationTime: 0,
                    revocable: false,
                    refUID: bytes32(0),
                    data: abi.encode(tier, msg.value, newCount, newCumulative),
                    value: 0
                })
            })
        );

        emit Donated(msg.sender, uid, tier, msg.value, newCount, newCumulative);
    }

    function _tier(uint256 amount) internal view returns (uint8) {
        if (amount >= tier3ThresholdWei) return 3;
        if (amount >= tier2ThresholdWei) return 2;
        return 1;
    }

    // ---------------------------------------------------------------------
    // Permissionless relay
    // ---------------------------------------------------------------------
    /// @notice 発行者の委任署名つき発行リクエストを提出し、ガス代の実費相当をプールから受け取る。
    function relayAttestByDelegation(DelegatedProxyAttestationRequest calldata request)
        external
        nonReentrant
        returns (bytes32 uid)
    {
        // 監査 H-01 対応: コントラクト経由のバッチ呼び出し（intrinsic gas を複数回払い戻させる攻撃）を防ぐため EOA からの直接呼び出しのみ許可する。
        if (msg.sender != tx.origin) revert OnlyEOARelayer();
        uint256 gasStart = gasleft();
        _validateCommon(request.schema, request.deadline);
        if (request.data.data.length > maxDataBytes) revert DataTooLong(request.data.data.length, maxDataBytes);
        if (request.data.value != 0) revert ValueNotAllowed();
        _requirePoolCanReimburse();

        // Interactions: 先にオンチェーン登録（失敗すれば全体 revert）
        uid = eip712Proxy.attestByDelegation(request);

        uint256 reimbursed = _reimburse(gasStart);
        emit AttestationRelayed(uid, request.attester, msg.sender, reimbursed);
    }

    /// @notice 発行者の委任署名つき取り消しリクエストを提出し、ガス代の実費相当をプールから受け取る。発行と同じ日次枠を共有する。
    function relayRevokeByDelegation(DelegatedProxyRevocationRequest calldata request) external nonReentrant {
        // 監査 H-01 対応: EOA からの直接呼び出しのみ許可する。
        if (msg.sender != tx.origin) revert OnlyEOARelayer();
        uint256 gasStart = gasleft();
        _validateCommon(request.schema, request.deadline);
        if (request.data.value != 0) revert ValueNotAllowed();
        _requirePoolCanReimburse();

        eip712Proxy.revokeByDelegation(request);

        uint256 reimbursed = _reimburse(gasStart);
        emit RevocationRelayed(request.data.uid, request.revoker, msg.sender, reimbursed);
    }

    function _validateCommon(bytes32 schema, uint64 deadline) internal view {
        if (schema != badgeSchemaUid) revert SchemaNotAllowed(schema);
        if (deadline <= block.timestamp) revert DeadlineNotInFuture(deadline, block.timestamp);
        if (deadline > block.timestamp + maxDeadlineWindowSec) revert DeadlineTooFar(deadline, block.timestamp + maxDeadlineWindowSec);
    }

    function _requirePoolCanReimburse() internal view {
        if (address(this).balance == 0) revert PoolBalanceInsufficient();
        if (_dailyRemaining() == 0) revert DailyBudgetExhausted(block.timestamp / 1 days);
    }

    /// @dev 実費以下の払い戻し。状態更新（日次使用額）を ETH 送金より先に行う（CEI）。
    function _reimburse(uint256 gasStart) internal returns (uint256 reimbursement) {
        uint256 gasUsed = _estimatedTxGas(gasStart);
        reimbursement = gasUsed * _cappedGasPrice();

        uint256 cap = maxReimbursementPerTxWei;
        uint256 remaining = _dailyRemaining();
        uint256 bal = address(this).balance;
        if (remaining < cap) cap = remaining;
        if (bal < cap) cap = bal;
        if (reimbursement > cap) reimbursement = cap;

        // Effects
        uint256 day = block.timestamp / 1 days;
        if (day != currentDay) {
            currentDay = day;
            dailySpentWei = reimbursement;
        } else {
            dailySpentWei += reimbursement;
        }

        // Interaction
        (bool ok, ) = payable(msg.sender).call{ value: reimbursement }("");
        if (!ok) revert ReimbursementTransferFailed();
    }

    /// @dev tx 全体のガス消費量の控えめな推定値。
    ///      gasStart は関数本体の先頭の残りガス。そこまでに intrinsic + calldata + CALL_OVERHEAD_GAS が消費済み。
    ///      計測終了後の処理分は POST_MEASUREMENT_GAS として控えめに加算する。
    function _estimatedTxGas(uint256 gasStart) internal view returns (uint256) {
        uint256 cd = _calldataGas();
        // calldata 集計ループ自体の実行ガスも含めるため、ループ後に計測する
        uint256 measured = gasStart - gasleft();
        return INTRINSIC_GAS + cd + CALL_OVERHEAD_GAS + measured + POST_MEASUREMENT_GAS;
    }

    /// @dev calldata のガス（ゼロバイト 4、非ゼロバイト 16）。
    function _calldataGas() internal pure returns (uint256 cost) {
        bytes calldata d = msg.data;
        uint256 len = d.length;
        uint256 zeros;
        for (uint256 i; i < len; ++i) {
            if (d[i] == 0) ++zeros;
        }
        cost = zeros * 4 + (len - zeros) * 16;
    }

    /// @notice 払い戻し計算に使うガス単価の上限 = min(block.basefee + 1 gwei, maxGasPriceWei)。監査 M-02 対応（旧: min(basefee * multiplier, maxGasPriceWei)）。
    /// @dev block.basefee が uint256 の上限付近でもオーバーフローしないよう、加算前に比較する。
    function _gasPriceCap() internal view returns (uint256 cap) {
        uint256 maxPrice = maxGasPriceWei;
        uint256 baseFee = block.basefee;
        if (baseFee >= maxPrice) return maxPrice;
        cap = baseFee + MAX_PRIORITY_FEE_WEI;
        if (cap > maxPrice) cap = maxPrice;
    }

    /// @notice 払い戻し計算に使うガス単価 = min(tx.gasprice, min(block.basefee + 1 gwei, maxGasPriceWei))
    function _cappedGasPrice() internal view returns (uint256 price) {
        price = tx.gasprice;
        uint256 cap = _gasPriceCap();
        if (cap < price) price = cap;
    }

    function _dailyRemaining() internal view returns (uint256) {
        uint256 day = block.timestamp / 1 days;
        if (day != currentDay) return dailyBudgetWei;
        uint256 spent = dailySpentWei;
        return spent >= dailyBudgetWei ? 0 : dailyBudgetWei - spent;
    }

    // ---------------------------------------------------------------------
    // Views
    // ---------------------------------------------------------------------
    /// @notice UI 向け: 1 回の RPC でプール残高・日次枠・使用額・残枠・ガス単価上限・UTC 日を返す。
    /// @dev `effectiveGasPriceCapWei` は basefee 連動の上限（tx.gasprice には依存しない）。
    function poolStatus()
        external
        view
        returns (
            uint256 balanceWei,
            uint256 dailyBudgetWei_,
            uint256 dailySpentWei_,
            uint256 dailyRemainingWei,
            uint256 effectiveGasPriceCapWei,
            uint256 currentDay_
        )
    {
        uint256 day = block.timestamp / 1 days;
        uint256 spent = day == currentDay ? dailySpentWei : 0;
        uint256 cap = _gasPriceCap();
        return (
            address(this).balance,
            dailyBudgetWei,
            spent,
            spent >= dailyBudgetWei ? 0 : dailyBudgetWei - spent,
            cap,
            day
        );
    }

    function donorStats(address donor) external view returns (uint32 count, uint256 cumulativeWei) {
        return (donationCount[donor], cumulativeDonationWei[donor]);
    }

    /// @notice 払い戻し計算に使われるガス単価（現在の tx.gasprice を含む）。
    function cappedGasPrice() external view returns (uint256) {
        return _cappedGasPrice();
    }
}
