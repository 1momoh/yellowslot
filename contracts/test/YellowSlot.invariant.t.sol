// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {Test} from "forge-std/Test.sol";
import {YellowSlot} from "../src/YellowSlot.sol";
import {MockAgentRegistry} from "../src/mocks/MockAgentRegistry.sol";
import {MockBlockHistory, MockERC20, RevertingReceiver} from "./mocks/TestMocks.sol";

/// @notice Stateful invariant handler for YellowSlot (future-blockhash draw + slot drops).
contract YellowSlotHandler is Test {
    YellowSlot public immutable ys;
    MockAgentRegistry public immutable registry;
    MockBlockHistory public immutable history;
    MockERC20 public immutable usdt;
    address public immutable operator;
    RevertingReceiver public immutable revertingActor;

    address[] public actors; // EOAs (0..4) + revertingActor (5)
    uint256[] public raffleIds;
    uint256[] public slotDropIds;

    // Independent expected accounting (ghost variables)
    uint256 public expectedBnbEscrow; // prizes + drawBounties for Open/Committed raffles
    uint256 public expectedUsdtEscrow;
    mapping(address => uint256) public expectedBnbCredits;
    mapping(address => uint256) public expectedUsdtCredits;

    mapping(address => uint256) public expectedBnbReceived;
    mapping(address => uint256) public expectedUsdtReceived;
    mapping(address => uint256) public expectedBnbSpent;
    mapping(address => uint256) public expectedUsdtSpent;
    mapping(address => uint256) public initialBnbBalance;
    mapping(address => uint256) public initialUsdtBalance;

    bytes32 internal constant TERMS_HASH = keccak256("ys-terms/1:invariant");

    constructor(
        YellowSlot _ys,
        MockAgentRegistry _registry,
        MockBlockHistory _history,
        MockERC20 _usdt,
        address _operator
    ) {
        ys = _ys;
        registry = _registry;
        history = _history;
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
        return actors[seed % 5];
    }

    function createRaffleBNB(uint256 actorSeed, uint256 prizeSeed, uint256 bountySeed, uint64 durationSeed) external {
        if (ys.paused()) return;
        address actor = _eoaActor(actorSeed);
        uint256 prize = bound(prizeSeed, 0.01 ether, 2 ether);
        uint256 bounty = bound(bountySeed, ys.MIN_DRAW_BOUNTY(), ys.MAX_DRAW_BOUNTY());
        uint64 duration = uint64(bound(uint256(durationSeed), 60, 7 days));
        uint256 totalCost = prize + bounty;
        if (actor.balance < totalCost) return;

        vm.prank(actor);
        uint256 id = ys.createRaffle{value: totalCost}(
            address(0), prize, uint64(vm.getBlockTimestamp()) + duration, 10, TERMS_HASH, bounty
        );
        raffleIds.push(id);
        expectedBnbEscrow += totalCost;
        expectedBnbSpent[actor] += totalCost;
    }

    function createRaffleUSDT(uint256 actorSeed, uint256 prizeSeed, uint256 bountySeed, uint64 durationSeed) external {
        if (ys.paused() || !ys.allowedTokens(address(usdt))) return;
        address actor = _eoaActor(actorSeed);
        uint256 prize = bound(prizeSeed, 1 ether, 500 ether);
        uint256 bounty = bound(bountySeed, ys.MIN_DRAW_BOUNTY(), ys.MAX_DRAW_BOUNTY());
        uint64 duration = uint64(bound(uint256(durationSeed), 60, 7 days));
        if (actor.balance < bounty || usdt.balanceOf(actor) < prize) return;

        vm.startPrank(actor);
        usdt.approve(address(ys), prize);
        uint256 id = ys.createRaffle{value: bounty}(
            address(usdt), prize, uint64(vm.getBlockTimestamp()) + duration, 10, TERMS_HASH, bounty
        );
        vm.stopPrank();

        raffleIds.push(id);
        expectedUsdtEscrow += prize;
        expectedBnbEscrow += bounty;
        expectedBnbSpent[actor] += bounty;
        expectedUsdtSpent[actor] += prize;
    }

    function enterRaffle(uint256 actorSeed, uint256 raffleSeed) external {
        if (ys.paused() || raffleIds.length == 0) return;
        address actor = actors[actorSeed % actors.length];
        uint256 id = raffleIds[raffleSeed % raffleIds.length];
        YellowSlot.Raffle memory r = ys.getRaffle(id);
        if (r.state != YellowSlot.RaffleState.Open) return;
        if (vm.getBlockTimestamp() >= r.endTime) return;
        if (ys.entrantCount(id) >= r.maxEntrants) return;

        bytes32 lh = bytes32(uint256(uint160(actor)));
        if (ys.hasEnteredRaffle(id, lh)) return;

        vm.prank(actor);
        ys.enterRaffle(id);
    }

    function closeAndCommit(uint256 raffleSeed) external {
        if (raffleIds.length == 0) return;
        uint256 id = raffleIds[raffleSeed % raffleIds.length];
        YellowSlot.Raffle memory r = ys.getRaffle(id);
        if (r.state != YellowSlot.RaffleState.Open || ys.entrantCount(id) == 0) return;

        if (vm.getBlockTimestamp() < r.endTime && ys.entrantCount(id) < r.maxEntrants) {
            vm.warp(r.endTime);
        }

        ys.closeAndCommit(id);
    }

    function draw(uint256 raffleSeed, uint256 callerSeed, uint256 offsetSeed) external {
        if (raffleIds.length == 0) return;
        uint256 id = raffleIds[raffleSeed % raffleIds.length];
        YellowSlot.Raffle memory r = ys.getRaffle(id);
        if (r.state != YellowSlot.RaffleState.Committed) return;

        uint256 t = uint256(r.targetBlock);
        uint256 deadline = t + ys.revealWindowBlocks();
        if (block.number > deadline) return;

        if (block.number <= t + 5) {
            uint256 offset = bound(offsetSeed, 6, 500);
            vm.roll(t + offset);
        }

        bytes32 h0 = keccak256(abi.encode("inv_h0", t));
        bytes32 h1 = keccak256(abi.encode("inv_h1", t + 1));
        bytes32 h2 = keccak256(abi.encode("inv_h2", t + 2));
        vm.setBlockhash(t, h0);
        vm.setBlockhash(t + 1, h1);
        vm.setBlockhash(t + 2, h2);
        history.setHash(t, h0);
        history.setHash(t + 1, h1);
        history.setHash(t + 2, h2);

        address caller = actors[callerSeed % actors.length]; // includes revertingActor
        vm.prank(caller);
        ys.draw(id);

        YellowSlot.Raffle memory afterR = ys.getRaffle(id);
        address winner = afterR.winner;

        if (r.prizeToken == address(0)) {
            expectedBnbEscrow -= r.prizeAmount;
            if (winner == address(revertingActor)) {
                expectedBnbCredits[winner] += r.prizeAmount;
            } else {
                expectedBnbReceived[winner] += r.prizeAmount;
            }
        } else {
            expectedUsdtEscrow -= r.prizeAmount;
            expectedUsdtReceived[winner] += r.prizeAmount;
        }

        if (r.drawBounty > 0) {
            expectedBnbEscrow -= r.drawBounty;
            if (caller == address(revertingActor)) {
                expectedBnbCredits[caller] += r.drawBounty;
            } else {
                expectedBnbReceived[caller] += r.drawBounty;
            }
        }
    }

    function voidRaffle(uint256 raffleSeed) external {
        if (raffleIds.length == 0) return;
        uint256 id = raffleIds[raffleSeed % raffleIds.length];
        YellowSlot.Raffle memory r = ys.getRaffle(id);

        if (r.state == YellowSlot.RaffleState.Committed) {
            uint256 past = uint256(r.targetBlock) + ys.revealWindowBlocks() + 1;
            if (block.number < past) vm.roll(past);
        } else {
            return;
        }

        ys.voidRaffle(id);
        _accountReturnToCreator(r);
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
        _accountReturnToCreator(r);
    }

    function _accountReturnToCreator(YellowSlot.Raffle memory r) internal {
        // Creators in handler are always EOAs (0..4), so direct push succeeds
        if (r.prizeToken == address(0)) {
            uint256 total = r.prizeAmount + r.drawBounty;
            expectedBnbEscrow -= total;
            expectedBnbReceived[r.creator] += total;
        } else {
            expectedUsdtEscrow -= r.prizeAmount;
            expectedUsdtReceived[r.creator] += r.prizeAmount;
            if (r.drawBounty > 0) {
                expectedBnbEscrow -= r.drawBounty;
                expectedBnbReceived[r.creator] += r.drawBounty;
            }
        }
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

        bytes32 lh = bytes32(uint256(uint160(actor)));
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

        bool mustUseWithdrawTo = (!isUsdt && actor == address(revertingActor));
        address recipient = (useWithdrawTo || mustUseWithdrawTo) ? _eoaActor(recipientSeed) : actor;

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
        } else {
            expectedBnbCredits[actor] -= credit;
            expectedBnbReceived[recipient] += credit;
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
    address public constant EIP2935_HISTORY = 0x0000F90827F1C53a10cb7A02335B175320002935;

    YellowSlot public ys;
    MockAgentRegistry public registry;
    MockBlockHistory public history;
    MockERC20 public usdt;
    YellowSlotHandler public handler;

    address public operator = makeAddr("operator");

    function setUp() public {
        MockBlockHistory impl = new MockBlockHistory();
        vm.etch(EIP2935_HISTORY, address(impl).code);
        history = MockBlockHistory(EIP2935_HISTORY);

        registry = new MockAgentRegistry();
        usdt = new MockERC20("Tether USD", "USDT");

        address[] memory allowed = new address[](1);
        allowed[0] = address(usdt);

        vm.roll(1_000_000);
        vm.warp(1_700_000_000);

        ys = new YellowSlot(address(registry), operator, allowed, 20, EIP2935_HISTORY);

        handler = new YellowSlotHandler(ys, registry, history, usdt, operator);
        targetContract(address(handler));
    }

    function invariant_SolvencyAndIndependentAccounting() public view {
        uint256 contractBnbEscrow;
        uint256 contractUsdtEscrow;

        uint256 rCount = handler.raffleCount();
        for (uint256 i = 0; i < rCount; ++i) {
            uint256 id = handler.raffleIds(i);
            YellowSlot.Raffle memory r = ys.getRaffle(id);
            if (r.state == YellowSlot.RaffleState.Open || r.state == YellowSlot.RaffleState.Committed) {
                if (r.prizeToken == address(0)) {
                    contractBnbEscrow += r.prizeAmount + r.drawBounty;
                } else if (r.prizeToken == address(usdt)) {
                    contractUsdtEscrow += r.prizeAmount;
                    contractBnbEscrow += r.drawBounty;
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
