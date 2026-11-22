// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {VRFV2PlusClient} from "@chainlink/contracts/src/v0.8/vrf/dev/libraries/VRFV2PlusClient.sol";

/// @title IVRFCoordinatorV2Plus
/// @notice Minimal Chainlink VRF v2.5 coordinator interface used by YellowSlot.
interface IVRFCoordinatorV2Plus {
    function createSubscription() external returns (uint256 subId);

    function addConsumer(uint256 subId, address consumer) external;

    function fundSubscriptionWithNative(uint256 subId) external payable;

    function cancelSubscription(uint256 subId, address to) external;

    function requestRandomWords(VRFV2PlusClient.RandomWordsRequest calldata req) external returns (uint256 requestId);
}
