// SPDX-License-Identifier: MIT
pragma solidity 0.8.19;

// Compile-only shim so Foundry auto-detects solc 0.8.19 for the vendored
// Chainlink VRFCoordinatorV2_5 and emits its artifact for vm.deployCode().
// solhint-disable-next-line no-unused-import
import {VRFCoordinatorV2_5} from "@chainlink/contracts/src/v0.8/vrf/dev/VRFCoordinatorV2_5.sol";
