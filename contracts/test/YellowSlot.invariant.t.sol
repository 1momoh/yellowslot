// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {Test} from "forge-std/Test.sol";
import {YellowSlot} from "../src/YellowSlot.sol";
import {MockAgentRegistry} from "../src/mocks/MockAgentRegistry.sol";
import {VRFCoordinatorV2_5MockHarness, MockERC20, RevertingReceiver} from "./mocks/TestMocks.sol";

/// @notice Stateful invariant handler that tracks independent expected liabilities,
///         recipient payout balances (BNB & USDT), fallback credits (via a RevertingReceiver entrant),
///         and standalone fee reclaims with `fail_on_revert = true`.
contract YellowSlotHandler is Test {
    YellowSlot public immutable ys;
    MockAgentRegistry public immutable registry;
    VRFCoordinatorV2_5MockHarness public immutable vrf;
    MockERC20 public immutable usdt;
    address public immutable operator;
    RevertingReceiver public immutable revertingActor;

    address[] public actors; // EOAs (indices 0..4) + revertingActor (index 5)
    uint256[] public raffleIds;
    uint256[] public slotDropIds;

    // Independent expected accounting (ghost variables)
    uint256 public expectedBnbEscrow;
    uint256 public expectedUsdtEscrow;
    mapping(address => uint256) public expectedBnbCredits;
    mapping(address => uint256) public expectedUsdtCredits;

    // Track cumulative outbound payouts received by each actor (direct push + withdrawals)
    mapping(address => uint256) public expectedBnbReceived;
    mapping(address => uint256) public expectedUsdtReceived;
    mapping(address => uint256) public expectedBnbSpent;
    mapping(address => uint256) public expectedUsdtSpent;
    mapping(address => uint256) public initialBnbBalance;
    mapping(address => uint256) public initialUsdtBalance;
    mapping(address => uint256) public totalFallbackBnbCredits;

    bytes32 internal constant TERMS_HASH = keccak256("ys-terms/1:invariant");

    constructor(
        YellowSlot _ys,
        MockAgentRegistry _registry,
        VRFCoordinatorV2_5MockHarness _vrf,
        MockERC20 _usdt,
        address _operator
    ) {
        ys = _ys;
        registry = _registry;
        vrf = _vrf;
        usdt = _usdt;
        operator = _operator;

        for (uint256 i = 0; i < 5; ++i) {
            address a = address(uint160(0xA000 + i));
            actors.push(a);
            vm.prank(a);
            registry.mint(string.concat("invagent", vm.toString(i)));
            vm.deal(a, 1_000 ether);
            usdt.mint(a, 1_000_000 ether);
            initialBnbBalance[a] = a.balance;
            initialUsdtBalance[a] = usdt.balanceOf(a);
        }

        // Actor 5: RevertingReceiver that rejects direct native BNB pushes -> exercises fallback credits!
        revertingActor = new RevertingReceiver();
        actors.push(address(revertingActor));
        vm.prank(address(revertingActor));
        registry.mint("invrev");
        usdt.mint(address(revertingActor), 1_000_000 ether);
        initialBnbBalance[address(revertingActor)] = address(revertingActor).balance;
        initialUsdtBalance[address(revertingActor)] = usdt.balanceOf(address(revertingActor));
    }

    function actorCount() external view returns (uint256) {
        return actors.length;
    }

    function raffleCount() external view returns (uint256) {
        return raffleIds.length;
    }

    function _eoaActor(uint256 seed) internal view returns (address) {
        // Indices 0..4 are EOAs
        return actors[seed % 5];
    }

    function createRaffleBNB(uint256 actorSeed, uint256 prizeSeed, uint64 durationSeed) external {
        if (ys.paused()) return;
        address actor = _eoaActor(actorSeed);
        uint256 prize = bound(prizeSeed, 0.01 ether, 2 ether);
        uint64 duration = uint64(bound(uint256(durationSeed), 60, 7 days));
        uint256 fee = ys.currentDrawDeposit();
        uint256 totalCost = prize + fee;

        if (actor.balance < totalCost) return;

        vm.prank(actor);
        uint256 id = ys.createRaffle{value: totalCost}(
            address(0), prize, uint64(vm.getBlockTimestamp()) + duration, 10, TERMS_HASH
        );
        raffleIds.push(id);
        expectedBnbEscrow += prize;
        expectedBnbSpent[actor] += totalCost;
    }

    function createRaffleUSDT(uint256 actorSeed, uint256 prizeSeed, uint64 durationSeed) external {
        if (ys.paused() || !ys.allowedTokens(address(usdt))) return;
        address actor = _eoaActor(actorSeed);
        uint256 prize = bound(prizeSeed, 1 ether, 500 ether);
        uint64 duration = uint64(bound(uint256(durationSeed), 60, 7 days));
        uint256 fee = ys.currentDrawDeposit();

        if (actor.balance < fee || usdt.balanceOf(actor) < prize) return;

        vm.startPrank(actor);
        usdt.approve(address(ys), prize);
        uint256 id = ys.createRaffle{value: fee}(
            address(usdt), prize, uint64(vm.getBlockTimestamp()) + duration, 10, TERMS_HASH
        );
        vm.stopPrank();

        raffleIds.push(id);
        expectedUsdtEscrow += prize;
        expectedBnbSpent[actor] += fee;
        expectedUsdtSpent[actor] += prize;
    }

    function enterRaffle(uint256 actorSeed, uint256 raffleSeed) external {
        if (ys.paused() || raffleIds.length == 0) return;
        address actor = actors[actorSeed % actors.length]; // includes revertingActor
        uint256 id = raffleIds[raffleSeed % raffleIds.length];
        YellowSlot.Raffle memory r = ys.getRaffle(id);
        if (r.state != YellowSlot.RaffleState.Open) return;
        if (vm.getBlockTimestamp() >= r.endTime) return;
        if (ys.entrantCount(id) >= r.maxEntrants) return;

        bytes32 lh = keccak256(bytes(registry.handleOf(actor)));
        if (ys.hasEnteredRaffle(id, lh)) return;

        vm.prank(actor);
        ys.enterRaffle(id);
    }

    function requestDraw(uint256 raffleSeed) external {
        if (raffleIds.length == 0) return;
        uint256 id = raffleIds[raffleSeed % raffleIds.length];
        YellowSlot.Raffle memory r = ys.getRaffle(id);
        if (r.state != YellowSlot.RaffleState.Open || ys.entrantCount(id) == 0) return;

        if (vm.getBlockTimestamp() < r.endTime) {
            vm.warp(r.endTime);
        }

        (uint256 req, uint256 avail) = ys.drawFundingStatus(id);
        if (avail < req) return;

        ys.requestDraw(id);
    }

    function rerequestDraw(uint256 raffleSeed) external {
        if (raffleIds.length == 0) return;
        uint256 id = raffleIds[raffleSeed % raffleIds.length];
        YellowSlot.Raffle memory r = ys.getRaffle(id);
        if (r.state != YellowSlot.RaffleState.Drawing) return;

        (uint256 req, uint256 avail) = ys.drawFundingStatus(id);
        if (avail < req) return;

        // Simulate consumed failed callback (no pending commitment on the isolated subscription)
        vm.mockCall(
            address(vrf),
            abi.encodeWithSelector(vrf.pendingRequestExists.selector, r.subId),
            abi.encode(false)
        );

        uint256 oldReqId = r.vrfRequestId;
        uint256 newReqId = ys.rerequestDraw(id);
        vm.clearMockedCalls();

        assertNotEq(newReqId, oldReqId, "Rerequest did not issue fresh requestId");
        assertEq(ys.requestIdToRaffleId(oldReqId), 0, "Old requestId mapping not cleared");
        assertEq(ys.requestIdToRaffleId(newReqId), id, "New requestId mapping mismatch");
    }

    function abortStuckDraw(uint256 raffleSeed) external {
        if (raffleIds.length == 0) return;
        uint256 id = raffleIds[raffleSeed % raffleIds.length];
        YellowSlot.Raffle memory r = ys.getRaffle(id);
        if (r.state != YellowSlot.RaffleState.Drawing) return;

        uint256 stuckAt = uint256(r.drawRequestedAt) + ys.STUCK_DRAW_AFTER();
        if (vm.getBlockTimestamp() < stuckAt) {
            vm.warp(stuckAt);
        }

        ys.abortStuckDraw(id);

        if (r.prizeToken == address(0)) {
            expectedBnbEscrow -= r.prizeAmount;
            expectedBnbCredits[r.creator] += r.prizeAmount;
        } else if (r.prizeToken == address(usdt)) {
            expectedUsdtEscrow -= r.prizeAmount;
            expectedUsdtCredits[r.creator] += r.prizeAmount;
        }
    }

    function fulfillDraw(uint256 raffleSeed, uint256 randWord) external {
        if (raffleIds.length == 0) return;
        uint256 id = raffleIds[raffleSeed % raffleIds.length];
        YellowSlot.Raffle memory r = ys.getRaffle(id);
        if (r.state != YellowSlot.RaffleState.Drawing) return;

        uint256[] memory words = new uint256[](1);
        words[0] = randWord;
        vrf.fulfillRandomWordsWithOverride(r.vrfRequestId, address(ys), words);
    }

    function settleDraw(uint256 raffleSeed) external {
        if (raffleIds.length == 0) return;
        uint256 id = raffleIds[raffleSeed % raffleIds.length];
        YellowSlot.Raffle memory r = ys.getRaffle(id);
        if (r.state != YellowSlot.RaffleState.Drawn) return;

        uint256 n = ys.entrantCount(id);
        (address expectedWinner,) = ys.entrantAt(id, r.randomWord % n);

        uint256 winnerBnbBefore = expectedWinner.balance;
        uint256 winnerUsdtBefore = usdt.balanceOf(expectedWinner);

        ys.settle(id);

        if (r.prizeToken == address(0)) {
            expectedBnbEscrow -= r.prizeAmount;
            if (expectedWinner == address(revertingActor)) {
                // Native push fails -> fallback credit to revertingActor
                assertEq(expectedWinner.balance, winnerBnbBefore, "Reverting winner should not receive BNB push");
                expectedBnbCredits[expectedWinner] += r.prizeAmount;
                totalFallbackBnbCredits[expectedWinner] += r.prizeAmount;
            } else {
                // Direct native push succeeds
                assertEq(expectedWinner.balance, winnerBnbBefore + r.prizeAmount, "Winner BNB push delta mismatch");
                expectedBnbReceived[expectedWinner] += r.prizeAmount;
            }
        } else if (r.prizeToken == address(usdt)) {
            expectedUsdtEscrow -= r.prizeAmount;
            assertEq(usdt.balanceOf(expectedWinner), winnerUsdtBefore + r.prizeAmount, "Winner USDT push delta mismatch");
            expectedUsdtReceived[expectedWinner] += r.prizeAmount;
        }
    }

    function refundEmpty(uint256 raffleSeed) external {
        if (raffleIds.length == 0) return;
        uint256 id = raffleIds[raffleSeed % raffleIds.length];
        YellowSlot.Raffle memory r = ys.getRaffle(id);
        if (r.state != YellowSlot.RaffleState.Open || ys.entrantCount(id) != 0) return;

        if (vm.getBlockTimestamp() < r.endTime) {
            vm.warp(r.endTime);
        }

        ys.refundEmpty(id);

        if (r.prizeToken == address(0)) {
            expectedBnbEscrow -= r.prizeAmount;
            expectedBnbCredits[r.creator] += r.prizeAmount;
        } else if (r.prizeToken == address(usdt)) {
            expectedUsdtEscrow -= r.prizeAmount;
            expectedUsdtCredits[r.creator] += r.prizeAmount;
        }
    }

    function refundUndrawn(uint256 raffleSeed) external {
        if (raffleIds.length == 0) return;
        uint256 id = raffleIds[raffleSeed % raffleIds.length];
        YellowSlot.Raffle memory r = ys.getRaffle(id);
        if (r.state != YellowSlot.RaffleState.Open || ys.entrantCount(id) == 0) return;

        uint256 graceEnd = uint256(r.endTime) + ys.DRAW_GRACE();
        if (vm.getBlockTimestamp() < graceEnd) {
            vm.warp(graceEnd);
        }

        ys.refundUndrawn(id);

        if (r.prizeToken == address(0)) {
            expectedBnbEscrow -= r.prizeAmount;
            expectedBnbCredits[r.creator] += r.prizeAmount;
        } else if (r.prizeToken == address(usdt)) {
            expectedUsdtEscrow -= r.prizeAmount;
            expectedUsdtCredits[r.creator] += r.prizeAmount;
        }
    }

    function reclaimDrawFee(uint256 raffleSeed) external {
        if (raffleIds.length == 0) return;
        uint256 id = raffleIds[raffleSeed % raffleIds.length];
        YellowSlot.Raffle memory r = ys.getRaffle(id);
        if (
            (r.state != YellowSlot.RaffleState.Completed && r.state != YellowSlot.RaffleState.Refunded) ||
            r.subCanceled
        ) {
            return;
        }

        (, uint96 subNativeBal,,,) = vrf.getSubscription(r.subId);
        ys.reclaimDrawFee(id);
        expectedBnbCredits[r.creator] += uint256(subNativeBal);
    }

    function topUpDraw(uint256 actorSeed, uint256 raffleSeed, uint256 amountSeed) external {
        if (raffleIds.length == 0) return;
        uint256 id = raffleIds[raffleSeed % raffleIds.length];
        YellowSlot.Raffle memory r = ys.getRaffle(id);
        if (r.state != YellowSlot.RaffleState.Open && r.state != YellowSlot.RaffleState.Drawing) return;

        address actor = _eoaActor(actorSeed);
        uint256 amount = bound(amountSeed, 0.0001 ether, 0.05 ether);
        if (actor.balance < amount) return;

        vm.prank(actor);
        ys.topUpDraw{value: amount}(id);
        expectedBnbSpent[actor] += amount;
    }

    function createSlotDrop(uint256 actorSeed, uint8 mode, uint256 priceSeed) external {
        if (ys.paused()) return;
        address actor = _eoaActor(actorSeed);
        uint64 endTime = uint64(vm.getBlockTimestamp()) + 2 days;
        uint256 m = mode % 3;

        address payToken = address(0);
        uint256 price = 0;
        if (m == 1) {
            price = bound(priceSeed, 0.01 ether, 1 ether);
        } else if (m == 2) {
            if (!ys.allowedTokens(address(usdt))) return;
            payToken = address(usdt);
            price = bound(priceSeed, 1 ether, 100 ether);
        }

        vm.prank(actor);
        uint256 id = ys.createSlotDrop(payToken, price, 5, endTime, TERMS_HASH);
        slotDropIds.push(id);
    }

    function claimSlot(uint256 actorSeed, uint256 dropSeed) external {
        if (ys.paused() || slotDropIds.length == 0) return;
        address actor = _eoaActor(actorSeed);
        uint256 id = slotDropIds[dropSeed % slotDropIds.length];
        YellowSlot.SlotDrop memory d = ys.getSlotDrop(id);
        if (d.closed || vm.getBlockTimestamp() >= d.endTime || d.claimedCount >= d.maxSlots) return;

        bytes32 lh = keccak256(bytes(registry.handleOf(actor)));
        if (ys.hasClaimedSlot(id, lh)) return;

        if (d.price == 0) {
            vm.prank(actor);
            ys.claimSlot(id);
        } else if (d.payToken == address(0)) {
            if (actor.balance < d.price) return;
            vm.prank(actor);
            ys.claimSlot{value: d.price}(id);
            expectedBnbSpent[actor] += d.price;
            expectedBnbCredits[d.creator] += d.price;
        } else {
            if (!ys.allowedTokens(d.payToken)) return;
            if (usdt.balanceOf(actor) < d.price) return;
            vm.startPrank(actor);
            usdt.approve(address(ys), d.price);
            ys.claimSlot(id);
            vm.stopPrank();
            expectedUsdtSpent[actor] += d.price;
            expectedUsdtCredits[d.creator] += d.price;
        }
    }

    function withdraw(uint256 actorSeed, bool isUsdt, bool useWithdrawTo, uint256 recipientSeed) external {
        address actor = actors[actorSeed % actors.length];
        address token = isUsdt ? address(usdt) : address(0);
        uint256 credit = ys.credits(actor, token);
        if (credit == 0) return;

        // RevertingReceiver cannot receive native BNB directly; always use withdrawTo an EOA for its BNB credit
        bool mustUseWithdrawTo = (!isUsdt && actor == address(revertingActor));
        address recipient = (useWithdrawTo || mustUseWithdrawTo) ? _eoaActor(recipientSeed) : actor;

        uint256 recBnbBefore = recipient.balance;
        uint256 recUsdtBefore = usdt.balanceOf(recipient);

        if (useWithdrawTo || mustUseWithdrawTo) {
            vm.prank(actor);
            uint256 paid = ys.withdrawTo(token, recipient);
            assertEq(paid, credit);
        } else {
            vm.prank(actor);
            uint256 paid = ys.withdraw(token);
            assertEq(paid, credit);
        }

        if (isUsdt) {
            expectedUsdtCredits[actor] -= credit;
            expectedUsdtReceived[recipient] += credit;
            assertEq(usdt.balanceOf(recipient), recUsdtBefore + credit, "Withdraw USDT recipient delta mismatch");
        } else {
            expectedBnbCredits[actor] -= credit;
            expectedBnbReceived[recipient] += credit;
            assertEq(recipient.balance, recBnbBefore + credit, "Withdraw BNB recipient delta mismatch");
        }
    }

    function togglePause(bool p) external {
        vm.prank(operator);
        ys.setPaused(p);
    }

    function toggleUsdtAllowed(bool allowed) external {
        vm.prank(operator);
        ys.setTokenAllowed(address(usdt), allowed);
    }
}

contract YellowSlotInvariantTest is Test {
    YellowSlot public ys;
    MockAgentRegistry public registry;
    VRFCoordinatorV2_5MockHarness public vrf;
    MockERC20 public usdt;
    YellowSlotHandler public handler;

    address public operator = makeAddr("operator");
    bytes32 public constant KEY_HASH = bytes32(uint256(0x1234));

    function setUp() public {
        registry = new MockAgentRegistry();
        vrf = new VRFCoordinatorV2_5MockHarness(0.0001 ether, 1 gwei, 0.01 ether);
        vrf.setProvingKey(KEY_HASH, true, 100 gwei);
        usdt = new MockERC20("Tether USD", "USDT");

        address[] memory allowed = new address[](1);
        allowed[0] = address(usdt);

        ys = new YellowSlot(
            address(registry),
            address(vrf),
            KEY_HASH,
            200_000,
            3,
            operator,
            0.005 ether,
            allowed
        );

        handler = new YellowSlotHandler(ys, registry, vrf, usdt, operator);
        targetContract(address(handler));
    }

    /// @notice Invariant: contract balances match independent expected liabilities (escrow + credits),
    ///         contract-reported state agrees with independent ghost accounting, AND every actor's actual
    ///         BNB/USDT balance equals initial - spent + received (direct pushes + withdrawals).
    function invariant_SolvencyAndIndependentAccounting() public view {
        uint256 contractBnbEscrow;
        uint256 contractUsdtEscrow;

        uint256 rCount = handler.raffleCount();
        for (uint256 i = 0; i < rCount; ++i) {
            uint256 id = handler.raffleIds(i);
            YellowSlot.Raffle memory r = ys.getRaffle(id);
            if (
                r.state == YellowSlot.RaffleState.Open ||
                r.state == YellowSlot.RaffleState.Drawing ||
                r.state == YellowSlot.RaffleState.Drawn
            ) {
                if (r.prizeToken == address(0)) {
                    contractBnbEscrow += r.prizeAmount;
                } else if (r.prizeToken == address(usdt)) {
                    contractUsdtEscrow += r.prizeAmount;
                }
            }
        }

        assertEq(contractBnbEscrow, handler.expectedBnbEscrow(), "BNB escrow drift");
        assertEq(contractUsdtEscrow, handler.expectedUsdtEscrow(), "USDT escrow drift");

        uint256 totalExpectedBnbCredits;
        uint256 totalExpectedUsdtCredits;
        uint256 aCount = handler.actorCount();
        for (uint256 i = 0; i < aCount; ++i) {
            address actor = handler.actors(i);
            uint256 expBnb = handler.expectedBnbCredits(actor);
            uint256 expUsdt = handler.expectedUsdtCredits(actor);

            assertEq(ys.credits(actor, address(0)), expBnb, "Actor BNB credit drift");
            assertEq(ys.credits(actor, address(usdt)), expUsdt, "Actor USDT credit drift");

            // Verify recipient/creator actual wallet balance matches independent ghost model
            assertEq(
                actor.balance,
                handler.initialBnbBalance(actor) - handler.expectedBnbSpent(actor) + handler.expectedBnbReceived(actor),
                "Actor BNB wallet balance drift"
            );
            assertEq(
                usdt.balanceOf(actor),
                handler.initialUsdtBalance(actor) - handler.expectedUsdtSpent(actor) + handler.expectedUsdtReceived(actor),
                "Actor USDT wallet balance drift"
            );

            totalExpectedBnbCredits += expBnb;
            totalExpectedUsdtCredits += expUsdt;
        }

        assertEq(
            handler.expectedBnbEscrow() + totalExpectedBnbCredits,
            address(ys).balance,
            "BNB balance != expected liabilities"
        );
        assertEq(
            handler.expectedUsdtEscrow() + totalExpectedUsdtCredits,
            usdt.balanceOf(address(ys)),
            "USDT balance != expected liabilities"
        );
    }
}
