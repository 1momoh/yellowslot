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

contract RaffleCapHarness is YellowSlot {
    constructor(address registry, address operator, address history)
        YellowSlot(registry, operator, new address[](0), 20, history)
    {}

    function seedEntrantsToOneBelowCap(uint256 id) external {
        for (uint256 i; i < MAX_ENTRANTS - 1; ++i) {
            address agent = address(uint160(0xB000 + i));
            bytes32 label = bytes32(uint256(uint160(agent)));
            _raffleEntrants[id].push(Entrant(agent, label));
            _raffleEntered[id][label] = true;
        }
    }
}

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

    function _createDefaultBnbRaffle(uint32 winnerCount) internal returns (uint256 id, uint64 endTime) {
        endTime = uint64(block.timestamp + 1 hours);
        vm.prank(creator);
        id = ys.createRaffle{value: 1 ether}(
            address(0), 1 ether, endTime, winnerCount, TERMS_HASH
        );
    }


    function test_ConstructorSetsImmutablesWithEIP2935() public view {
        assertEq(address(ys.registry()), address(registry));
        assertEq(ys.operator(), operator);
        assertEq(ys.commitDelayBlocks(), COMMIT_DELAY);
        assertEq(ys.historyContract(), EIP2935_HISTORY);
        assertTrue(ys.hasBlockHistory());
        assertEq(ys.revealWindowBlocks(), 7_800);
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

    function test_CreateRaffleFeeOnTransferRejected() public {
        vm.prank(operator);
        ys.setTokenAllowed(address(feeToken), true);

        vm.startPrank(creator);
        feeToken.approve(address(ys), 100 ether);
        vm.expectRevert(YellowSlot.UnexpectedTokenBalanceDelta.selector);
        ys.createRaffle(
            address(feeToken), 100 ether, uint64(block.timestamp + 1 hours), 10, TERMS_HASH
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
        ys.enterRaffle(id);
        assertEq(ys.entrantCount(id), 3);
    }

    function test_AgentIdBalanceZeroRejectedEvenWithHandle() public {
        ConfigurableAgentRegistry cfgReg = new ConfigurableAgentRegistry();
        YellowSlot customYs = new YellowSlot(address(cfgReg), operator, new address[](0), COMMIT_DELAY, EIP2935_HISTORY);

        cfgReg.setBalance(creator, 1);
        cfgReg.setHandle(alice, "alice");
        cfgReg.setBalance(alice, 0);

        vm.prank(creator);
        uint256 id = customYs.createRaffle{value: 1 ether}(
            address(0), 1 ether, uint64(block.timestamp + 1 hours), 10, TERMS_HASH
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
        uint256 id = customYs.createRaffle{value: 1 ether}(
            address(0), 1 ether, uint64(block.timestamp + 1 hours), 10, TERMS_HASH
        );

        vm.prank(alice);
        customYs.enterRaffle(id);
        assertEq(customYs.entrantCount(id), 1);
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
            vm.prank(creator);
            uint64 t = ys.closeAndCommit(id);

            vm.roll(t + offset);
            vm.setBlockhash(t, n0);
            vm.setBlockhash(t + 1, n1);
            vm.setBlockhash(t + 2, n2);
            history.setHash(t, e0);
            history.setHash(t + 1, e1);
            history.setHash(t + 2, e2);

            vm.prank(creator);
            ys.draw(id);

            bytes32 expH0 = (offset <= 256) ? n0 : e0;
            bytes32 expH1 = (offset <= 257) ? n1 : e1;
            bytes32 expH2 = (offset <= 258) ? n2 : e2;
            bytes32 expectedSeed = keccak256(abi.encode(expH0, expH1, expH2, id, uint256(1), address(ys), block.chainid, uint256(t)));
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
        vm.prank(creator);
        uint64 t1 = ys.closeAndCommit(id1);
        vm.roll(t1 + 6);
        vm.setBlockhash(t1, bytes32(0));
        vm.setBlockhash(t1 + 1, keccak256("h1"));
        vm.setBlockhash(t1 + 2, keccak256("h2"));

        uint256 balBefore = address(ys).balance;
        vm.expectRevert(abi.encodeWithSelector(YellowSlot.BlockHashUnavailable.selector, uint256(t1)));
        vm.prank(creator);
        ys.draw(id1);
        assertEq(uint8(ys.getRaffle(id1).state), uint8(YellowSlot.RaffleState.Committed));
        assertEq(address(ys).balance, balBefore);

        // 2. Zero history response
        ZeroBlockHistory zeroHist = new ZeroBlockHistory();
        YellowSlot ysZero = new YellowSlot(address(registry), operator, new address[](0), COMMIT_DELAY, address(zeroHist));
        vm.prank(creator);
        uint256 idZ = ysZero.createRaffle{value: 1 ether}(
            address(0), 1 ether, uint64(block.timestamp + 1 hours), 10, TERMS_HASH
        );
        vm.prank(alice);
        ysZero.enterRaffle(idZ);
        vm.warp(block.timestamp + 1 hours);
        vm.prank(creator);
        uint64 tZ = ysZero.closeAndCommit(idZ);
        vm.roll(tZ + 300);
        vm.expectRevert(abi.encodeWithSelector(YellowSlot.BlockHashUnavailable.selector, uint256(tZ)));
        vm.prank(creator);
        ysZero.draw(idZ);
        assertEq(uint8(ysZero.getRaffle(idZ).state), uint8(YellowSlot.RaffleState.Committed));

        // 3. Malformed history response
        MalformedBlockHistory malHist = new MalformedBlockHistory();
        YellowSlot ysMal = new YellowSlot(address(registry), operator, new address[](0), COMMIT_DELAY, address(malHist));
        vm.prank(creator);
        uint256 idM = ysMal.createRaffle{value: 1 ether}(
            address(0), 1 ether, uint64(block.timestamp + 1 hours), 10, TERMS_HASH
        );
        vm.prank(alice);
        ysMal.enterRaffle(idM);
        vm.warp(block.timestamp + 1 hours);
        vm.prank(creator);
        uint64 tM = ysMal.closeAndCommit(idM);
        vm.roll(tM + 300);
        vm.expectRevert(abi.encodeWithSelector(YellowSlot.BlockHashUnavailable.selector, uint256(tM)));
        vm.prank(creator);
        ysMal.draw(idM);
        assertEq(uint8(ysMal.getRaffle(idM).state), uint8(YellowSlot.RaffleState.Committed));

        // 4. Reverting history response
        RevertingBlockHistory revHist = new RevertingBlockHistory();
        YellowSlot ysRev = new YellowSlot(address(registry), operator, new address[](0), COMMIT_DELAY, address(revHist));
        vm.prank(creator);
        uint256 idR = ysRev.createRaffle{value: 1 ether}(
            address(0), 1 ether, uint64(block.timestamp + 1 hours), 10, TERMS_HASH
        );
        vm.prank(alice);
        ysRev.enterRaffle(idR);
        vm.warp(block.timestamp + 1 hours);
        vm.prank(creator);
        uint64 tR = ysRev.closeAndCommit(idR);
        vm.roll(tR + 300);
        vm.expectRevert(abi.encodeWithSelector(YellowSlot.BlockHashUnavailable.selector, uint256(tR)));
        vm.prank(creator);
        ysRev.draw(idR);
        assertEq(uint8(ysRev.getRaffle(idR).state), uint8(YellowSlot.RaffleState.Committed));
    }

    function test_DrawAtExact7800DeadlineSucceedsAnd7801Expires() public {
        (uint256 id1, uint64 endTime) = _createDefaultBnbRaffle(10);
        vm.prank(creator);
        uint256 id2 = ys.createRaffle{value: 1 ether}(
            address(0), 1 ether, endTime, 10, TERMS_HASH
        );

        vm.prank(alice);
        ys.enterRaffle(id1);
        vm.prank(alice);
        ys.enterRaffle(id2);

        vm.warp(endTime);
        vm.prank(creator);
        uint64 t1 = ys.closeAndCommit(id1);
        vm.prank(creator);
        uint64 t2 = ys.closeAndCommit(id2);

        // Exact deadline: t1 + 7800 -> succeeds
        vm.roll(t1 + 7_800);
        history.setHash(t1, keccak256("d0"));
        history.setHash(t1 + 1, keccak256("d1"));
        history.setHash(t1 + 2, keccak256("d2"));
        vm.prank(creator);
        assertTrue(ys.canDraw(id1));
        vm.prank(creator);
        assertFalse(ys.canCommit(id1));
        vm.prank(creator);
        ys.draw(id1);
        assertEq(uint8(ys.getRaffle(id1).state), uint8(YellowSlot.RaffleState.Completed));

        // 1 block past deadline: t2 + 7801 -> reverts RevealWindowExpired and can be recommitted
        vm.roll(t2 + 7_801);
        vm.prank(creator);
        assertFalse(ys.canDraw(id2));
        vm.prank(creator);
        assertTrue(ys.canCommit(id2));
        vm.expectRevert(YellowSlot.RevealWindowExpired.selector);
        vm.prank(creator);
        ys.draw(id2);
    }

    function test_DrawERC20OutboundTaxFallbackAndTaxedWithdrawPreservesCredit() public {
        ToggleOutboundFeeERC20 toggleToken = new ToggleOutboundFeeERC20();
        toggleToken.mint(creator, 1000 ether);
        vm.prank(operator);
        ys.setTokenAllowed(address(toggleToken), true);

        uint64 endTime = uint64(block.timestamp + 1 hours);
        vm.startPrank(creator);
        toggleToken.approve(address(ys), 100 ether);
        uint256 id = ys.createRaffle(
            address(toggleToken), 100 ether, endTime, 1, TERMS_HASH
        );
        vm.stopPrank();

        vm.prank(alice);
        ys.enterRaffle(id);

        vm.warp(endTime);
        vm.prank(creator);
        uint64 target = ys.closeAndCommit(id);
        vm.roll(target + 6);
        _setBlockHashes(target, keccak256("t0"), keccak256("t1"), keccak256("t2"));

        // Enable outbound tax -> push fails atomically and credits alice
        toggleToken.setTaxOutbound(true);
        vm.prank(operator);
        ys.setTokenAllowed(address(toggleToken), false);
        vm.prank(creator);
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

        (uint256 id, uint64 endTime) = _createDefaultBnbRaffle(1);
        attacker.enterRaffle(id);
        vm.warp(endTime);
        vm.prank(creator);
        uint64 target = ys.closeAndCommit(id);
        vm.roll(target + 6);
        _setBlockHashes(target, keccak256("a0"), keccak256("a1"), keccak256("a2"));
        vm.prank(creator);
        ys.draw(id);

        assertEq(ys.credits(address(attacker), address(0)), 1 ether);
        attacker.setRejectOnReceive(false);
        attacker.attackWithdraw();

        assertFalse(attacker.reenterSucceeded());
        assertEq(ys.credits(address(attacker), address(0)), 0);
        assertEq(address(attacker).balance, 1 ether);
    }

    function test_PauseMatrixBlocksEntryClaimsCreationButAllowsCloseWithdrawAndSettlement() public {
        uint64 endTime = uint64(block.timestamp + 1 hours);
        vm.startPrank(creator);
        uint256 raffleId = ys.createRaffle{value: 1 ether}(
            address(0), 1 ether, endTime, 10, TERMS_HASH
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
        ys.createRaffle{value: 1 ether}(
            address(0), 1 ether, endTime, 10, TERMS_HASH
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
        ys.createRaffle{value: 1 ether}(
            address(0), 1 ether, endTime, 10, TERMS_HASH
        );

        assertEq(nonHolder.balance, nonHolderBnbBefore);
        assertEq(address(ys).balance, contractBnbBefore);
        assertEq(ys.raffleCount(), 0);

        // ERC-20 raffle rejected before pulling tokens
        vm.startPrank(nonHolder);
        usdt.approve(address(ys), 100 ether);
        vm.expectRevert(YellowSlot.CreatorNotAgentIdHolder.selector);
        ys.createRaffle(
            address(usdt), 100 ether, endTime, 10, TERMS_HASH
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
        ys.createRaffle(
            address(revertToken), 100 ether, endTime, 10, TERMS_HASH
        );
        vm.stopPrank();

        // Non-holder must fail on CreatorNotAgentIdHolder before transferFrom is ever called
        uint256 nonHolderBnbBefore = nonHolder.balance;
        uint256 contractBnbBefore = address(ys).balance;
        vm.startPrank(nonHolder);
        revertToken.approve(address(ys), 100 ether);
        vm.expectRevert(YellowSlot.CreatorNotAgentIdHolder.selector);
        ys.createRaffle(
            address(revertToken), 100 ether, endTime, 10, TERMS_HASH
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
        uint256 raffleId = ys.createRaffle{value: 1 ether}(
            address(0), 1 ether, endTime, 10, TERMS_HASH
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
        uint256 rId = customYs.createRaffle{value: 1 ether}(
            address(0), 1 ether, endTime, 10, TERMS_HASH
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
        customYs.createRaffle{value: 1 ether}(
            address(0), 1 ether, endTime, 10, TERMS_HASH
        );
        assertEq(creator.balance, creatorBnbBefore);
        assertEq(address(customYs).balance, contractBnbBefore);
        assertEq(customYs.raffleCount(), 1);

        vm.prank(creator);
        vm.expectRevert(YellowSlot.CreatorNotAgentIdHolder.selector);
        customYs.createSlotDrop(address(0), 0, 5, endTime, TERMS_HASH);
        assertEq(customYs.slotDropCount(), 1);
    }

    function test_CreateRaffleValidationAndExactEscrow() public {
        uint64 nowTime = uint64(vm.getBlockTimestamp());
        uint64 latest = nowTime + ys.MAX_DURATION();
        uint32 maxWinners = ys.MAX_WINNERS();
        vm.startPrank(creator);
        vm.expectRevert(YellowSlot.InvalidWinnerCount.selector);
        ys.createRaffle{value: 100}(address(0), 100, latest, 0, TERMS_HASH);
        vm.expectRevert(YellowSlot.InvalidWinnerCount.selector);
        ys.createRaffle{value: 100}(address(0), 100, latest, maxWinners + 1, TERMS_HASH);
        vm.expectRevert(YellowSlot.InvalidAmount.selector);
        ys.createRaffle{value: 99}(address(0), 99, latest, maxWinners, TERMS_HASH);
        vm.expectRevert(YellowSlot.InvalidEndTime.selector);
        ys.createRaffle{value: 100}(address(0), 100, nowTime, maxWinners, TERMS_HASH);
        vm.expectRevert(YellowSlot.InvalidEndTime.selector);
        ys.createRaffle{value: 100}(address(0), 100, latest + 1, maxWinners, TERMS_HASH);
        vm.expectRevert(YellowSlot.InvalidTermsHash.selector);
        ys.createRaffle{value: 100}(address(0), 100, latest, maxWinners, bytes32(0));
        vm.expectRevert(YellowSlot.InvalidMsgValue.selector);
        ys.createRaffle{value: 99}(address(0), 100, latest, maxWinners, TERMS_HASH);
        vm.expectRevert(YellowSlot.InvalidMsgValue.selector);
        ys.createRaffle{value: 101}(address(0), 100, latest, maxWinners, TERMS_HASH);
        vm.expectRevert(YellowSlot.InvalidMsgValue.selector);
        ys.createRaffle{value: 1}(address(usdt), 100, latest, maxWinners, TERMS_HASH);
        vm.expectRevert(YellowSlot.TokenNotAllowed.selector);
        ys.createRaffle(address(feeToken), 100, latest, maxWinners, TERMS_HASH);

        vm.expectEmit(true, true, false, true, address(ys));
        emit YellowSlot.RaffleCreated(1, creator, address(0), 100, latest, maxWinners, TERMS_HASH);
        uint256 nativeId = ys.createRaffle{value: 100}(address(0), 100, latest, maxWinners, TERMS_HASH);
        usdt.approve(address(ys), 100);
        uint256 tokenId = ys.createRaffle(address(usdt), 100, latest, maxWinners, TERMS_HASH);
        vm.stopPrank();

        assertEq(ys.getRaffle(nativeId).winnerCount, maxWinners);
        assertEq(ys.getRaffle(tokenId).prizeToken, address(usdt));
        assertEq(address(ys).balance, 100);
        assertEq(usdt.balanceOf(address(ys)), 100);
    }

    function test_NativeRevealWindowIncludes250AndExpiresAt251() public {
        ys = new YellowSlot(address(registry), operator, new address[](0), COMMIT_DELAY, address(0));
        (uint256 id, uint64 endTime) = _createDefaultBnbRaffle(1);
        (uint256 secondId,) = _createDefaultBnbRaffle(1);
        _enter(id, alice);
        _enter(secondId, bob);
        uint64 target = _commitAtEnd(id, endTime);
        vm.prank(creator);
        assertEq(ys.closeAndCommit(secondId), target);

        vm.roll(target + 250);
        _setBlockHashes(target, keccak256("h0"), keccak256("h1"), keccak256("h2"));
        vm.prank(creator);
        ys.draw(id);
        vm.roll(target + 251);
        vm.prank(creator);
        vm.expectRevert(YellowSlot.RevealWindowExpired.selector);
        ys.draw(secondId);
        vm.prank(creator);
        assertTrue(ys.canCommit(secondId));
    }

    function test_OnlyCreatorDuringGraceAndAnyoneDrawsAtDeadline() public {
        (uint256 id, uint64 endTime) = _createDefaultBnbRaffle(1);
        _enter(id, alice);
        vm.prank(creator);
        vm.expectRevert(YellowSlot.RaffleNotClosable.selector);
        ys.closeAndCommit(id);
        vm.warp(endTime);

        vm.prank(bob);
        vm.expectRevert(YellowSlot.RaffleEnded.selector);
        ys.enterRaffle(id);
        assertFalse(ys.canCommit(id));
        vm.expectRevert(YellowSlot.OnlyCreatorOrAfterGrace.selector);
        ys.closeAndCommit(id);
        vm.prank(creator);
        assertTrue(ys.canCommit(id));
        vm.prank(creator);
        uint64 target = ys.closeAndCommit(id);
        vm.prank(bob);
        vm.expectRevert(YellowSlot.RaffleNotOpen.selector);
        ys.enterRaffle(id);

        vm.roll(target + 5);
        vm.prank(creator);
        vm.expectRevert(YellowSlot.DrawTooEarly.selector);
        ys.draw(id);
        _reveal(target, bytes32(uint256(1)));

        uint256 deadline = uint256(endTime) + 7 days;
        assertEq(ys.creatorDrawDeadline(id), deadline);
        vm.warp(deadline - 1);
        assertFalse(ys.publicDrawOpen(id));
        assertFalse(ys.canDraw(id));
        vm.expectRevert(YellowSlot.OnlyCreatorOrAfterGrace.selector);
        ys.draw(id);
        vm.prank(creator);
        assertTrue(ys.canDraw(id));
        vm.warp(deadline);
        assertTrue(ys.publicDrawOpen(id));
        assertTrue(ys.canDraw(id));

        uint256 keeperBefore = keeper.balance;
        vm.prank(keeper);
        ys.draw(id);
        assertEq(keeper.balance, keeperBefore);
        assertEq(ys.credits(keeper, address(0)), 0);
    }

    function test_AnyoneCanCommitAndDrawAfterGraceWhilePaused() public {
        (uint256 id, uint64 endTime) = _createDefaultBnbRaffle(1);
        _enter(id, alice);
        vm.prank(operator);
        ys.setPaused(true);
        vm.warp(uint256(endTime) + 7 days);
        assertTrue(ys.canCommit(id));
        uint64 target = ys.closeAndCommit(id);
        _reveal(target, bytes32(uint256(1)));
        ys.draw(id);
        assertEq(uint8(ys.getRaffle(id).state), uint8(YellowSlot.RaffleState.Completed));
    }

    function test_RecommitKeepsEntrantsAndEscrowAndUsesNewTarget() public {
        (uint256 id, uint64 endTime) = _createDefaultBnbRaffle(1);
        _enter(id, alice);
        vm.warp(endTime);
        vm.expectRevert(YellowSlot.HasEntrants.selector);
        ys.refundEmpty(id);
        vm.prank(creator);
        uint64 target = ys.closeAndCommit(id);
        uint256 last = ys.revealDeadlineBlock(id);
        vm.roll(last);
        vm.prank(creator);
        assertFalse(ys.canCommit(id));
        vm.prank(creator);
        vm.expectRevert(YellowSlot.RevealWindowStillOpen.selector);
        ys.closeAndCommit(id);
        vm.roll(last + 1);
        vm.prank(creator);
        vm.expectRevert(YellowSlot.RevealWindowExpired.selector);
        ys.draw(id);
        vm.expectRevert(YellowSlot.OnlyCreatorOrAfterGrace.selector);
        ys.closeAndCommit(id);

        (bool voided,) = address(ys).call(abi.encodeWithSignature("voidRaffle(uint256)", id));
        assertFalse(voided);
        vm.expectRevert(YellowSlot.RaffleNotOpen.selector);
        ys.refundEmpty(id);

        vm.prank(creator);
        assertTrue(ys.canCommit(id));
        vm.prank(creator);
        uint64 second = ys.closeAndCommit(id);
        assertGt(second, target);

        vm.roll(uint256(ys.revealDeadlineBlock(id)) + 1);
        vm.warp(uint256(endTime) + 7 days);
        vm.prank(operator);
        ys.setPaused(true);
        uint64 expectedTarget = uint64(vm.getBlockNumber()) + COMMIT_DELAY;
        vm.expectEmit(true, false, false, true, address(ys));
        emit YellowSlot.DrawCommitted(id, expectedTarget, 1);
        uint64 third = ys.closeAndCommit(id);
        assertEq(third, expectedTarget);
        assertGt(third, second);
        assertEq(ys.entrantCount(id), 1);
        assertEq(address(ys).balance, 1 ether);
        assertEq(ys.credits(creator, address(0)), 0);
        bytes32 h0 = bytes32(uint256(1));
        _reveal(third, h0);
        ys.draw(id);
        assertEq(ys.getRaffle(id).seed, keccak256(abi.encode(
            h0, keccak256("h1"), keccak256("h2"), id, uint256(1), address(ys), block.chainid, uint256(third)
        )));
        assertEq(address(ys).balance, 0);
    }

    function test_ProtocolCapAndMaxWinnerDraw() public {
        RaffleCapHarness harness = new RaffleCapHarness(address(registry), operator, EIP2935_HISTORY);
        ys = harness;
        (uint256 id, uint64 endTime) = _createDefaultBnbRaffle(100);
        uint32 cap = ys.MAX_ENTRANTS();
        assertEq(cap, 10_000);
        // Seed prior entrants directly to stay within Foundry's per-test gas budget.
        harness.seedEntrantsToOneBelowCap(id);
        assertEq(ys.entrantCount(id), cap - 1);
        vm.prank(creator);
        assertFalse(ys.canCommit(id));
        _enter(id, alice);
        vm.prank(bob);
        vm.expectRevert(YellowSlot.RaffleFull.selector);
        ys.enterRaffle(id);
        assertLt(vm.getBlockTimestamp(), endTime);
        vm.prank(creator);
        assertTrue(ys.canCommit(id));
        vm.expectRevert(YellowSlot.OnlyCreatorOrAfterGrace.selector);
        ys.closeAndCommit(id);
        vm.prank(creator);
        uint64 target = ys.closeAndCommit(id);
        _reveal(target, bytes32(uint256(1)));
        vm.prank(creator);
        ys.draw{gas: 15_000_000}(id);
        _assertWinners(id, 100, 0.01 ether);
        assertEq(ys.entrantCount(id), cap);
    }

    function test_ExactTenOfTen() public {
        _checkTokenSplit(10, 0);
    }

    function test_SevenOfTenReturnsUnusedSlots() public {
        _checkTokenSplit(7, 30 ether);
    }

    function _checkTokenSplit(uint32 count, uint256 remainder) internal {
        uint64 endTime = uint64(block.timestamp + 1 hours);
        vm.startPrank(creator);
        usdt.approve(address(ys), 100 ether);
        uint256 id = ys.createRaffle(address(usdt), 100 ether, endTime, 10, TERMS_HASH);
        vm.stopPrank();
        for (uint256 i; i < count; ++i) {
            address entrant = address(uint160(0xB000 + i));
            registry.register(entrant, "");
            _enter(id, entrant);
        }

        uint256 before = usdt.balanceOf(creator);
        uint64 target = _commitAtEnd(id, endTime);
        _reveal(target, bytes32(uint256(1)));
        vm.prank(creator);
        ys.draw(id);

        _assertWinners(id, count, 10 ether);
        for (uint256 i; i < count; ++i) assertEq(usdt.balanceOf(address(uint160(0xB000 + i))), 10 ether);
        assertEq(usdt.balanceOf(creator) - before, remainder);
        assertEq(usdt.balanceOf(address(ys)), 0);
        assertEq(address(ys).balance, 0);
    }

    function test_ThreeWayDustAndPayoutEvents() public {
        uint64 endTime = uint64(block.timestamp + 1 hours);
        vm.prank(creator);
        uint256 id = ys.createRaffle{value: 100}(address(0), 100, endTime, 3, TERMS_HASH);
        _enter(id, alice);
        _enter(id, bob);
        _enter(id, charlie);
        uint256 before = creator.balance;
        uint64 target = _commitAtEnd(id, endTime);
        _reveal(target, bytes32(uint256(1)));
        bytes32 seed = keccak256(abi.encode(
            bytes32(uint256(1)), keccak256("h1"), keccak256("h2"), id, uint256(3), address(ys), block.chainid, uint256(target)
        ));
        (address first, bytes32 label) = ys.entrantAt(id, uint256(keccak256(abi.encode(seed, uint32(0)))) % 3);
        vm.expectEmit(true, true, true, true, address(ys));
        emit YellowSlot.RaffleWon(id, first, label, address(0), 33, creator);
        vm.expectEmit(true, true, true, true, address(ys));
        emit YellowSlot.RemainderReturned(id, creator, address(0), 1);
        vm.expectEmit(true, true, false, true, address(ys));
        emit YellowSlot.RaffleDrawn(id, seed, 3, 3, 33, 1, creator);
        vm.prank(creator);
        ys.draw(id);

        _assertWinners(id, 3, 33);
        assertEq(alice.balance, 10 ether + 33);
        assertEq(bob.balance, 10 ether + 33);
        assertEq(charlie.balance, 10 ether + 33);
        assertEq(creator.balance - before, 1);
        assertEq(address(ys).balance, 0);
    }

    function testFuzz_UniqueWinnersMatchReferenceSampler(bytes32 entropy, uint8 entrantSeed, uint8 winnerSeed) public {
        uint32 count = uint32(bound(entrantSeed, 1, 32));
        uint32 configured = uint32(bound(winnerSeed, 1, 100));
        uint32 actual = count < configured ? count : configured;
        (uint256 id, uint64 endTime) = _createDefaultBnbRaffle(configured);
        uint32[] memory pool = new uint32[](count);
        for (uint32 i; i < count; ++i) {
            address entrant = address(uint160(0xB000 + i));
            registry.register(entrant, "");
            _enter(id, entrant);
            pool[i] = i;
        }
        uint64 target = _commitAtEnd(id, endTime);
        _reveal(target, entropy == 0 ? bytes32(uint256(1)) : entropy);
        vm.prank(creator);
        ys.draw(id);
        _assertWinners(id, actual, 1 ether / configured);
        bytes32 seed = ys.getRaffle(id).seed;
        (,, uint32[] memory indexes,) = ys.getWinners(id);
        for (uint32 i; i < actual; ++i) {
            uint256 pick = uint256(keccak256(abi.encode(seed, i))) % (count - i);
            assertEq(indexes[i], pool[pick]);
            pool[pick] = pool[count - i - 1];
        }
    }

    function test_RefundEmptyNativeAndDelistedTokenWhilePaused() public {
        (uint256 id, uint64 endTime) = _createDefaultBnbRaffle(1);
        vm.startPrank(creator);
        usdt.approve(address(ys), 123);
        uint256 tokenId = ys.createRaffle(address(usdt), 123, endTime, 3, TERMS_HASH);
        vm.stopPrank();
        vm.expectRevert(YellowSlot.RaffleNotEnded.selector);
        ys.refundEmpty(id);
        vm.warp(endTime);
        vm.prank(creator);
        vm.expectRevert(YellowSlot.NoEntrants.selector);
        ys.closeAndCommit(id);
        vm.startPrank(operator);
        ys.setTokenAllowed(address(usdt), false);
        ys.setPaused(true);
        vm.stopPrank();

        assertTrue(ys.canRefundEmpty(id));
        assertTrue(ys.canRefundEmpty(tokenId));
        uint256 nativeBefore = creator.balance;
        uint256 tokenBefore = usdt.balanceOf(creator);
        vm.expectEmit(true, true, true, true, address(ys));
        emit YellowSlot.RaffleRefunded(id, creator, address(0), 1 ether, address(this));
        ys.refundEmpty(id);
        ys.refundEmpty(tokenId);
        assertEq(creator.balance - nativeBefore, 1 ether);
        assertEq(usdt.balanceOf(creator) - tokenBefore, 123);
        assertEq(address(ys).balance, 0);
        assertEq(usdt.balanceOf(address(ys)), 0);
        assertFalse(ys.canRefundEmpty(id));
        vm.expectRevert(YellowSlot.RaffleNotOpen.selector);
        ys.refundEmpty(id);
    }

    function test_GasBurningWinnerAndCreatorReceiveCredits() public {
        GasBurnerReceiver winner = new GasBurnerReceiver();
        GasBurnerReceiver burnerCreator = new GasBurnerReceiver();
        registry.register(address(winner), "");
        registry.register(address(burnerCreator), "");
        uint64 endTime = uint64(block.timestamp + 1 hours);
        uint256 id = burnerCreator.createRaffle{value: 100}(ys, address(0), 100, endTime, 3, TERMS_HASH);
        uint256 emptyId = burnerCreator.createRaffle{value: 100}(ys, address(0), 100, endTime, 3, TERMS_HASH);
        winner.enterRaffle(ys, id);
        vm.warp(endTime);
        vm.prank(address(burnerCreator));
        uint64 target = ys.closeAndCommit(id);
        _reveal(target, bytes32(uint256(1)));

        vm.prank(address(burnerCreator));
        vm.expectRevert(YellowSlot.InsufficientGas.selector);
        ys.draw{gas: 120_000}(id);
        assertEq(uint8(ys.getRaffle(id).state), uint8(YellowSlot.RaffleState.Committed));
        _assertWinners(id, 0, 0);
        assertEq(address(ys).balance, 200);

        vm.expectEmit(true, true, true, true, address(ys));
        emit YellowSlot.PrizeCredited(id, address(winner), address(0), 33);
        vm.expectEmit(true, true, true, true, address(ys));
        emit YellowSlot.ReturnCredited(id, address(burnerCreator), address(0), 67);
        vm.prank(address(burnerCreator));
        ys.draw(id);
        assertEq(ys.credits(address(winner), address(0)), 33);
        assertEq(ys.credits(address(burnerCreator), address(0)), 67);
        ys.refundEmpty(emptyId);
        assertEq(ys.credits(address(burnerCreator), address(0)), 167);
        assertEq(address(ys).balance, 200);
    }

    function test_SettlementReentrancyBlocked() public {
        SettlementReentrancyAttacker attacker = new SettlementReentrancyAttacker(ys);
        registry.register(address(attacker), "");
        (uint256 id, uint64 endTime) = _createDefaultBnbRaffle(1);
        (uint256 emptyId,) = _createDefaultBnbRaffle(1);
        attacker.enterRaffle(id);
        attacker.configure(emptyId, 2);
        uint64 target = _commitAtEnd(id, endTime);
        _reveal(target, bytes32(uint256(1)));
        vm.prank(creator);
        ys.draw(id);
        assertFalse(attacker.reenterSucceeded());
        assertEq(address(attacker).balance, 1 ether);
        assertTrue(ys.canRefundEmpty(emptyId));
        assertEq(address(ys).balance, 1 ether);
    }

    function _enter(uint256 id, address agent) internal {
        vm.prank(agent);
        ys.enterRaffle(id);
    }

    function _commitAtEnd(uint256 id, uint64 endTime) internal returns (uint64) {
        vm.warp(endTime);
        vm.prank(creator);
        return ys.closeAndCommit(id);
    }

    function _reveal(uint64 target, bytes32 h0) internal {
        vm.roll(target + 6);
        _setBlockHashes(target, h0, keccak256("h1"), keccak256("h2"));
    }

    function _assertWinners(uint256 id, uint32 count, uint256 expectedShare) internal view {
        (address[] memory agents, bytes32[] memory labels, uint32[] memory indexes, uint256 share) = ys.getWinners(id);
        assertEq(ys.getRaffle(id).drawnWinnerCount, count);
        assertEq(agents.length, count);
        assertEq(labels.length, count);
        assertEq(indexes.length, count);
        assertEq(share, expectedShare);
        for (uint256 i; i < count; ++i) {
            (address agent, bytes32 label) = ys.entrantAt(id, indexes[i]);
            assertEq(agent, agents[i]);
            assertEq(label, labels[i]);
            for (uint256 j; j < i; ++j) assertNotEq(labels[i], labels[j]);
        }
    }
}
