// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

/// @title IAgentRegistry
/// @notice Minimal view interface for the SPACE ID Agent ID ERC-721 soulbound registry.
/// @dev Official membership check is `balanceOf(account) > 0`.
///      Display names (`handleOf`) are resolved off-chain only; name-to-address resolution (`ownerOfHandle`) is omitted.
interface IAgentRegistry {
    /// @notice Returns the ERC-721 balance of `owner` (> 0 means the address holds an Agent ID).
    function balanceOf(address owner) external view returns (uint256);
}
