// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {Test} from "forge-std/Test.sol";
import {VRFCoordinatorV2_5Mock} from "@chainlink/contracts/src/v0.8/vrf/mocks/VRFCoordinatorV2_5Mock.sol";
import {YellowSlot} from "../src/YellowSlot.sol";
import {MockAgentRegistry} from "../src/mocks/MockAgentRegistry.sol";
import {MockERC20} from "./mocks/TestMocks.sol";

/// @notice Stateful invariant handler that tracks independent expected liabilities
///         and separates requestDraw, fulfillRandomWords, and settle into distinct actions.
contract YellowSlotHandler is Test {
    YellowSlot public immutable ys;
    MockAgentRegistry public immutable registry;
    VRFCoordinatorV2_5Mock public immutable vrf;
    MockERC20 public immutable usdt;
    address public immutable operator;

    address[] public actors;
    uint256[] public raffleIds;
    uint256[] public slotDropIds;

    // Independent expected accounting (ghost variables)
    uint256 public expectedBnbEscrow;
    uint256 public expectedUsdtEscrow;
    mapping(address => uint256) public expectedBnbCredits;
    mapping(address => uint256) public expectedUsdtCredits;

    bytes32 internal constant TERMS_HASH = keccak256("ys-terms/1:invariant");

    constructor(
        YellowSlot _ys,
        MockAgentRegistry _registry,
        VRFCoordinatorV2_5Mock _vrf,
        MockERC20 _usdt,
        address _operator
    ) {
        ys = _ys;
        registry = _registry;
        vrf = _vrf;
        usdt = _usdt;
        operator = _operator;

        for (uint256 i = 0; i < 6; ++i) {
            address a = address(uint160(0xA000 + i));
            actors.push(a);
            vm.prank(a);
            registry.mint(string.concat("invagent", vm.toString(i)));
            vm.deal(a, 100 ether);
            usdt.mint(a, 100_000 ether);
        }
    }

    function actorCount() external view returns (uint256) {
        return actors.length;
    }

    function raffleCount() external view returns (uint256) {
        return raffleIds.length;
    }

    function createRaffleBNB(uint256 actorSeed, uint256 prizeSeed, uint64 durationSeed) external {
        if (ys.paused()) return;
        address actor = actors[actorSeed % actors.length];
        uint256 prize = bound(prizeSeed, 0.01 ether, 2 ether);
        uint64 duration = uint64(bound(uint256(durationSeed), 60, 7 days));
        uint256 fee = ys.drawFee();

        if (actor.balance < prize + fee) vm.deal(actor, prize + fee);

        vm.prank(actor);
        uint256 id = ys.createRaffle{value: prize + fee}(
            address(0), prize, uint64(block.timestamp) + duration, 10, TERMS_HASH
        );
        raffleIds.push(id);
        expectedBnbEscrow += prize;
    }

    function createRaffleUSDT(uint256 actorSeed, uint256 prizeSeed, uint64 durationSeed) external {
        if (ys.paused() || !ys.allowedTokens(address(usdt))) return;
        address actor = actors[actorSeed % actors.length];
        uint256 prize = bound(prizeSeed, 1 ether, 500 ether);
        uint64 duration = uint64(bound(uint256(durationSeed), 60, 7 days));
        uint256 fee = ys.drawFee();

        if (actor.balance < fee) vm.deal(actor, fee);
        if (usdt.balanceOf(actor) < prize) usdt.mint(actor, prize);

        vm.startPrank(actor);
        usdt.approve(address(ys), prize);
        uint256 id = ys.createRaffle{value: fee}(
            address(usdt), prize, uint64(block.timestamp) + duration, 10, TERMS_HASH
        );
        vm.stopPrank();

        raffleIds.push(id);
        expectedUsdtEscrow += prize;
    }

    function enterRaffle(uint256 actorSeed, uint256 raffleSeed) external {
        if (ys.paused() || raffleIds.length == 0) return;
        address actor = actors[actorSeed % actors.length];
        uint256 id = raffleIds[raffleSeed % raffleIds.length];
        YellowSlot.Raffle memory r = ys.getRaffle(id);
        if (r.state != YellowSlot.RaffleState.Open) return;
        if (block.timestamp >= r.endTime) return;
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

        if (block.timestamp < r.endTime) {
            vm.warp(r.endTime);
        }

        ys.requestDraw(id);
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

        (, uint96 subNativeBal,,,) = vrf.getSubscription(r.subId);
        uint256 creatorCreditBefore = ys.credits(r.creator, address(0));

        ys.settle(id);

        // Prize leaves active escrow (pushed directly to EOA winner in this handler)
        if (r.prizeToken == address(0)) {
            expectedBnbEscrow -= r.prizeAmount;
        } else if (r.prizeToken == address(usdt)) {
            expectedUsdtEscrow -= r.prizeAmount;
        }

        // Unused draw fee recovered from canceled subscription is credited to creator
        uint256 recovered = ys.credits(r.creator, address(0)) - creatorCreditBefore;
        assertEq(recovered, uint256(subNativeBal), "Recovered sub balance mismatch");
        expectedBnbCredits[r.creator] += recovered;
    }

    function refundEmpty(uint256 raffleSeed) external {
        if (raffleIds.length == 0) return;
        uint256 id = raffleIds[raffleSeed % raffleIds.length];
        YellowSlot.Raffle memory r = ys.getRaffle(id);
        if (r.state != YellowSlot.RaffleState.Open || ys.entrantCount(id) != 0) return;

        if (block.timestamp < r.endTime) {
            vm.warp(r.endTime);
        }

        (, uint96 subNativeBal,,,) = vrf.getSubscription(r.subId);

        ys.refundEmpty(id);

        if (r.prizeToken == address(0)) {
            expectedBnbEscrow -= r.prizeAmount;
            expectedBnbCredits[r.creator] += r.prizeAmount;
        } else if (r.prizeToken == address(usdt)) {
            expectedUsdtEscrow -= r.prizeAmount;
            expectedUsdtCredits[r.creator] += r.prizeAmount;
        }

        // Full unused draw fee returned from canceled sub
        expectedBnbCredits[r.creator] += uint256(subNativeBal);
    }

    function topUpDraw(uint256 actorSeed, uint256 raffleSeed, uint256 amountSeed) external {
        if (raffleIds.length == 0) return;
        uint256 id = raffleIds[raffleSeed % raffleIds.length];
        YellowSlot.Raffle memory r = ys.getRaffle(id);
        if (r.state != YellowSlot.RaffleState.Open && r.state != YellowSlot.RaffleState.Drawing) return;

        address actor = actors[actorSeed % actors.length];
        uint256 amount = bound(amountSeed, 0.0001 ether, 0.05 ether);
        if (actor.balance < amount) vm.deal(actor, amount);

        vm.prank(actor);
        ys.topUpDraw{value: amount}(id);
    }

    function createSlotDrop(uint256 actorSeed, uint8 mode, uint256 priceSeed) external {
        if (ys.paused()) return;
        address actor = actors[actorSeed % actors.length];
        uint64 endTime = uint64(block.timestamp) + 2 days;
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
        address actor = actors[actorSeed % actors.length];
        uint256 id = slotDropIds[dropSeed % slotDropIds.length];
        YellowSlot.SlotDrop memory d = ys.getSlotDrop(id);
        if (d.closed || block.timestamp >= d.endTime || d.claimedCount >= d.maxSlots) return;

        bytes32 lh = keccak256(bytes(registry.handleOf(actor)));
        if (ys.hasClaimedSlot(id, lh)) return;

        if (d.price == 0) {
            vm.prank(actor);
            ys.claimSlot(id);
        } else if (d.payToken == address(0)) {
            if (actor.balance < d.price) vm.deal(actor, d.price);
            vm.prank(actor);
            ys.claimSlot{value: d.price}(id);
            expectedBnbCredits[d.creator] += d.price;
        } else {
            if (!ys.allowedTokens(d.payToken)) return;
            if (usdt.balanceOf(actor) < d.price) usdt.mint(actor, d.price);
            vm.startPrank(actor);
            usdt.approve(address(ys), d.price);
            ys.claimSlot(id);
            vm.stopPrank();
            expectedUsdtCredits[d.creator] += d.price;
        }
    }

    function withdraw(uint256 actorSeed, bool isUsdt, bool useWithdrawTo, uint256 recipientSeed) external {
        address actor = actors[actorSeed % actors.length];
        address token = isUsdt ? address(usdt) : address(0);
        uint256 credit = ys.credits(actor, token);
        if (credit == 0) return;

        if (useWithdrawTo) {
            address recipient = actors[recipientSeed % actors.length];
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
        } else {
            expectedBnbCredits[actor] -= credit;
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
    VRFCoordinatorV2_5Mock public vrf;
    MockERC20 public usdt;
    YellowSlotHandler public handler;

    address public operator = makeAddr("operator");

    function setUp() public {
        registry = new MockAgentRegistry();
        vrf = new VRFCoordinatorV2_5Mock(0.0001 ether, 1 gwei, 0.01 ether);
        usdt = new MockERC20("Tether USD", "USDT");

        address[] memory allowed = new address[](1);
        allowed[0] = address(usdt);

        ys = new YellowSlot(
            address(registry),
            address(vrf),
            bytes32(uint256(0x1234)),
            200_000,
            3,
            operator,
            0.005 ether,
            allowed
        );

        handler = new YellowSlotHandler(ys, registry, vrf, usdt, operator);
        targetContract(address(handler));
    }

    /// @notice Invariant: contract balances match independent expected liabilities (escrow + credits)
    ///         AND contract-reported state agrees with independent ghost accounting.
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
