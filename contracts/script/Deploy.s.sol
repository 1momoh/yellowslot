// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {Script, console2} from "forge-std/Script.sol";
import {YellowSlot} from "../src/YellowSlot.sol";
import {IVRFCoordinatorV2Plus} from "../src/interfaces/IVRFCoordinatorV2Plus.sol";
import {MockAgentRegistry} from "../src/mocks/MockAgentRegistry.sol";

/// @title Deploy
/// @notice Deploys YellowSlot (and MockAgentRegistry on BSC testnet when REGISTRY_ADDRESS is unset).
/// @dev Only supports BSC Testnet (chain 97) and BSC Mainnet (chain 56).
///      Requires an explicit OPERATOR on all chains, preflights VRF coordinator proving key and config bounds,
///      and pins the BSC Mainnet registry and USDT addresses.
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
    address internal constant BSC_MAINNET_USDT = 0x55d398326f99059fF775485246999027B3197955;

    uint256 internal constant DEFAULT_CALLBACK_GAS_LIMIT = 200_000;
    uint256 internal constant DEFAULT_REQUEST_CONFIRMATIONS = 3;
    uint256 internal constant DEFAULT_DRAW_FEE = 0.002 ether;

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
            rawCallbackGasLimit >= 150_000 && rawCallbackGasLimit <= 2_500_000,
            "Deploy: CALLBACK_GAS_LIMIT out of range [150_000, 2_500_000]"
        );
        cfg.callbackGasLimit = uint32(rawCallbackGasLimit);

        uint256 rawRequestConfirmations = vm.envOr("REQUEST_CONFIRMATIONS", DEFAULT_REQUEST_CONFIRMATIONS);
        require(
            rawRequestConfirmations >= 3 && rawRequestConfirmations <= 200,
            "Deploy: REQUEST_CONFIRMATIONS out of range [3, 200]"
        );
        cfg.requestConfirmations = uint16(rawRequestConfirmations);

        // Preflight coordinator proving key and config bounds (YS2-01)
        IVRFCoordinatorV2Plus coord = IVRFCoordinatorV2Plus(cfg.coordinator);
        (bool keyExists,) = coord.s_provingKeys(cfg.keyHash);
        require(keyExists, "Deploy: VRF_KEY_HASH not registered on coordinator");

        (uint16 minConfirmations, uint32 maxGasLimit,,,,,,,) = coord.s_config();
        require(
            minConfirmations <= cfg.requestConfirmations,
            "Deploy: REQUEST_CONFIRMATIONS below coordinator minimum"
        );
        require(
            maxGasLimit >= cfg.callbackGasLimit,
            "Deploy: CALLBACK_GAS_LIMIT exceeds coordinator maxGasLimit"
        );

        cfg.drawFee = vm.envOr("DRAW_FEE", DEFAULT_DRAW_FEE);
        require(cfg.drawFee >= 0.0005 ether, "Deploy: DRAW_FEE below MIN_DRAW_FEE");

        cfg.usdt = vm.envOr("USDT_ADDRESS", address(0));
        if (cfg.usdt != address(0)) {
            if (cfg.isMainnet) {
                require(cfg.usdt == BSC_MAINNET_USDT, "Deploy: mainnet initial token must be pinned BSC USDT");
            }
            require(cfg.usdt.code.length > 0, "Deploy: USDT_ADDRESS has no code");
        }

        cfg.operatorAddr = vm.envOr("OPERATOR_ADDRESS", vm.envOr("OPERATOR", address(0)));
        require(cfg.operatorAddr != address(0), "Deploy: explicit OPERATOR required on all chains");

        if (cfg.isMainnet) {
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
