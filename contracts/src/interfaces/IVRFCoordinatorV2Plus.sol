// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {VRFV2PlusClient} from "@chainlink/contracts/src/v0.8/vrf/dev/libraries/VRFV2PlusClient.sol";

/// @title IVRFCoordinatorV2Plus
/// @notice Minimal Chainlink VRF v2.5 coordinator interface used by YellowSlot and Deploy preflight.
interface IVRFCoordinatorV2Plus {
    function createSubscription() external returns (uint256 subId);

    function addConsumer(uint256 subId, address consumer) external;

    function fundSubscriptionWithNative(uint256 subId) external payable;

    function cancelSubscription(uint256 subId, address to) external;

    function requestRandomWords(VRFV2PlusClient.RandomWordsRequest calldata req) external returns (uint256 requestId);

    function pendingRequestExists(uint256 subId) external view returns (bool);

    function getSubscription(uint256 subId)
        external
        view
        returns (
            uint96 balance,
            uint96 nativeBalance,
            uint64 reqCount,
            address subOwner,
            address[] memory consumers
        );

    function s_provingKeys(bytes32 keyHash) external view returns (bool exists, uint64 maxGas);

    function s_config()
        external
        view
        returns (
            uint16 minimumRequestConfirmations,
            uint32 maxGasLimit,
            bool reentrancyLock,
            uint32 stalenessSeconds,
            uint32 gasAfterPaymentCalculation,
            uint32 fulfillmentFlatFeeNativePPM,
            uint32 fulfillmentFlatFeeLinkDiscountPPM,
            uint8 nativePremiumPercentage,
            uint8 linkPremiumPercentage
        );
}
