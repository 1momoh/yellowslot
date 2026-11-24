// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {Script, console2} from "forge-std/Script.sol";
import {YellowSlot} from "../src/YellowSlot.sol";
import {MockAgentRegistry} from "../src/mocks/MockAgentRegistry.sol";

/// @title Deploy
/// @notice Deploys YellowSlot (and MockAgentRegistry on BSC testnet when REGISTRY_ADDRESS is unset).
/// @dev Only supports BSC Testnet (chain 97) and BSC Mainnet (chain 56).
///      Requires an explicit OPERATOR on all chains and pins the BSC Mainnet registry and USDT addresses.
contract Deploy is Script {
    // Verified BSC Mainnet defaults (chain 56) - blocked unless ALLOW_MAINNET=1
    address internal constant BSC_MAINNET_REGISTRY = 0x60B9262456dE011F7d15a54CdD8c48bAaa8B022F;
    address internal constant BSC_MAINNET_USDT = 0x55d398326f99059fF775485246999027B3197955;

    // EIP-2935 block history contract (deployed on both BSC mainnet 56 and testnet 97)
    address internal constant EIP2935_HISTORY_CONTRACT = 0x0000F90827F1C53a10cb7A02335B175320002935;
    uint256 internal constant DEFAULT_COMMIT_DELAY_BLOCKS = 20;

    struct DeployConfig {
        bool isMainnet;
        uint64 commitDelayBlocks;
        address historyContract;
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

        uint256 rawDelay = vm.envOr("COMMIT_DELAY_BLOCKS", DEFAULT_COMMIT_DELAY_BLOCKS);
        require(
            rawDelay >= 16 && rawDelay <= 64,
            "Deploy: COMMIT_DELAY_BLOCKS out of range [16, 64]"
        );
        cfg.commitDelayBlocks = uint64(rawDelay);

        cfg.historyContract = EIP2935_HISTORY_CONTRACT;
        require(cfg.historyContract.code.length > 0, "Deploy: EIP-2935 history contract has no code");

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

    function _loadDeployerKey(bool isMainnet) internal view returns (uint256 pk) {
        if (isMainnet) {
            pk = vm.envOr("MAINNET_DEPLOYER_PK", uint256(0));
        } else {
            pk = vm.envOr("DEPLOYER_PK", uint256(0));
            if (pk == 0) pk = vm.envOr("PRIVATE_KEY", uint256(0));
        }
    }

    function run() external returns (YellowSlot yellowSlot, address registryAddr) {
        DeployConfig memory cfg = _loadConfig();
        uint256 pk = _loadDeployerKey(cfg.isMainnet);
        address expected = vm.envOr("EXPECTED_DEPLOYER", address(0));

        if (pk != 0) {
            address deployer = vm.addr(pk);
            console2.log("Deployer:", deployer);
            if (expected != address(0)) {
                require(deployer == expected, "Deploy: deployer key/address mismatch");
            }
            vm.startBroadcast(pk);
        } else {
            if (expected != address(0)) {
                require(msg.sender == expected, "Deploy: deployer address mismatch");
            }
            vm.startBroadcast();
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
            cfg.operatorAddr,
            allowedTokens,
            cfg.commitDelayBlocks,
            cfg.historyContract
        );

        vm.stopBroadcast();

        registryAddr = cfg.registryAddr;
        console2.log("Deployed YellowSlot:", address(yellowSlot));
        console2.log("Registry:", registryAddr);
        console2.log("Operator:", cfg.operatorAddr);
        console2.log("Commit Delay Blocks:", cfg.commitDelayBlocks);
        console2.log("History Contract:", cfg.historyContract);
        console2.log("Has Block History:", yellowSlot.hasBlockHistory());
        console2.log("Reveal Window Blocks:", yellowSlot.revealWindowBlocks());
    }
}
