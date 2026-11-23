// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {ERC20} from "@openzeppelin/contracts/token/ERC20/ERC20.sol";
import {YellowSlot} from "../../src/YellowSlot.sol";

/// @notice Mock EIP-2935 block history contract etched at 0x0000F90827F1C53a10cb7A02335B175320002935 in tests.
/// @dev Matches EIP-2935 calling convention: 32-byte big-endian block number calldata -> 32-byte hash return.
///      Reverts if block number is outside the 8190-block ring or hash is unset.
contract MockBlockHistory {
    mapping(uint256 => bytes32) public hashes;

    function setHash(uint256 blockNum, bytes32 h) external {
        hashes[blockNum] = h;
    }

    fallback() external {
        require(msg.data.length == 32, "MockBlockHistory: invalid calldata length");
        uint256 blockNum = abi.decode(msg.data, (uint256));
        require(blockNum < block.number && block.number - blockNum <= 8190, "MockBlockHistory: out of range");
        bytes32 h = hashes[blockNum];
        require(h != bytes32(0), "MockBlockHistory: unset hash");
        assembly {
            mstore(0x00, h)
            return(0x00, 0x20)
        }
    }
}

/// @notice Standard 18-decimal ERC-20 mock (e.g. BSC USDT).
contract MockERC20 is ERC20 {
    constructor(string memory name_, string memory symbol_) ERC20(name_, symbol_) {}

    function mint(address to, uint256 amount) external {
        _mint(to, amount);
    }
}

/// @notice ERC-20 mock whose `transferFrom` always reverts with a distinct custom error.
/// @dev Used to prove the creator Agent ID gate runs before any token pull in `createRaffle`.
contract RevertingTransferFromERC20 is ERC20 {
    error TransferFromBlocked();

    constructor() ERC20("Reverting TransferFrom", "RVT") {}

    function mint(address to, uint256 amount) external {
        _mint(to, amount);
    }

    function transferFrom(address, address, uint256) public pure override returns (bool) {
        revert TransferFromBlocked();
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
/// @dev Used to test outbound balance-delta checks in draw/void/refund (fallback to credit) and withdraw (revert).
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

    function createRaffle(
        YellowSlot ys,
        address prizeToken,
        uint256 prizeAmount,
        uint64 endTime,
        uint32 maxEntrants,
        bytes32 termsHash,
        uint256 drawBounty
    ) external payable returns (uint256) {
        return ys.createRaffle{value: msg.value}(prizeToken, prizeAmount, endTime, maxEntrants, termsHash, drawBounty);
    }

    function enterRaffle(YellowSlot ys, uint256 id) external {
        ys.enterRaffle(id);
    }

    function draw(YellowSlot ys, uint256 id) external {
        ys.draw(id);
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

/// @notice Minimal registry mock with independent balanceOf and handleOf controls (and no ownerOfHandle).
contract ConfigurableAgentRegistry {
    mapping(address => uint256) public balances;
    mapping(address => string) public handles;
    bool public revertHandleOf;

    function setBalance(address account, uint256 bal) external {
        balances[account] = bal;
    }

    function setHandle(address account, string calldata handle) external {
        handles[account] = handle;
    }

    function setRevertHandleOf(bool shouldRevert) external {
        revertHandleOf = shouldRevert;
    }

    function balanceOf(address owner) external view returns (uint256) {
        return balances[owner];
    }

    function handleOf(address account) external view returns (string memory) {
        if (revertHandleOf) revert("NoHandleOf");
        return handles[account];
    }
}

/// @notice Registry mock where `balanceOf` works normally, but any other call (including `handleOf`)
///         returns malformed ABI garbage bytes to prove YellowSlot never invokes non-balanceOf selectors.
contract MalformedExtraCallsRegistry {
    mapping(address => uint256) public balances;

    function setBalance(address account, uint256 bal) external {
        balances[account] = bal;
    }

    function balanceOf(address owner) external view returns (uint256) {
        return balances[owner];
    }

    fallback() external {
        assembly {
            mstore(0x00, 0xffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffff)
            return(0x00, 0x20)
        }
    }
}

/// @notice Receiver that burns all forwarded gas in an infinite loop on receive().
contract GasBurnerReceiver {
    function createRaffle(
        YellowSlot ys,
        address prizeToken,
        uint256 prizeAmount,
        uint64 endTime,
        uint32 maxEntrants,
        bytes32 termsHash,
        uint256 drawBounty
    ) external payable returns (uint256) {
        return ys.createRaffle{value: msg.value}(prizeToken, prizeAmount, endTime, maxEntrants, termsHash, drawBounty);
    }

    function enterRaffle(YellowSlot ys, uint256 id) external {
        ys.enterRaffle(id);
    }

    function draw(YellowSlot ys, uint256 id) external {
        ys.draw(id);
    }

    receive() external payable {
        while (true) {}
    }
}

/// @notice Receiver that tries to reenter draw / voidRaffle / refundEmpty / withdraw on receive().
contract SettlementReentrancyAttacker {
    YellowSlot public immutable ys;
    uint256 public targetId;
    uint8 public mode; // 0 = draw, 1 = voidRaffle, 2 = refundEmpty
    bool public reenterSucceeded;

    constructor(YellowSlot _ys) {
        ys = _ys;
    }

    function configure(uint256 id, uint8 _mode) external {
        targetId = id;
        mode = _mode;
        reenterSucceeded = false;
    }

    function createRaffle(
        address prizeToken,
        uint256 prizeAmount,
        uint64 endTime,
        uint32 maxEntrants,
        bytes32 termsHash,
        uint256 drawBounty
    ) external payable returns (uint256) {
        return ys.createRaffle{value: msg.value}(prizeToken, prizeAmount, endTime, maxEntrants, termsHash, drawBounty);
    }

    function enterRaffle(uint256 id) external {
        ys.enterRaffle(id);
    }

    receive() external payable {
        if (mode == 0) {
            try ys.draw(targetId) {
                reenterSucceeded = true;
            } catch {}
        } else if (mode == 1) {
            try ys.voidRaffle(targetId) {
                reenterSucceeded = true;
            } catch {}
        } else {
            try ys.refundEmpty(targetId) {
                reenterSucceeded = true;
            } catch {}
        }
    }
}

/// @notice History mock returning bytes32(0) for every lookup.
contract ZeroBlockHistory {
    fallback() external {
        assembly {
            mstore(0x00, 0)
            return(0x00, 0x20)
        }
    }
}

/// @notice History mock returning malformed (16-byte) data.
contract MalformedBlockHistory {
    fallback() external {
        assembly {
            mstore(0x00, 0x1234)
            return(0x00, 0x10)
        }
    }
}

/// @notice History mock that always reverts.
contract RevertingBlockHistory {
    fallback() external {
        revert("HistoryDown");
    }
}
