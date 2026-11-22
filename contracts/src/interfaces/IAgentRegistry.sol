// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

/// @title IAgentRegistry
/// @notice Minimal view interface for the Binance Agent ID soulbound HandleRegistry.
interface IAgentRegistry {
    /// @notice Returns the handle registered to `account`, or empty string if none.
    function handleOf(address account) external view returns (string memory);

    /// @notice Returns the ERC-721 balance of `owner` (0 or 1 for soulbound Agent IDs).
    function balanceOf(address owner) external view returns (uint256);

    /// @notice Returns the owner address of `handle`, or address(0) if unregistered.
    function ownerOfHandle(string calldata handle) external view returns (address);
}
