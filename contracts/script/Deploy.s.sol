// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {Script, console2} from "forge-std/Script.sol";
import {YellowSlot} from "../src/YellowSlot.sol";
import {MockAgentRegistry} from "../src/mocks/MockAgentRegistry.sol";

/// @title Deploy
/// @notice Deploys YellowSlot (and MockAgentRegistry on BSC testnet when REGISTRY_ADDRESS is unset).
/// @dev Only supports BSC Testnet (chain 97) and BSC Mainnet (chain 56).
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

    uint256 internal constant DEFAULT_CALLBACK_GAS_LIMIT = 200_000;
    uint256 internal constant DEFAULT_REQUEST_CONFIRMATIONS = 3;
    uint256 internal constant DEFAULT_DRAW_FEE = 0.005 ether;

    struct DeployConfig {
        bool isMainnet;
        address coordinator;
        bytes32 keyHash;
        uint32 callbackGasLimit;
        uint16 requestConfirmations;
        uint256 drawFee;
        address usdt;
        address operatorAddr;
        address registryAddr;
    }

    function _loadConfig() internal view returns (DeployConfig memory cfg) {
        require(block.chainid == 97 || block.chainid == 56, "Deploy: unsupported chain (only 97 or 56)");

        cfg.isMainnet = block.chainid == 56;
        if (cfg.isMainnet) {
            require(
                vm.envOr("ALLOW_MAINNET", uint256(0)) == 1,
                "Deploy: refusing BSC mainnet deploy without ALLOW_MAINNET=1"
            );
        }

        address defaultCoord = cfg.isMainnet ? BSC_MAINNET_VRF_COORDINATOR : BSC_TESTNET_VRF_COORDINATOR;
        bytes32 defaultKeyHash = cfg.isMainnet ? BSC_MAINNET_KEY_HASH : BSC_TESTNET_KEY_HASH;

        cfg.coordinator = vm.envOr("VRF_COORDINATOR", defaultCoord);
        cfg.keyHash = vm.envOr("VRF_KEY_HASH", defaultKeyHash);
        require(cfg.coordinator != address(0), "Deploy: VRF_COORDINATOR is zero");
        require(cfg.coordinator.code.length > 0, "Deploy: VRF_COORDINATOR has no code");
        require(cfg.keyHash != bytes32(0), "Deploy: VRF_KEY_HASH is zero");

        uint256 rawCallbackGasLimit = vm.envOr("CALLBACK_GAS_LIMIT", DEFAULT_CALLBACK_GAS_LIMIT);
        require(
            rawCallbackGasLimit >= 100_000 && rawCallbackGasLimit <= 2_500_000,
            "Deploy: CALLBACK_GAS_LIMIT out of range [100_000, 2_500_000]"
        );
        cfg.callbackGasLimit = uint32(rawCallbackGasLimit);

        uint256 rawRequestConfirmations = vm.envOr("REQUEST_CONFIRMATIONS", DEFAULT_REQUEST_CONFIRMATIONS);
        require(
            rawRequestConfirmations >= 3 && rawRequestConfirmations <= 200,
            "Deploy: REQUEST_CONFIRMATIONS out of range [3, 200]"
        );
        cfg.requestConfirmations = uint16(rawRequestConfirmations);

        cfg.drawFee = vm.envOr("DRAW_FEE", DEFAULT_DRAW_FEE);
        require(cfg.drawFee >= 0.0005 ether, "Deploy: DRAW_FEE below MIN_DRAW_FEE");

        cfg.usdt = vm.envOr("USDT_ADDRESS", address(0));
        if (cfg.usdt != address(0)) {
            require(cfg.usdt.code.length > 0, "Deploy: USDT_ADDRESS has no code");
        }

        cfg.operatorAddr = vm.envOr("OPERATOR_ADDRESS", vm.envOr("OPERATOR", address(0)));
        if (cfg.isMainnet) {
            require(cfg.operatorAddr != address(0), "Deploy: explicit OPERATOR required on mainnet");
            cfg.registryAddr = vm.envOr("REGISTRY_ADDRESS", BSC_MAINNET_REGISTRY);
            require(
                cfg.registryAddr == BSC_MAINNET_REGISTRY,
                "Deploy: REGISTRY_ADDRESS must equal BSC mainnet HandleRegistry"
            );
            require(cfg.registryAddr.code.length > 0, "Deploy: mainnet registry has no code");
        } else {
            cfg.registryAddr = vm.envOr("REGISTRY_ADDRESS", address(0));
            if (cfg.registryAddr != address(0)) {
                require(cfg.registryAddr.code.length > 0, "Deploy: REGISTRY_ADDRESS has no code");
            }
        }
    }

    function run() external returns (YellowSlot yellowSlot, address registryAddr) {
        DeployConfig memory cfg = _loadConfig();

        vm.startBroadcast();

        if (cfg.operatorAddr == address(0)) {
            // Only reachable on chain 97
            cfg.operatorAddr = msg.sender;
        }

        if (cfg.registryAddr == address(0)) {
            // Only reachable on chain 97; never deploy mock on mainnet
            require(!cfg.isMainnet, "Deploy: refusing to deploy MockAgentRegistry on mainnet");
            MockAgentRegistry mockRegistry = new MockAgentRegistry();
            cfg.registryAddr = address(mockRegistry);
            console2.log("Deployed MockAgentRegistry:", cfg.registryAddr);
        }

        address[] memory allowedTokens;
        if (cfg.usdt != address(0)) {
            allowedTokens = new address[](1);
            allowedTokens[0] = cfg.usdt;
        } else {
            allowedTokens = new address[](0);
        }

        yellowSlot = new YellowSlot(
            cfg.registryAddr,
            cfg.coordinator,
            cfg.keyHash,
            cfg.callbackGasLimit,
            cfg.requestConfirmations,
            cfg.operatorAddr,
            cfg.drawFee,
            allowedTokens
        );

        vm.stopBroadcast();

        registryAddr = cfg.registryAddr;
        console2.log("Deployed YellowSlot:", address(yellowSlot));
        console2.log("Registry:", registryAddr);
        console2.log("VRF Coordinator:", cfg.coordinator);
        console2.log("Callback Gas Limit:", cfg.callbackGasLimit);
        console2.log("Request Confirmations:", cfg.requestConfirmations);
        console2.log("Draw Fee:", cfg.drawFee);
        console2.log("Operator:", cfg.operatorAddr);
    }
}
