// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {Test, console2} from "forge-std/Test.sol";
import {SubscriptionAPI} from "@chainlink/contracts/src/v0.8/vrf/dev/SubscriptionAPI.sol";
import {YellowSlot} from "../src/YellowSlot.sol";
import {IVRFCoordinatorV2Plus} from "../src/interfaces/IVRFCoordinatorV2Plus.sol";
import {MockAgentRegistry} from "../src/mocks/MockAgentRegistry.sol";
import {
    VRFCoordinatorV2_5MockHarness,
    MockERC20,
    FeeOnTransferERC20,
    ToggleOutboundFeeERC20,
    RevertingReceiver,
    ReentrancyAttacker
} from "./mocks/TestMocks.sol";

/// @notice Dedicated cold-gas benchmark contract: `setUp()` creates a fresh raffle with a 64-char handle
///         and requests the draw, so `test_ColdCallbackGasUnderHalfLimit()` executes `rawFulfillRandomWords`
///         against cold storage slots in a fresh transaction context.
contract YellowSlotColdGasTest is Test {
    YellowSlot public ys;
    MockAgentRegistry public registry;
    VRFCoordinatorV2_5MockHarness public vrfCoordinator;

    address public operator = makeAddr("operator");
    address public creator = makeAddr("creator");
    address public maxHandleAgent = makeAddr("maxHandleAgent");

    bytes32 public constant KEY_HASH = bytes32(uint256(0x1234));
    uint32 public constant CALLBACK_GAS_LIMIT = 200_000;
    uint16 public constant REQUEST_CONFIRMATIONS = 3;
    uint256 public constant DRAW_FEE = 0.005 ether;
    bytes32 public constant TERMS_HASH = keccak256("ys-terms/1:coldgas");

    // 64-character valid Agent ID handle (maximum length allowed by HandleRegistry)
    string public constant MAX_HANDLE_64 = "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa";

    uint256 public raffleId;
    uint256 public requestId;

    function setUp() public {
        registry = new MockAgentRegistry();
        vrfCoordinator = new VRFCoordinatorV2_5MockHarness(0.0001 ether, 1 gwei, 0.01 ether);
        vrfCoordinator.setProvingKey(KEY_HASH, true, 10 gwei);

        ys = new YellowSlot(
            address(registry),
            address(vrfCoordinator),
            KEY_HASH,
            CALLBACK_GAS_LIMIT,
            REQUEST_CONFIRMATIONS,
            operator,
            DRAW_FEE,
            new address[](0)
        );

        assertEq(bytes(MAX_HANDLE_64).length, 64);
        registry.mintTo(MAX_HANDLE_64, maxHandleAgent);

        vm.deal(creator, 10 ether);
        uint64 endTime = uint64(block.timestamp + 1 hours);

        vm.prank(creator);
        raffleId = ys.createRaffle{value: 1 ether + DRAW_FEE}(address(0), 1 ether, endTime, 10, TERMS_HASH);

        vm.prank(maxHandleAgent);
        ys.enterRaffle(raffleId);

        vm.warp(endTime);
        requestId = ys.requestDraw(raffleId);
    }

    function test_ColdCallbackGasUnderHalfLimit() public {
        uint256[] memory words = new uint256[](1);
        words[0] = 0xdeadbeefcafebabe1234567890abcdef; // non-zero word -> worst-case 0 -> non-zero SSTORE

        vm.prank(address(vrfCoordinator));
        uint256 gasBefore = gasleft();
        ys.rawFulfillRandomWords(requestId, words);
        uint256 gasUsed = gasBefore - gasleft();

        console2.log("COLD rawFulfillRandomWords gas used:", gasUsed);
        console2.log("callbackGasLimit:", CALLBACK_GAS_LIMIT);
        console2.log("MIN_CALLBACK_GAS_LIMIT:", ys.MIN_CALLBACK_GAS_LIMIT());

        assertLe(gasUsed * 2, uint256(ys.MIN_CALLBACK_GAS_LIMIT()), "Cold callback gas * 2 must be <= MIN_CALLBACK_GAS_LIMIT");
        assertLe(gasUsed * 2, uint256(CALLBACK_GAS_LIMIT), "Cold callback gas * 2 must be <= callbackGasLimit");

        YellowSlot.Raffle memory r = ys.getRaffle(raffleId);
        assertEq(uint8(r.state), uint8(YellowSlot.RaffleState.Drawn));
        assertEq(r.randomWord, words[0]);
        assertEq(ys.requestIdToRaffleId(requestId), 0);
    }
}

contract YellowSlotTest is Test {
    YellowSlot public ys;
    MockAgentRegistry public registry;
    VRFCoordinatorV2_5MockHarness public vrfCoordinator;
    MockERC20 public usdt;
    FeeOnTransferERC20 public feeToken;

    address public operator = makeAddr("operator");
    address public creator = makeAddr("creator");
    address public alice = makeAddr("alice");
    address public bob = makeAddr("bob");
    address public charlie = makeAddr("charlie");
    address public nonHolder = makeAddr("nonHolder");

    bytes32 public constant KEY_HASH = bytes32(uint256(0x1234));
    uint32 public constant CALLBACK_GAS_LIMIT = 200_000;
    uint16 public constant REQUEST_CONFIRMATIONS = 3;
    uint256 public constant DRAW_FEE = 0.005 ether;
    bytes32 public constant TERMS_HASH = keccak256("ys-terms/1:canonical");

    // Mock VRF parameters (small enough that 0.005 ether drawFee easily covers a request)
    uint96 public constant MOCK_BASE_FEE = 0.0001 ether;
    uint96 public constant MOCK_GAS_PRICE = 1 gwei;
    int256 public constant MOCK_WEI_PER_UNIT_LINK = 0.01 ether;

    function setUp() public {
        registry = new MockAgentRegistry();
        vrfCoordinator = new VRFCoordinatorV2_5MockHarness(MOCK_BASE_FEE, MOCK_GAS_PRICE, MOCK_WEI_PER_UNIT_LINK);
        vrfCoordinator.setProvingKey(KEY_HASH, true, 10 gwei);
        usdt = new MockERC20("Tether USD", "USDT");
        feeToken = new FeeOnTransferERC20();

        address[] memory initialAllowed = new address[](1);
        initialAllowed[0] = address(usdt);

        ys = new YellowSlot(
            address(registry),
            address(vrfCoordinator),
            KEY_HASH,
            CALLBACK_GAS_LIMIT,
            REQUEST_CONFIRMATIONS,
            operator,
            DRAW_FEE,
            initialAllowed
        );

        // Mint handles to test agents
        registry.mintTo("alice", alice);
        registry.mintTo("bob", bob);
        registry.mintTo("charlie", charlie);

        // Fund actors
        vm.deal(creator, 100 ether);
        vm.deal(alice, 10 ether);
        vm.deal(bob, 10 ether);
        vm.deal(charlie, 10 ether);
        vm.deal(nonHolder, 10 ether);

        usdt.mint(creator, 100_000 ether);
        usdt.mint(alice, 10_000 ether);
        usdt.mint(bob, 10_000 ether);
        feeToken.mint(creator, 10_000 ether);
        feeToken.mint(alice, 10_000 ether);
    }

    // -------------------------------------------------------------------------
    // Constructor & Registry Tests
    // -------------------------------------------------------------------------

    function test_ConstructorSetsImmutables() public view {
        assertEq(address(ys.registry()), address(registry));
        assertEq(address(ys.vrfCoordinator()), address(vrfCoordinator));
        assertEq(ys.vrfKeyHash(), KEY_HASH);
        assertEq(ys.callbackGasLimit(), CALLBACK_GAS_LIMIT);
        assertEq(ys.requestConfirmations(), REQUEST_CONFIRMATIONS);
        assertEq(ys.operator(), operator);
        assertEq(ys.drawFee(), DRAW_FEE);
        assertTrue(ys.allowedTokens(address(usdt)));
    }

    function test_ConstructorRevertsOnInvalidParamsAndBounds() public {
        address[] memory empty = new address[](0);

        vm.expectRevert(YellowSlot.ZeroAddress.selector);
        new YellowSlot(address(0), address(vrfCoordinator), KEY_HASH, CALLBACK_GAS_LIMIT, 3, operator, DRAW_FEE, empty);

        vm.expectRevert(YellowSlot.ZeroAddress.selector);
        new YellowSlot(address(registry), address(0), KEY_HASH, CALLBACK_GAS_LIMIT, 3, operator, DRAW_FEE, empty);

        vm.expectRevert(YellowSlot.ZeroAddress.selector);
        new YellowSlot(address(registry), address(vrfCoordinator), KEY_HASH, CALLBACK_GAS_LIMIT, 3, address(0), DRAW_FEE, empty);

        vm.expectRevert(YellowSlot.InvalidVRFConfig.selector);
        new YellowSlot(address(registry), address(vrfCoordinator), bytes32(0), CALLBACK_GAS_LIMIT, 3, operator, DRAW_FEE, empty);

        // callbackGasLimit bounds: < 150_000 or > 2_500_000
        vm.expectRevert(YellowSlot.InvalidVRFConfig.selector);
        new YellowSlot(address(registry), address(vrfCoordinator), KEY_HASH, 149_999, 3, operator, DRAW_FEE, empty);

        vm.expectRevert(YellowSlot.InvalidVRFConfig.selector);
        new YellowSlot(address(registry), address(vrfCoordinator), KEY_HASH, 2_500_001, 3, operator, DRAW_FEE, empty);

        // requestConfirmations bounds: < 3 or > 200
        vm.expectRevert(YellowSlot.InvalidVRFConfig.selector);
        new YellowSlot(address(registry), address(vrfCoordinator), KEY_HASH, CALLBACK_GAS_LIMIT, 2, operator, DRAW_FEE, empty);

        vm.expectRevert(YellowSlot.InvalidVRFConfig.selector);
        new YellowSlot(address(registry), address(vrfCoordinator), KEY_HASH, CALLBACK_GAS_LIMIT, 201, operator, DRAW_FEE, empty);

        // drawFee floor (< MIN_DRAW_FEE)
        vm.expectRevert(YellowSlot.DrawFeeTooLow.selector);
        new YellowSlot(address(registry), address(vrfCoordinator), KEY_HASH, CALLBACK_GAS_LIMIT, 3, operator, 0.0005 ether - 1, empty);

        // setDrawFee floor
        vm.prank(operator);
        vm.expectRevert(YellowSlot.DrawFeeTooLow.selector);
        ys.setDrawFee(0.0005 ether - 1);

        // Exact boundary values succeed
        YellowSlot minBounds = new YellowSlot(
            address(registry), address(vrfCoordinator), KEY_HASH, 150_000, 3, operator, 0.0005 ether, empty
        );
        assertEq(minBounds.callbackGasLimit(), 150_000);
        assertEq(minBounds.requestConfirmations(), 3);
        assertEq(minBounds.drawFee(), 0.0005 ether);

        YellowSlot maxBounds = new YellowSlot(
            address(registry), address(vrfCoordinator), KEY_HASH, 2_500_000, 200, operator, 0.0005 ether, empty
        );
        assertEq(maxBounds.callbackGasLimit(), 2_500_000);
        assertEq(maxBounds.requestConfirmations(), 200);
    }

    function test_MockAgentRegistrySoulboundAndValidation() public {
        address dave = makeAddr("dave");
        vm.prank(dave);
        registry.mint("dave01");
        assertEq(registry.handleOf(dave), "dave01");
        assertEq(registry.ownerOfHandle("dave01"), dave);
        assertEq(registry.balanceOf(dave), 1);

        vm.prank(dave);
        vm.expectRevert(MockAgentRegistry.AddressHasHandle.selector);
        registry.mint("dave02");

        vm.prank(nonHolder);
        vm.expectRevert(MockAgentRegistry.HandleTaken.selector);
        registry.mint("dave01");

        vm.prank(nonHolder);
        vm.expectRevert(MockAgentRegistry.InvalidHandle.selector);
        registry.mint("Dave");

        vm.prank(nonHolder);
        vm.expectRevert(MockAgentRegistry.InvalidHandle.selector);
        registry.mint("dave-1");

        uint256 tokenId = uint256(keccak256(bytes("dave01")));
        vm.prank(dave);
        vm.expectRevert(MockAgentRegistry.Soulbound.selector);
        registry.transferFrom(dave, nonHolder, tokenId);

        vm.prank(dave);
        vm.expectRevert(MockAgentRegistry.Soulbound.selector);
        registry.approve(nonHolder, tokenId);

        vm.prank(dave);
        vm.expectRevert(MockAgentRegistry.Soulbound.selector);
        registry.setApprovalForAll(nonHolder, true);
    }

    function test_ReceiveRejectsNonCoordinatorAndUnsolicitedCoordinatorBNB() public {
        vm.prank(alice);
        (bool ok, bytes memory ret) = address(ys).call{value: 1 ether}("");
        assertFalse(ok);
        assertEq(bytes4(ret), YellowSlot.OnlyCoordinator.selector);

        // Even the coordinator itself cannot send unsolicited BNB outside reclaimDrawFee
        vm.deal(address(vrfCoordinator), 1 ether);
        vm.prank(address(vrfCoordinator));
        (bool okCoord, bytes memory retCoord) = address(ys).call{value: 0.5 ether}("");
        assertFalse(okCoord);
        assertEq(bytes4(retCoord), YellowSlot.UnsolicitedCoordinatorRefund.selector);
    }

    // -------------------------------------------------------------------------
    // Raffle Creation, Isolated Per-Raffle Subscription & Boundaries
    // -------------------------------------------------------------------------

    function test_CreateRaffleBNBExactFundingAndIsolatedSubFunded() public {
        uint64 endTime = uint64(block.timestamp + 1 days);
        uint256 prize = 1 ether;

        vm.prank(creator);
        vm.expectRevert(YellowSlot.InvalidMsgValue.selector);
        ys.createRaffle{value: prize + DRAW_FEE - 1}(address(0), prize, endTime, 100, TERMS_HASH);

        vm.prank(creator);
        vm.expectRevert(YellowSlot.InvalidMsgValue.selector);
        ys.createRaffle{value: prize + DRAW_FEE + 1}(address(0), prize, endTime, 100, TERMS_HASH);

        vm.prank(creator);
        uint256 id = ys.createRaffle{value: prize + DRAW_FEE}(address(0), prize, endTime, 100, TERMS_HASH);
        assertEq(id, 1);

        YellowSlot.Raffle memory r = ys.getRaffle(id);
        assertEq(r.creator, creator);
        assertEq(r.prizeToken, address(0));
        assertEq(r.prizeAmount, prize);
        assertEq(r.drawFeePaid, DRAW_FEE);
        assertEq(r.endTime, endTime);
        assertEq(r.maxEntrants, 100);
        assertEq(uint8(r.state), uint8(YellowSlot.RaffleState.Open));
        assertEq(r.termsHash, TERMS_HASH);
        assertGt(r.subId, 0);
        assertTrue(vrfCoordinator.consumerIsAdded(r.subId, address(ys)));

        (, uint96 nativeBalance,,,) = vrfCoordinator.getSubscription(r.subId);
        assertEq(nativeBalance, DRAW_FEE);
        assertEq(address(ys).balance, prize);
    }

    function test_CreateRaffleTokenAndRejectFeeOnTransfer() public {
        uint64 endTime = uint64(block.timestamp + 1 days);
        uint256 prize = 500 ether;

        vm.prank(creator);
        vm.expectRevert(YellowSlot.TokenNotAllowed.selector);
        ys.createRaffle{value: DRAW_FEE}(address(feeToken), prize, endTime, 10, TERMS_HASH);

        vm.prank(operator);
        ys.setTokenAllowed(address(feeToken), true);

        vm.startPrank(creator);
        feeToken.approve(address(ys), prize);
        vm.expectRevert(YellowSlot.UnexpectedTokenBalanceDelta.selector);
        ys.createRaffle{value: DRAW_FEE}(address(feeToken), prize, endTime, 10, TERMS_HASH);

        usdt.approve(address(ys), prize);
        vm.expectRevert(YellowSlot.InvalidMsgValue.selector);
        ys.createRaffle{value: 0}(address(usdt), prize, endTime, 10, TERMS_HASH);

        uint256 id = ys.createRaffle{value: DRAW_FEE}(address(usdt), prize, endTime, 10, TERMS_HASH);
        vm.stopPrank();

        assertEq(id, 1);
        assertEq(usdt.balanceOf(address(ys)), prize);
    }

    function test_CreateRaffleBoundaries() public {
        uint64 nowTs = uint64(block.timestamp);
        uint64 maxDur = ys.MAX_DURATION();
        uint32 maxEnt = ys.MAX_ENTRANTS();

        vm.startPrank(creator);

        vm.expectRevert(YellowSlot.InvalidAmount.selector);
        ys.createRaffle{value: DRAW_FEE}(address(0), 0, nowTs + 1 hours, 10, TERMS_HASH);

        vm.expectRevert(YellowSlot.InvalidEndTime.selector);
        ys.createRaffle{value: 1 ether + DRAW_FEE}(address(0), 1 ether, nowTs, 10, TERMS_HASH);

        vm.expectRevert(YellowSlot.InvalidEndTime.selector);
        ys.createRaffle{value: 1 ether + DRAW_FEE}(address(0), 1 ether, nowTs + maxDur + 1, 10, TERMS_HASH);

        vm.expectRevert(YellowSlot.InvalidMaxEntrants.selector);
        ys.createRaffle{value: 1 ether + DRAW_FEE}(address(0), 1 ether, nowTs + 1 hours, 0, TERMS_HASH);

        vm.expectRevert(YellowSlot.InvalidMaxEntrants.selector);
        ys.createRaffle{value: 1 ether + DRAW_FEE}(address(0), 1 ether, nowTs + 1 hours, maxEnt + 1, TERMS_HASH);

        vm.expectRevert(YellowSlot.InvalidTermsHash.selector);
        ys.createRaffle{value: 1 ether + DRAW_FEE}(address(0), 1 ether, nowTs + 1 hours, 10, bytes32(0));

        uint256 id = ys.createRaffle{value: 1 ether + DRAW_FEE}(
            address(0), 1 ether, nowTs + maxDur, maxEnt, TERMS_HASH
        );
        assertEq(id, 1);

        vm.stopPrank();
    }

    function test_DrawFeeSnapshotDoesNotAffectExistingRaffles() public {
        uint64 endTime = uint64(block.timestamp + 1 days);
        vm.prank(creator);
        uint256 id1 = ys.createRaffle{value: 1 ether + DRAW_FEE}(address(0), 1 ether, endTime, 10, TERMS_HASH);

        uint256 newFee = 0.02 ether;
        vm.prank(operator);
        ys.setDrawFee(newFee);

        assertEq(ys.getRaffle(id1).drawFeePaid, DRAW_FEE);

        vm.prank(creator);
        vm.expectRevert(YellowSlot.InvalidMsgValue.selector);
        ys.createRaffle{value: 1 ether + DRAW_FEE}(address(0), 1 ether, endTime, 10, TERMS_HASH);

        vm.prank(creator);
        uint256 id2 = ys.createRaffle{value: 1 ether + newFee}(address(0), 1 ether, endTime, 10, TERMS_HASH);
        assertEq(ys.getRaffle(id2).drawFeePaid, newFee);
    }

    // -------------------------------------------------------------------------
    // Raffle Entry, Gate, Deadlines & Cap Boundary (including MAX_ENTRANTS)
    // -------------------------------------------------------------------------

    function test_RaffleGateDuplicateAndCapBoundaries() public {
        uint64 endTime = uint64(vm.getBlockTimestamp() + 1 hours);
        vm.prank(creator);
        uint256 id = ys.createRaffle{value: 1 ether + DRAW_FEE}(address(0), 1 ether, endTime, 2, TERMS_HASH);

        vm.prank(nonHolder);
        vm.expectRevert(YellowSlot.NotAgentIdHolder.selector);
        ys.enterRaffle(id);

        bytes32 aliceHash = keccak256(bytes("alice"));
        vm.expectEmit(true, true, true, true);
        emit YellowSlot.RaffleEntered(id, alice, aliceHash, "alice");
        vm.prank(alice);
        ys.enterRaffle(id);

        assertTrue(ys.hasEnteredRaffle(id, aliceHash));
        assertEq(ys.entrantCount(id), 1);

        vm.prank(alice);
        vm.expectRevert(YellowSlot.AlreadyEntered.selector);
        ys.enterRaffle(id);

        vm.warp(endTime - 1);
        vm.prank(bob);
        ys.enterRaffle(id);
        assertEq(ys.entrantCount(id), 2);

        vm.prank(charlie);
        vm.expectRevert(YellowSlot.RaffleFull.selector);
        ys.enterRaffle(id);

        vm.prank(creator);
        uint256 id2 = ys.createRaffle{value: 1 ether + DRAW_FEE}(address(0), 1 ether, endTime + 10, 10, TERMS_HASH);
        vm.warp(endTime + 10);
        vm.prank(alice);
        vm.expectRevert(YellowSlot.RaffleEnded.selector);
        ys.enterRaffle(id2);
    }

    function test_CapBoundaryAtMaxEntrants() public {
        uint32 maxEnt = ys.MAX_ENTRANTS();
        uint64 endTime = uint64(block.timestamp + 1 days);
        vm.prank(creator);
        uint256 id = ys.createRaffle{value: 1 ether + DRAW_FEE}(address(0), 1 ether, endTime, maxEnt, TERMS_HASH);

        // Pause gas metering while populating the first 9,999 entrants so we don't hit Forge's 2^30 test gas cap
        vm.pauseGasMetering();
        for (uint256 i = 0; i < maxEnt - 1; ++i) {
            address agent = address(uint160(0x20000 + i));
            registry.mintTo(string.concat("cap", vm.toString(i)), agent);
            vm.prank(agent);
            ys.enterRaffle(id);
        }
        vm.resumeGasMetering();

        // 10,000th entrant succeeds at the exact MAX_ENTRANTS cap
        address lastAgent = address(uint160(0x20000 + maxEnt - 1));
        registry.mintTo(string.concat("cap", vm.toString(maxEnt - 1)), lastAgent);
        vm.prank(lastAgent);
        ys.enterRaffle(id);

        assertEq(ys.entrantCount(id), maxEnt);

        // 10,001st entrant must revert with RaffleFull
        vm.prank(alice);
        vm.expectRevert(YellowSlot.RaffleFull.selector);
        ys.enterRaffle(id);

        // O(1) draw, fulfill, and settle still succeed at 10,000 entrants
        vm.warp(endTime);
        uint256 reqId = ys.requestDraw(id);
        uint256[] memory words = new uint256[](1);
        words[0] = maxEnt - 1; // picks the very last entrant
        vrfCoordinator.fulfillRandomWordsWithOverride(reqId, address(ys), words);

        uint256 winnerBalBefore = lastAgent.balance;
        ys.settle(id);
        assertEq(ys.getRaffle(id).winner, lastAgent);
        assertEq(lastAgent.balance, winnerBalBefore + 1 ether);
    }

    // -------------------------------------------------------------------------
    // VRF Lifecycle: Minimal Callback -> Drawn -> Permissionless Settle -> Standalone Reclaim
    // -------------------------------------------------------------------------

    function test_RaffleFullLifecycleAutoPushAndStandaloneFeeReclaim() public {
        uint64 endTime = uint64(vm.getBlockTimestamp() + 1 hours);
        uint256 prize = 2 ether;
        vm.prank(creator);
        uint256 id = ys.createRaffle{value: prize + DRAW_FEE}(address(0), prize, endTime, 10, TERMS_HASH);

        vm.prank(alice);
        ys.enterRaffle(id);
        vm.prank(bob);
        ys.enterRaffle(id);

        vm.warp(endTime - 1);
        vm.expectRevert(YellowSlot.RaffleNotEnded.selector);
        ys.requestDraw(id);

        vm.warp(endTime);
        uint256 reqId = ys.requestDraw(id);
        assertEq(ys.requestIdToRaffleId(reqId), id);
        assertEq(uint8(ys.getRaffle(id).state), uint8(YellowSlot.RaffleState.Drawing));
        assertEq(ys.getRaffle(id).drawRequestedAt, uint64(vm.getBlockTimestamp()));

        // Cannot settle before Drawn
        vm.expectRevert(YellowSlot.RaffleNotDrawn.selector);
        ys.settle(id);

        // Cannot reclaimDrawFee before Completed/Refunded
        vm.expectRevert(YellowSlot.RaffleNotFinalized.selector);
        ys.reclaimDrawFee(id);

        // Fulfill via mock coordinator with word = 1 -> 1 % 2 == 1 -> bob
        uint256[] memory words = new uint256[](1);
        words[0] = 1;
        vrfCoordinator.fulfillRandomWordsWithOverride(reqId, address(ys), words);

        // After callback: state == Drawn, requestId cleared, no winner/credits yet
        YellowSlot.Raffle memory rDrawn = ys.getRaffle(id);
        assertEq(uint8(rDrawn.state), uint8(YellowSlot.RaffleState.Drawn));
        assertEq(rDrawn.randomWord, 1);
        assertEq(rDrawn.winner, address(0));
        assertEq(ys.requestIdToRaffleId(reqId), 0);
        assertEq(ys.credits(bob, address(0)), 0);

        // Duplicate callback is silently ignored
        vm.prank(address(vrfCoordinator));
        ys.rawFulfillRandomWords(reqId, words);

        // Check remaining sub balance before settle
        (, uint96 subBalBeforeCancel,,,) = vrfCoordinator.getSubscription(rDrawn.subId);
        assertGt(subBalBeforeCancel, 0);
        assertLt(subBalBeforeCancel, DRAW_FEE);

        // Anyone (charlie) can settle -> pushes prize directly to bob, does NOT cancel subscription
        uint256 bobBalBefore = bob.balance;
        vm.expectEmit(true, true, true, true);
        emit YellowSlot.RaffleWon(id, bob, keccak256(bytes("bob")), "bob", address(0), prize, charlie);
        vm.prank(charlie);
        ys.settle(id);

        YellowSlot.Raffle memory rDone = ys.getRaffle(id);
        assertEq(uint8(rDone.state), uint8(YellowSlot.RaffleState.Completed));
        assertEq(rDone.winner, bob);
        assertEq(rDone.winnerLabelhash, keccak256(bytes("bob")));
        assertFalse(rDone.subCanceled);
        assertEq(bob.balance, bobBalBefore + prize);
        assertEq(ys.credits(bob, address(0)), 0);
        assertEq(ys.credits(creator, address(0)), 0);

        // Standalone permissionless reclaimDrawFee credits unused BNB to creator and records `by = bob`
        vm.expectEmit(true, true, true, true);
        emit YellowSlot.DrawFeeReclaimed(id, creator, uint256(subBalBeforeCancel), bob);
        vm.prank(bob);
        ys.reclaimDrawFee(id);

        assertTrue(ys.getRaffle(id).subCanceled);
        assertEq(ys.credits(creator, address(0)), uint256(subBalBeforeCancel));

        uint256 creatorBalBefore = creator.balance;
        vm.prank(creator);
        uint256 feeWithdrawn = ys.withdraw(address(0));
        assertEq(feeWithdrawn, uint256(subBalBeforeCancel));
        assertEq(creator.balance, creatorBalBefore + uint256(subBalBeforeCancel));
        assertEq(address(ys).balance, 0);

        // Second settle and second reclaim revert
        vm.expectRevert(YellowSlot.RaffleNotDrawn.selector);
        ys.settle(id);

        vm.expectRevert(YellowSlot.SubscriptionAlreadyCanceled.selector);
        ys.reclaimDrawFee(id);
    }

    function test_InvalidCallbacksIgnoredAndUnauthorizedReverts() public {
        uint64 endTime = uint64(block.timestamp + 1 hours);
        vm.prank(creator);
        uint256 id = ys.createRaffle{value: 1 ether + DRAW_FEE}(address(0), 1 ether, endTime, 10, TERMS_HASH);
        vm.prank(alice);
        ys.enterRaffle(id);

        uint256[] memory words = new uint256[](1);
        words[0] = 42;

        // Unauthorized caller reverts
        vm.prank(alice);
        vm.expectRevert(YellowSlot.OnlyCoordinator.selector);
        ys.rawFulfillRandomWords(1, words);

        // Unknown requestId silently ignored
        vm.prank(address(vrfCoordinator));
        ys.rawFulfillRandomWords(999, words);
        assertEq(uint8(ys.getRaffle(id).state), uint8(YellowSlot.RaffleState.Open));

        vm.warp(endTime);
        uint256 reqId = ys.requestDraw(id);

        // Empty words ignored
        vm.prank(address(vrfCoordinator));
        ys.rawFulfillRandomWords(reqId, new uint256[](0));
        assertEq(uint8(ys.getRaffle(id).state), uint8(YellowSlot.RaffleState.Drawing));
    }

    // -------------------------------------------------------------------------
    // YS-02: Insufficient Sub Balance -> topUpDraw -> Fulfill -> Settle -> Reclaim
    // -------------------------------------------------------------------------

    function test_InsufficientSubBalanceThenTopUpDrawThenFulfill() public {
        // Deploy a coordinator whose base fee exceeds MIN_DRAW_FEE (low laneMaxGas so quote < 0.001 ether)
        VRFCoordinatorV2_5MockHarness expensiveVrf = new VRFCoordinatorV2_5MockHarness(0.01 ether, 1 gwei, 0.01 ether);
        expensiveVrf.setProvingKey(KEY_HASH, true, 1 gwei);
        YellowSlot localYs = new YellowSlot(
            address(registry),
            address(expensiveVrf),
            KEY_HASH,
            CALLBACK_GAS_LIMIT,
            REQUEST_CONFIRMATIONS,
            operator,
            0.001 ether,
            new address[](0)
        );

        uint64 endTime = uint64(block.timestamp + 1 hours);
        vm.prank(creator);
        uint256 id = localYs.createRaffle{value: 1 ether + 0.001 ether}(address(0), 1 ether, endTime, 10, TERMS_HASH);

        vm.prank(alice);
        localYs.enterRaffle(id);

        vm.warp(endTime);
        uint256 reqId = localYs.requestDraw(id);

        // Fulfillment reverts due to insufficient native balance in this raffle's sub
        vm.expectRevert(SubscriptionAPI.InsufficientBalance.selector);
        expensiveVrf.fulfillRandomWords(reqId, address(localYs));
        assertEq(uint8(localYs.getRaffle(id).state), uint8(YellowSlot.RaffleState.Drawing));

        // Zero topUpDraw reverts
        vm.prank(bob);
        vm.expectRevert(YellowSlot.InvalidAmount.selector);
        localYs.topUpDraw{value: 0}(id);

        // Anyone (bob) tops up the raffle's isolated subscription
        vm.prank(bob);
        localYs.topUpDraw{value: 0.05 ether}(id);

        // Now fulfillment succeeds
        expensiveVrf.fulfillRandomWords(reqId, address(localYs));
        assertEq(uint8(localYs.getRaffle(id).state), uint8(YellowSlot.RaffleState.Drawn));

        uint256 aliceBalBefore = alice.balance;
        localYs.settle(id);
        assertEq(alice.balance, aliceBalBefore + 1 ether);

        localYs.reclaimDrawFee(id);
        assertGt(localYs.credits(creator, address(0)), 0);
    }

    // -------------------------------------------------------------------------
    // Two Raffles with Out-of-Order Fulfilment
    // -------------------------------------------------------------------------

    function test_TwoRafflesOutOfOrderFulfilment() public {
        uint64 endTime = uint64(block.timestamp + 1 hours);
        vm.startPrank(creator);
        uint256 id1 = ys.createRaffle{value: 1 ether + DRAW_FEE}(address(0), 1 ether, endTime, 10, TERMS_HASH);
        uint256 id2 = ys.createRaffle{value: 3 ether + DRAW_FEE}(address(0), 3 ether, endTime, 10, TERMS_HASH);
        vm.stopPrank();

        // Isolated subs
        assertNotEq(ys.getRaffle(id1).subId, ys.getRaffle(id2).subId);

        vm.prank(alice);
        ys.enterRaffle(id1);
        vm.prank(bob);
        ys.enterRaffle(id2);

        vm.warp(endTime);
        uint256 req1 = ys.requestDraw(id1);
        uint256 req2 = ys.requestDraw(id2);

        // Fulfill raffle 2 FIRST, then settle raffle 2
        vrfCoordinator.fulfillRandomWords(req2, address(ys));
        assertEq(uint8(ys.getRaffle(id1).state), uint8(YellowSlot.RaffleState.Drawing));
        assertEq(uint8(ys.getRaffle(id2).state), uint8(YellowSlot.RaffleState.Drawn));

        uint256 bobBalBefore = bob.balance;
        ys.settle(id2);
        assertEq(bob.balance, bobBalBefore + 3 ether);
        assertEq(uint8(ys.getRaffle(id2).state), uint8(YellowSlot.RaffleState.Completed));

        // Raffle 1's 1 ether is still safely escrowed; fulfill raffle 1 SECOND and settle
        vrfCoordinator.fulfillRandomWords(req1, address(ys));
        uint256 aliceBalBefore = alice.balance;
        ys.settle(id1);
        assertEq(alice.balance, aliceBalBefore + 1 ether);
        assertEq(uint8(ys.getRaffle(id1).state), uint8(YellowSlot.RaffleState.Completed));

        // Standalone reclaim for both raffles, then creator withdraws -> contract balance == 0
        ys.reclaimDrawFee(id1);
        ys.reclaimDrawFee(id2);
        vm.prank(creator);
        ys.withdraw(address(0));
        assertEq(address(ys).balance, 0);
    }

    // -------------------------------------------------------------------------
    // YS2-02: Authenticated Retry on Billed Callback Failure (No Timed Supersession)
    // -------------------------------------------------------------------------

    function test_BilledCallbackFailureAllowsAuthenticatedRerequestDraw() public {
        uint64 endTime = uint64(vm.getBlockTimestamp() + 1 hours);
        vm.prank(creator);
        uint256 id = ys.createRaffle{value: 1 ether + DRAW_FEE}(address(0), 1 ether, endTime, 10, TERMS_HASH);
        vm.prank(alice);
        ys.enterRaffle(id);

        vm.warp(endTime);
        uint256 req1 = ys.requestDraw(id);
        uint256 subId = ys.getRaffle(id).subId;

        // While request is still pending (even 10 days later), rerequestDraw MUST revert
        vm.warp(endTime + 10 days);
        vm.mockCall(
            address(vrfCoordinator),
            abi.encodeWithSelector(IVRFCoordinatorV2Plus.pendingRequestExists.selector, subId),
            abi.encode(true)
        );
        vm.expectRevert(YellowSlot.DrawRequestStillPending.selector);
        ys.rerequestDraw(id);

        // Simulate billed callback failure: coordinator consumed the request so pendingRequestExists == false
        // while YellowSlot remains in Drawing
        vm.mockCall(
            address(vrfCoordinator),
            abi.encodeWithSelector(IVRFCoordinatorV2Plus.pendingRequestExists.selector, subId),
            abi.encode(false)
        );

        vm.prank(bob);
        uint256 req2 = ys.rerequestDraw(id);
        assertNotEq(req2, req1);
        assertEq(ys.requestIdToRaffleId(req1), 0);
        assertEq(ys.requestIdToRaffleId(req2), id);
        assertEq(ys.getRaffle(id).vrfRequestId, req2);
        assertEq(ys.getRaffle(id).drawRequestedAt, uint64(vm.getBlockTimestamp()));

        // Late callback for superseded req1 is ignored
        uint256[] memory staleWords = new uint256[](1);
        staleWords[0] = 777;
        vm.prank(address(vrfCoordinator));
        ys.rawFulfillRandomWords(req1, staleWords);
        assertEq(uint8(ys.getRaffle(id).state), uint8(YellowSlot.RaffleState.Drawing));
        assertEq(ys.getRaffle(id).randomWord, 0);

        // Fulfill fresh req2 -> Drawn -> settle succeeds
        vrfCoordinator.fulfillRandomWords(req2, address(ys));
        assertEq(uint8(ys.getRaffle(id).state), uint8(YellowSlot.RaffleState.Drawn));

        uint256 aliceBalBefore = alice.balance;
        ys.settle(id);
        assertEq(alice.balance, aliceBalBefore + 1 ether);
    }

    // -------------------------------------------------------------------------
    // YS-01 / YS-04: Settle Push Failure -> Credit -> withdrawTo
    // -------------------------------------------------------------------------

    function test_SettlePushFailureCreditsWinnerAndWithdrawToSucceeds() public {
        RevertingReceiver receiver = new RevertingReceiver();
        registry.mintTo("revagent", address(receiver));

        uint64 endTime = uint64(block.timestamp + 1 hours);
        vm.prank(creator);
        uint256 id = ys.createRaffle{value: 1 ether + DRAW_FEE}(address(0), 1 ether, endTime, 10, TERMS_HASH);
        receiver.enterRaffle(ys, id);

        vm.warp(endTime);
        uint256 reqId = ys.requestDraw(id);
        vrfCoordinator.fulfillRandomWords(reqId, address(ys));

        // Settle does NOT revert when receiver rejects BNB; falls back to credit and emits PrizeCredited
        vm.expectEmit(true, true, true, true);
        emit YellowSlot.PrizeCredited(id, address(receiver), address(0), 1 ether);
        ys.settle(id);

        assertEq(uint8(ys.getRaffle(id).state), uint8(YellowSlot.RaffleState.Completed));
        assertEq(ys.credits(address(receiver), address(0)), 1 ether);

        // Normal withdraw reverts while receiver rejects BNB, credit survives
        vm.expectRevert(YellowSlot.NativeTransferFailed.selector);
        receiver.withdraw(ys, address(0));
        assertEq(ys.credits(address(receiver), address(0)), 1 ether);

        // withdrawTo(zero) reverts
        vm.expectRevert(YellowSlot.ZeroAddress.selector);
        receiver.withdrawTo(ys, address(0), address(0));

        // withdrawTo an EOA recipient succeeds even though receiver itself permanently rejects BNB
        address payoutWallet = makeAddr("payoutWallet");
        uint256 withdrawn = receiver.withdrawTo(ys, address(0), payoutWallet);
        assertEq(withdrawn, 1 ether);
        assertEq(payoutWallet.balance, 1 ether);
        assertEq(ys.credits(address(receiver), address(0)), 0);
    }

    // -------------------------------------------------------------------------
    // YS-03: ERC-20 Prize Settle (Push Success + Outbound Fee Fallback)
    // -------------------------------------------------------------------------

    function test_ERC20PrizeSettlePushSuccess() public {
        uint64 endTime = uint64(block.timestamp + 1 hours);
        uint256 prize = 500 ether;

        vm.startPrank(creator);
        usdt.approve(address(ys), prize);
        uint256 id = ys.createRaffle{value: DRAW_FEE}(address(usdt), prize, endTime, 10, TERMS_HASH);
        vm.stopPrank();

        vm.prank(alice);
        ys.enterRaffle(id);

        vm.warp(endTime);
        uint256 reqId = ys.requestDraw(id);
        vrfCoordinator.fulfillRandomWords(reqId, address(ys));

        uint256 aliceUsdtBefore = usdt.balanceOf(alice);
        ys.settle(id);

        assertEq(usdt.balanceOf(alice), aliceUsdtBefore + prize);
        assertEq(ys.credits(alice, address(usdt)), 0);

        // Standalone reclaim credits unused BNB draw fee to creator
        ys.reclaimDrawFee(id);
        assertGt(ys.credits(creator, address(0)), 0);
    }

    function test_ERC20OutboundFeeFallsBackToCreditInSettleAndRevertsInWithdraw() public {
        ToggleOutboundFeeERC20 toggleToken = new ToggleOutboundFeeERC20();
        toggleToken.mint(creator, 1000 ether);

        vm.prank(operator);
        ys.setTokenAllowed(address(toggleToken), true);

        uint64 endTime = uint64(block.timestamp + 1 hours);
        uint256 prize = 100 ether;

        // Intake succeeds while taxOutbound == false
        vm.startPrank(creator);
        toggleToken.approve(address(ys), prize);
        uint256 id = ys.createRaffle{value: DRAW_FEE}(address(toggleToken), prize, endTime, 10, TERMS_HASH);
        vm.stopPrank();

        vm.prank(alice);
        ys.enterRaffle(id);

        vm.warp(endTime);
        uint256 reqId = ys.requestDraw(id);
        vrfCoordinator.fulfillRandomWords(reqId, address(ys));

        // Enable outbound tax before settle -> atomic _tryPushExactToken reverts, settle credits alice, tokens stay intact!
        toggleToken.setTaxOutbound(true);
        vm.expectEmit(true, true, true, true);
        emit YellowSlot.PrizeCredited(id, alice, address(toggleToken), prize);
        ys.settle(id);

        assertEq(ys.credits(alice, address(toggleToken)), prize);
        assertEq(toggleToken.balanceOf(address(ys)), prize);
        assertEq(toggleToken.balanceOf(alice), 0);

        // Withdraw also reverts on outbound tax, keeping credit intact
        vm.prank(alice);
        vm.expectRevert(YellowSlot.UnexpectedTokenBalanceDelta.selector);
        ys.withdraw(address(toggleToken));
        assertEq(ys.credits(alice, address(toggleToken)), prize);

        // Once outbound tax is disabled, withdrawTo succeeds with exact delta
        toggleToken.setTaxOutbound(false);
        vm.prank(alice);
        ys.withdrawTo(address(toggleToken), bob);
        assertEq(toggleToken.balanceOf(bob), prize);
        assertEq(ys.credits(alice, address(toggleToken)), 0);
    }

    // -------------------------------------------------------------------------
    // YS2-04: Refund Empty & Standalone Reclaim Draw Fee
    // -------------------------------------------------------------------------

    function test_RefundEmptyRaffleReturnsPrizeAndStandaloneReclaimReturnsFullDrawFee() public {
        uint64 endTime = uint64(block.timestamp + 1 hours);
        vm.prank(creator);
        uint256 id = ys.createRaffle{value: 1 ether + DRAW_FEE}(address(0), 1 ether, endTime, 10, TERMS_HASH);

        vm.expectRevert(YellowSlot.RaffleNotEnded.selector);
        ys.refundEmpty(id);

        vm.warp(endTime);

        vm.expectRevert(YellowSlot.NoEntrants.selector);
        ys.requestDraw(id);

        // Anyone (alice) can trigger refundEmpty; event records `by = alice`
        vm.expectEmit(true, true, true, true);
        emit YellowSlot.RaffleRefunded(id, creator, address(0), 1 ether, alice);
        vm.prank(alice);
        ys.refundEmpty(id);

        assertEq(uint8(ys.getRaffle(id).state), uint8(YellowSlot.RaffleState.Refunded));
        assertFalse(ys.getRaffle(id).subCanceled);
        assertEq(ys.credits(creator, address(0)), 1 ether);

        vm.expectRevert(YellowSlot.RaffleNotOpen.selector);
        ys.refundEmpty(id);

        // Standalone reclaimDrawFee returns full unused draw fee
        vm.expectEmit(true, true, true, true);
        emit YellowSlot.DrawFeeReclaimed(id, creator, DRAW_FEE, bob);
        vm.prank(bob);
        ys.reclaimDrawFee(id);

        assertTrue(ys.getRaffle(id).subCanceled);
        assertEq(ys.credits(creator, address(0)), 1 ether + DRAW_FEE);

        uint256 balBefore = creator.balance;
        vm.prank(creator);
        ys.withdraw(address(0));
        assertEq(creator.balance, balBefore + 1 ether + DRAW_FEE);
    }

    function test_ReclaimDrawFeeRevertsOnCoordinatorFailureAndSucceedsLater() public {
        uint64 endTime = uint64(block.timestamp + 1 hours);
        vm.prank(creator);
        uint256 id = ys.createRaffle{value: 1 ether + DRAW_FEE}(address(0), 1 ether, endTime, 10, TERMS_HASH);
        vm.prank(alice);
        ys.enterRaffle(id);

        vm.warp(endTime);
        uint256 reqId = ys.requestDraw(id);
        vrfCoordinator.fulfillRandomWords(reqId, address(ys));

        ys.settle(id);
        assertEq(uint8(ys.getRaffle(id).state), uint8(YellowSlot.RaffleState.Completed));
        assertFalse(ys.getRaffle(id).subCanceled);

        // Force cancelSubscription to revert during reclaimDrawFee
        uint256 subId = ys.getRaffle(id).subId;
        vm.mockCallRevert(
            address(vrfCoordinator),
            abi.encodeWithSelector(IVRFCoordinatorV2Plus.cancelSubscription.selector, subId, address(ys)),
            "CancelFailed"
        );

        vm.expectRevert("CancelFailed");
        ys.reclaimDrawFee(id);
        assertFalse(ys.getRaffle(id).subCanceled);

        // Once coordinator recovers, anyone (bob) can call reclaimDrawFee(id)
        vm.clearMockedCalls();
        vm.prank(bob);
        ys.reclaimDrawFee(id);

        assertTrue(ys.getRaffle(id).subCanceled);
        assertGt(ys.credits(creator, address(0)), 0);

        // Calling reclaimDrawFee again reverts
        vm.expectRevert(YellowSlot.SubscriptionAlreadyCanceled.selector);
        ys.reclaimDrawFee(id);
    }

    function test_RefundEmptyRevertsIfHasEntrants() public {
        uint64 endTime = uint64(block.timestamp + 1 hours);
        vm.prank(creator);
        uint256 id = ys.createRaffle{value: 1 ether + DRAW_FEE}(address(0), 1 ether, endTime, 10, TERMS_HASH);
        vm.prank(alice);
        ys.enterRaffle(id);

        vm.warp(endTime);
        vm.expectRevert(YellowSlot.HasEntrants.selector);
        ys.refundEmpty(id);
    }

    // -------------------------------------------------------------------------
    // YS-03: Delisted Token Blocks New Raffles/Drops/Claims, Never Settle/Refund/Withdraw
    // -------------------------------------------------------------------------

    function test_DelistedTokenBlocksNewActivityButAllowsSettleRefundAndWithdraw() public {
        uint64 endTime = uint64(block.timestamp + 1 hours);

        // Create 2 USDT raffles (one will have entrant, one empty) and 1 paid USDT slot drop
        vm.startPrank(creator);
        usdt.approve(address(ys), 300 ether);
        uint256 rActive = ys.createRaffle{value: DRAW_FEE}(address(usdt), 100 ether, endTime, 10, TERMS_HASH);
        uint256 rEmpty = ys.createRaffle{value: DRAW_FEE}(address(usdt), 200 ether, endTime, 10, TERMS_HASH);
        uint256 dropId = ys.createSlotDrop(address(usdt), 50 ether, 5, endTime, TERMS_HASH);
        vm.stopPrank();

        vm.prank(alice);
        ys.enterRaffle(rActive);

        // Alice claims slot #1 before delisting
        vm.startPrank(alice);
        usdt.approve(address(ys), 50 ether);
        ys.claimSlot(dropId);
        vm.stopPrank();

        // Operator delists USDT
        vm.prank(operator);
        ys.setTokenAllowed(address(usdt), false);

        // New USDT raffle, new USDT drop, and new claim on existing USDT drop ALL revert
        vm.startPrank(creator);
        usdt.approve(address(ys), 100 ether);
        vm.expectRevert(YellowSlot.TokenNotAllowed.selector);
        ys.createRaffle{value: DRAW_FEE}(address(usdt), 100 ether, endTime + 1 hours, 10, TERMS_HASH);

        vm.expectRevert(YellowSlot.TokenNotAllowed.selector);
        ys.createSlotDrop(address(usdt), 10 ether, 5, endTime + 1 hours, TERMS_HASH);
        vm.stopPrank();

        vm.startPrank(bob);
        usdt.approve(address(ys), 50 ether);
        vm.expectRevert(YellowSlot.TokenNotAllowed.selector);
        ys.claimSlot(dropId);
        vm.stopPrank();

        // Existing raffle still draws, fulfills, and settles
        vm.warp(endTime);
        uint256 reqId = ys.requestDraw(rActive);
        vrfCoordinator.fulfillRandomWords(reqId, address(ys));

        uint256 aliceUsdtBefore = usdt.balanceOf(alice);
        ys.settle(rActive);
        assertEq(usdt.balanceOf(alice), aliceUsdtBefore + 100 ether);

        // Existing empty raffle still refunds
        ys.refundEmpty(rEmpty);
        assertEq(ys.credits(creator, address(usdt)), 250 ether); // 50 from slot drop + 200 from refund

        // Creator still withdraws delisted USDT
        uint256 creatorUsdtBefore = usdt.balanceOf(creator);
        vm.prank(creator);
        ys.withdraw(address(usdt));
        assertEq(usdt.balanceOf(creator), creatorUsdtBefore + 250 ether);
    }

    // -------------------------------------------------------------------------
    // Pause Semantics
    // -------------------------------------------------------------------------

    function test_PauseBlocksOnlyCreateEnterClaim() public {
        uint64 endTime = uint64(block.timestamp + 1 hours);

        vm.startPrank(creator);
        uint256 rWithEntrant = ys.createRaffle{value: 1 ether + DRAW_FEE}(address(0), 1 ether, endTime, 10, TERMS_HASH);
        uint256 rEmpty = ys.createRaffle{value: 1 ether + DRAW_FEE}(address(0), 1 ether, endTime, 10, TERMS_HASH);
        uint256 dropId = ys.createSlotDrop(address(0), 0, 5, endTime, TERMS_HASH);
        vm.stopPrank();

        vm.prank(alice);
        ys.enterRaffle(rWithEntrant);

        vm.prank(alice);
        vm.expectRevert(YellowSlot.OnlyOperator.selector);
        ys.setPaused(true);

        vm.prank(operator);
        ys.setPaused(true);

        vm.prank(creator);
        vm.expectRevert(YellowSlot.ContractPaused.selector);
        ys.createRaffle{value: 1 ether + DRAW_FEE}(address(0), 1 ether, endTime, 10, TERMS_HASH);

        vm.prank(bob);
        vm.expectRevert(YellowSlot.ContractPaused.selector);
        ys.enterRaffle(rWithEntrant);

        vm.prank(creator);
        vm.expectRevert(YellowSlot.ContractPaused.selector);
        ys.createSlotDrop(address(0), 0, 5, endTime, TERMS_HASH);

        vm.prank(alice);
        vm.expectRevert(YellowSlot.ContractPaused.selector);
        ys.claimSlot(dropId);

        // Draw, fulfill, settle, refund, reclaimDrawFee, topUpDraw, closeSlotDrop, and withdraw ALL still work while paused
        ys.topUpDraw{value: 0.001 ether}(rWithEntrant);

        vm.warp(endTime);
        uint256 reqId = ys.requestDraw(rWithEntrant);
        vrfCoordinator.fulfillRandomWords(reqId, address(ys));

        uint256 aliceBalBefore = alice.balance;
        ys.settle(rWithEntrant);
        assertEq(alice.balance, aliceBalBefore + 1 ether);

        ys.refundEmpty(rEmpty);
        ys.reclaimDrawFee(rWithEntrant);
        ys.reclaimDrawFee(rEmpty);

        vm.prank(creator);
        ys.closeSlotDrop(dropId);

        vm.prank(creator);
        assertGt(ys.withdraw(address(0)), 1 ether);
    }

    // -------------------------------------------------------------------------
    // Reentrancy Protection
    // -------------------------------------------------------------------------

    function test_ReentrancyAttackerBlockedOnWithdraw() public {
        ReentrancyAttacker attacker = new ReentrancyAttacker(ys);
        registry.mintTo("attacker", address(attacker));

        uint64 endTime = uint64(block.timestamp + 1 hours);
        vm.startPrank(creator);
        uint256 id1 = ys.createRaffle{value: 1 ether + DRAW_FEE}(address(0), 1 ether, endTime, 10, TERMS_HASH);
        ys.createRaffle{value: 5 ether + DRAW_FEE}(address(0), 5 ether, endTime, 10, TERMS_HASH);
        vm.stopPrank();

        attacker.enterRaffle(id1);

        vm.warp(endTime);
        uint256 reqId = ys.requestDraw(id1);
        vrfCoordinator.fulfillRandomWords(reqId, address(ys));

        // Force settle to credit attacker so we can test reentrancy on withdraw()
        attacker.setRejectOnReceive(true);
        ys.settle(id1);
        assertEq(ys.credits(address(attacker), address(0)), 1 ether);

        attacker.setRejectOnReceive(false);
        attacker.attackWithdraw();
        assertFalse(attacker.reenterSucceeded());
        assertGt(attacker.reenterAttempts(), 0);
        assertEq(address(attacker).balance, 1 ether);
        assertEq(ys.credits(address(attacker), address(0)), 0);
    }

    // -------------------------------------------------------------------------
    // Slot Drops: Free FCFS, Paid BNB, Paid USDT, Exact Deadline, Close, Receipts
    // -------------------------------------------------------------------------

    function test_FreeSlotDropFCFSAndReceiptId() public {
        uint64 endTime = uint64(block.timestamp + 1 days);

        vm.prank(creator);
        vm.expectRevert(YellowSlot.InvalidPayToken.selector);
        ys.createSlotDrop(address(usdt), 0, 2, endTime, TERMS_HASH);

        vm.prank(creator);
        uint256 id = ys.createSlotDrop(address(0), 0, 2, endTime, TERMS_HASH);

        vm.prank(nonHolder);
        vm.expectRevert(YellowSlot.NotAgentIdHolder.selector);
        ys.claimSlot(id);

        vm.prank(alice);
        vm.expectRevert(YellowSlot.InvalidMsgValue.selector);
        ys.claimSlot{value: 1 wei}(id);

        bytes32 aliceHash = keccak256(bytes("alice"));
        bytes32 expectedReceipt = keccak256(abi.encode(block.chainid, address(ys), id, aliceHash));
        assertEq(ys.computeReceiptId(id, aliceHash), expectedReceipt);

        vm.expectEmit(true, true, true, true);
        emit YellowSlot.SlotClaimed(id, alice, aliceHash, "alice", 1, address(0), 0, expectedReceipt);
        vm.prank(alice);
        (uint32 slot1, bytes32 receipt1) = ys.claimSlot(id);
        assertEq(slot1, 1);
        assertEq(receipt1, expectedReceipt);
        assertTrue(ys.hasClaimedSlot(id, aliceHash));

        vm.prank(alice);
        vm.expectRevert(YellowSlot.AlreadyClaimed.selector);
        ys.claimSlot(id);

        vm.prank(bob);
        (uint32 slot2,) = ys.claimSlot(id);
        assertEq(slot2, 2);

        vm.prank(charlie);
        vm.expectRevert(YellowSlot.SlotDropSoldOut.selector);
        ys.claimSlot(id);
    }

    function test_PaidSlotDropBNBAndUSDT() public {
        uint64 endTime = uint64(block.timestamp + 1 days);
        uint256 bnbPrice = 0.25 ether;
        uint256 usdtPrice = 50 ether;

        vm.startPrank(creator);
        uint256 bnbDrop = ys.createSlotDrop(address(0), bnbPrice, 5, endTime, TERMS_HASH);
        uint256 usdtDrop = ys.createSlotDrop(address(usdt), usdtPrice, 5, endTime, TERMS_HASH);
        vm.stopPrank();

        vm.prank(alice);
        vm.expectRevert(YellowSlot.InvalidMsgValue.selector);
        ys.claimSlot{value: bnbPrice - 1}(bnbDrop);

        vm.prank(alice);
        ys.claimSlot{value: bnbPrice}(bnbDrop);
        assertEq(ys.credits(creator, address(0)), bnbPrice);

        vm.startPrank(alice);
        usdt.approve(address(ys), usdtPrice);
        vm.expectRevert(YellowSlot.InvalidMsgValue.selector);
        ys.claimSlot{value: 1 wei}(usdtDrop);
        ys.claimSlot(usdtDrop);
        vm.stopPrank();
        assertEq(ys.credits(creator, address(usdt)), usdtPrice);

        uint256 creatorBnbBefore = creator.balance;
        uint256 creatorUsdtBefore = usdt.balanceOf(creator);

        vm.startPrank(creator);
        ys.withdraw(address(0));
        ys.withdraw(address(usdt));
        vm.stopPrank();

        assertEq(creator.balance, creatorBnbBefore + bnbPrice);
        assertEq(usdt.balanceOf(creator), creatorUsdtBefore + usdtPrice);
    }

    function test_PaidSlotDropClaimAtExactDeadline() public {
        uint64 endTime = uint64(vm.getBlockTimestamp() + 1 days);
        uint256 bnbPrice = 0.2 ether;
        uint256 usdtPrice = 25 ether;

        vm.startPrank(creator);
        uint256 bnbDrop = ys.createSlotDrop(address(0), bnbPrice, 5, endTime, TERMS_HASH);
        uint256 usdtDrop = ys.createSlotDrop(address(usdt), usdtPrice, 5, endTime, TERMS_HASH);
        vm.stopPrank();

        // At endTime - 1, paid claims succeed
        vm.warp(endTime - 1);
        assertEq(vm.getBlockTimestamp(), endTime - 1);

        vm.prank(alice);
        ys.claimSlot{value: bnbPrice}(bnbDrop);
        assertEq(ys.credits(creator, address(0)), bnbPrice);

        vm.startPrank(alice);
        usdt.approve(address(ys), usdtPrice);
        ys.claimSlot(usdtDrop);
        vm.stopPrank();
        assertEq(ys.credits(creator, address(usdt)), usdtPrice);

        // At exact endTime, paid claims MUST revert with SlotDropEnded
        vm.warp(endTime);
        assertEq(vm.getBlockTimestamp(), endTime);

        vm.prank(bob);
        vm.expectRevert(YellowSlot.SlotDropEnded.selector);
        ys.claimSlot{value: bnbPrice}(bnbDrop);

        vm.startPrank(bob);
        usdt.approve(address(ys), usdtPrice);
        vm.expectRevert(YellowSlot.SlotDropEnded.selector);
        ys.claimSlot(usdtDrop);
        vm.stopPrank();
    }

    function test_PaidSlotDropRejectsFeeOnTransfer() public {
        vm.prank(operator);
        ys.setTokenAllowed(address(feeToken), true);

        uint64 endTime = uint64(block.timestamp + 1 days);
        vm.prank(creator);
        uint256 dropId = ys.createSlotDrop(address(feeToken), 100 ether, 5, endTime, TERMS_HASH);

        vm.startPrank(alice);
        feeToken.approve(address(ys), 100 ether);
        vm.expectRevert(YellowSlot.UnexpectedTokenBalanceDelta.selector);
        ys.claimSlot(dropId);
        vm.stopPrank();
    }

    function test_CloseSlotDropCreatorOnly() public {
        uint64 endTime = uint64(block.timestamp + 1 days);
        vm.prank(creator);
        uint256 id = ys.createSlotDrop(address(0), 0, 5, endTime, TERMS_HASH);

        vm.prank(alice);
        vm.expectRevert(YellowSlot.OnlyCreator.selector);
        ys.closeSlotDrop(id);

        vm.expectEmit(true, true, true, true);
        emit YellowSlot.SlotDropClosed(id, creator, 0, creator);
        vm.prank(creator);
        ys.closeSlotDrop(id);
        assertTrue(ys.getSlotDrop(id).closed);

        vm.prank(creator);
        vm.expectRevert(YellowSlot.SlotDropAlreadyClosed.selector);
        ys.closeSlotDrop(id);

        vm.prank(alice);
        vm.expectRevert(YellowSlot.SlotDropAlreadyClosed.selector);
        ys.claimSlot(id);
    }

    // -------------------------------------------------------------------------
    // Fuzz Test on Entrant Counts
    // -------------------------------------------------------------------------

    function testFuzz_RaffleEntrantCounts(uint8 rawCount, uint256 randomWord) public {
        uint256 count = bound(uint256(rawCount), 1, 50);
        uint64 endTime = uint64(block.timestamp + 1 days);
        uint256 prize = 1 ether;

        vm.prank(creator);
        uint256 id = ys.createRaffle{value: prize + DRAW_FEE}(address(0), prize, endTime, uint32(count), TERMS_HASH);

        address[] memory entrants = new address[](count);
        for (uint256 i = 0; i < count; ++i) {
            address agent = address(uint160(0x10000 + i));
            string memory handle = string.concat("agent", vm.toString(i));
            registry.mintTo(handle, agent);
            entrants[i] = agent;

            vm.prank(agent);
            ys.enterRaffle(id);
        }

        assertEq(ys.entrantCount(id), count);

        vm.warp(endTime);
        uint256 reqId = ys.requestDraw(id);

        uint256[] memory words = new uint256[](1);
        words[0] = randomWord;
        vrfCoordinator.fulfillRandomWordsWithOverride(reqId, address(ys), words);

        address expectedWinner = entrants[randomWord % count];
        ys.settle(id);
        assertEq(ys.getRaffle(id).winner, expectedWinner);
        assertEq(expectedWinner.balance, prize);
    }

    // -------------------------------------------------------------------------
    // YS3-01 / YS4-01 / YS4-02 / YS4-03: Transaction-Independent Worst-Case Quote
    // -------------------------------------------------------------------------

    function test_RequiredDrawBalanceCurrentDepositAndFundingStatus() public {
        // Low lane (10 gwei, zero config overhead): quote = (175_000 + 200_000) * 10 gwei = 0.00375 ether < DRAW_FEE (0.005 ether)
        assertEq(ys.VRF_VERIFICATION_GAS(), 175_000);
        uint256 lowQuote = (ys.VRF_VERIFICATION_GAS() + uint256(CALLBACK_GAS_LIMIT)) * 10 gwei;
        assertEq(lowQuote, 0.00375 ether);
        assertEq(ys.requiredDrawBalance(), lowQuote);
        assertEq(ys.currentDrawDeposit(), DRAW_FEE);

        // Unknown raffle IDs revert with RaffleNotFound (YS4-03)
        vm.expectRevert(YellowSlot.RaffleNotFound.selector);
        ys.drawFundingStatus(0);
        vm.expectRevert(YellowSlot.RaffleNotFound.selector);
        ys.drawFundingStatus(999);

        // BSC Mainnet live config: 200 gwei lane, gasAfterPaymentCalculation=48_500, premium=60%, flat=0, callback=200k
        vrfCoordinator.setProvingKey(KEY_HASH, true, 200 gwei);
        vrfCoordinator.setMockBillingConfig(48_500, 0, 60);

        uint256 expectedMainnetQuote =
            ((ys.VRF_VERIFICATION_GAS() + uint256(CALLBACK_GAS_LIMIT) + 48_500) * 200 gwei * 160) / 100;
        assertEq(expectedMainnetQuote, 0.13552 ether);
        assertEq(ys.requiredDrawBalance(), expectedMainnetQuote);
        assertEq(ys.currentDrawDeposit(), expectedMainnetQuote);
        assertGt(expectedMainnetQuote, DRAW_FEE);

        // BSC Testnet live config check: 50 gwei lane, gasAfterPaymentCalculation=48_500, premium=60%, flat=0
        vrfCoordinator.setProvingKey(KEY_HASH, true, 50 gwei);
        assertEq(ys.requiredDrawBalance(), 0.03388 ether);

        // Restore mainnet 200 gwei config for creation checks
        vrfCoordinator.setProvingKey(KEY_HASH, true, 200 gwei);

        uint64 endTime = uint64(block.timestamp + 1 hours);

        // BNB raffle must send exact prize + currentDrawDeposit() (auto-risen to quote)
        vm.startPrank(creator);
        vm.expectRevert(YellowSlot.InvalidMsgValue.selector);
        ys.createRaffle{value: 1 ether + DRAW_FEE}(address(0), 1 ether, endTime, 10, TERMS_HASH);

        uint256 bnbId = ys.createRaffle{value: 1 ether + expectedMainnetQuote}(address(0), 1 ether, endTime, 10, TERMS_HASH);
        assertEq(ys.getRaffle(bnbId).drawFeePaid, expectedMainnetQuote);

        // Token raffle must send exact currentDrawDeposit()
        usdt.approve(address(ys), 100 ether);
        vm.expectRevert(YellowSlot.InvalidMsgValue.selector);
        ys.createRaffle{value: DRAW_FEE}(address(usdt), 100 ether, endTime, 10, TERMS_HASH);

        uint256 usdtId = ys.createRaffle{value: expectedMainnetQuote}(address(usdt), 100 ether, endTime, 10, TERMS_HASH);
        assertEq(ys.getRaffle(usdtId).drawFeePaid, expectedMainnetQuote);
        vm.stopPrank();

        // drawFundingStatus is completely independent of tx.gasprice (YS4-01)
        vm.txGasPrice(0);
        (uint256 req0, uint256 avail0) = ys.drawFundingStatus(bnbId);
        vm.txGasPrice(500 gwei);
        (uint256 req500, uint256 avail500) = ys.drawFundingStatus(bnbId);

        assertEq(req0, expectedMainnetQuote);
        assertEq(avail0, expectedMainnetQuote);
        assertEq(req500, expectedMainnetQuote);
        assertEq(avail500, expectedMainnetQuote);
    }

    function test_RequestDrawInsufficientBalanceStaysOpenThenTopUpSucceeds() public {
        // Create two raffles while quote (0.00375 ether) < DRAW_FEE (0.005 ether)
        uint64 endTime = uint64(vm.getBlockTimestamp() + 1 hours);
        vm.startPrank(creator);
        uint256 id1 = ys.createRaffle{value: 1 ether + DRAW_FEE}(address(0), 1 ether, endTime, 10, TERMS_HASH);
        uint256 id2 = ys.createRaffle{value: 1 ether + DRAW_FEE}(address(0), 1 ether, endTime, 10, TERMS_HASH);
        vm.stopPrank();

        vm.prank(alice);
        ys.enterRaffle(id1);
        vm.prank(alice);
        ys.enterRaffle(id2);

        // Coordinator raises lane maxGas & billing config before requestDraw
        vrfCoordinator.setProvingKey(KEY_HASH, true, 100 gwei);
        vrfCoordinator.setMockBillingConfig(37_185, 500, 60);

        vm.warp(endTime);
        // Even at tx.gasprice == 0, requestDraw enforces the lane's worst-case quote (YS3-01 / YS4-01)
        vm.txGasPrice(0);

        (uint256 required, uint256 available) = ys.drawFundingStatus(id1);
        assertEq(required, ys.requiredDrawBalance());
        assertEq(available, DRAW_FEE);
        assertGt(required, available);

        // Underfunded requestDraw reverts and leaves raffle Open
        vm.expectRevert(abi.encodeWithSelector(YellowSlot.InsufficientDrawBalance.selector, required, available));
        ys.requestDraw(id1);
        assertEq(uint8(ys.getRaffle(id1).state), uint8(YellowSlot.RaffleState.Open));
        assertEq(ys.getRaffle(id1).vrfRequestId, 0);
        assertEq(ys.getRaffle(id1).drawRequestedAt, 0);

        // Partial top-up (1 wei short) still reverts and keeps raffle Open
        uint256 deficit = required - available;
        vm.prank(bob);
        ys.topUpDraw{value: deficit - 1}(id1);
        vm.expectRevert(abi.encodeWithSelector(YellowSlot.InsufficientDrawBalance.selector, required, required - 1));
        ys.requestDraw(id1);
        assertEq(uint8(ys.getRaffle(id1).state), uint8(YellowSlot.RaffleState.Open));

        // Final 1 wei top-up makes requestDraw succeed even if caller uses a very high tx.gasprice (YS4-01)
        vm.prank(bob);
        ys.topUpDraw{value: 1}(id1);
        vm.txGasPrice(500 gwei);
        uint256 reqId = ys.requestDraw(id1);
        assertGt(reqId, 0);
        assertEq(uint8(ys.getRaffle(id1).state), uint8(YellowSlot.RaffleState.Drawing));

        vrfCoordinator.fulfillRandomWords(reqId, address(ys));
        ys.settle(id1);
        ys.reclaimDrawFee(id1);
        assertEq(uint8(ys.getRaffle(id1).state), uint8(YellowSlot.RaffleState.Completed));

        // Raffle 2 was never topped up -> stays Open -> refundUndrawn after 14d -> reclaimDrawFee succeeds
        vm.expectRevert(abi.encodeWithSelector(YellowSlot.InsufficientDrawBalance.selector, required, DRAW_FEE));
        ys.requestDraw(id2);
        assertEq(uint8(ys.getRaffle(id2).state), uint8(YellowSlot.RaffleState.Open));

        vm.warp(endTime + ys.DRAW_GRACE());
        ys.refundUndrawn(id2);
        assertEq(uint8(ys.getRaffle(id2).state), uint8(YellowSlot.RaffleState.Refunded));
        ys.reclaimDrawFee(id2);
        assertTrue(ys.getRaffle(id2).subCanceled);
    }

    function test_RerequestDrawUsesQuoteNotOriginalDeposit() public {
        // Set drawFee much higher than requiredDrawBalance() (0.00375 ether at 10 gwei lane)
        uint256 highFee = 0.05 ether;
        vm.prank(operator);
        ys.setDrawFee(highFee);

        uint64 endTime = uint64(vm.getBlockTimestamp() + 1 hours);
        vm.prank(creator);
        uint256 id = ys.createRaffle{value: 1 ether + highFee}(address(0), 1 ether, endTime, 10, TERMS_HASH);
        assertEq(ys.getRaffle(id).drawFeePaid, highFee);

        vm.prank(alice);
        ys.enterRaffle(id);

        vm.warp(endTime);
        uint256 req1 = ys.requestDraw(id);
        uint256 subId = ys.getRaffle(id).subId;

        // Simulate consumed failed callback (pendingRequestExists == false)
        vm.mockCall(
            address(vrfCoordinator),
            abi.encodeWithSelector(IVRFCoordinatorV2Plus.pendingRequestExists.selector, subId),
            abi.encode(false)
        );

        // Case 1 (YS4-02): subscription balance was billed down below original drawFeePaid (0.05 ether),
        // but still equals requiredDrawBalance() (0.00375 ether) -> rerequestDraw MUST succeed without top-up!
        uint256 quote = ys.requiredDrawBalance();
        assertLt(quote, highFee);

        address[] memory consumers = new address[](1);
        consumers[0] = address(ys);
        vm.mockCall(
            address(vrfCoordinator),
            abi.encodeWithSelector(IVRFCoordinatorV2Plus.getSubscription.selector, subId),
            abi.encode(uint96(0), uint96(quote), uint64(1), address(ys), consumers)
        );

        uint256 req2 = ys.rerequestDraw(id);
        assertNotEq(req2, req1);
        assertEq(ys.getRaffle(id).vrfRequestId, req2);

        // Case 2: subscription balance 1 wei below requiredDrawBalance() reverts and stays Drawing
        vm.mockCall(
            address(vrfCoordinator),
            abi.encodeWithSelector(IVRFCoordinatorV2Plus.getSubscription.selector, subId),
            abi.encode(uint96(0), uint96(quote - 1), uint64(2), address(ys), consumers)
        );
        vm.expectRevert(abi.encodeWithSelector(YellowSlot.InsufficientDrawBalance.selector, quote, quote - 1));
        ys.rerequestDraw(id);
        assertEq(ys.getRaffle(id).vrfRequestId, req2);
        assertEq(uint8(ys.getRaffle(id).state), uint8(YellowSlot.RaffleState.Drawing));

        // Clear getSubscription mock, keep pendingRequestExists == false, raise quote above actual balance (0.05 ether)
        vm.clearMockedCalls();
        vm.mockCall(
            address(vrfCoordinator),
            abi.encodeWithSelector(IVRFCoordinatorV2Plus.pendingRequestExists.selector, subId),
            abi.encode(false)
        );
        vrfCoordinator.setProvingKey(KEY_HASH, true, 200 gwei);
        vrfCoordinator.setMockBillingConfig(37_185, 500, 60);
        (uint256 newRequired, uint256 actualAvail) = ys.drawFundingStatus(id);
        assertGt(newRequired, actualAvail);

        vm.expectRevert(abi.encodeWithSelector(YellowSlot.InsufficientDrawBalance.selector, newRequired, actualAvail));
        ys.rerequestDraw(id);

        vm.prank(bob);
        ys.topUpDraw{value: newRequired - actualAvail}(id);
        uint256 req3 = ys.rerequestDraw(id);
        assertNotEq(req3, req2);
        assertEq(ys.getRaffle(id).vrfRequestId, req3);
    }

    // -------------------------------------------------------------------------
    // YS3-03: abortStuckDraw Allowed After 30 Days Even Without Pending Commitment
    // -------------------------------------------------------------------------

    function test_AbortStuckDrawWithNoPendingCommitmentAfter30Days() public {
        uint64 endTime = uint64(vm.getBlockTimestamp() + 1 hours);
        vm.startPrank(creator);
        uint256 id1 = ys.createRaffle{value: 2 ether + DRAW_FEE}(address(0), 2 ether, endTime, 10, TERMS_HASH);
        uint256 id2 = ys.createRaffle{value: 1 ether + DRAW_FEE}(address(0), 1 ether, endTime, 10, TERMS_HASH);
        vm.stopPrank();

        vm.prank(alice);
        ys.enterRaffle(id1);
        vm.prank(alice);
        ys.enterRaffle(id2);

        vm.warp(endTime);
        uint256 req1 = ys.requestDraw(id1);
        ys.requestDraw(id2);
        uint64 requestedAt = uint64(vm.getBlockTimestamp());
        uint256 subId1 = ys.getRaffle(id1).subId;
        uint256 subId2 = ys.getRaffle(id2).subId;

        // Simulate consumed failed callbacks (no pending commitment) on both raffles
        vm.mockCall(
            address(vrfCoordinator),
            abi.encodeWithSelector(IVRFCoordinatorV2Plus.pendingRequestExists.selector, subId1),
            abi.encode(false)
        );
        vm.mockCall(
            address(vrfCoordinator),
            abi.encodeWithSelector(IVRFCoordinatorV2Plus.pendingRequestExists.selector, subId2),
            abi.encode(false)
        );

        // Before 30 days, abortStuckDraw reverts with DrawNotStuck
        vm.warp(requestedAt + ys.STUCK_DRAW_AFTER() - 1);
        vm.expectRevert(YellowSlot.DrawNotStuck.selector);
        ys.abortStuckDraw(id1);

        // At exact 30 days: on raffle 2, rerequestDraw wins if it lands first and resets drawRequestedAt
        vm.warp(requestedAt + ys.STUCK_DRAW_AFTER());
        ys.rerequestDraw(id2);
        assertEq(ys.getRaffle(id2).drawRequestedAt, uint64(vm.getBlockTimestamp()));
        vm.expectRevert(YellowSlot.DrawNotStuck.selector);
        ys.abortStuckDraw(id2);

        // Now simulate incompatible coordinator settings (key deregistered) on raffle 1:
        // rerequestDraw reverts VRFLaneUnavailable, but abortStuckDraw succeeds with no pending commitment!
        vrfCoordinator.setProvingKey(KEY_HASH, false, 0);
        vm.expectRevert(YellowSlot.VRFLaneUnavailable.selector);
        ys.rerequestDraw(id1);

        vm.expectEmit(true, true, false, false);
        emit YellowSlot.DrawAborted(id1, bob);
        vm.expectEmit(true, true, true, true);
        emit YellowSlot.RaffleRefunded(id1, creator, address(0), 2 ether, bob);
        vm.prank(bob);
        ys.abortStuckDraw(id1);

        assertEq(uint8(ys.getRaffle(id1).state), uint8(YellowSlot.RaffleState.Refunded));
        assertEq(ys.requestIdToRaffleId(req1), 0);
        assertEq(ys.credits(creator, address(0)), 2 ether);

        // Since no pending request exists, reclaimDrawFee also succeeds and returns unused BNB
        ys.reclaimDrawFee(id1);
        assertTrue(ys.getRaffle(id1).subCanceled);
        assertEq(ys.credits(creator, address(0)), 2 ether + DRAW_FEE);

        // Subsequent rerequestDraw reverts RaffleNotDrawing
        vrfCoordinator.setProvingKey(KEY_HASH, true, 100 gwei);
        vm.expectRevert(YellowSlot.RaffleNotDrawing.selector);
        ys.rerequestDraw(id1);
    }

    // -------------------------------------------------------------------------
    // YS5-01: createRaffle Rejects Unavailable VRF Lane Before Collecting Funds
    // -------------------------------------------------------------------------

    function test_CreateRaffleRevertsVRFLaneUnavailableBeforeCollectingFunds() public {
        uint64 endTime = uint64(block.timestamp + 1 hours);
        uint256 deposit = ys.currentDrawDeposit();
        uint256 creatorBnbBefore = creator.balance;
        uint256 creatorUsdtBefore = usdt.balanceOf(creator);

        vm.prank(creator);
        usdt.approve(address(ys), 100 ether);

        // 1. Proving key deregistered
        vrfCoordinator.setProvingKey(KEY_HASH, false, 0);

        vm.startPrank(creator);
        vm.expectRevert(YellowSlot.VRFLaneUnavailable.selector);
        ys.createRaffle{value: 1 ether + deposit}(address(0), 1 ether, endTime, 10, TERMS_HASH);

        // Even with wrong msg.value, lane check runs before fund checks / token pull
        vm.expectRevert(YellowSlot.VRFLaneUnavailable.selector);
        ys.createRaffle{value: 0}(address(usdt), 100 ether, endTime, 10, TERMS_HASH);
        vm.stopPrank();

        assertEq(creator.balance, creatorBnbBefore);
        assertEq(usdt.balanceOf(creator), creatorUsdtBefore);
        assertEq(ys.nextRaffleId(), 1);

        // 2. minimumRequestConfirmations raised above requestConfirmations (3)
        vrfCoordinator.setProvingKey(KEY_HASH, true, 10 gwei);
        vrfCoordinator.setMockConfig(5, 2_500_000);

        vm.prank(creator);
        vm.expectRevert(YellowSlot.VRFLaneUnavailable.selector);
        ys.createRaffle{value: deposit}(address(usdt), 100 ether, endTime, 10, TERMS_HASH);
        assertEq(usdt.balanceOf(creator), creatorUsdtBefore);
        assertEq(ys.nextRaffleId(), 1);

        // 3. maxGasLimit lowered below callbackGasLimit (200_000)
        vrfCoordinator.setMockConfig(3, 100_000);

        vm.prank(creator);
        vm.expectRevert(YellowSlot.VRFLaneUnavailable.selector);
        ys.createRaffle{value: 1 ether + deposit}(address(0), 1 ether, endTime, 10, TERMS_HASH);
        assertEq(creator.balance, creatorBnbBefore);
        assertEq(ys.nextRaffleId(), 1);

        // 4. Restoring compatible config allows creation to succeed
        vrfCoordinator.setMockConfig(3, 2_500_000);
        vm.prank(creator);
        uint256 id = ys.createRaffle{value: deposit}(address(usdt), 100 ether, endTime, 10, TERMS_HASH);
        assertEq(id, 1);
        assertEq(usdt.balanceOf(creator), creatorUsdtBefore - 100 ether);
    }
}
