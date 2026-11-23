// SPDX-License-Identifier: MIT
pragma solidity 0.8.24;

import {ERC721} from "@openzeppelin/contracts/token/ERC721/ERC721.sol";
import {Ownable} from "@openzeppelin/contracts/access/Ownable.sol";
import {IAgentRegistry} from "../interfaces/IAgentRegistry.sol";

/// @title MockAgentRegistry
/// @notice Testnet and unit-test soulbound Agent ID registry matching HandleRegistry view semantics.
contract MockAgentRegistry is ERC721, Ownable, IAgentRegistry {
    uint8 public constant MAX_LEN = 64;

    /// @notice Optional display-only handle for testnet frontend display.
    mapping(address => string) public handleOf;

    event HandleMinted(bytes32 indexed labelhash, address indexed owner, string handle);

    error InvalidHandle();
    error HandleTaken();
    error AddressHasHandle();
    error Soulbound();
    error ZeroAddress();

    constructor() ERC721("Mock SPACE ID Agent ID", "mAI") Ownable(msg.sender) {}

    /// @notice Open mint for testnet demos: mints `handle` (lowercase a-z0-9) to msg.sender.
    function mint(string calldata handle) external {
        _mintHandle(handle, msg.sender);
    }

    /// @notice Owner-only mint for test setups: mints `handle` to `to`.
    function mintTo(string calldata handle, address to) external onlyOwner {
        _mintHandle(handle, to);
    }

    /// @notice Owner-only registration for test setups: sets balance 1 for `to` with an optional display `handle`.
    /// @dev If `handle` is empty, mints a soulbound token with tokenId = uint256(uint160(to)) and empty handleOf.
    function register(address to, string calldata handle) external onlyOwner {
        if (bytes(handle).length == 0) {
            if (to == address(0)) revert ZeroAddress();
            if (balanceOf(to) != 0) revert AddressHasHandle();
            uint256 tokenId = uint256(uint160(to));
            if (_ownerOf(tokenId) != address(0)) revert HandleTaken();
            _mint(to, tokenId);
            emit HandleMinted(bytes32(tokenId), to, "");
        } else {
            _mintHandle(handle, to);
        }
    }

    /// @inheritdoc IAgentRegistry
    function balanceOf(address owner) public view override(ERC721, IAgentRegistry) returns (uint256) {
        return super.balanceOf(owner);
    }

    /// @notice Validates that `handle` is 1..64 bytes of lowercase ASCII [a-z0-9].
    function isValidHandle(string calldata handle) public pure returns (bool) {
        bytes calldata b = bytes(handle);
        if (b.length == 0 || b.length > MAX_LEN) return false;
        for (uint256 i = 0; i < b.length; ++i) {
            uint8 c = uint8(b[i]);
            if (!((c >= 0x61 && c <= 0x7a) || (c >= 0x30 && c <= 0x39))) {
                return false;
            }
        }
        return true;
    }

    function _mintHandle(string calldata handle, address to) private {
        if (to == address(0)) revert ZeroAddress();
        if (!isValidHandle(handle)) revert InvalidHandle();
        if (balanceOf(to) != 0) revert AddressHasHandle();
        bytes32 label = keccak256(bytes(handle));
        if (_ownerOf(uint256(label)) != address(0)) revert HandleTaken();

        handleOf[to] = handle;
        _mint(to, uint256(label));
        emit HandleMinted(label, to, handle);
    }

    function _update(address to, uint256 tokenId, address auth) internal override returns (address) {
        if (_ownerOf(tokenId) != address(0)) revert Soulbound();
        return super._update(to, tokenId, auth);
    }

    function approve(address, uint256) public pure override {
        revert Soulbound();
    }

    function setApprovalForAll(address, bool) public pure override {
        revert Soulbound();
    }
}
