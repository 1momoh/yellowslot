// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {Test} from "forge-std/Test.sol";
import {YellowSlot} from "../src/YellowSlot.sol";
import {MockAgentRegistry} from "../src/mocks/MockAgentRegistry.sol";

/// @notice Local minimal interface for the vendored 0.8.19 VRFCoordinatorV2_5 deployed via vm.deployCode.
interface IRealVRFCoordinatorV2_5 {
    error InvalidSubscription();
    error FailedToSendNative();

    function setConfig(
        uint16 minimumRequestConfirmations,
        uint32 maxGasLimit,
        uint32 stalenessSeconds,
        uint32 gasAfterPaymentCalculation,
        int256 fallbackWeiPerUnitLink,
        uint32 fulfillmentFlatFeeNativePPM,
        uint32 fulfillmentFlatFeeLinkDiscountPPM,
        uint8 nativePremiumPercentage,
        uint8 linkPremiumPercentage
    ) external;

    function registerProvingKey(uint256[2] calldata publicProvingKey, uint64 maxGas) external;

    function deregisterProvingKey(uint256[2] calldata publicProvingKey) external;

    function hashOfKey(uint256[2] calldata publicKey) external pure returns (bytes32);

    function ownerCancelSubscription(uint256 subId) external;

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

/// @notice Real-coordinator integration tests against the vendored `VRFCoordinatorV2_5`.
/// @dev Verifies real subscription creation/funding/cancellation, pendingRequestExists semantics,
///      authenticated rerequestDraw blocking, receive() gating against ownerCancelSubscription,
///      VRFLaneUnavailable after deregisterProvingKey / config change, refundUndrawn (14d),
///      and abortStuckDraw (30d).
contract YellowSlotRealCoordinatorIntegrationTest is Test {
    IRealVRFCoordinatorV2_5 public realVrf;
    MockAgentRegistry public registry;
    YellowSlot public ys;

    address public vrfOwner = makeAddr("vrfOwner");
    address public operator = makeAddr("operator");
    address public creator = makeAddr("creator");
    address public alice = makeAddr("alice");
    address public bob = makeAddr("bob");

    uint256[2] public pubKey = [uint256(1), uint256(2)];
    bytes32 public keyHash;

    uint32 public constant CALLBACK_GAS_LIMIT = 200_000;
    uint16 public constant REQUEST_CONFIRMATIONS = 3;
    uint256 public constant DRAW_FEE = 0.005 ether;
    bytes32 public constant TERMS_HASH = keccak256("ys-terms/1:real-vrf");

    function setUp() public {
        vm.startPrank(vrfOwner);
        realVrf = IRealVRFCoordinatorV2_5(
            vm.deployCode("VRFCoordinatorV2_5.sol:VRFCoordinatorV2_5", abi.encode(makeAddr("dummyBlockhashStore")))
        );
        realVrf.setConfig(
            3, // minimumRequestConfirmations
            2_500_000, // maxGasLimit
            3600, // stalenessSeconds
            37_185, // gasAfterPaymentCalculation
            0.01 ether, // fallbackWeiPerUnitLink
            500, // fulfillmentFlatFeeNativePPM
            100, // fulfillmentFlatFeeLinkDiscountPPM
            10, // nativePremiumPercentage
            10 // linkPremiumPercentage
        );
        realVrf.registerProvingKey(pubKey, 100 gwei);
        vm.stopPrank();

        keyHash = realVrf.hashOfKey(pubKey);

        registry = new MockAgentRegistry();
        registry.mintTo("alice", alice);
        registry.mintTo("bob", bob);

        ys = new YellowSlot(
            address(registry),
            address(realVrf),
            keyHash,
            CALLBACK_GAS_LIMIT,
            REQUEST_CONFIRMATIONS,
            operator,
            DRAW_FEE,
            new address[](0)
        );

        vm.deal(creator, 100 ether);
        vm.deal(alice, 10 ether);
        vm.deal(bob, 10 ether);
    }

    function test_RealVRF_CreateRaffleSubscriptionAndFunding() public {
        uint64 endTime = uint64(block.timestamp + 1 hours);
        vm.prank(creator);
        uint256 id = ys.createRaffle{value: 1 ether + DRAW_FEE}(address(0), 1 ether, endTime, 10, TERMS_HASH);

        YellowSlot.Raffle memory r = ys.getRaffle(id);
        assertGt(r.subId, 0);

        (uint96 linkBal, uint96 nativeBal, uint64 reqCount, address subOwner, address[] memory consumers) =
            realVrf.getSubscription(r.subId);
        assertEq(linkBal, 0);
        assertEq(nativeBal, DRAW_FEE);
        assertEq(reqCount, 0);
        assertEq(subOwner, address(ys));
        assertEq(consumers.length, 1);
        assertEq(consumers[0], address(ys));
        assertFalse(realVrf.pendingRequestExists(r.subId));
    }

    function test_RealVRF_RequestAdmissionPendingBlocksRerequest() public {
        uint64 endTime = uint64(vm.getBlockTimestamp() + 1 hours);
        vm.prank(creator);
        uint256 id = ys.createRaffle{value: 1 ether + DRAW_FEE}(address(0), 1 ether, endTime, 10, TERMS_HASH);
        vm.prank(alice);
        ys.enterRaffle(id);

        vm.warp(endTime);
        uint256 reqId = ys.requestDraw(id);
        assertGt(reqId, 0);

        YellowSlot.Raffle memory r = ys.getRaffle(id);
        assertEq(uint8(r.state), uint8(YellowSlot.RaffleState.Drawing));
        assertEq(r.drawRequestedAt, uint64(vm.getBlockTimestamp()));
        assertTrue(realVrf.pendingRequestExists(r.subId));

        // rerequestDraw MUST be blocked while pendingRequestExists == true
        vm.expectRevert(YellowSlot.DrawRequestStillPending.selector);
        ys.rerequestDraw(id);

        // Even 10 days later, rerequestDraw is still blocked while pending
        vm.warp(endTime + 10 days);
        vm.expectRevert(YellowSlot.DrawRequestStillPending.selector);
        ys.rerequestDraw(id);
    }

    function test_RealVRF_ReclaimDrawFeeAfterRefundEmpty() public {
        uint64 endTime = uint64(block.timestamp + 1 hours);
        vm.prank(creator);
        uint256 id = ys.createRaffle{value: 1 ether + DRAW_FEE}(address(0), 1 ether, endTime, 10, TERMS_HASH);
        uint256 subId = ys.getRaffle(id).subId;

        assertFalse(realVrf.pendingRequestExists(subId));

        vm.warp(endTime);
        ys.refundEmpty(id);
        assertEq(uint8(ys.getRaffle(id).state), uint8(YellowSlot.RaffleState.Refunded));
        assertFalse(ys.getRaffle(id).subCanceled);
        assertEq(ys.credits(creator, address(0)), 1 ether);

        // Standalone reclaimDrawFee cancels the real subscription and credits full DRAW_FEE to creator
        vm.expectEmit(true, true, true, true);
        emit YellowSlot.DrawFeeReclaimed(id, creator, DRAW_FEE, bob);
        vm.prank(bob);
        ys.reclaimDrawFee(id);

        assertTrue(ys.getRaffle(id).subCanceled);
        assertEq(ys.credits(creator, address(0)), 1 ether + DRAW_FEE);

        // Subscription is now deleted on the real coordinator
        vm.expectRevert(IRealVRFCoordinatorV2_5.InvalidSubscription.selector);
        realVrf.getSubscription(subId);

        // Creator withdraws full prize + draw fee
        uint256 creatorBefore = creator.balance;
        vm.prank(creator);
        ys.withdraw(address(0));
        assertEq(creator.balance, creatorBefore + 1 ether + DRAW_FEE);
        assertEq(address(ys).balance, 0);
    }

    function test_RealVRF_OwnerCancelSubscriptionRevertsViaReceiveGating() public {
        uint64 endTime = uint64(block.timestamp + 1 hours);
        vm.prank(creator);
        uint256 id = ys.createRaffle{value: 1 ether + DRAW_FEE}(address(0), 1 ether, endTime, 10, TERMS_HASH);
        uint256 subId = ys.getRaffle(id).subId;

        // Coordinator admin attempts ownerCancelSubscription -> YellowSlot.receive() rejects unsolicited BNB -> rolls back!
        vm.prank(vrfOwner);
        vm.expectRevert(IRealVRFCoordinatorV2_5.FailedToSendNative.selector);
        realVrf.ownerCancelSubscription(subId);

        // Subscription and balance remain completely intact
        (, uint96 nativeBal,, address subOwner,) = realVrf.getSubscription(subId);
        assertEq(subOwner, address(ys));
        assertEq(nativeBal, DRAW_FEE);
    }

    function test_RealVRF_RequestDrawRevertsVRFLaneUnavailableAfterDeregisterOrConfigChange() public {
        uint64 endTime = uint64(block.timestamp + 1 hours);
        vm.prank(creator);
        uint256 id = ys.createRaffle{value: 1 ether + DRAW_FEE}(address(0), 1 ether, endTime, 10, TERMS_HASH);
        vm.prank(alice);
        ys.enterRaffle(id);

        // Deregister proving key
        vm.prank(vrfOwner);
        realVrf.deregisterProvingKey(pubKey);

        vm.warp(endTime);
        vm.expectRevert(YellowSlot.VRFLaneUnavailable.selector);
        ys.requestDraw(id);
        assertEq(uint8(ys.getRaffle(id).state), uint8(YellowSlot.RaffleState.Open));

        // Re-register key, but raise minimumRequestConfirmations above YellowSlot's requestConfirmations (3)
        vm.startPrank(vrfOwner);
        realVrf.registerProvingKey(pubKey, 100 gwei);
        realVrf.setConfig(5, 2_500_000, 3600, 37_185, 0.01 ether, 500, 100, 10, 10);
        vm.stopPrank();

        vm.expectRevert(YellowSlot.VRFLaneUnavailable.selector);
        ys.requestDraw(id);
        assertEq(uint8(ys.getRaffle(id).state), uint8(YellowSlot.RaffleState.Open));

        // Lower maxGasLimit below YellowSlot's callbackGasLimit (200_000)
        vm.prank(vrfOwner);
        realVrf.setConfig(3, 100_000, 3600, 37_185, 0.01 ether, 500, 100, 10, 10);

        vm.expectRevert(YellowSlot.VRFLaneUnavailable.selector);
        ys.requestDraw(id);
        assertEq(uint8(ys.getRaffle(id).state), uint8(YellowSlot.RaffleState.Open));
    }

    function test_RealVRF_RefundUndrawnAfterGracePeriod() public {
        uint64 endTime = uint64(vm.getBlockTimestamp() + 1 hours);
        vm.prank(creator);
        uint256 id = ys.createRaffle{value: 1 ether + DRAW_FEE}(address(0), 1 ether, endTime, 10, TERMS_HASH);
        vm.prank(alice);
        ys.enterRaffle(id);

        // Simulate lane removal so requestDraw is impossible
        vm.prank(vrfOwner);
        realVrf.deregisterProvingKey(pubKey);

        // Before DRAW_GRACE (14 days), refundUndrawn reverts
        vm.warp(endTime + ys.DRAW_GRACE() - 1);
        assertEq(vm.getBlockTimestamp(), endTime + 14 days - 1);
        vm.expectRevert(YellowSlot.DrawGraceNotElapsed.selector);
        ys.refundUndrawn(id);

        // At exact endTime + DRAW_GRACE, anyone (bob) can call refundUndrawn
        vm.warp(endTime + ys.DRAW_GRACE());
        assertEq(vm.getBlockTimestamp(), endTime + 14 days);

        vm.expectEmit(true, true, true, true);
        emit YellowSlot.RaffleRefunded(id, creator, address(0), 1 ether, bob);
        vm.prank(bob);
        ys.refundUndrawn(id);

        assertEq(uint8(ys.getRaffle(id).state), uint8(YellowSlot.RaffleState.Refunded));
        assertEq(ys.credits(creator, address(0)), 1 ether);

        // Unused draw fee can also be reclaimed because no request was ever made (pendingRequestExists == false)
        ys.reclaimDrawFee(id);
        assertEq(ys.credits(creator, address(0)), 1 ether + DRAW_FEE);
    }

    function test_RealVRF_AbortStuckDrawAfter30DaysWithPendingRequest() public {
        uint64 endTime = uint64(block.timestamp + 1 hours);
        vm.prank(creator);
        uint256 id = ys.createRaffle{value: 2 ether + DRAW_FEE}(address(0), 2 ether, endTime, 10, TERMS_HASH);
        vm.prank(alice);
        ys.enterRaffle(id);

        vm.warp(endTime);
        uint256 reqId = ys.requestDraw(id);
        uint64 requestedAt = uint64(vm.getBlockTimestamp());
        assertEq(ys.getRaffle(id).drawRequestedAt, requestedAt);
        assertTrue(realVrf.pendingRequestExists(ys.getRaffle(id).subId));

        // Simulate lane removed after request admission so request is permanently unserviceable
        vm.prank(vrfOwner);
        realVrf.deregisterProvingKey(pubKey);

        // Before STUCK_DRAW_AFTER (30 days), abortStuckDraw reverts
        vm.warp(requestedAt + ys.STUCK_DRAW_AFTER() - 1);
        assertEq(vm.getBlockTimestamp(), requestedAt + 30 days - 1);
        vm.expectRevert(YellowSlot.DrawNotStuck.selector);
        ys.abortStuckDraw(id);

        // At exact drawRequestedAt + STUCK_DRAW_AFTER, anyone (bob) can call abortStuckDraw
        vm.warp(requestedAt + ys.STUCK_DRAW_AFTER());
        assertEq(vm.getBlockTimestamp(), requestedAt + 30 days);

        vm.expectEmit(true, true, false, false);
        emit YellowSlot.DrawAborted(id, bob);
        vm.expectEmit(true, true, true, true);
        emit YellowSlot.RaffleRefunded(id, creator, address(0), 2 ether, bob);
        vm.prank(bob);
        ys.abortStuckDraw(id);

        assertEq(uint8(ys.getRaffle(id).state), uint8(YellowSlot.RaffleState.Refunded));
        assertEq(ys.requestIdToRaffleId(reqId), 0);
        assertEq(ys.credits(creator, address(0)), 2 ether);

        // Creator can withdraw their refunded prize
        uint256 creatorBefore = creator.balance;
        vm.prank(creator);
        ys.withdraw(address(0));
        assertEq(creator.balance, creatorBefore + 2 ether);
    }

    function test_RealVRF_FundingGuardEstimateAndTopUp() public {
        uint64 endTime = uint64(block.timestamp + 1 hours);
        vm.prank(creator);
        uint256 id = ys.createRaffle{value: 1 ether + DRAW_FEE}(address(0), 1 ether, endTime, 10, TERMS_HASH);
        vm.prank(alice);
        ys.enterRaffle(id);

        // Live realVrf s_config: gasAfterPaymentCalculation=37_185, flatFeeNativePPM=500 (0.0005 ether), nativePremium=10%
        uint256 expected50Gwei = (((uint256(CALLBACK_GAS_LIMIT) + 37_185) * 50 gwei) * 110) / 100 + 0.0005 ether;
        assertEq(ys.estimateDrawCost(50 gwei), expected50Gwei);

        vm.warp(endTime);
        vm.txGasPrice(50 gwei);

        (uint256 required, uint256 available) = ys.drawFundingStatus(id);
        assertEq(required, 2 * expected50Gwei);
        assertEq(available, DRAW_FEE);
        assertGt(required, available);

        // Underfunded requestDraw reverts and keeps raffle Open
        vm.expectRevert(abi.encodeWithSelector(YellowSlot.InsufficientDrawBalance.selector, required, available));
        ys.requestDraw(id);
        assertEq(uint8(ys.getRaffle(id).state), uint8(YellowSlot.RaffleState.Open));
        assertFalse(realVrf.pendingRequestExists(ys.getRaffle(id).subId));

        // Top up exact deficit -> requestDraw succeeds on the real coordinator
        vm.prank(bob);
        ys.topUpDraw{value: required - available}(id);

        uint256 reqId = ys.requestDraw(id);
        assertGt(reqId, 0);
        assertEq(uint8(ys.getRaffle(id).state), uint8(YellowSlot.RaffleState.Drawing));
        assertTrue(realVrf.pendingRequestExists(ys.getRaffle(id).subId));
    }
}
