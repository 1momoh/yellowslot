// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {Test, console2} from "forge-std/Test.sol";
import {VRFCoordinatorV2_5Mock} from "@chainlink/contracts/src/v0.8/vrf/mocks/VRFCoordinatorV2_5Mock.sol";
import {YellowSlot} from "../src/YellowSlot.sol";
import {MockAgentRegistry} from "../src/mocks/MockAgentRegistry.sol";
import {MockERC20, FeeOnTransferERC20, RevertingReceiver, ReentrancyAttacker} from "./mocks/TestMocks.sol";

contract YellowSlotTest is Test {
    YellowSlot public ys;
    MockAgentRegistry public registry;
    VRFCoordinatorV2_5Mock public vrfCoordinator;
    MockERC20 public usdt;
    FeeOnTransferERC20 public feeToken;

    address public operator = makeAddr("operator");
    address public creator = makeAddr("creator");
    address public alice = makeAddr("alice");
    address public bob = makeAddr("bob");
    address public charlie = makeAddr("charlie");
    address public nonHolder = makeAddr("nonHolder");

    bytes32 public constant KEY_HASH = bytes32(uint256(0x1234));
    uint32 public constant CALLBACK_GAS_LIMIT = 250_000;
    uint16 public constant REQUEST_CONFIRMATIONS = 3;
    uint256 public constant DRAW_FEE = 0.005 ether;
    bytes32 public constant TERMS_HASH = keccak256("ys-terms/1:canonical");

    // Mock VRF parameters (small enough that 0.005 ether drawFee easily covers a request)
    uint96 public constant MOCK_BASE_FEE = 0.0001 ether;
    uint96 public constant MOCK_GAS_PRICE = 1 gwei;
    int256 public constant MOCK_WEI_PER_UNIT_LINK = 0.01 ether;

    function setUp() public {
        registry = new MockAgentRegistry();
        vrfCoordinator = new VRFCoordinatorV2_5Mock(MOCK_BASE_FEE, MOCK_GAS_PRICE, MOCK_WEI_PER_UNIT_LINK);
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

    function test_ConstructorSetsImmutablesAndSubscription() public view {
        assertEq(address(ys.registry()), address(registry));
        assertEq(address(ys.vrfCoordinator()), address(vrfCoordinator));
        assertEq(ys.vrfKeyHash(), KEY_HASH);
        assertEq(ys.callbackGasLimit(), CALLBACK_GAS_LIMIT);
        assertEq(ys.requestConfirmations(), REQUEST_CONFIRMATIONS);
        assertEq(ys.operator(), operator);
        assertEq(ys.drawFee(), DRAW_FEE);
        assertTrue(ys.allowedTokens(address(usdt)));
        assertGt(ys.subscriptionId(), 0);
        assertTrue(vrfCoordinator.consumerIsAdded(ys.subscriptionId(), address(ys)));
    }

    function test_ConstructorRevertsOnInvalidParams() public {
        address[] memory empty = new address[](0);

        vm.expectRevert(YellowSlot.ZeroAddress.selector);
        new YellowSlot(address(0), address(vrfCoordinator), KEY_HASH, CALLBACK_GAS_LIMIT, 3, operator, DRAW_FEE, empty);

        vm.expectRevert(YellowSlot.ZeroAddress.selector);
        new YellowSlot(address(registry), address(0), KEY_HASH, CALLBACK_GAS_LIMIT, 3, operator, DRAW_FEE, empty);

        vm.expectRevert(YellowSlot.ZeroAddress.selector);
        new YellowSlot(address(registry), address(vrfCoordinator), KEY_HASH, CALLBACK_GAS_LIMIT, 3, address(0), DRAW_FEE, empty);

        vm.expectRevert(YellowSlot.InvalidVRFConfig.selector);
        new YellowSlot(address(registry), address(vrfCoordinator), bytes32(0), CALLBACK_GAS_LIMIT, 3, operator, DRAW_FEE, empty);

        vm.expectRevert(YellowSlot.InvalidVRFConfig.selector);
        new YellowSlot(address(registry), address(vrfCoordinator), KEY_HASH, 0, 3, operator, DRAW_FEE, empty);

        vm.expectRevert(YellowSlot.InvalidVRFConfig.selector);
        new YellowSlot(address(registry), address(vrfCoordinator), KEY_HASH, CALLBACK_GAS_LIMIT, 0, operator, DRAW_FEE, empty);
    }

    function test_MockAgentRegistrySoulboundAndValidation() public {
        address dave = makeAddr("dave");
        vm.prank(dave);
        registry.mint("dave01");
        assertEq(registry.handleOf(dave), "dave01");
        assertEq(registry.ownerOfHandle("dave01"), dave);
        assertEq(registry.balanceOf(dave), 1);

        // One per address
        vm.prank(dave);
        vm.expectRevert(MockAgentRegistry.AddressHasHandle.selector);
        registry.mint("dave02");

        // Handle taken
        vm.prank(nonHolder);
        vm.expectRevert(MockAgentRegistry.HandleTaken.selector);
        registry.mint("dave01");

        // Invalid chars (uppercase / hyphen)
        vm.prank(nonHolder);
        vm.expectRevert(MockAgentRegistry.InvalidHandle.selector);
        registry.mint("Dave");

        vm.prank(nonHolder);
        vm.expectRevert(MockAgentRegistry.InvalidHandle.selector);
        registry.mint("dave-1");

        // Soulbound: transfer & approve revert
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

    // -------------------------------------------------------------------------
    // Raffle Creation, Funding & Boundaries
    // -------------------------------------------------------------------------

    function test_CreateRaffleBNBExactFundingAndSubFunded() public {
        uint64 endTime = uint64(block.timestamp + 1 days);
        uint256 prize = 1 ether;

        // Underpay
        vm.prank(creator);
        vm.expectRevert(YellowSlot.InvalidMsgValue.selector);
        ys.createRaffle{value: prize + DRAW_FEE - 1}(address(0), prize, endTime, 100, TERMS_HASH);

        // Overpay
        vm.prank(creator);
        vm.expectRevert(YellowSlot.InvalidMsgValue.selector);
        ys.createRaffle{value: prize + DRAW_FEE + 1}(address(0), prize, endTime, 100, TERMS_HASH);

        // Exact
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

        // Verify VRF subscription received the drawFee
        (, uint96 nativeBalance,,,) = vrfCoordinator.getSubscription(ys.subscriptionId());
        assertEq(nativeBalance, DRAW_FEE);
        assertEq(address(ys).balance, prize);
    }

    function test_CreateRaffleTokenAndRejectFeeOnTransfer() public {
        uint64 endTime = uint64(block.timestamp + 1 days);
        uint256 prize = 500 ether;

        // Unallowlisted token reverts
        vm.prank(creator);
        vm.expectRevert(YellowSlot.TokenNotAllowed.selector);
        ys.createRaffle{value: DRAW_FEE}(address(feeToken), prize, endTime, 10, TERMS_HASH);

        // Allowlist feeToken -> balance-delta check must still reject it
        vm.prank(operator);
        ys.setTokenAllowed(address(feeToken), true);

        vm.startPrank(creator);
        feeToken.approve(address(ys), prize);
        vm.expectRevert(YellowSlot.UnexpectedTokenBalanceDelta.selector);
        ys.createRaffle{value: DRAW_FEE}(address(feeToken), prize, endTime, 10, TERMS_HASH);

        // Wrong BNB msg.value for USDT raffle
        usdt.approve(address(ys), prize);
        vm.expectRevert(YellowSlot.InvalidMsgValue.selector);
        ys.createRaffle{value: 0}(address(usdt), prize, endTime, 10, TERMS_HASH);

        // Exact USDT + exact drawFee succeeds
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

        // prizeAmount == 0
        vm.expectRevert(YellowSlot.InvalidAmount.selector);
        ys.createRaffle{value: DRAW_FEE}(address(0), 0, nowTs + 1 hours, 10, TERMS_HASH);

        // endTime == now
        vm.expectRevert(YellowSlot.InvalidEndTime.selector);
        ys.createRaffle{value: 1 ether + DRAW_FEE}(address(0), 1 ether, nowTs, 10, TERMS_HASH);

        // endTime > now + MAX_DURATION
        vm.expectRevert(YellowSlot.InvalidEndTime.selector);
        ys.createRaffle{value: 1 ether + DRAW_FEE}(
            address(0), 1 ether, nowTs + maxDur + 1, 10, TERMS_HASH
        );

        // maxEntrants == 0 or > MAX_ENTRANTS
        vm.expectRevert(YellowSlot.InvalidMaxEntrants.selector);
        ys.createRaffle{value: 1 ether + DRAW_FEE}(address(0), 1 ether, nowTs + 1 hours, 0, TERMS_HASH);

        vm.expectRevert(YellowSlot.InvalidMaxEntrants.selector);
        ys.createRaffle{value: 1 ether + DRAW_FEE}(
            address(0), 1 ether, nowTs + 1 hours, maxEnt + 1, TERMS_HASH
        );

        // termsHash == 0
        vm.expectRevert(YellowSlot.InvalidTermsHash.selector);
        ys.createRaffle{value: 1 ether + DRAW_FEE}(address(0), 1 ether, nowTs + 1 hours, 10, bytes32(0));

        // Exact MAX_DURATION and MAX_ENTRANTS succeed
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
    // Raffle Entry, Gate, Deadlines & Caps
    // -------------------------------------------------------------------------

    function test_RaffleGateDuplicateAndCapBoundaries() public {
        uint64 endTime = uint64(block.timestamp + 1 hours);
        vm.prank(creator);
        uint256 id = ys.createRaffle{value: 1 ether + DRAW_FEE}(address(0), 1 ether, endTime, 2, TERMS_HASH);

        // Non-holder rejected
        vm.prank(nonHolder);
        vm.expectRevert(YellowSlot.NotAgentIdHolder.selector);
        ys.enterRaffle(id);

        // Alice enters (check event with indexed agent, indexed labelhash, string handle)
        bytes32 aliceHash = keccak256(bytes("alice"));
        vm.expectEmit(true, true, true, true);
        emit YellowSlot.RaffleEntered(id, alice, aliceHash, "alice");
        vm.prank(alice);
        ys.enterRaffle(id);

        assertTrue(ys.hasEnteredRaffle(id, aliceHash));
        assertEq(ys.entrantCount(id), 1);

        // Duplicate entry rejected
        vm.prank(alice);
        vm.expectRevert(YellowSlot.AlreadyEntered.selector);
        ys.enterRaffle(id);

        // Bob enters at endTime - 1 (reaches cap = 2)
        vm.warp(endTime - 1);
        vm.prank(bob);
        ys.enterRaffle(id);
        assertEq(ys.entrantCount(id), 2);

        // Charlie rejected due to cap
        vm.prank(charlie);
        vm.expectRevert(YellowSlot.RaffleFull.selector);
        ys.enterRaffle(id);

        // New raffle to test exact endTime boundary
        vm.prank(creator);
        uint256 id2 = ys.createRaffle{value: 1 ether + DRAW_FEE}(address(0), 1 ether, endTime + 10, 10, TERMS_HASH);
        vm.warp(endTime + 10);
        vm.prank(alice);
        vm.expectRevert(YellowSlot.RaffleEnded.selector);
        ys.enterRaffle(id2);
    }

    // -------------------------------------------------------------------------
    // VRF Draw, Fulfilment, Gas Measurement, Stale/Duplicate/Unauthorized
    // -------------------------------------------------------------------------

    function test_RaffleFullLifecycleAndCallbackGasMargin() public {
        uint64 endTime = uint64(block.timestamp + 1 hours);
        uint256 prize = 2 ether;
        vm.prank(creator);
        uint256 id = ys.createRaffle{value: prize + DRAW_FEE}(address(0), prize, endTime, 10, TERMS_HASH);

        vm.prank(alice);
        ys.enterRaffle(id);
        vm.prank(bob);
        ys.enterRaffle(id);

        // Cannot draw before endTime
        vm.warp(endTime - 1);
        vm.expectRevert(YellowSlot.RaffleNotEnded.selector);
        ys.requestDraw(id);

        // Request draw at endTime
        vm.warp(endTime);
        uint256 reqId = ys.requestDraw(id);
        assertEq(ys.requestIdToRaffleId(reqId), id);
        assertEq(uint8(ys.getRaffle(id).state), uint8(YellowSlot.RaffleState.Drawing));

        // No second request allowed
        vm.expectRevert(YellowSlot.RaffleNotOpen.selector);
        ys.requestDraw(id);

        // Measure callback gas directly by pranking coordinator
        uint256[] memory words = new uint256[](1);
        words[0] = 1; // 1 % 2 == 1 -> bob

        vm.prank(address(vrfCoordinator));
        uint256 gasBefore = gasleft();
        ys.rawFulfillRandomWords(reqId, words);
        uint256 gasUsed = gasBefore - gasleft();

        console2.log("rawFulfillRandomWords gas used:", gasUsed);
        console2.log("callbackGasLimit:", CALLBACK_GAS_LIMIT);
        assertLt(gasUsed, (uint256(CALLBACK_GAS_LIMIT) * 60) / 100, "Callback gas must be < 60% of limit");

        YellowSlot.Raffle memory r = ys.getRaffle(id);
        assertEq(uint8(r.state), uint8(YellowSlot.RaffleState.Completed));
        assertEq(r.winner, bob);
        assertEq(r.winnerLabelhash, keccak256(bytes("bob")));
        assertEq(ys.credits(bob, address(0)), prize);

        // Duplicate callback is silently ignored (no double credit)
        vm.prank(address(vrfCoordinator));
        ys.rawFulfillRandomWords(reqId, words);
        assertEq(ys.credits(bob, address(0)), prize);

        // Bob withdraws prize
        uint256 bobBalBefore = bob.balance;
        vm.prank(bob);
        uint256 withdrawn = ys.withdraw(address(0));
        assertEq(withdrawn, prize);
        assertEq(bob.balance, bobBalBefore + prize);
        assertEq(ys.credits(bob, address(0)), 0);

        // Second withdraw reverts
        vm.prank(bob);
        vm.expectRevert(YellowSlot.NothingToWithdraw.selector);
        ys.withdraw(address(0));
    }

    function test_VRFCallbackViaMockCoordinatorAndInvalidCallbacksIgnored() public {
        uint64 endTime = uint64(block.timestamp + 1 hours);
        vm.prank(creator);
        uint256 id = ys.createRaffle{value: 1 ether + DRAW_FEE}(address(0), 1 ether, endTime, 10, TERMS_HASH);

        vm.prank(alice);
        ys.enterRaffle(id);

        // Unauthorized caller reverts
        uint256[] memory words = new uint256[](1);
        words[0] = 42;
        vm.prank(alice);
        vm.expectRevert(YellowSlot.OnlyCoordinator.selector);
        ys.rawFulfillRandomWords(1, words);

        // Unknown requestId silently ignored
        vm.prank(address(vrfCoordinator));
        ys.rawFulfillRandomWords(999, words);
        assertEq(uint8(ys.getRaffle(id).state), uint8(YellowSlot.RaffleState.Open));

        // Request and fulfill through actual VRFCoordinatorV2_5Mock
        vm.warp(endTime);
        uint256 reqId = ys.requestDraw(id);

        // Empty words ignored
        vm.prank(address(vrfCoordinator));
        ys.rawFulfillRandomWords(reqId, new uint256[](0));
        assertEq(uint8(ys.getRaffle(id).state), uint8(YellowSlot.RaffleState.Drawing));

        // Real mock fulfillment
        vrfCoordinator.fulfillRandomWords(reqId, address(ys));
        assertEq(uint8(ys.getRaffle(id).state), uint8(YellowSlot.RaffleState.Completed));
        assertEq(ys.getRaffle(id).winner, alice);
        assertEq(ys.credits(alice, address(0)), 1 ether);
    }

    // -------------------------------------------------------------------------
    // Escrow Isolation & Empty Refund
    // -------------------------------------------------------------------------

    function test_TwoRafflesEscrowIsolated() public {
        uint64 endTime = uint64(block.timestamp + 1 hours);
        vm.startPrank(creator);
        uint256 id1 = ys.createRaffle{value: 1 ether + DRAW_FEE}(address(0), 1 ether, endTime, 10, TERMS_HASH);
        uint256 id2 = ys.createRaffle{value: 3 ether + DRAW_FEE}(address(0), 3 ether, endTime, 10, TERMS_HASH);
        vm.stopPrank();

        vm.prank(alice);
        ys.enterRaffle(id1);
        vm.prank(bob);
        ys.enterRaffle(id2);

        vm.warp(endTime);
        uint256 req1 = ys.requestDraw(id1);
        vrfCoordinator.fulfillRandomWords(req1, address(ys));

        // Alice withdraws raffle 1 prize; raffle 2's 3 ether remains in escrow
        vm.prank(alice);
        ys.withdraw(address(0));
        assertEq(address(ys).balance, 3 ether);

        uint256 req2 = ys.requestDraw(id2);
        vrfCoordinator.fulfillRandomWords(req2, address(ys));

        vm.prank(bob);
        uint256 bobAmt = ys.withdraw(address(0));
        assertEq(bobAmt, 3 ether);
        assertEq(address(ys).balance, 0);
    }

    function test_RefundEmptyRaffle() public {
        uint64 endTime = uint64(block.timestamp + 1 hours);
        vm.prank(creator);
        uint256 id = ys.createRaffle{value: 1 ether + DRAW_FEE}(address(0), 1 ether, endTime, 10, TERMS_HASH);

        // Before endTime reverts
        vm.expectRevert(YellowSlot.RaffleNotEnded.selector);
        ys.refundEmpty(id);

        vm.warp(endTime);

        // requestDraw on 0 entrants reverts
        vm.expectRevert(YellowSlot.NoEntrants.selector);
        ys.requestDraw(id);

        // Anyone can trigger refundEmpty
        vm.prank(alice);
        ys.refundEmpty(id);

        assertEq(uint8(ys.getRaffle(id).state), uint8(YellowSlot.RaffleState.Refunded));
        assertEq(ys.credits(creator, address(0)), 1 ether);

        // Second refund reverts
        vm.expectRevert(YellowSlot.RaffleNotOpen.selector);
        ys.refundEmpty(id);

        // Creator pulls refund
        uint256 balBefore = creator.balance;
        vm.prank(creator);
        ys.withdraw(address(0));
        assertEq(creator.balance, balBefore + 1 ether);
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
    // Pause Semantics
    // -------------------------------------------------------------------------

    function test_PauseBlocksOnlyCreateEnterClaim() public {
        uint64 endTime = uint64(block.timestamp + 1 hours);

        // Setup 2 raffles (one with entrant, one empty) and 1 slot drop before pausing
        vm.startPrank(creator);
        uint256 rWithEntrant = ys.createRaffle{value: 1 ether + DRAW_FEE}(address(0), 1 ether, endTime, 10, TERMS_HASH);
        uint256 rEmpty = ys.createRaffle{value: 1 ether + DRAW_FEE}(address(0), 1 ether, endTime, 10, TERMS_HASH);
        uint256 dropId = ys.createSlotDrop(address(0), 0, 5, endTime, TERMS_HASH);
        vm.stopPrank();

        vm.prank(alice);
        ys.enterRaffle(rWithEntrant);

        // Non-operator cannot pause
        vm.prank(alice);
        vm.expectRevert(YellowSlot.OnlyOperator.selector);
        ys.setPaused(true);

        // Operator pauses
        vm.prank(operator);
        ys.setPaused(true);

        // Create, enter, claim are blocked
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

        // Draw, fulfill, refund, closeSlotDrop, and withdraw ALL still work while paused
        vm.warp(endTime);
        uint256 reqId = ys.requestDraw(rWithEntrant);
        vrfCoordinator.fulfillRandomWords(reqId, address(ys));
        ys.refundEmpty(rEmpty);

        vm.prank(creator);
        ys.closeSlotDrop(dropId);

        vm.prank(alice);
        assertEq(ys.withdraw(address(0)), 1 ether);

        vm.prank(creator);
        assertEq(ys.withdraw(address(0)), 1 ether);
    }

    // -------------------------------------------------------------------------
    // Reverting Winner & Reentrancy Protection
    // -------------------------------------------------------------------------

    function test_RevertingWinnerCreditSurvivesAndLaterWithdraws() public {
        RevertingReceiver receiver = new RevertingReceiver();
        registry.mintTo("revagent", address(receiver));

        uint64 endTime = uint64(block.timestamp + 1 hours);
        vm.prank(creator);
        uint256 id = ys.createRaffle{value: 1 ether + DRAW_FEE}(address(0), 1 ether, endTime, 10, TERMS_HASH);

        receiver.enterRaffle(ys, id);

        vm.warp(endTime);
        uint256 reqId = ys.requestDraw(id);

        // Fulfil succeeds because callback makes zero external calls
        vrfCoordinator.fulfillRandomWords(reqId, address(ys));
        assertEq(ys.credits(address(receiver), address(0)), 1 ether);

        // Withdraw reverts while receiver rejects BNB, and credit survives
        vm.expectRevert(YellowSlot.NativeTransferFailed.selector);
        receiver.withdraw(ys, address(0));
        assertEq(ys.credits(address(receiver), address(0)), 1 ether);

        // Once receiver accepts BNB, withdraw succeeds
        receiver.setShouldRevert(false);
        uint256 withdrawn = receiver.withdraw(ys, address(0));
        assertEq(withdrawn, 1 ether);
        assertEq(address(receiver).balance, 1 ether);
        assertEq(ys.credits(address(receiver), address(0)), 0);
    }

    function test_ReentrancyAttackerBlockedOnWithdraw() public {
        ReentrancyAttacker attacker = new ReentrancyAttacker(ys);
        registry.mintTo("attacker", address(attacker));

        uint64 endTime = uint64(block.timestamp + 1 hours);
        vm.startPrank(creator);
        // Create two raffles so contract holds extra BNB for attacker to try to steal
        uint256 id1 = ys.createRaffle{value: 1 ether + DRAW_FEE}(address(0), 1 ether, endTime, 10, TERMS_HASH);
        ys.createRaffle{value: 5 ether + DRAW_FEE}(address(0), 5 ether, endTime, 10, TERMS_HASH);
        vm.stopPrank();

        attacker.enterRaffle(id1);

        vm.warp(endTime);
        uint256 reqId = ys.requestDraw(id1);
        vrfCoordinator.fulfillRandomWords(reqId, address(ys));

        attacker.attackWithdraw();
        assertFalse(attacker.reenterSucceeded());
        assertGt(attacker.reenterAttempts(), 0);
        assertEq(address(attacker).balance, 1 ether);
        assertEq(address(ys).balance, 5 ether);
    }

    // -------------------------------------------------------------------------
    // Slot Drops: Free FCFS, Paid BNB, Paid USDT, Close, Receipts
    // -------------------------------------------------------------------------

    function test_FreeSlotDropFCFSAndReceiptId() public {
        uint64 endTime = uint64(block.timestamp + 1 days);

        // Free drop with non-zero payToken rejected
        vm.prank(creator);
        vm.expectRevert(YellowSlot.InvalidPayToken.selector);
        ys.createSlotDrop(address(usdt), 0, 2, endTime, TERMS_HASH);

        vm.prank(creator);
        uint256 id = ys.createSlotDrop(address(0), 0, 2, endTime, TERMS_HASH);

        // Non-holder rejected
        vm.prank(nonHolder);
        vm.expectRevert(YellowSlot.NotAgentIdHolder.selector);
        ys.claimSlot(id);

        // Sending BNB to free drop rejected
        vm.prank(alice);
        vm.expectRevert(YellowSlot.InvalidMsgValue.selector);
        ys.claimSlot{value: 1 wei}(id);

        // Alice claims slot #1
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

        // Duplicate claim rejected
        vm.prank(alice);
        vm.expectRevert(YellowSlot.AlreadyClaimed.selector);
        ys.claimSlot(id);

        // Bob claims slot #2 (sold out)
        vm.prank(bob);
        (uint32 slot2,) = ys.claimSlot(id);
        assertEq(slot2, 2);

        // Charlie rejected (sold out)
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

        // BNB paid slot: wrong msg.value reverts
        vm.prank(alice);
        vm.expectRevert(YellowSlot.InvalidMsgValue.selector);
        ys.claimSlot{value: bnbPrice - 1}(bnbDrop);

        vm.prank(alice);
        ys.claimSlot{value: bnbPrice}(bnbDrop);
        assertEq(ys.credits(creator, address(0)), bnbPrice);

        // USDT paid slot: sending BNB reverts
        vm.startPrank(alice);
        usdt.approve(address(ys), usdtPrice);
        vm.expectRevert(YellowSlot.InvalidMsgValue.selector);
        ys.claimSlot{value: 1 wei}(usdtDrop);

        ys.claimSlot(usdtDrop);
        vm.stopPrank();
        assertEq(ys.credits(creator, address(usdt)), usdtPrice);

        // Creator pulls both BNB and USDT proceeds
        uint256 creatorBnbBefore = creator.balance;
        uint256 creatorUsdtBefore = usdt.balanceOf(creator);

        vm.startPrank(creator);
        ys.withdraw(address(0));
        ys.withdraw(address(usdt));
        vm.stopPrank();

        assertEq(creator.balance, creatorBnbBefore + bnbPrice);
        assertEq(usdt.balanceOf(creator), creatorUsdtBefore + usdtPrice);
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

    function test_TopUpSubscription() public {
        (, uint96 beforeBal,,,) = vrfCoordinator.getSubscription(ys.subscriptionId());

        vm.prank(alice);
        vm.expectRevert(YellowSlot.InvalidAmount.selector);
        ys.topUpSubscription{value: 0}();

        vm.prank(alice);
        ys.topUpSubscription{value: 0.5 ether}();

        (, uint96 afterBal,,,) = vrfCoordinator.getSubscription(ys.subscriptionId());
        assertEq(afterBal, beforeBal + 0.5 ether);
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
        assertEq(ys.getRaffle(id).winner, expectedWinner);
        assertEq(ys.credits(expectedWinner, address(0)), prize);

        vm.prank(expectedWinner);
        uint256 paid = ys.withdraw(address(0));
        assertEq(paid, prize);
        assertEq(expectedWinner.balance, prize);
    }
}
