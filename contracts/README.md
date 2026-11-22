# YellowSlot Smart Contracts

Agent ID-gated raffles (Chainlink VRF v2.5) and FCFS slot drops (free allowlists and paid slots) on BNB Chain.

## Architecture

- [`src/YellowSlot.sol`](src/YellowSlot.sol) — Core contract with immutable Agent ID registry, immutable Chainlink VRF v2.5 coordinator, isolated per-raffle VRF subscriptions, minimal VRF callback + permissionless settlement with automatic prize push (and credit fallback), pull-based withdrawals (`withdraw` / `withdrawTo`), and operator pause/allowlist controls.
- [`src/interfaces/IAgentRegistry.sol`](src/interfaces/IAgentRegistry.sol) — Minimal view interface for the soulbound `HandleRegistry`.
- [`src/interfaces/IVRFCoordinatorV2Plus.sol`](src/interfaces/IVRFCoordinatorV2Plus.sol) — Minimal Chainlink VRF v2.5 coordinator interface (including `cancelSubscription`).
- [`src/mocks/MockAgentRegistry.sol`](src/mocks/MockAgentRegistry.sol) — Testnet/local soulbound Agent ID registry with open `mint(handle)` and owner `mintTo(handle, to)`.
- [`script/Deploy.s.sol`](script/Deploy.s.sol) — Deployment script supporting only BSC Testnet (chain 97) and BSC Mainnet (chain 56) with strict range checks, code checks, and mainnet guards (`ALLOW_MAINNET=1`, explicit `OPERATOR_ADDRESS`, pinned mainnet registry).

## Security & Operational Model

- **Minimal VRF callback & permissionless settlement**: `rawFulfillRandomWords` only validates the coordinator and active request, stores `randomWord`, transitions `Drawing -> Drawn`, clears `requestIdToRaffleId`, and emits `RandomnessFulfilled`. Anyone can then call `settle(id)` to select the winner in O(1) (`entrants[randomWord % n]`) and push the prize automatically (50,000 gas stipend for BNB; atomic exact-delta transfer for ERC-20). If pushing fails, the prize is credited to the winner's pull balance (`PrizeCredited`).
- **Stale request recovery (`rerequestDraw`)**: If a raffle remains in `Drawing` for at least `STALE_REQUEST_AFTER` (7 days), anyone may call `rerequestDraw(id)` to issue a fresh VRF request. Any late callback from the superseded request is ignored. Trade-off: recovers stranded raffles at the cost of a new VRF fee (funded via `topUpDraw(id)` if needed) and discarding a delayed fulfillment of the prior request.
- **Isolated per-raffle VRF subscriptions**: Each `createRaffle` creates its own VRF v2.5 subscription, adds `YellowSlot` as consumer, and funds it with the snapshotted `drawFee` (`>= MIN_DRAW_FEE = 0.0005 BNB`). Anyone can top up an active raffle's subscription via `topUpDraw(id)`. After `settle` or `refundEmpty`, `YellowSlot` cancels the raffle's subscription in a `try/catch` and credits any unused BNB back to the creator; if cancellation fails (`SubscriptionCancelFailed`), anyone can retry later via `reclaimDrawFee(id)`. `receive()` only accepts BNB from the immutable VRF coordinator.
- **Token allowlist & safety**: Only vetted, fixed-balance, non-rebasing BEP-20 tokens (e.g. BSC USDT) should be allowlisted. Both inbound (`_pullExactToken`) and outbound (`_pushExactToken`) ERC-20 transfers enforce exact contract and recipient balance deltas. Delisting a token (`setTokenAllowed(token, false)`) blocks new raffles, new slot drops, and new claims on existing paid drops, but **never** blocks `settle`, `refundEmpty`, `withdraw`, or `withdrawTo`.
- **Pooled credits & `withdrawTo`**: Credits are pooled per `(account, token)` across raffle prize fallbacks, empty-raffle refunds, reclaimed draw fees, and paid slot-drop proceeds. Per-drop gross proceeds can be reconstructed from `SlotClaimed` events. Credit owners can redeem via `withdraw(token)` or `withdrawTo(token, recipient)` (e.g. for smart wallets that reject direct BNB transfers).
- **Pause semantics**: The immutable operator can pause `createRaffle`, `enterRaffle`, `createSlotDrop`, and `claimSlot`. Block time continues while paused and deadlines are not extended on unpause, which shortens the practical entry/claim window. `requestDraw`, `rerequestDraw`, `rawFulfillRandomWords`, `settle`, `refundEmpty`, `topUpDraw`, `reclaimDrawFee`, `closeSlotDrop`, `withdraw`, and `withdrawTo` are never blocked by pause.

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
- Optional overrides: `REGISTRY_ADDRESS` (deploys `MockAgentRegistry` if unset on chain 97), `VRF_COORDINATOR`, `VRF_KEY_HASH`, `CALLBACK_GAS_LIMIT` (default `200000`, range `100000..2500000`), `REQUEST_CONFIRMATIONS` (default `3`, range `3..200`), `DRAW_FEE` (default `0.005 ether`, min `0.0005 ether`), `OPERATOR_ADDRESS`, `USDT_ADDRESS`
- Mainnet (chain 56) additionally requires `ALLOW_MAINNET=1`, an explicit `OPERATOR_ADDRESS`, and pins `REGISTRY_ADDRESS` to `0x60B9262456dE011F7d15a54CdD8c48bAaa8B022F` (never deploys the mock).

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
