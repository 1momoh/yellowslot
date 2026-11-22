// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {ERC20} from "@openzeppelin/contracts/token/ERC20/ERC20.sol";
import {VRFCoordinatorV2_5Mock} from "@chainlink/contracts/src/v0.8/vrf/mocks/VRFCoordinatorV2_5Mock.sol";
import {YellowSlot} from "../../src/YellowSlot.sol";

/// @notice Thin harness around Chainlink's VRFCoordinatorV2_5Mock that exposes `s_provingKeys`
///         and initializes realistic `s_config` bounds for YellowSlot's pre-request checks.
contract VRFCoordinatorV2_5MockHarness is VRFCoordinatorV2_5Mock {
    struct ProvingKey {
        bool exists;
        uint64 maxGas;
    }

    mapping(bytes32 => ProvingKey) public s_provingKeys;

    constructor(
        uint96 _baseFee,
        uint96 _gasPrice,
        int256 _weiPerUnitLink
    ) VRFCoordinatorV2_5Mock(_baseFee, _gasPrice, _weiPerUnitLink) {
        s_config.minimumRequestConfirmations = 3;
        s_config.maxGasLimit = 2_500_000;
    }

    function setProvingKey(bytes32 keyHash, bool exists, uint64 maxGas) external {
        s_provingKeys[keyHash] = ProvingKey({exists: exists, maxGas: maxGas});
    }

    function setMockConfig(uint16 minConfirmations, uint32 maxGasLimit) external {
        s_config.minimumRequestConfirmations = minConfirmations;
        s_config.maxGasLimit = maxGasLimit;
    }

    function setMockBillingConfig(
        uint32 gasAfterPaymentCalculation,
        uint32 fulfillmentFlatFeeNativePPM,
        uint8 nativePremiumPercentage
    ) external {
        s_config.gasAfterPaymentCalculation = gasAfterPaymentCalculation;
        s_config.fulfillmentFlatFeeNativePPM = fulfillmentFlatFeeNativePPM;
        s_config.nativePremiumPercentage = nativePremiumPercentage;
    }
}

/// @notice Standard 18-decimal ERC-20 mock (e.g. BSC USDT).
contract MockERC20 is ERC20 {
    constructor(string memory name_, string memory symbol_) ERC20(name_, symbol_) {}

    function mint(address to, uint256 amount) external {
        _mint(to, amount);
    }
}

/// @notice Fee-on-transfer ERC-20 mock (deducts 5% on transfers) to verify balance-delta rejection.
contract FeeOnTransferERC20 is ERC20 {
    uint256 public constant FEE_BPS = 500; // 5%

    constructor() ERC20("Fee Token", "FEE") {}

    function mint(address to, uint256 amount) external {
        _mint(to, amount);
    }

    function _update(address from, address to, uint256 value) internal override {
        if (from != address(0) && to != address(0)) {
            uint256 fee = (value * FEE_BPS) / 10_000;
            uint256 net = value - fee;
            super._update(from, address(0), fee);
            super._update(from, to, net);
        } else {
            super._update(from, to, value);
        }
    }
}

/// @notice ERC-20 that behaves normally on intake, then can be toggled to tax outbound transfers.
/// @dev Used to test YS-03 outbound balance-delta checks in settle (fallback to credit) and withdraw (revert).
contract ToggleOutboundFeeERC20 is ERC20 {
    bool public taxOutbound;

    constructor() ERC20("Toggle Fee", "TFEE") {}

    function mint(address to, uint256 amount) external {
        _mint(to, amount);
    }

    function setTaxOutbound(bool enabled) external {
        taxOutbound = enabled;
    }

    function _update(address from, address to, uint256 value) internal override {
        if (taxOutbound && from != address(0) && to != address(0)) {
            uint256 fee = value / 10; // 10%
            super._update(from, address(0), fee);
            super._update(from, to, value - fee);
        } else {
            super._update(from, to, value);
        }
    }
}

/// @notice Contract that reverts on receiving native BNB until `shouldRevert` is disabled.
contract RevertingReceiver {
    bool public shouldRevert = true;

    function setShouldRevert(bool val) external {
        shouldRevert = val;
    }

    function enterRaffle(YellowSlot ys, uint256 id) external {
        ys.enterRaffle(id);
    }

    function withdraw(YellowSlot ys, address token) external returns (uint256) {
        return ys.withdraw(token);
    }

    function withdrawTo(YellowSlot ys, address token, address recipient) external returns (uint256) {
        return ys.withdrawTo(token, recipient);
    }

    receive() external payable {
        if (shouldRevert) revert("RejectBNB");
    }
}

/// @notice Contract that attempts to reenter YellowSlot.withdraw(address(0)) when receiving BNB.
contract ReentrancyAttacker {
    YellowSlot public immutable ys;
    uint256 public reenterAttempts;
    bool public reenterSucceeded;
    bool public rejectOnReceive;

    constructor(YellowSlot _ys) {
        ys = _ys;
    }

    function setRejectOnReceive(bool val) external {
        rejectOnReceive = val;
    }

    function enterRaffle(uint256 id) external {
        ys.enterRaffle(id);
    }

    function attackWithdraw() external {
        ys.withdraw(address(0));
    }

    receive() external payable {
        if (rejectOnReceive) revert("Reject");
        if (reenterAttempts < 2) {
            reenterAttempts++;
            try ys.withdraw(address(0)) {
                reenterSucceeded = true;
            } catch {
                // Reentrancy blocked by ReentrancyGuard or zero credit
            }
        }
    }
}
