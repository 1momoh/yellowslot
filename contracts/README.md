# YellowSlot Smart Contracts

Agent ID-gated raffles (Chainlink VRF v2.5) and FCFS slot drops (free allowlists and paid slots) on BNB Chain.

## Architecture

- [`src/YellowSlot.sol`](src/YellowSlot.sol) — Core contract with immutable Agent ID registry, immutable Chainlink VRF v2.5 coordinator, contract-owned VRF subscription, creator-funded `drawFee`, pull-based withdrawals, and operator pause/allowlist controls.
- [`src/interfaces/IAgentRegistry.sol`](src/interfaces/IAgentRegistry.sol) — Minimal view interface for the soulbound `HandleRegistry`.
- [`src/interfaces/IVRFCoordinatorV2Plus.sol`](src/interfaces/IVRFCoordinatorV2Plus.sol) — Minimal Chainlink VRF v2.5 coordinator interface.
- [`src/mocks/MockAgentRegistry.sol`](src/mocks/MockAgentRegistry.sol) — Testnet/local soulbound Agent ID registry with open `mint(handle)` and owner `mintTo(handle, to)`.
- [`script/Deploy.s.sol`](script/Deploy.s.sol) — Deployment script with BSC testnet defaults and mainnet safety guard (`ALLOW_MAINNET=1`).

## Build & Test

```bash
export PATH="$HOME/.foundry/bin:$PATH"
forge build
forge test -vv
```

## Deploy to BSC Testnet (Chain 97)

Set the required environment variables (never commit `.env`):

- `BSC_TESTNET_RPC` — BSC Testnet RPC URL
- `BSCSCAN_API_KEY` — BscScan API key (for verification)
- `PRIVATE_KEY` — Deployer private key (funded with tBNB)
- Optional overrides: `REGISTRY_ADDRESS` (deploys `MockAgentRegistry` if unset on chain 97), `VRF_COORDINATOR`, `VRF_KEY_HASH`, `CALLBACK_GAS_LIMIT`, `REQUEST_CONFIRMATIONS`, `DRAW_FEE`, `OPERATOR_ADDRESS`, `USDT_ADDRESS`

```bash
forge script script/Deploy.s.sol:Deploy \
  --rpc-url bsc_testnet \
  --private-key "$PRIVATE_KEY" \
  --broadcast
```

## Verify on BscScan

```bash
forge verify-contract \
  --chain 97 \
  --etherscan-api-key "$BSCSCAN_API_KEY" \
  --watch \
  <YELLOWSLOT_ADDRESS> \
  src/YellowSlot.sol:YellowSlot \
  --constructor-args $(cast abi-encode \
    "constructor(address,address,bytes32,uint32,uint16,address,uint256,address[])" \
    <REGISTRY> <COORDINATOR> <KEY_HASH> <CALLBACK_GAS_LIMIT> <REQUEST_CONFIRMATIONS> <OPERATOR> <DRAW_FEE> "[]")
```
