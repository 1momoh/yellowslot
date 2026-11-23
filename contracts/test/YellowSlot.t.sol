// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {Test} from "forge-std/Test.sol";
import {YellowSlot} from "../src/YellowSlot.sol";
import {MockAgentRegistry} from "../src/mocks/MockAgentRegistry.sol";
import {
    MockBlockHistory,
    MockERC20,
    RevertingTransferFromERC20,
    FeeOnTransferERC20,
    ToggleOutboundFeeERC20,
    RevertingReceiver,
    ReentrancyAttacker,
    ConfigurableAgentRegistry,
    MalformedExtraCallsRegistry,
    GasBurnerReceiver,
    SettlementReentrancyAttacker,
    ZeroBlockHistory,
    MalformedBlockHistory,
    RevertingBlockHistory
} from "./mocks/TestMocks.sol";

contract YellowSlotTest is Test {
    address public constant EIP2935_HISTORY = 0x0000F90827F1C53a10cb7A02335B175320002935;

    YellowSlot public ys;
    MockAgentRegistry public registry;
    MockBlockHistory public history;
    MockERC20 public usdt;
    FeeOnTransferERC20 public feeToken;

    address public operator = makeAddr("operator");
    address public creator = makeAddr("creator");
    address public alice = makeAddr("alice");
    address public bob = makeAddr("bob");
    address public charlie = makeAddr("charlie");
    address public keeper = makeAddr("keeper");
    address public nonHolder = makeAddr("nonHolder");

    uint64 public constant COMMIT_DELAY = 20;
    uint256 public constant DEFAULT_BOUNTY = 0.0005 ether;
    bytes32 public constant TERMS_HASH = keccak256("ys-terms/1:canonical");

    function setUp() public {
        MockBlockHistory impl = new MockBlockHistory();
        vm.etch(EIP2935_HISTORY, address(impl).code);
        history = MockBlockHistory(EIP2935_HISTORY);

        registry = new MockAgentRegistry();
        usdt = new MockERC20("Tether USD", "USDT");
        feeToken = new FeeOnTransferERC20();

        address[] memory initialAllowed = new address[](1);
        initialAllowed[0] = address(usdt);

        ys = new YellowSlot(
            address(registry),
            operator,
            initialAllowed,
            COMMIT_DELAY,
            EIP2935_HISTORY
        );

        registry.mintTo("creator", creator);
        registry.mintTo("alice", alice);
        registry.mintTo("bob", bob);
        registry.mintTo("charlie", charlie);

        vm.deal(creator, 100 ether);
        vm.deal(alice, 10 ether);
        vm.deal(bob, 10 ether);
        vm.deal(charlie, 10 ether);
        vm.deal(keeper, 10 ether);
        vm.deal(nonHolder, 10 ether);

        usdt.mint(creator, 100_000 ether);
        usdt.mint(alice, 10_000 ether);
        usdt.mint(bob, 10_000 ether);
        feeToken.mint(creator, 10_000 ether);
        feeToken.mint(alice, 10_000 ether);

        vm.roll(1_000_000);
        vm.warp(1_700_000_000);
    }

    function _setBlockHashes(uint256 targetBlock, bytes32 h0, bytes32 h1, bytes32 h2) internal {
        vm.setBlockhash(targetBlock, h0);
        vm.setBlockhash(targetBlock + 1, h1);
        vm.setBlockhash(targetBlock + 2, h2);
        history.setHash(targetBlock, h0);
        history.setHash(targetBlock + 1, h1);
        history.setHash(targetBlock + 2, h2);
    }

    function _createDefaultBnbRaffle(uint32 maxEntrants) internal returns (uint256 id, uint64 endTime) {
        endTime = uint64(block.timestamp + 1 hours);
        vm.prank(creator);
        id = ys.createRaffle{value: 1 ether + DEFAULT_BOUNTY}(
            address(0), 1 ether, endTime, maxEntrants, TERMS_HASH, DEFAULT_BOUNTY
        );
    }

    // -------------------------------------------------------------------------
    // Constructor & Immutables (incl. BD-05 chainId 56/97 pin)
    // -------------------------------------------------------------------------

    function test_ConstructorSetsImmutablesWithEIP2935() public view {
        assertEq(address(ys.registry()), address(registry));
        assertEq(ys.operator(), operator);
        assertEq(ys.commitDelayBlocks(), COMMIT_DELAY);
        assertEq(ys.historyContract(), EIP2935_HISTORY);
        assertTrue(ys.hasBlockHistory());
        assertEq(ys.revealWindowBlocks(), 7_800);
        assertEq(ys.MIN_DRAW_BOUNTY(), 0.0005 ether);
        assertEq(ys.MAX_DRAW_BOUNTY(), 0.05 ether);
        assertTrue(ys.allowedTokens(address(usdt)));
        assertEq(ys.raffleCount(), 0);
        assertEq(ys.slotDropCount(), 0);
    }

    function test_ConstructorWithoutHistoryContractUses250WindowOnDevChain() public {
        address[] memory empty = new address[](0);
        YellowSlot ysNoHistory = new YellowSlot(address(registry), operator, empty, 20, address(0));
        assertFalse(ysNoHistory.hasBlockHistory());
        assertEq(ysNoHistory.revealWindowBlocks(), 250);

        YellowSlot ysEoaHistory = new YellowSlot(address(registry), operator, empty, 20, makeAddr("noCode"));
        assertFalse(ysEoaHistory.hasBlockHistory());
        assertEq(ysEoaHistory.revealWindowBlocks(), 250);
    }

    function test_ConstructorPinsCanonicalHistoryOnBscMainnetAndTestnet() public {
        address[] memory empty = new address[](0);
        MockBlockHistory otherHistory = new MockBlockHistory();

        // Chain 56 (BSC Mainnet)
        vm.chainId(56);
        vm.expectRevert(YellowSlot.InvalidHistoryContract.selector);
        new YellowSlot(address(registry), operator, empty, 20, address(0));

        vm.expectRevert(YellowSlot.InvalidHistoryContract.selector);
        new YellowSlot(address(registry), operator, empty, 20, address(otherHistory));

        // Canonical address with code succeeds
        YellowSlot ys56 = new YellowSlot(address(registry), operator, empty, 20, EIP2935_HISTORY);
        assertTrue(ys56.hasBlockHistory());
        assertEq(ys56.revealWindowBlocks(), 7_800);

        // Chain 97 (BSC Testnet)
        vm.chainId(97);
        vm.expectRevert(YellowSlot.InvalidHistoryContract.selector);
        new YellowSlot(address(registry), operator, empty, 20, address(otherHistory));

        YellowSlot ys97 = new YellowSlot(address(registry), operator, empty, 20, EIP2935_HISTORY);
        assertTrue(ys97.hasBlockHistory());

        // Canonical address with NO code on 56 or 97 reverts
        vm.etch(EIP2935_HISTORY, "");
        vm.expectRevert(YellowSlot.InvalidHistoryContract.selector);
        new YellowSlot(address(registry), operator, empty, 20, EIP2935_HISTORY);

        vm.chainId(56);
        vm.expectRevert(YellowSlot.InvalidHistoryContract.selector);
        new YellowSlot(address(registry), operator, empty, 20, EIP2935_HISTORY);
    }

    function test_ConstructorRevertsOnInvalidParams() public {
        address[] memory empty = new address[](0);

        vm.expectRevert(YellowSlot.ZeroAddress.selector);
        new YellowSlot(address(0), operator, empty, 20, EIP2935_HISTORY);

        vm.expectRevert(YellowSlot.ZeroAddress.selector);
        new YellowSlot(address(registry), address(0), empty, 20, EIP2935_HISTORY);

        vm.expectRevert(YellowSlot.InvalidCommitDelay.selector);
        new YellowSlot(address(registry), operator, empty, 15, EIP2935_HISTORY);

        vm.expectRevert(YellowSlot.InvalidCommitDelay.selector);
        new YellowSlot(address(registry), operator, empty, 65, EIP2935_HISTORY);

        address[] memory badTokens = new address[](1);
        badTokens[0] = address(0);
        vm.expectRevert(YellowSlot.ZeroAddress.selector);
        new YellowSlot(address(registry), operator, badTokens, 20, EIP2935_HISTORY);
    }

    // -------------------------------------------------------------------------
    // Raffle Creation, Bounty Bounds, Validation, Unknown IDs
    // -------------------------------------------------------------------------

    function test_CreateRaffleBountyMinAndMaxBounds() public {
        uint64 endTime = uint64(block.timestamp + 1 hours);

        // Zero bounty rejected (BD-01 / DS-H1)
        vm.prank(creator);
        vm.expectRevert(YellowSlot.DrawBountyTooLow.selector);
        ys.createRaffle{value: 1 ether}(address(0), 1 ether, endTime, 10, TERMS_HASH, 0);

        // Just below MIN_DRAW_BOUNTY rejected
        uint256 tooLow = ys.MIN_DRAW_BOUNTY() - 1;
        vm.prank(creator);
        vm.expectRevert(YellowSlot.DrawBountyTooLow.selector);
        ys.createRaffle{value: 1 ether + tooLow}(address(0), 1 ether, endTime, 10, TERMS_HASH, tooLow);

        // Above MAX_DRAW_BOUNTY rejected
        uint256 tooHigh = ys.MAX_DRAW_BOUNTY() + 1;
        vm.prank(creator);
        vm.expectRevert(YellowSlot.DrawBountyTooHigh.selector);
        ys.createRaffle{value: 1 ether + tooHigh}(address(0), 1 ether, endTime, 10, TERMS_HASH, tooHigh);

        // Exact MIN_DRAW_BOUNTY succeeds
        uint256 minB = ys.MIN_DRAW_BOUNTY();
        vm.prank(creator);
        uint256 idMin = ys.createRaffle{value: 1 ether + minB}(address(0), 1 ether, endTime, 10, TERMS_HASH, minB);
        assertEq(ys.getRaffle(idMin).drawBounty, minB);

        // Exact MAX_DRAW_BOUNTY succeeds
        uint256 maxB = ys.MAX_DRAW_BOUNTY();
        vm.prank(creator);
        uint256 idMax = ys.createRaffle{value: 1 ether + maxB}(address(0), 1 ether, endTime, 10, TERMS_HASH, maxB);
        assertEq(ys.getRaffle(idMax).drawBounty, maxB);
        assertEq(ys.raffleCount(), 2);
    }

    function test_CreateRaffleMsgValueAndParamValidation() public {
        uint64 endTime = uint64(block.timestamp + 1 hours);

        vm.prank(creator);
        vm.expectRevert(YellowSlot.InvalidAmount.selector);
        ys.createRaffle{value: DEFAULT_BOUNTY}(address(0), 0, endTime, 10, TERMS_HASH, DEFAULT_BOUNTY);

        vm.prank(creator);
        vm.expectRevert(YellowSlot.InvalidEndTime.selector);
        ys.createRaffle{value: 1 ether + DEFAULT_BOUNTY}(
            address(0), 1 ether, uint64(block.timestamp), 10, TERMS_HASH, DEFAULT_BOUNTY
        );

        vm.prank(creator);
        vm.expectRevert(YellowSlot.InvalidMaxEntrants.selector);
        ys.createRaffle{value: 1 ether + DEFAULT_BOUNTY}(
            address(0), 1 ether, endTime, 0, TERMS_HASH, DEFAULT_BOUNTY
        );

        uint32 overMaxEntrants = ys.MAX_ENTRANTS() + 1;
        vm.prank(creator);
        vm.expectRevert(YellowSlot.InvalidMaxEntrants.selector);
        ys.createRaffle{value: 1 ether + DEFAULT_BOUNTY}(
            address(0), 1 ether, endTime, overMaxEntrants, TERMS_HASH, DEFAULT_BOUNTY
        );

        vm.prank(creator);
        vm.expectRevert(YellowSlot.InvalidTermsHash.selector);
        ys.createRaffle{value: 1 ether + DEFAULT_BOUNTY}(
            address(0), 1 ether, endTime, 10, bytes32(0), DEFAULT_BOUNTY
        );

        // msg.value mismatch for BNB prize
        vm.prank(creator);
        vm.expectRevert(YellowSlot.InvalidMsgValue.selector);
        ys.createRaffle{value: 1 ether}(address(0), 1 ether, endTime, 10, TERMS_HASH, DEFAULT_BOUNTY);

        // msg.value mismatch for ERC-20 prize
        vm.startPrank(creator);
        usdt.approve(address(ys), 100 ether);
        vm.expectRevert(YellowSlot.InvalidMsgValue.selector);
        ys.createRaffle{value: 0}(address(usdt), 100 ether, endTime, 10, TERMS_HASH, DEFAULT_BOUNTY);
        vm.stopPrank();
    }

    function test_CreateRaffleFeeOnTransferRejected() public {
        vm.prank(operator);
        ys.setTokenAllowed(address(feeToken), true);

        vm.startPrank(creator);
        feeToken.approve(address(ys), 100 ether);
        vm.expectRevert(YellowSlot.UnexpectedTokenBalanceDelta.selector);
        ys.createRaffle{value: DEFAULT_BOUNTY}(
            address(feeToken), 100 ether, uint64(block.timestamp + 1 hours), 10, TERMS_HASH, DEFAULT_BOUNTY
        );
        vm.stopPrank();
    }

    function test_UnknownRaffleIdRevertsRaffleNotFound() public {
        vm.prank(alice);
        vm.expectRevert(YellowSlot.RaffleNotFound.selector);
        ys.enterRaffle(999);

        vm.expectRevert(YellowSlot.RaffleNotFound.selector);
        ys.closeAndCommit(999);

        vm.expectRevert(YellowSlot.RaffleNotFound.selector);
        ys.draw(999);

        vm.expectRevert(YellowSlot.RaffleNotFound.selector);
        ys.voidRaffle(999);

        vm.expectRevert(YellowSlot.RaffleNotFound.selector);
        ys.refundEmpty(999);
    }

    function test_EnterRaffleAgentIdGateAndDedupe() public {
        (uint256 id,) = _createDefaultBnbRaffle(2);

        vm.prank(nonHolder);
        vm.expectRevert(YellowSlot.NotAgentIdHolder.selector);
        ys.enterRaffle(id);

        vm.prank(alice);
        ys.enterRaffle(id);
        assertEq(ys.entrantCount(id), 1);

        vm.prank(alice);
        vm.expectRevert(YellowSlot.AlreadyEntered.selector);
        ys.enterRaffle(id);

        vm.prank(bob);
        ys.enterRaffle(id);
        assertEq(ys.entrantCount(id), 2);

        vm.prank(charlie);
        vm.expectRevert(YellowSlot.RaffleFull.selector);
        ys.enterRaffle(id);
    }

    function test_AgentIdBalanceZeroRejectedEvenWithHandle() public {
        ConfigurableAgentRegistry cfgReg = new ConfigurableAgentRegistry();
        YellowSlot customYs = new YellowSlot(address(cfgReg), operator, new address[](0), COMMIT_DELAY, EIP2935_HISTORY);

        cfgReg.setBalance(creator, 1);
        cfgReg.setHandle(alice, "alice");
        cfgReg.setBalance(alice, 0);

        vm.prank(creator);
        uint256 id = customYs.createRaffle{value: 1 ether + DEFAULT_BOUNTY}(
            address(0), 1 ether, uint64(block.timestamp + 1 hours), 10, TERMS_HASH, DEFAULT_BOUNTY
        );

        vm.prank(alice);
        vm.expectRevert(YellowSlot.NotAgentIdHolder.selector);
        customYs.enterRaffle(id);
    }

    function test_RegistryReturningMalformedDataForNonBalanceOfCannotBlockEntry() public {
        MalformedExtraCallsRegistry malReg = new MalformedExtraCallsRegistry();
        YellowSlot customYs = new YellowSlot(address(malReg), operator, new address[](0), COMMIT_DELAY, EIP2935_HISTORY);
        malReg.setBalance(creator, 1);
        malReg.setBalance(alice, 1);

        vm.prank(creator);
        uint256 id = customYs.createRaffle{value: 1 ether + DEFAULT_BOUNTY}(
            address(0), 1 ether, uint64(block.timestamp + 1 hours), 10, TERMS_HASH, DEFAULT_BOUNTY
        );

        vm.prank(alice);
        customYs.enterRaffle(id);
        assertEq(customYs.entrantCount(id), 1);
    }

    // -------------------------------------------------------------------------
    // closeAndCommit & Finality Guard (+6) & Exact Window Edges
    // -------------------------------------------------------------------------

    function test_CloseAndCommitGuardsAndEarlyFullCommit() public {
        (uint256 id,) = _createDefaultBnbRaffle(2);

        assertFalse(ys.canCommit(id));
        vm.expectRevert(YellowSlot.NoEntrants.selector);
        ys.closeAndCommit(id);

        vm.prank(alice);
        ys.enterRaffle(id);
        assertFalse(ys.canCommit(id));
        vm.expectRevert(YellowSlot.RaffleNotClosable.selector);
        ys.closeAndCommit(id);

        vm.prank(bob);
        ys.enterRaffle(id);
        assertTrue(ys.canCommit(id));

        uint64 expectedTarget = uint64(block.number) + COMMIT_DELAY;
        vm.prank(keeper);
        uint64 target = ys.closeAndCommit(id);
        assertEq(target, expectedTarget);

        YellowSlot.Raffle memory r = ys.getRaffle(id);
        assertEq(uint8(r.state), uint8(YellowSlot.RaffleState.Committed));
        assertEq(r.targetBlock, expectedTarget);
        assertEq(ys.revealDeadlineBlock(id), expectedTarget + 7_800);
        assertFalse(ys.canCommit(id));

        vm.expectRevert(YellowSlot.RaffleNotOpen.selector);
        ys.closeAndCommit(id);

        vm.prank(charlie);
        vm.expectRevert(YellowSlot.RaffleNotOpen.selector);
        ys.enterRaffle(id);
    }

    function test_DrawFinalityGuardTargetPlus5RejectedTargetPlus6Succeeds() public {
        (uint256 id, uint64 endTime) = _createDefaultBnbRaffle(10);

        vm.prank(alice);
        ys.enterRaffle(id);
        vm.prank(bob);
        ys.enterRaffle(id);
        vm.prank(charlie);
        ys.enterRaffle(id);

        vm.warp(endTime);
        uint64 target = ys.closeAndCommit(id);

        // target..target+5 all rejected
        for (uint256 offset = 0; offset <= 5; ++offset) {
            vm.roll(target + offset);
            assertFalse(ys.canDraw(id));
            vm.expectRevert(YellowSlot.DrawTooEarly.selector);
            ys.draw(id);
        }

        // target + 6 succeeds via native blockhash
        bytes32 h0 = keccak256("block_h0");
        bytes32 h1 = keccak256("block_h1");
        bytes32 h2 = keccak256("block_h2");
        vm.roll(target + 6);
        _setBlockHashes(target, h0, h1, h2);
        assertTrue(ys.canDraw(id));

        bytes32 expectedSeed = keccak256(abi.encode(h0, h1, h2, id, uint256(3), address(ys), block.chainid));
        uint32 expectedIdx = uint32(uint256(expectedSeed) % 3);
        (address expectedWinner,) = ys.entrantAt(id, expectedIdx);

        uint256 winnerBalBefore = expectedWinner.balance;
        uint256 keeperBalBefore = keeper.balance;

        vm.expectEmit(true, true, true, true);
        emit YellowSlot.RaffleDrawn(id, expectedSeed, expectedIdx, expectedWinner, keeper);
        vm.prank(keeper);
        ys.draw(id);

        YellowSlot.Raffle memory r = ys.getRaffle(id);
        assertEq(uint8(r.state), uint8(YellowSlot.RaffleState.Completed));
        assertEq(r.seed, expectedSeed);
        assertEq(r.winnerIndex, expectedIdx);
        assertEq(r.winner, expectedWinner);
        assertEq(expectedWinner.balance, winnerBalBefore + 1 ether);
        assertEq(keeper.balance, keeperBalBefore + DEFAULT_BOUNTY);
        assertFalse(ys.canDraw(id));
        assertFalse(ys.canVoid(id));
    }

    function test_DrawNativeHistoryTransitionBoundaries256To259() public {
        // Test exact boundary routing at target + 256, +257, +258, +259 by setting DISTINCT hashes in native vs history
        bytes32 n0 = keccak256("native_0");
        bytes32 n1 = keccak256("native_1");
        bytes32 n2 = keccak256("native_2");
        bytes32 e0 = keccak256("eip2935_0");
        bytes32 e1 = keccak256("eip2935_1");
        bytes32 e2 = keccak256("eip2935_2");

        for (uint256 offset = 256; offset <= 259; ++offset) {
            uint256 snap = vm.snapshotState();
            (uint256 id, uint64 endTime) = _createDefaultBnbRaffle(10);
            vm.prank(alice);
            ys.enterRaffle(id);
            vm.warp(endTime);
            uint64 t = ys.closeAndCommit(id);

            vm.roll(t + offset);
            vm.setBlockhash(t, n0);
            vm.setBlockhash(t + 1, n1);
            vm.setBlockhash(t + 2, n2);
            history.setHash(t, e0);
            history.setHash(t + 1, e1);
            history.setHash(t + 2, e2);

            ys.draw(id);

            bytes32 expH0 = (offset <= 256) ? n0 : e0;
            bytes32 expH1 = (offset <= 257) ? n1 : e1;
            bytes32 expH2 = (offset <= 258) ? n2 : e2;
            bytes32 expectedSeed = keccak256(abi.encode(expH0, expH1, expH2, id, uint256(1), address(ys), block.chainid));
            assertEq(ys.getRaffle(id).seed, expectedSeed);
            vm.revertToState(snap);
        }
    }

    function test_DrawZeroNativeAndBadHistoryResponsesPreserveState() public {
        // 1. Zero native blockhash reverts BlockHashUnavailable and preserves Committed state
        (uint256 id1, uint64 endTime) = _createDefaultBnbRaffle(10);
        vm.prank(alice);
        ys.enterRaffle(id1);
        vm.warp(endTime);
        uint64 t1 = ys.closeAndCommit(id1);
        vm.roll(t1 + 6);
        vm.setBlockhash(t1, bytes32(0));
        vm.setBlockhash(t1 + 1, keccak256("h1"));
        vm.setBlockhash(t1 + 2, keccak256("h2"));

        uint256 balBefore = address(ys).balance;
        vm.expectRevert(abi.encodeWithSelector(YellowSlot.BlockHashUnavailable.selector, uint256(t1)));
        ys.draw(id1);
        assertEq(uint8(ys.getRaffle(id1).state), uint8(YellowSlot.RaffleState.Committed));
        assertEq(address(ys).balance, balBefore);

        // 2. Zero history response
        ZeroBlockHistory zeroHist = new ZeroBlockHistory();
        YellowSlot ysZero = new YellowSlot(address(registry), operator, new address[](0), COMMIT_DELAY, address(zeroHist));
        vm.prank(creator);
        uint256 idZ = ysZero.createRaffle{value: 1 ether + DEFAULT_BOUNTY}(
            address(0), 1 ether, uint64(block.timestamp + 1 hours), 10, TERMS_HASH, DEFAULT_BOUNTY
        );
        vm.prank(alice);
        ysZero.enterRaffle(idZ);
        vm.warp(block.timestamp + 1 hours);
        uint64 tZ = ysZero.closeAndCommit(idZ);
        vm.roll(tZ + 300);
        vm.expectRevert(abi.encodeWithSelector(YellowSlot.BlockHashUnavailable.selector, uint256(tZ)));
        ysZero.draw(idZ);
        assertEq(uint8(ysZero.getRaffle(idZ).state), uint8(YellowSlot.RaffleState.Committed));

        // 3. Malformed history response
        MalformedBlockHistory malHist = new MalformedBlockHistory();
        YellowSlot ysMal = new YellowSlot(address(registry), operator, new address[](0), COMMIT_DELAY, address(malHist));
        vm.prank(creator);
        uint256 idM = ysMal.createRaffle{value: 1 ether + DEFAULT_BOUNTY}(
            address(0), 1 ether, uint64(block.timestamp + 1 hours), 10, TERMS_HASH, DEFAULT_BOUNTY
        );
        vm.prank(alice);
        ysMal.enterRaffle(idM);
        vm.warp(block.timestamp + 1 hours);
        uint64 tM = ysMal.closeAndCommit(idM);
        vm.roll(tM + 300);
        vm.expectRevert(abi.encodeWithSelector(YellowSlot.BlockHashUnavailable.selector, uint256(tM)));
        ysMal.draw(idM);
        assertEq(uint8(ysMal.getRaffle(idM).state), uint8(YellowSlot.RaffleState.Committed));

        // 4. Reverting history response
        RevertingBlockHistory revHist = new RevertingBlockHistory();
        YellowSlot ysRev = new YellowSlot(address(registry), operator, new address[](0), COMMIT_DELAY, address(revHist));
        vm.prank(creator);
        uint256 idR = ysRev.createRaffle{value: 1 ether + DEFAULT_BOUNTY}(
            address(0), 1 ether, uint64(block.timestamp + 1 hours), 10, TERMS_HASH, DEFAULT_BOUNTY
        );
        vm.prank(alice);
        ysRev.enterRaffle(idR);
        vm.warp(block.timestamp + 1 hours);
        uint64 tR = ysRev.closeAndCommit(idR);
        vm.roll(tR + 300);
        vm.expectRevert(abi.encodeWithSelector(YellowSlot.BlockHashUnavailable.selector, uint256(tR)));
        ysRev.draw(idR);
        assertEq(uint8(ysRev.getRaffle(idR).state), uint8(YellowSlot.RaffleState.Committed));
    }

    function test_DrawAtExact7800DeadlineSucceedsAnd7801Expires() public {
        (uint256 id1, uint64 endTime) = _createDefaultBnbRaffle(10);
        vm.prank(creator);
        uint256 id2 = ys.createRaffle{value: 1 ether + DEFAULT_BOUNTY}(
            address(0), 1 ether, endTime, 10, TERMS_HASH, DEFAULT_BOUNTY
        );

        vm.prank(alice);
        ys.enterRaffle(id1);
        vm.prank(alice);
        ys.enterRaffle(id2);

        vm.warp(endTime);
        uint64 t1 = ys.closeAndCommit(id1);
        uint64 t2 = ys.closeAndCommit(id2);

        // Exact deadline: t1 + 7800 -> succeeds
        vm.roll(t1 + 7_800);
        history.setHash(t1, keccak256("d0"));
        history.setHash(t1 + 1, keccak256("d1"));
        history.setHash(t1 + 2, keccak256("d2"));
        assertTrue(ys.canDraw(id1));
        assertFalse(ys.canVoid(id1));
        ys.draw(id1);
        assertEq(uint8(ys.getRaffle(id1).state), uint8(YellowSlot.RaffleState.Completed));

        // 1 block past deadline: t2 + 7801 -> reverts RevealWindowExpired and becomes voidable
        vm.roll(t2 + 7_801);
        assertFalse(ys.canDraw(id2));
        assertTrue(ys.canVoid(id2));
        vm.expectRevert(YellowSlot.RevealWindowExpired.selector);
        ys.draw(id2);
    }

    function test_DrawWithoutHistoryExact250SucceedsAnd251Voids() public {
        YellowSlot ysNoHist = new YellowSlot(address(registry), operator, new address[](0), COMMIT_DELAY, address(0));
        uint64 endTime = uint64(block.timestamp + 1 hours);

        vm.startPrank(creator);
        uint256 id1 = ysNoHist.createRaffle{value: 1 ether + DEFAULT_BOUNTY}(
            address(0), 1 ether, endTime, 10, TERMS_HASH, DEFAULT_BOUNTY
        );
        uint256 id2 = ysNoHist.createRaffle{value: 1 ether + DEFAULT_BOUNTY}(
            address(0), 1 ether, endTime, 10, TERMS_HASH, DEFAULT_BOUNTY
        );
        vm.stopPrank();

        vm.prank(alice);
        ysNoHist.enterRaffle(id1);
        vm.prank(alice);
        ysNoHist.enterRaffle(id2);

        vm.warp(endTime);
        uint64 t1 = ysNoHist.closeAndCommit(id1);
        uint64 t2 = ysNoHist.closeAndCommit(id2);
        assertEq(ysNoHist.revealDeadlineBlock(id1), t1 + 250);

        // At t1 + 250: draw succeeds via native blockhash
        vm.roll(t1 + 250);
        vm.setBlockhash(t1, keccak256("nh0"));
        vm.setBlockhash(t1 + 1, keccak256("nh1"));
        vm.setBlockhash(t1 + 2, keccak256("nh2"));
        assertTrue(ysNoHist.canDraw(id1));
        assertFalse(ysNoHist.canVoid(id1));
        ysNoHist.draw(id1);
        assertEq(uint8(ysNoHist.getRaffle(id1).state), uint8(YellowSlot.RaffleState.Completed));

        // At t2 + 251: draw reverts and void succeeds
        vm.roll(t2 + 251);
        assertFalse(ysNoHist.canDraw(id2));
        assertTrue(ysNoHist.canVoid(id2));
        vm.expectRevert(YellowSlot.RevealWindowExpired.selector);
        ysNoHist.draw(id2);

        uint256 creatorBefore = creator.balance;
        ysNoHist.voidRaffle(id2);
        assertEq(uint8(ysNoHist.getRaffle(id2).state), uint8(YellowSlot.RaffleState.Voided));
        assertEq(creator.balance, creatorBefore + 1 ether + DEFAULT_BOUNTY);
    }

    function test_MultiBlockSeedUsesAllThreeHashes() public {
        uint64 endTime = uint64(block.timestamp + 1 hours);
        bytes32 baseH0 = keccak256("base0");
        bytes32 baseH1 = keccak256("base1");
        bytes32 baseH2 = keccak256("base2");

        bytes32[4] memory seeds;
        uint256 snap = vm.snapshotState();

        for (uint256 variant = 0; variant < 4; ++variant) {
            vm.revertToState(snap);
            vm.prank(creator);
            uint256 id = ys.createRaffle{value: 1 ether + DEFAULT_BOUNTY}(
                address(0), 1 ether, endTime, 10, TERMS_HASH, DEFAULT_BOUNTY
            );
            vm.prank(alice);
            ys.enterRaffle(id);
            vm.prank(bob);
            ys.enterRaffle(id);
            vm.prank(charlie);
            ys.enterRaffle(id);

            vm.warp(endTime);
            uint64 target = ys.closeAndCommit(id);
            vm.roll(target + 6);

            bytes32 h0 = variant == 1 ? keccak256("alt0") : baseH0;
            bytes32 h1 = variant == 2 ? keccak256("alt1") : baseH1;
            bytes32 h2 = variant == 3 ? keccak256("alt2") : baseH2;
            _setBlockHashes(target, h0, h1, h2);

            ys.draw(id);
            seeds[variant] = ys.getRaffle(id).seed;
        }

        assertNotEq(seeds[0], seeds[1]);
        assertNotEq(seeds[0], seeds[2]);
        assertNotEq(seeds[0], seeds[3]);
        assertNotEq(seeds[1], seeds[2]);
        assertNotEq(seeds[1], seeds[3]);
        assertNotEq(seeds[2], seeds[3]);
    }

    function test_ReverseOrderSettlementOfIndependentRaffles() public {
        (uint256 id1, uint64 endTime) = _createDefaultBnbRaffle(10);
        vm.prank(creator);
        uint256 id2 = ys.createRaffle{value: 2 ether + DEFAULT_BOUNTY}(
            address(0), 2 ether, endTime, 10, TERMS_HASH, DEFAULT_BOUNTY
        );

        vm.prank(alice);
        ys.enterRaffle(id1);
        vm.prank(bob);
        ys.enterRaffle(id2);

        vm.warp(endTime);
        uint64 t1 = ys.closeAndCommit(id1);
        uint64 t2 = ys.closeAndCommit(id2);

        vm.roll(t2 + 6);
        _setBlockHashes(t1, keccak256("rev0"), keccak256("rev1"), keccak256("rev2"));

        // Draw id2 BEFORE id1
        uint256 bobBefore = bob.balance;
        uint256 aliceBefore = alice.balance;
        ys.draw(id2);
        assertEq(ys.getRaffle(id2).winner, bob);
        assertEq(bob.balance, bobBefore + 2 ether);
        assertEq(uint8(ys.getRaffle(id1).state), uint8(YellowSlot.RaffleState.Committed));

        ys.draw(id1);
        assertEq(ys.getRaffle(id1).winner, alice);
        assertEq(alice.balance, aliceBefore + 1 ether);
    }

    // -------------------------------------------------------------------------
    // Credit Fallbacks, Gas-Burning / Reentrant Receivers, ERC-20 Path
    // -------------------------------------------------------------------------

    function test_DrawPrizeAndBountyCreditFallbacksAndEventPayee() public {
        RevertingReceiver revWinner = new RevertingReceiver();
        RevertingReceiver revKeeper = new RevertingReceiver();
        registry.mintTo("revwinner", address(revWinner));

        (uint256 id, uint64 endTime) = _createDefaultBnbRaffle(10);
        revWinner.enterRaffle(ys, id);
        vm.warp(endTime);
        uint64 target = ys.closeAndCommit(id);
        vm.roll(target + 6);
        bytes32 h0 = keccak256("r0");
        bytes32 h1 = keccak256("r1");
        bytes32 h2 = keccak256("r2");
        _setBlockHashes(target, h0, h1, h2);

        bytes32 expectedSeed = keccak256(abi.encode(h0, h1, h2, id, uint256(1), address(ys), block.chainid));

        // Bounty fails -> BountyCredited emitted AND RaffleDrawn.bountyPaidTo == address(0)
        vm.expectEmit(true, true, true, true);
        emit YellowSlot.PrizeCredited(id, address(revWinner), address(0), 1 ether);
        vm.expectEmit(true, true, false, true);
        emit YellowSlot.BountyCredited(id, address(revKeeper), DEFAULT_BOUNTY);
        vm.expectEmit(true, true, true, true);
        emit YellowSlot.RaffleDrawn(id, expectedSeed, 0, address(revWinner), address(0));
        revKeeper.draw(ys, id);

        assertEq(ys.credits(address(revWinner), address(0)), 1 ether);
        assertEq(ys.credits(address(revKeeper), address(0)), DEFAULT_BOUNTY);

        // Native withdraw reverts for RevertingReceiver and preserves credit
        vm.expectRevert(YellowSlot.NativeTransferFailed.selector);
        revWinner.withdraw(ys, address(0));
        assertEq(ys.credits(address(revWinner), address(0)), 1 ether);

        // Redeem via withdrawTo an EOA
        uint256 aliceBefore = alice.balance;
        revWinner.withdrawTo(ys, address(0), alice);
        assertEq(alice.balance, aliceBefore + 1 ether);
        assertEq(ys.credits(address(revWinner), address(0)), 0);

        uint256 bobBefore = bob.balance;
        revKeeper.withdrawTo(ys, address(0), bob);
        assertEq(bob.balance, bobBefore + DEFAULT_BOUNTY);
        assertEq(ys.credits(address(revKeeper), address(0)), 0);
    }

    function test_DrawGasBurningWinnerAndKeeperSettleCleanly() public {
        GasBurnerReceiver burnWinner = new GasBurnerReceiver();
        GasBurnerReceiver burnKeeper = new GasBurnerReceiver();
        registry.mintTo("burnwinner", address(burnWinner));

        (uint256 id, uint64 endTime) = _createDefaultBnbRaffle(10);
        burnWinner.enterRaffle(ys, id);
        vm.warp(endTime);
        uint64 target = ys.closeAndCommit(id);
        vm.roll(target + 6);
        _setBlockHashes(target, keccak256("gb0"), keccak256("gb1"), keccak256("gb2"));

        // Both winner and keeper burn all 50k gas stipend -> both credited cleanly
        burnKeeper.draw(ys, id);
        assertEq(uint8(ys.getRaffle(id).state), uint8(YellowSlot.RaffleState.Completed));
        assertEq(ys.credits(address(burnWinner), address(0)), 1 ether);
        assertEq(ys.credits(address(burnKeeper), address(0)), DEFAULT_BOUNTY);
    }

    function test_VoidGasBurningCreatorCreditsCleanly() public {
        GasBurnerReceiver burnCreator = new GasBurnerReceiver();
        registry.mintTo("burncreator", address(burnCreator));
        vm.deal(address(burnCreator), 5 ether);

        uint64 endTime = uint64(block.timestamp + 1 hours);
        uint256 id = burnCreator.createRaffle{value: 1 ether + DEFAULT_BOUNTY}(
            ys, address(0), 1 ether, endTime, 10, TERMS_HASH, DEFAULT_BOUNTY
        );
        vm.prank(alice);
        ys.enterRaffle(id);
        vm.warp(endTime);
        uint64 target = ys.closeAndCommit(id);
        vm.roll(target + 7_801);

        vm.expectEmit(true, true, true, true);
        emit YellowSlot.ReturnCredited(id, address(burnCreator), address(0), 1 ether + DEFAULT_BOUNTY);
        ys.voidRaffle(id);

        assertEq(uint8(ys.getRaffle(id).state), uint8(YellowSlot.RaffleState.Voided));
        assertEq(ys.credits(address(burnCreator), address(0)), 1 ether + DEFAULT_BOUNTY);
    }

    function test_DrawAndVoidReentrancyAttemptsBlocked() public {
        SettlementReentrancyAttacker attacker = new SettlementReentrancyAttacker(ys);
        registry.mintTo("sreenter", address(attacker));
        vm.deal(address(attacker), 5 ether);

        // 1. Reenter during draw
        (uint256 id1, uint64 endTime) = _createDefaultBnbRaffle(10);
        attacker.enterRaffle(id1);
        attacker.configure(id1, 0);
        vm.warp(endTime);
        uint64 t1 = ys.closeAndCommit(id1);
        vm.roll(t1 + 6);
        _setBlockHashes(t1, keccak256("sr0"), keccak256("sr1"), keccak256("sr2"));

        ys.draw(id1);
        assertFalse(attacker.reenterSucceeded());
        assertEq(uint8(ys.getRaffle(id1).state), uint8(YellowSlot.RaffleState.Completed));

        // 2. Reenter during voidRaffle
        uint64 endTime2 = uint64(block.timestamp + 1 hours);
        uint256 id2 = attacker.createRaffle{value: 1 ether + DEFAULT_BOUNTY}(
            address(0), 1 ether, endTime2, 10, TERMS_HASH, DEFAULT_BOUNTY
        );
        vm.prank(alice);
        ys.enterRaffle(id2);
        attacker.configure(id2, 1);
        vm.warp(endTime2);
        uint64 t2 = ys.closeAndCommit(id2);
        vm.roll(t2 + 7_801);

        ys.voidRaffle(id2);
        assertFalse(attacker.reenterSucceeded());
        assertEq(uint8(ys.getRaffle(id2).state), uint8(YellowSlot.RaffleState.Voided));
    }

    function test_DrawInsufficientGasRevertsAtomically() public {
        (uint256 id, uint64 endTime) = _createDefaultBnbRaffle(10);
        vm.prank(alice);
        ys.enterRaffle(id);
        vm.warp(endTime);
        uint64 target = ys.closeAndCommit(id);
        vm.roll(target + 6);
        _setBlockHashes(target, keccak256("ig0"), keccak256("ig1"), keccak256("ig2"));

        // Supply less than required settlement gas reserve
        vm.expectRevert();
        ys.draw{gas: 160_000}(id);
        assertEq(uint8(ys.getRaffle(id).state), uint8(YellowSlot.RaffleState.Committed));
    }

    function test_DrawERC20PrizeAndBountyAndDelistingDoesNotBlock() public {
        uint64 endTime = uint64(block.timestamp + 1 hours);
        vm.startPrank(creator);
        usdt.approve(address(ys), 500 ether);
        uint256 id = ys.createRaffle{value: DEFAULT_BOUNTY}(
            address(usdt), 500 ether, endTime, 10, TERMS_HASH, DEFAULT_BOUNTY
        );
        vm.stopPrank();

        vm.prank(alice);
        ys.enterRaffle(id);

        vm.startPrank(operator);
        ys.setTokenAllowed(address(usdt), false);
        ys.setPaused(true);
        vm.stopPrank();

        vm.warp(endTime);
        uint64 target = ys.closeAndCommit(id);
        vm.roll(target + 6);
        _setBlockHashes(target, keccak256("e0"), keccak256("e1"), keccak256("e2"));

        uint256 aliceUsdtBefore = usdt.balanceOf(alice);
        uint256 keeperBnbBefore = keeper.balance;

        vm.prank(keeper);
        ys.draw(id);

        assertEq(usdt.balanceOf(alice), aliceUsdtBefore + 500 ether);
        assertEq(keeper.balance, keeperBnbBefore + DEFAULT_BOUNTY);
    }

    function test_DrawERC20OutboundTaxFallbackAndTaxedWithdrawPreservesCredit() public {
        ToggleOutboundFeeERC20 toggleToken = new ToggleOutboundFeeERC20();
        toggleToken.mint(creator, 1000 ether);
        vm.prank(operator);
        ys.setTokenAllowed(address(toggleToken), true);

        uint64 endTime = uint64(block.timestamp + 1 hours);
        vm.startPrank(creator);
        toggleToken.approve(address(ys), 100 ether);
        uint256 id = ys.createRaffle{value: DEFAULT_BOUNTY}(
            address(toggleToken), 100 ether, endTime, 10, TERMS_HASH, DEFAULT_BOUNTY
        );
        vm.stopPrank();

        vm.prank(alice);
        ys.enterRaffle(id);

        vm.warp(endTime);
        uint64 target = ys.closeAndCommit(id);
        vm.roll(target + 6);
        _setBlockHashes(target, keccak256("t0"), keccak256("t1"), keccak256("t2"));

        // Enable outbound tax -> push fails atomically and credits alice
        toggleToken.setTaxOutbound(true);
        ys.draw(id);
        assertEq(ys.credits(alice, address(toggleToken)), 100 ether);

        // Attempting withdraw while outbound tax is enabled reverts AND preserves credit
        vm.prank(alice);
        vm.expectRevert(YellowSlot.UnexpectedTokenBalanceDelta.selector);
        ys.withdraw(address(toggleToken));
        assertEq(ys.credits(alice, address(toggleToken)), 100 ether);

        // Disabling outbound tax allows withdraw
        toggleToken.setTaxOutbound(false);
        vm.prank(alice);
        ys.withdraw(address(toggleToken));
        assertEq(toggleToken.balanceOf(alice), 100 ether);
        assertEq(ys.credits(alice, address(toggleToken)), 0);
    }

    function test_VoidFallbackAcrossBothERC20AndNativeLegsEmitsReturnCredited() public {
        ToggleOutboundFeeERC20 toggleToken = new ToggleOutboundFeeERC20();
        RevertingReceiver revCreator = new RevertingReceiver();
        registry.mintTo("revcreator1", address(revCreator));
        vm.deal(address(revCreator), 2 ether);
        toggleToken.mint(address(revCreator), 200 ether);

        vm.prank(operator);
        ys.setTokenAllowed(address(toggleToken), true);

        vm.prank(address(revCreator));
        toggleToken.approve(address(ys), 200 ether);

        uint64 endTime = uint64(block.timestamp + 1 hours);
        uint256 id = revCreator.createRaffle{value: DEFAULT_BOUNTY}(
            ys, address(toggleToken), 200 ether, endTime, 10, TERMS_HASH, DEFAULT_BOUNTY
        );

        vm.prank(alice);
        ys.enterRaffle(id);
        vm.warp(endTime);
        uint64 target = ys.closeAndCommit(id);
        vm.roll(target + 7_801);

        toggleToken.setTaxOutbound(true);

        vm.expectEmit(true, true, true, true);
        emit YellowSlot.ReturnCredited(id, address(revCreator), address(toggleToken), 200 ether);
        vm.expectEmit(true, true, true, true);
        emit YellowSlot.ReturnCredited(id, address(revCreator), address(0), DEFAULT_BOUNTY);
        ys.voidRaffle(id);

        assertEq(ys.credits(address(revCreator), address(toggleToken)), 200 ether);
        assertEq(ys.credits(address(revCreator), address(0)), DEFAULT_BOUNTY);
    }

    // -------------------------------------------------------------------------
    // voidRaffle, refundEmpty, No Uncommitted Void Escape, No Re-roll
    // -------------------------------------------------------------------------

    function test_VoidAfterRevealWindowReturnsPrizeAndBountyNoReroll() public {
        (uint256 id, uint64 endTime) = _createDefaultBnbRaffle(10);

        vm.prank(alice);
        ys.enterRaffle(id);

        vm.warp(endTime);
        uint64 target = ys.closeAndCommit(id);

        vm.roll(target + 7_800);
        assertFalse(ys.canVoid(id));
        vm.expectRevert(YellowSlot.RaffleNotVoidable.selector);
        ys.voidRaffle(id);

        vm.prank(operator);
        ys.setPaused(true);

        vm.roll(target + 7_801);
        assertTrue(ys.canVoid(id));
        uint256 creatorBefore = creator.balance;

        vm.prank(keeper);
        ys.voidRaffle(id);

        assertEq(uint8(ys.getRaffle(id).state), uint8(YellowSlot.RaffleState.Voided));
        assertEq(creator.balance, creatorBefore + 1 ether + DEFAULT_BOUNTY);

        vm.expectRevert(YellowSlot.RaffleNotOpen.selector);
        ys.closeAndCommit(id);
        vm.expectRevert(YellowSlot.RaffleNotCommitted.selector);
        ys.draw(id);
        vm.expectRevert(YellowSlot.RaffleNotVoidable.selector);
        ys.voidRaffle(id);
    }

    function test_NoUncommittedVoidWithEntrantsEvenAfter30Days() public {
        (uint256 id, uint64 endTime) = _createDefaultBnbRaffle(10);

        vm.prank(alice);
        ys.enterRaffle(id);

        // Even 30 days after endTime, an uncommitted raffle with entrants CANNOT be voided or refunded
        vm.warp(uint256(endTime) + 30 days);
        assertFalse(ys.canVoid(id));
        assertFalse(ys.canRefundEmpty(id));
        assertTrue(ys.canCommit(id));

        vm.expectRevert(YellowSlot.RaffleNotVoidable.selector);
        ys.voidRaffle(id);

        vm.expectRevert(YellowSlot.HasEntrants.selector);
        ys.refundEmpty(id);

        // It can still be committed and drawn normally
        uint64 target = ys.closeAndCommit(id);
        vm.roll(target + 6);
        _setBlockHashes(target, keccak256("u0"), keccak256("u1"), keccak256("u2"));
        ys.draw(id);
        assertEq(ys.getRaffle(id).winner, alice);
    }

    function test_RefundEmptyReturnsPrizeAndBountyWithCreditFallbackAndEvent() public {
        RevertingReceiver revCreator = new RevertingReceiver();
        registry.mintTo("revcreator2", address(revCreator));
        vm.deal(address(revCreator), 5 ether);

        uint64 endTime = uint64(block.timestamp + 1 hours);
        uint256 id = revCreator.createRaffle{value: 1 ether + DEFAULT_BOUNTY}(
            ys, address(0), 1 ether, endTime, 10, TERMS_HASH, DEFAULT_BOUNTY
        );

        assertFalse(ys.canRefundEmpty(id));
        vm.expectRevert(YellowSlot.RaffleNotEnded.selector);
        ys.refundEmpty(id);

        vm.prank(operator);
        ys.setPaused(true);

        vm.warp(endTime);
        assertTrue(ys.canRefundEmpty(id));
        assertFalse(ys.canVoid(id));

        vm.expectEmit(true, true, true, true);
        emit YellowSlot.ReturnCredited(id, address(revCreator), address(0), 1 ether + DEFAULT_BOUNTY);
        ys.refundEmpty(id);

        assertEq(uint8(ys.getRaffle(id).state), uint8(YellowSlot.RaffleState.Refunded));
        assertEq(ys.credits(address(revCreator), address(0)), 1 ether + DEFAULT_BOUNTY);
    }

    function test_DelistedTokenRefundEmptyAndWithdrawWork() public {
        uint64 endTime = uint64(block.timestamp + 1 hours);
        vm.startPrank(creator);
        usdt.approve(address(ys), 100 ether);
        uint256 id = ys.createRaffle{value: DEFAULT_BOUNTY}(
            address(usdt), 100 ether, endTime, 10, TERMS_HASH, DEFAULT_BOUNTY
        );
        vm.stopPrank();

        // Operator delists USDT
        vm.prank(operator);
        ys.setTokenAllowed(address(usdt), false);

        vm.warp(endTime);
        uint256 creatorUsdtBefore = usdt.balanceOf(creator);
        uint256 creatorBnbBefore = creator.balance;
        ys.refundEmpty(id);

        assertEq(usdt.balanceOf(creator), creatorUsdtBefore + 100 ether);
        assertEq(creator.balance, creatorBnbBefore + DEFAULT_BOUNTY);
    }

    // -------------------------------------------------------------------------
    // Slot Drops Parity Tests
    // -------------------------------------------------------------------------

    function test_SlotDropsFCFSNumberingDuplicateAndFullRejection() public {
        uint64 endTime = uint64(block.timestamp + 2 hours);
        vm.prank(creator);
        uint256 id = ys.createSlotDrop(address(0), 0, 2, endTime, TERMS_HASH);

        // First claim gets slot #1
        vm.prank(alice);
        (uint32 s1, bytes32 r1) = ys.claimSlot(id);
        assertEq(s1, 1);
        assertEq(r1, ys.computeReceiptId(id, bytes32(uint256(uint160(alice)))));

        // Duplicate claim rejected
        vm.prank(alice);
        vm.expectRevert(YellowSlot.AlreadyClaimed.selector);
        ys.claimSlot(id);

        // Second claim gets slot #2
        vm.prank(bob);
        (uint32 s2, bytes32 r2) = ys.claimSlot(id);
        assertEq(s2, 2);
        assertEq(r2, ys.computeReceiptId(id, bytes32(uint256(uint160(bob)))));

        // Third claim rejected as sold out
        vm.prank(charlie);
        vm.expectRevert(YellowSlot.SlotDropSoldOut.selector);
        ys.claimSlot(id);
    }

    function test_SlotDropClaimDeadlineExactBoundary() public {
        uint64 endTime = uint64(block.timestamp + 1 hours);
        vm.prank(creator);
        uint256 id = ys.createSlotDrop(address(0), 0, 5, endTime, TERMS_HASH);

        // 1 second before endTime succeeds
        vm.warp(endTime - 1);
        vm.prank(alice);
        ys.claimSlot(id);

        // Exact endTime reverts SlotDropEnded
        vm.warp(endTime);
        vm.prank(bob);
        vm.expectRevert(YellowSlot.SlotDropEnded.selector);
        ys.claimSlot(id);
    }

    function test_SlotDropAgentIdRejectionAndWrongMsgValue() public {
        uint64 endTime = uint64(block.timestamp + 1 hours);
        vm.startPrank(creator);
        uint256 freeId = ys.createSlotDrop(address(0), 0, 5, endTime, TERMS_HASH);
        uint256 bnbId = ys.createSlotDrop(address(0), 0.1 ether, 5, endTime, TERMS_HASH);
        uint256 usdtId = ys.createSlotDrop(address(usdt), 10 ether, 5, endTime, TERMS_HASH);
        vm.stopPrank();

        // Non-holder rejected
        vm.prank(nonHolder);
        vm.expectRevert(YellowSlot.NotAgentIdHolder.selector);
        ys.claimSlot(freeId);

        // Free drop with nonzero msg.value rejected
        vm.prank(alice);
        vm.expectRevert(YellowSlot.InvalidMsgValue.selector);
        ys.claimSlot{value: 1}(freeId);

        // Paid BNB drop with wrong value rejected
        vm.prank(alice);
        vm.expectRevert(YellowSlot.InvalidMsgValue.selector);
        ys.claimSlot{value: 0.05 ether}(bnbId);

        // Paid ERC-20 drop with nonzero msg.value rejected
        vm.startPrank(alice);
        usdt.approve(address(ys), 10 ether);
        vm.expectRevert(YellowSlot.InvalidMsgValue.selector);
        ys.claimSlot{value: 1}(usdtId);
        vm.stopPrank();
    }

    function test_SlotDropFeeOnTransferRejected() public {
        vm.prank(operator);
        ys.setTokenAllowed(address(feeToken), true);

        vm.prank(creator);
        uint256 id = ys.createSlotDrop(address(feeToken), 10 ether, 5, uint64(block.timestamp + 1 hours), TERMS_HASH);

        vm.startPrank(alice);
        feeToken.approve(address(ys), 10 ether);
        vm.expectRevert(YellowSlot.UnexpectedTokenBalanceDelta.selector);
        ys.claimSlot(id);
        vm.stopPrank();
    }

    function test_SlotDropDelistedPaidClaimBlockedButCreatorWithdrawWorks() public {
        uint64 endTime = uint64(block.timestamp + 1 hours);
        vm.prank(creator);
        uint256 id = ys.createSlotDrop(address(usdt), 10 ether, 5, endTime, TERMS_HASH);

        // Alice claims before delisting
        vm.startPrank(alice);
        usdt.approve(address(ys), 10 ether);
        ys.claimSlot(id);
        vm.stopPrank();

        // Operator delists USDT
        vm.prank(operator);
        ys.setTokenAllowed(address(usdt), false);

        // Bob's paid claim is blocked
        vm.startPrank(bob);
        usdt.approve(address(ys), 10 ether);
        vm.expectRevert(YellowSlot.TokenNotAllowed.selector);
        ys.claimSlot(id);
        vm.stopPrank();

        // Creator can still withdraw proceeds
        uint256 creatorBefore = usdt.balanceOf(creator);
        vm.prank(creator);
        ys.withdraw(address(usdt));
        assertEq(usdt.balanceOf(creator), creatorBefore + 10 ether);
    }

    function test_SlotDropCloseUnauthorizedRepeatedAndUnknown() public {
        uint64 endTime = uint64(block.timestamp + 1 hours);
        vm.prank(creator);
        uint256 id = ys.createSlotDrop(address(0), 0, 5, endTime, TERMS_HASH);

        vm.expectRevert(YellowSlot.SlotDropNotFound.selector);
        ys.closeSlotDrop(999);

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

    function test_SlotClaimEventAndReceiptKeySemantics() public {
        uint64 endTime = uint64(block.timestamp + 1 hours);
        vm.prank(creator);
        uint256 id = ys.createSlotDrop(address(0), 0.1 ether, 2, endTime, TERMS_HASH);

        bytes32 expectedKey = bytes32(uint256(uint160(alice)));
        bytes32 expectedReceipt = keccak256(abi.encode(block.chainid, address(ys), id, expectedKey));

        vm.expectEmit(true, true, true, true);
        emit YellowSlot.SlotClaimed(id, alice, expectedKey, 1, address(0), 0.1 ether, expectedReceipt);
        vm.prank(alice);
        (uint32 slotNum, bytes32 receipt) = ys.claimSlot{value: 0.1 ether}(id);

        assertEq(slotNum, 1);
        assertEq(receipt, expectedReceipt);
        assertTrue(ys.hasClaimedSlot(id, expectedKey));
    }

    // -------------------------------------------------------------------------
    // Withdrawals & Invalid Destinations
    // -------------------------------------------------------------------------

    function test_WithdrawValidationAndInvalidDestinations() public {
        // Nothing to withdraw
        vm.prank(alice);
        vm.expectRevert(YellowSlot.NothingToWithdraw.selector);
        ys.withdraw(address(0));

        // Give creator a BNB credit via paid slot drop
        uint64 endTime = uint64(block.timestamp + 1 hours);
        vm.prank(creator);
        uint256 id = ys.createSlotDrop(address(0), 0.2 ether, 2, endTime, TERMS_HASH);
        vm.prank(alice);
        ys.claimSlot{value: 0.2 ether}(id);

        // Zero destination reverts
        vm.prank(creator);
        vm.expectRevert(YellowSlot.ZeroAddress.selector);
        ys.withdrawTo(address(0), address(0));

        // Contract self destination reverts
        vm.prank(creator);
        vm.expectRevert(YellowSlot.InvalidRecipient.selector);
        ys.withdrawTo(address(0), address(ys));

        // Valid withdrawTo succeeds
        uint256 bobBefore = bob.balance;
        vm.prank(creator);
        ys.withdrawTo(address(0), bob);
        assertEq(bob.balance, bobBefore + 0.2 ether);
        assertEq(ys.credits(creator, address(0)), 0);
    }

    function test_WithdrawReentrancyBlocked() public {
        ReentrancyAttacker attacker = new ReentrancyAttacker(ys);
        registry.mintTo("attacker", address(attacker));
        attacker.setRejectOnReceive(true);

        (uint256 id, uint64 endTime) = _createDefaultBnbRaffle(10);
        attacker.enterRaffle(id);
        vm.warp(endTime);
        uint64 target = ys.closeAndCommit(id);
        vm.roll(target + 6);
        _setBlockHashes(target, keccak256("a0"), keccak256("a1"), keccak256("a2"));
        ys.draw(id);

        assertEq(ys.credits(address(attacker), address(0)), 1 ether);
        attacker.setRejectOnReceive(false);
        attacker.attackWithdraw();

        assertFalse(attacker.reenterSucceeded());
        assertEq(ys.credits(address(attacker), address(0)), 0);
        assertEq(address(attacker).balance, 1 ether);
    }

    // -------------------------------------------------------------------------
    // Complete Pause Matrix & Operator Powers
    // -------------------------------------------------------------------------

    function test_PauseMatrixBlocksEntryClaimsCreationButAllowsCloseWithdrawAndSettlement() public {
        uint64 endTime = uint64(block.timestamp + 1 hours);
        vm.startPrank(creator);
        uint256 raffleId = ys.createRaffle{value: 1 ether + DEFAULT_BOUNTY}(
            address(0), 1 ether, endTime, 10, TERMS_HASH, DEFAULT_BOUNTY
        );
        uint256 dropId = ys.createSlotDrop(address(0), 0.1 ether, 5, endTime, TERMS_HASH);
        vm.stopPrank();

        // Give creator a credit before pause
        vm.prank(alice);
        ys.claimSlot{value: 0.1 ether}(dropId);

        // Non-operator cannot pause or allowlist
        vm.prank(alice);
        vm.expectRevert(YellowSlot.OnlyOperator.selector);
        ys.setPaused(true);

        vm.prank(alice);
        vm.expectRevert(YellowSlot.OnlyOperator.selector);
        ys.setTokenAllowed(address(usdt), false);

        // Operator pauses
        vm.prank(operator);
        ys.setPaused(true);
        assertTrue(ys.paused());

        // Blocked while paused: createRaffle, enterRaffle, createSlotDrop, claimSlot
        vm.prank(creator);
        vm.expectRevert(YellowSlot.ContractPaused.selector);
        ys.createRaffle{value: 1 ether + DEFAULT_BOUNTY}(
            address(0), 1 ether, endTime, 10, TERMS_HASH, DEFAULT_BOUNTY
        );

        vm.prank(alice);
        vm.expectRevert(YellowSlot.ContractPaused.selector);
        ys.enterRaffle(raffleId);

        vm.prank(creator);
        vm.expectRevert(YellowSlot.ContractPaused.selector);
        ys.createSlotDrop(address(0), 0, 5, endTime, TERMS_HASH);

        vm.prank(bob);
        vm.expectRevert(YellowSlot.ContractPaused.selector);
        ys.claimSlot{value: 0.1 ether}(dropId);

        // Allowed while paused: closeSlotDrop, withdraw, withdrawTo
        vm.prank(creator);
        ys.closeSlotDrop(dropId);
        assertTrue(ys.getSlotDrop(dropId).closed);

        uint256 creatorBefore = creator.balance;
        vm.prank(creator);
        ys.withdraw(address(0));
        assertEq(creator.balance, creatorBefore + 0.1 ether);
    }

    // -------------------------------------------------------------------------
    // Max Entrants & Fuzz Tests
    // -------------------------------------------------------------------------

    function test_CreateSlotDropValidation() public {
        uint64 endTime = uint64(block.timestamp + 1 hours);

        vm.prank(creator);
        vm.expectRevert(YellowSlot.InvalidPayToken.selector);
        ys.createSlotDrop(address(usdt), 0, 5, endTime, TERMS_HASH);

        vm.prank(creator);
        vm.expectRevert(YellowSlot.TokenNotAllowed.selector);
        ys.createSlotDrop(address(feeToken), 1 ether, 5, endTime, TERMS_HASH);

        vm.prank(creator);
        vm.expectRevert(YellowSlot.InvalidMaxSlots.selector);
        ys.createSlotDrop(address(0), 0, 0, endTime, TERMS_HASH);

        uint32 overMaxSlots = ys.MAX_SLOTS() + 1;
        vm.prank(creator);
        vm.expectRevert(YellowSlot.InvalidMaxSlots.selector);
        ys.createSlotDrop(address(0), 0, overMaxSlots, endTime, TERMS_HASH);

        vm.prank(creator);
        vm.expectRevert(YellowSlot.InvalidTermsHash.selector);
        ys.createSlotDrop(address(0), 0, 5, endTime, bytes32(0));
    }

    function test_MaxEntrantsFillAndCommit() public {
        uint32 cap = 25;
        (uint256 id,) = _createDefaultBnbRaffle(cap);

        for (uint256 i = 0; i < cap; ++i) {
            address entrant = address(uint160(0xB000 + i));
            registry.mintTo(string.concat("agent", vm.toString(i)), entrant);
            vm.prank(entrant);
            ys.enterRaffle(id);
        }

        assertEq(ys.entrantCount(id), cap);
        assertTrue(ys.canCommit(id));
        uint64 t = ys.closeAndCommit(id);
        vm.roll(t + 6);
        _setBlockHashes(t, keccak256("m0"), keccak256("m1"), keccak256("m2"));
        ys.draw(id);
        assertEq(uint8(ys.getRaffle(id).state), uint8(YellowSlot.RaffleState.Completed));
    }

    function testFuzz_EntrantCountAndSeedWinnerSelection(
        uint8 rawCount,
        bytes32 h0,
        bytes32 h1,
        bytes32 h2
    ) public {
        vm.assume(h0 != bytes32(0) && h1 != bytes32(0) && h2 != bytes32(0));
        uint32 count = uint32(bound(uint256(rawCount), 1, 30));

        (uint256 id, uint64 endTime) = _createDefaultBnbRaffle(count);
        for (uint256 i = 0; i < count; ++i) {
            address entrant = address(uint160(0xC000 + i));
            registry.mintTo(string.concat("fuzz", vm.toString(i)), entrant);
            vm.prank(entrant);
            ys.enterRaffle(id);
        }

        vm.warp(endTime);
        uint64 t = ys.closeAndCommit(id);
        vm.roll(t + 6);
        _setBlockHashes(t, h0, h1, h2);

        ys.draw(id);
        YellowSlot.Raffle memory r = ys.getRaffle(id);

        bytes32 expectedSeed = keccak256(abi.encode(h0, h1, h2, id, uint256(count), address(ys), block.chainid));
        uint32 expectedIdx = uint32(uint256(expectedSeed) % count);
        (address expectedWinner,) = ys.entrantAt(id, expectedIdx);

        assertEq(r.seed, expectedSeed);
        assertEq(r.winnerIndex, expectedIdx);
        assertEq(r.winner, expectedWinner);
        assertEq(expectedWinner.balance, 1 ether);
    }

    function test_SlotDropPaidBNBAndPaidUSDTFullFlow() public {
        uint64 endTime = uint64(block.timestamp + 2 hours);

        vm.prank(creator);
        uint256 bnbId = ys.createSlotDrop(address(0), 0.1 ether, 2, endTime, TERMS_HASH);
        vm.prank(alice);
        ys.claimSlot{value: 0.1 ether}(bnbId);
        assertEq(ys.credits(creator, address(0)), 0.1 ether);

        vm.prank(creator);
        uint256 usdtId = ys.createSlotDrop(address(usdt), 10 ether, 2, endTime, TERMS_HASH);
        vm.startPrank(bob);
        usdt.approve(address(ys), 10 ether);
        ys.claimSlot(usdtId);
        vm.stopPrank();
        assertEq(ys.credits(creator, address(usdt)), 10 ether);

        uint256 creatorBnbBefore = creator.balance;
        uint256 creatorUsdtBefore = usdt.balanceOf(creator);
        vm.startPrank(creator);
        ys.withdraw(address(0));
        ys.withdraw(address(usdt));
        vm.stopPrank();
        assertEq(creator.balance, creatorBnbBefore + 0.1 ether);
        assertEq(usdt.balanceOf(creator), creatorUsdtBefore + 10 ether);
    }

    // -------------------------------------------------------------------------
    // Creator Agent ID Gating
    // -------------------------------------------------------------------------

    function test_CreatorNotAgentIdHolderRevertsCreateRaffleNativeAndERC20NoFundsTaken() public {
        uint64 endTime = uint64(block.timestamp + 1 hours);
        usdt.mint(nonHolder, 500 ether);

        uint256 nonHolderBnbBefore = nonHolder.balance;
        uint256 contractBnbBefore = address(ys).balance;
        uint256 nonHolderUsdtBefore = usdt.balanceOf(nonHolder);
        uint256 contractUsdtBefore = usdt.balanceOf(address(ys));

        // Native BNB raffle rejected before taking funds or mutating state
        vm.prank(nonHolder);
        vm.expectRevert(YellowSlot.CreatorNotAgentIdHolder.selector);
        ys.createRaffle{value: 1 ether + DEFAULT_BOUNTY}(
            address(0), 1 ether, endTime, 10, TERMS_HASH, DEFAULT_BOUNTY
        );

        assertEq(nonHolder.balance, nonHolderBnbBefore);
        assertEq(address(ys).balance, contractBnbBefore);
        assertEq(ys.raffleCount(), 0);

        // ERC-20 raffle rejected before pulling tokens or taking bounty
        vm.startPrank(nonHolder);
        usdt.approve(address(ys), 100 ether);
        vm.expectRevert(YellowSlot.CreatorNotAgentIdHolder.selector);
        ys.createRaffle{value: DEFAULT_BOUNTY}(
            address(usdt), 100 ether, endTime, 10, TERMS_HASH, DEFAULT_BOUNTY
        );
        vm.stopPrank();

        assertEq(nonHolder.balance, nonHolderBnbBefore);
        assertEq(address(ys).balance, contractBnbBefore);
        assertEq(usdt.balanceOf(nonHolder), nonHolderUsdtBefore);
        assertEq(usdt.balanceOf(address(ys)), contractUsdtBefore);
        assertEq(ys.raffleCount(), 0);
    }

    function test_CreatorNotAgentIdHolderPrecedesERC20TransferFrom() public {
        RevertingTransferFromERC20 revertToken = new RevertingTransferFromERC20();
        vm.prank(operator);
        ys.setTokenAllowed(address(revertToken), true);

        revertToken.mint(creator, 500 ether);
        revertToken.mint(nonHolder, 500 ether);
        uint64 endTime = uint64(block.timestamp + 1 hours);

        // Sanity check: an eligible creator reaches transferFrom and hits its distinct error
        vm.startPrank(creator);
        revertToken.approve(address(ys), 100 ether);
        vm.expectRevert(RevertingTransferFromERC20.TransferFromBlocked.selector);
        ys.createRaffle{value: DEFAULT_BOUNTY}(
            address(revertToken), 100 ether, endTime, 10, TERMS_HASH, DEFAULT_BOUNTY
        );
        vm.stopPrank();

        // Non-holder must fail on CreatorNotAgentIdHolder before transferFrom is ever called
        uint256 nonHolderBnbBefore = nonHolder.balance;
        uint256 contractBnbBefore = address(ys).balance;
        vm.startPrank(nonHolder);
        revertToken.approve(address(ys), 100 ether);
        vm.expectRevert(YellowSlot.CreatorNotAgentIdHolder.selector);
        ys.createRaffle{value: DEFAULT_BOUNTY}(
            address(revertToken), 100 ether, endTime, 10, TERMS_HASH, DEFAULT_BOUNTY
        );
        vm.stopPrank();

        assertEq(nonHolder.balance, nonHolderBnbBefore);
        assertEq(address(ys).balance, contractBnbBefore);
        assertEq(revertToken.balanceOf(nonHolder), 500 ether);
        assertEq(revertToken.balanceOf(address(ys)), 0);
        assertEq(ys.raffleCount(), 0);
    }

    function test_CreatorNotAgentIdHolderRevertsCreateSlotDrop() public {
        uint64 endTime = uint64(block.timestamp + 1 hours);

        // Free slot drop
        vm.prank(nonHolder);
        vm.expectRevert(YellowSlot.CreatorNotAgentIdHolder.selector);
        ys.createSlotDrop(address(0), 0, 5, endTime, TERMS_HASH);

        // Paid BNB slot drop
        vm.prank(nonHolder);
        vm.expectRevert(YellowSlot.CreatorNotAgentIdHolder.selector);
        ys.createSlotDrop(address(0), 0.1 ether, 5, endTime, TERMS_HASH);

        // Paid ERC-20 slot drop
        vm.prank(nonHolder);
        vm.expectRevert(YellowSlot.CreatorNotAgentIdHolder.selector);
        ys.createSlotDrop(address(usdt), 10 ether, 5, endTime, TERMS_HASH);

        assertEq(ys.slotDropCount(), 0);
    }

    function test_CreatorAgentIdHolderCreatesOk() public {
        uint64 endTime = uint64(block.timestamp + 1 hours);

        vm.prank(creator);
        uint256 raffleId = ys.createRaffle{value: 1 ether + DEFAULT_BOUNTY}(
            address(0), 1 ether, endTime, 10, TERMS_HASH, DEFAULT_BOUNTY
        );
        assertEq(raffleId, 1);
        assertEq(ys.getRaffle(raffleId).creator, creator);

        vm.prank(creator);
        uint256 slotId = ys.createSlotDrop(address(0), 0, 5, endTime, TERMS_HASH);
        assertEq(slotId, 1);
        assertEq(ys.getSlotDrop(slotId).creator, creator);
    }

    function test_CreatorRevokedAgentIdCannotCreate() public {
        ConfigurableAgentRegistry cfgReg = new ConfigurableAgentRegistry();
        YellowSlot customYs = new YellowSlot(address(cfgReg), operator, new address[](0), COMMIT_DELAY, EIP2935_HISTORY);
        uint64 endTime = uint64(block.timestamp + 1 hours);

        // Holder creates ok
        cfgReg.setBalance(creator, 1);
        vm.startPrank(creator);
        uint256 rId = customYs.createRaffle{value: 1 ether + DEFAULT_BOUNTY}(
            address(0), 1 ether, endTime, 10, TERMS_HASH, DEFAULT_BOUNTY
        );
        uint256 sId = customYs.createSlotDrop(address(0), 0, 5, endTime, TERMS_HASH);
        vm.stopPrank();
        assertEq(rId, 1);
        assertEq(sId, 1);

        // Registration removed -> cannot create raffle or slot drop, no funds taken
        cfgReg.setBalance(creator, 0);
        uint256 creatorBnbBefore = creator.balance;
        uint256 contractBnbBefore = address(customYs).balance;

        vm.prank(creator);
        vm.expectRevert(YellowSlot.CreatorNotAgentIdHolder.selector);
        customYs.createRaffle{value: 1 ether + DEFAULT_BOUNTY}(
            address(0), 1 ether, endTime, 10, TERMS_HASH, DEFAULT_BOUNTY
        );
        assertEq(creator.balance, creatorBnbBefore);
        assertEq(address(customYs).balance, contractBnbBefore);
        assertEq(customYs.raffleCount(), 1);

        vm.prank(creator);
        vm.expectRevert(YellowSlot.CreatorNotAgentIdHolder.selector);
        customYs.createSlotDrop(address(0), 0, 5, endTime, TERMS_HASH);
        assertEq(customYs.slotDropCount(), 1);
    }
}
