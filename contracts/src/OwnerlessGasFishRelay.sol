// SPDX-License-Identifier: MIT
pragma solidity 0.8.29;

import { IEAS, AttestationRequest, AttestationRequestData } from "eas-contracts/IEAS.sol";
import { ISchemaRegistry, SchemaRecord } from "eas-contracts/ISchemaRegistry.sol";

/// @title OwnerlessGasFishRelay
/// @notice 所有者なし（ownerless）・変更不可（immutable）の Gas FISH 送金連動バッジ中継コントラクト。
///         - `contribute(targetId)` に送られた 42 を、同じ tx 内で選択された宛先（0 = Burns and distributions /
///           1 = Internal operations）へ 100% 転送し、送金者宛てに Gas FISH 連動バッジ（EAS、取り消し不可・無期限）を発行する。
///         - 送金は毎回カウントされ、回数（contributionCount）と累計額（cumulativeWei）をオンチェーンに記録する。
///         - owner / admin / withdraw / pause / upgrade / selfdestruct は一切持たない。直接送金も拒否するため、
///           このコントラクトに資金が滞留することはない。
/// @dev 非公式・コミュニティ製のコントラクトであり、Gas FISH 運営とは関係しない。
///      Checks-Effects-Interactions と独自の簡易 ReentrancyGuard を併用する。
contract OwnerlessGasFishRelay {
    // ---------------------------------------------------------------------
    // Errors
    // ---------------------------------------------------------------------
    error DirectTransferNotAllowed();
    error ZeroAddress();
    error InvalidConfiguration();
    error GasFishSchemaMustBeNonRevocable();
    error InvalidTarget(uint8 targetId);
    error AmountBelowMinimum(uint256 sent, uint256 minimum);
    error ContributionCountOverflow();
    error ForwardFailed(address destination, uint256 amountWei);
    error ReentrancyGuardReentrantCall();

    // ---------------------------------------------------------------------
    // Events
    // ---------------------------------------------------------------------
    event GasFishContributed(
        address indexed contributor,
        uint8 indexed targetId,
        address indexed destination,
        uint256 amountWei,
        uint32 contributionCount,
        uint256 cumulativeWei,
        bytes32 attestationUid
    );

    // ---------------------------------------------------------------------
    // Constants
    // ---------------------------------------------------------------------
    /// @notice targetId 0: Burns and distributions
    uint8 public constant TARGET_BURNS = 0;
    /// @notice targetId 1: Internal operations
    uint8 public constant TARGET_INTERNAL = 1;

    uint256 private constant NOT_ENTERED = 1;
    uint256 private constant ENTERED = 2;

    // ---------------------------------------------------------------------
    // Immutables
    // ---------------------------------------------------------------------
    IEAS public immutable eas;
    bytes32 public immutable schemaUid;
    /// @notice Burns and distributions（targetId = 0）
    address payable public immutable burnsAddress;
    /// @notice Internal operations（targetId = 1）
    address payable public immutable internalAddress;
    uint256 public immutable minAmountWei;

    // ---------------------------------------------------------------------
    // Storage
    // ---------------------------------------------------------------------
    uint256 private _locked = NOT_ENTERED;

    mapping(address contributor => uint32 count) public contributionCount;
    mapping(address contributor => uint256 cumulativeWei) public cumulativeWei;
    /// @notice 宛先ごとの転送累計（wei）。index = targetId。
    mapping(uint8 targetId => uint256 forwardedWei) public totalForwardedWei;
    /// @notice 全送金回数。
    uint256 public totalContributions;

    /// @param eas_ 既存の EAS コントラクト
    /// @param schemaUid_ Gas FISH 連動バッジのスキーマ UID（取り消し不可であること）
    /// @param burnsAddress_ Burns and distributions の宛先
    /// @param internalAddress_ Internal operations の宛先
    /// @param minAmountWei_ 1 回あたりの最低送金額（承認値 0.1 ether）
    constructor(
        IEAS eas_,
        bytes32 schemaUid_,
        address payable burnsAddress_,
        address payable internalAddress_,
        uint256 minAmountWei_
    ) {
        if (address(eas_) == address(0)) revert ZeroAddress();
        if (burnsAddress_ == address(0) || internalAddress_ == address(0)) revert ZeroAddress();
        if (schemaUid_ == bytes32(0)) revert InvalidConfiguration();
        if (burnsAddress_ == internalAddress_) revert InvalidConfiguration();
        if (minAmountWei_ == 0) revert InvalidConfiguration();
        if (address(eas_).code.length == 0) revert InvalidConfiguration();

        // バッジは取り消し不可スキーマでなければならない。
        ISchemaRegistry registry = eas_.getSchemaRegistry();
        SchemaRecord memory rec = registry.getSchema(schemaUid_);
        if (rec.uid != schemaUid_ || rec.revocable) revert GasFishSchemaMustBeNonRevocable();

        eas = eas_;
        schemaUid = schemaUid_;
        burnsAddress = burnsAddress_;
        internalAddress = internalAddress_;
        minAmountWei = minAmountWei_;
    }

    /// @dev 直接送金は拒否する（バッジが発行されないまま資金が入るのを防ぐ）。
    receive() external payable {
        revert DirectTransferNotAllowed();
    }

    fallback() external payable {
        revert DirectTransferNotAllowed();
    }

    modifier nonReentrant() {
        if (_locked == ENTERED) revert ReentrancyGuardReentrantCall();
        _locked = ENTERED;
        _;
        _locked = NOT_ENTERED;
    }

    // ---------------------------------------------------------------------
    // Contribute
    // ---------------------------------------------------------------------
    /// @notice 選択した宛先へ 42 を送金し、同じ tx で送金者宛ての Gas FISH 連動バッジを受け取る。
    ///         転送または EAS 発行が失敗すれば送金も成立しない。
    /// @param targetId 0 = Burns and distributions / 1 = Internal operations
    function contribute(uint8 targetId) external payable nonReentrant returns (bytes32 attestationUid) {
        if (targetId > TARGET_INTERNAL) revert InvalidTarget(targetId);
        if (msg.value < minAmountWei) revert AmountBelowMinimum(msg.value, minAmountWei);

        uint32 prev = contributionCount[msg.sender];
        if (prev == type(uint32).max) revert ContributionCountOverflow();
        uint32 count = prev + 1;
        uint256 cumulative = cumulativeWei[msg.sender] + msg.value;
        contributionCount[msg.sender] = count;
        cumulativeWei[msg.sender] = cumulative;
        totalForwardedWei[targetId] += msg.value;
        totalContributions += 1;

        address payable destination = targetId == TARGET_BURNS ? burnsAddress : internalAddress;
        (bool ok,) = destination.call{ value: msg.value }("");
        if (!ok) revert ForwardFailed(destination, msg.value);

        attestationUid = eas.attest(
            AttestationRequest({
                schema: schemaUid,
                data: AttestationRequestData({
                    recipient: msg.sender,
                    expirationTime: 0,
                    revocable: false,
                    refUID: bytes32(0),
                    data: abi.encode(targetId, msg.value, count, cumulative),
                    value: 0
                })
            })
        );

        emit GasFishContributed(
            msg.sender, targetId, destination, msg.value, count, cumulative, attestationUid
        );
    }

    // ---------------------------------------------------------------------
    // Views
    // ---------------------------------------------------------------------
    /// @notice targetId に対応する宛先アドレスを返す。
    function destinationOf(uint8 targetId) external view returns (address) {
        if (targetId > TARGET_INTERNAL) revert InvalidTarget(targetId);
        return targetId == TARGET_BURNS ? burnsAddress : internalAddress;
    }

    /// @notice UI 向け: 送金者の回数と累計額を 1 回の呼び出しで返す。
    function contributorStats(address contributor) external view returns (uint32 count, uint256 cumulative) {
        return (contributionCount[contributor], cumulativeWei[contributor]);
    }
}
