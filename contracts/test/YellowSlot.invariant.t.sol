// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {Test} from "forge-std/Test.sol";
import {VRFCoordinatorV2_5Mock} from "@chainlink/contracts/src/v0.8/vrf/mocks/VRFCoordinatorV2_5Mock.sol";
import {YellowSlot} from "../src/YellowSlot.sol";
import {MockAgentRegistry} from "../src/mocks/MockAgentRegistry.sol";
import {MockERC20} from "./mocks/TestMocks.sol";

contract YellowSlotHandler is Test {
    YellowSlot public immutable ys;
    MockAgentRegistry public immutable registry;
    VRFCoordinatorV2_5Mock public immutable vrf;
    MockERC20 public immutable usdt;
    address public immutable operator;

    address[] public actors;
    uint256[] public raffleIds;
    uint256[] public slotDropIds;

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
        address actor = actors[actorSeed % actors.length];
        uint256 prize = bound(prizeSeed, 0.01 ether, 2 ether);
        uint64 duration = uint64(bound(uint256(durationSeed), 60, 7 days));
        uint256 fee = ys.drawFee();

        if (actor.balance < prize + fee) vm.deal(actor, prize + fee);

        vm.prank(actor);
        try ys.createRaffle{value: prize + fee}(
            address(0), prize, uint64(block.timestamp) + duration, 10, TERMS_HASH
        ) returns (uint256 id) {
            raffleIds.push(id);
        } catch {}
    }

    function createRaffleUSDT(uint256 actorSeed, uint256 prizeSeed, uint64 durationSeed) external {
        address actor = actors[actorSeed % actors.length];
        uint256 prize = bound(prizeSeed, 1 ether, 500 ether);
        uint64 duration = uint64(bound(uint256(durationSeed), 60, 7 days));
        uint256 fee = ys.drawFee();

        if (actor.balance < fee) vm.deal(actor, fee);
        if (usdt.balanceOf(actor) < prize) usdt.mint(actor, prize);

        vm.startPrank(actor);
        usdt.approve(address(ys), prize);
        try ys.createRaffle{value: fee}(
            address(usdt), prize, uint64(block.timestamp) + duration, 10, TERMS_HASH
        ) returns (uint256 id) {
            raffleIds.push(id);
        } catch {}
        vm.stopPrank();
    }

    function enterRaffle(uint256 actorSeed, uint256 raffleSeed) external {
        if (raffleIds.length == 0) return;
        address actor = actors[actorSeed % actors.length];
        uint256 id = raffleIds[raffleSeed % raffleIds.length];

        vm.prank(actor);
        try ys.enterRaffle(id) {} catch {}
    }

    function requestAndFulfillDraw(uint256 raffleSeed, uint256 randWord) external {
        if (raffleIds.length == 0) return;
        uint256 id = raffleIds[raffleSeed % raffleIds.length];
        YellowSlot.Raffle memory r = ys.getRaffle(id);
        if (r.state != YellowSlot.RaffleState.Open || ys.entrantCount(id) == 0) return;

        if (block.timestamp < r.endTime) {
            vm.warp(r.endTime);
        }

        try ys.requestDraw(id) returns (uint256 reqId) {
            uint256[] memory words = new uint256[](1);
            words[0] = randWord;
            try vrf.fulfillRandomWordsWithOverride(reqId, address(ys), words) {} catch {}
        } catch {}
    }

    function refundEmpty(uint256 raffleSeed) external {
        if (raffleIds.length == 0) return;
        uint256 id = raffleIds[raffleSeed % raffleIds.length];
        YellowSlot.Raffle memory r = ys.getRaffle(id);
        if (r.state != YellowSlot.RaffleState.Open || ys.entrantCount(id) != 0) return;

        if (block.timestamp < r.endTime) {
            vm.warp(r.endTime);
        }

        try ys.refundEmpty(id) {} catch {}
    }

    function createSlotDrop(uint256 actorSeed, uint8 mode, uint256 priceSeed) external {
        address actor = actors[actorSeed % actors.length];
        uint64 endTime = uint64(block.timestamp) + 2 days;
        uint256 m = mode % 3;

        address payToken = address(0);
        uint256 price = 0;
        if (m == 1) {
            price = bound(priceSeed, 0.01 ether, 1 ether);
        } else if (m == 2) {
            payToken = address(usdt);
            price = bound(priceSeed, 1 ether, 100 ether);
        }

        vm.prank(actor);
        try ys.createSlotDrop(payToken, price, 5, endTime, TERMS_HASH) returns (uint256 id) {
            slotDropIds.push(id);
        } catch {}
    }

    function claimSlot(uint256 actorSeed, uint256 dropSeed) external {
        if (slotDropIds.length == 0) return;
        address actor = actors[actorSeed % actors.length];
        uint256 id = slotDropIds[dropSeed % slotDropIds.length];
        YellowSlot.SlotDrop memory d = ys.getSlotDrop(id);

        if (d.price == 0) {
            vm.prank(actor);
            try ys.claimSlot(id) {} catch {}
        } else if (d.payToken == address(0)) {
            if (actor.balance < d.price) vm.deal(actor, d.price);
            vm.prank(actor);
            try ys.claimSlot{value: d.price}(id) {} catch {}
        } else {
            if (usdt.balanceOf(actor) < d.price) usdt.mint(actor, d.price);
            vm.startPrank(actor);
            usdt.approve(address(ys), d.price);
            try ys.claimSlot(id) {} catch {}
            vm.stopPrank();
        }
    }

    function withdraw(uint256 actorSeed, bool isUsdt) external {
        address actor = actors[actorSeed % actors.length];
        address token = isUsdt ? address(usdt) : address(0);
        vm.prank(actor);
        try ys.withdraw(token) {} catch {}
    }

    function togglePause(bool p) external {
        vm.prank(operator);
        ys.setPaused(p);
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
            250_000,
            3,
            operator,
            0.005 ether,
            allowed
        );

        handler = new YellowSlotHandler(ys, registry, vrf, usdt, operator);
        targetContract(address(handler));
    }

    /// @notice Invariant: per token (BNB and USDT), sum(active escrow) + sum(credits) <= contract balance.
    function invariant_SolvencyPerToken() public view {
        uint256 bnbEscrow;
        uint256 usdtEscrow;

        uint256 rCount = handler.raffleCount();
        for (uint256 i = 0; i < rCount; ++i) {
            uint256 id = handler.raffleIds(i);
            YellowSlot.Raffle memory r = ys.getRaffle(id);
            if (r.state == YellowSlot.RaffleState.Open || r.state == YellowSlot.RaffleState.Drawing) {
                if (r.prizeToken == address(0)) {
                    bnbEscrow += r.prizeAmount;
                } else if (r.prizeToken == address(usdt)) {
                    usdtEscrow += r.prizeAmount;
                }
            }
        }

        uint256 bnbCredits;
        uint256 usdtCredits;
        uint256 aCount = handler.actorCount();
        for (uint256 i = 0; i < aCount; ++i) {
            address actor = handler.actors(i);
            bnbCredits += ys.credits(actor, address(0));
            usdtCredits += ys.credits(actor, address(usdt));
        }

        assertLe(bnbEscrow + bnbCredits, address(ys).balance, "BNB insolvency");
        assertLe(usdtEscrow + usdtCredits, usdt.balanceOf(address(ys)), "USDT insolvency");
    }
}
