// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {Script, console2} from "forge-std/Script.sol";
import {YellowSlot} from "../src/YellowSlot.sol";
import {MockAgentRegistry} from "../src/mocks/MockAgentRegistry.sol";

/// @title Deploy
/// @notice Deploys YellowSlot (and MockAgentRegistry on BSC testnet when REGISTRY_ADDRESS is unset).
contract Deploy is Script {
    // Verified Chainlink VRF v2.5 BSC Testnet defaults (chain 97)
    address internal constant BSC_TESTNET_VRF_COORDINATOR = 0xDA3b641D438362C440Ac5458c57e00a712b66700;
    bytes32 internal constant BSC_TESTNET_KEY_HASH =
        0x8596b430971ac45bdf6088665b9ad8e8630c9d5049ab54b14dff711bee7c0e26;

    // Verified BSC Mainnet defaults (chain 56) - blocked unless ALLOW_MAINNET=1
    address internal constant BSC_MAINNET_REGISTRY = 0x60B9262456dE011F7d15a54CdD8c48bAaa8B022F;
    address internal constant BSC_MAINNET_VRF_COORDINATOR = 0xd691f04bc0C9a24Edb78af9E005Cf85768F694C9;
    bytes32 internal constant BSC_MAINNET_KEY_HASH =
        0x130dba50ad435d4ecc214aad0d5820474137bd68e7e77724144f27c3c377d3d4;

    function run() external returns (YellowSlot yellowSlot, address registryAddr) {
        if (block.chainid == 56) {
            require(
                vm.envOr("ALLOW_MAINNET", uint256(0)) == 1,
                "Deploy: refusing BSC mainnet deploy without ALLOW_MAINNET=1"
            );
        }

        address defaultCoord = block.chainid == 56 ? BSC_MAINNET_VRF_COORDINATOR : BSC_TESTNET_VRF_COORDINATOR;
        bytes32 defaultKeyHash = block.chainid == 56 ? BSC_MAINNET_KEY_HASH : BSC_TESTNET_KEY_HASH;

        address coordinator = vm.envOr("VRF_COORDINATOR", defaultCoord);
        bytes32 keyHash = vm.envOr("VRF_KEY_HASH", defaultKeyHash);
        uint32 callbackGasLimit = uint32(vm.envOr("CALLBACK_GAS_LIMIT", uint256(250_000)));
        uint16 requestConfirmations = uint16(vm.envOr("REQUEST_CONFIRMATIONS", uint256(3)));
        uint256 drawFee = vm.envOr("DRAW_FEE", uint256(0.005 ether));
        address usdt = vm.envOr("USDT_ADDRESS", address(0));
        registryAddr = vm.envOr("REGISTRY_ADDRESS", block.chainid == 56 ? BSC_MAINNET_REGISTRY : address(0));

        vm.startBroadcast();

        address operatorAddr = vm.envOr("OPERATOR_ADDRESS", msg.sender);

        if (registryAddr == address(0)) {
            require(block.chainid == 97 || block.chainid == 31337, "Deploy: REGISTRY_ADDRESS required on this chain");
            MockAgentRegistry mockRegistry = new MockAgentRegistry();
            registryAddr = address(mockRegistry);
            console2.log("Deployed MockAgentRegistry:", registryAddr);
        }

        address[] memory allowedTokens;
        if (usdt != address(0)) {
            allowedTokens = new address[](1);
            allowedTokens[0] = usdt;
        } else {
            allowedTokens = new address[](0);
        }

        yellowSlot = new YellowSlot(
            registryAddr,
            coordinator,
            keyHash,
            callbackGasLimit,
            requestConfirmations,
            operatorAddr,
            drawFee,
            allowedTokens
        );

        vm.stopBroadcast();

        console2.log("Deployed YellowSlot:", address(yellowSlot));
        console2.log("VRF Subscription ID:", yellowSlot.subscriptionId());
        console2.log("Registry:", registryAddr);
        console2.log("Operator:", operatorAddr);
    }
}
