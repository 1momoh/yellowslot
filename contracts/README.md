# YellowSlot Smart Contracts

Agent ID-gated raffles (Chainlink VRF v2.5) and FCFS slot drops (free allowlists and paid slots) on BNB Chain.

## Architecture

- [`src/YellowSlot.sol`](src/YellowSlot.sol) — Core contract with immutable Agent ID registry, immutable Chainlink VRF v2.5 coordinator, isolated per-raffle VRF subscriptions, minimal VRF callback + permissionless settlement with gas-bounded prize push (and credit fallback), authenticated VRF retry, strand-protection exits, standalone fee reclaim, pull-based withdrawals (`withdraw` / `withdrawTo`), and operator pause/allowlist controls.
- [`src/interfaces/IAgentRegistry.sol`](src/interfaces/IAgentRegistry.sol) — Minimal view interface for the soulbound `HandleRegistry`.
- [`src/interfaces/IVRFCoordinatorV2Plus.sol`](src/interfaces/IVRFCoordinatorV2Plus.sol) — Minimal Chainlink VRF v2.5 coordinator interface (`createSubscription`, `addConsumer`, `fundSubscriptionWithNative`, `cancelSubscription`, `requestRandomWords`, `pendingRequestExists`, `getSubscription`, `s_provingKeys`, `s_config`).
- [`src/mocks/MockAgentRegistry.sol`](src/mocks/MockAgentRegistry.sol) — Testnet/local soulbound Agent ID registry with open `mint(handle)` and owner `mintTo(handle, to)`.
- [`script/Deploy.s.sol`](script/Deploy.s.sol) — Deployment script supporting only BSC Testnet (chain 97) and BSC Mainnet (chain 56) with strict range checks, coordinator proving-key & config preflight, explicit `OPERATOR` on all chains, and mainnet guards (`ALLOW_MAINNET=1`, pinned mainnet registry, pinned mainnet USDT `0x55d398326f99059fF775485246999027B3197955`).

## Raffle State Machine

```text
None ──(createRaffle)──> Open ──(requestDraw)──> Drawing ──(rawFulfillRandomWords)──> Drawn ──(settle)──> Completed
                           │                        │
                           ├──(refundEmpty)─────────┼──> Refunded
                           ├──(refundUndrawn, 14d)──┤
                           │                        └──(abortStuckDraw, 30d)──> Refunded
                           │
                     (Completed or Refunded) ──(reclaimDrawFee)──> unused native BNB credited to creator
```

## Rules Every Entrant Should Know

- **Exact deadlines & ordering rules**:
  - **Entry / claim cutoff**: Entries (`enterRaffle`) and slot claims (`claimSlot`) are accepted strictly while `block.timestamp < endTime`. At `block.timestamp >= endTime`, entries/claims close.
  - **Draw from `endTime`**: Starting at `block.timestamp >= endTime`, **anyone** can call `requestDraw(id)` for an entered raffle (or `refundEmpty(id)` if zero entrants).
  - **`refundUndrawn` at `endTime + 14 days`**: Starting at `block.timestamp >= endTime + 14 days` (`DRAW_GRACE`), **anyone** can call `refundUndrawn(id)` on an entered `Open` raffle. At or after `endTime + 14 days`, `requestDraw(id)` and `refundUndrawn(id)` race — whichever transaction lands first wins.
  - **`abortStuckDraw` at `drawRequestedAt + 30 days`**: Starting at `block.timestamp >= drawRequestedAt + 30 days` (`STUCK_DRAW_AFTER`), **anyone** can call `abortStuckDraw(id)` on a `Drawing` raffle (`drawRequestedAt` is set on `requestDraw` and reset on any accepted `rerequestDraw`). At or after `drawRequestedAt + 30 days`, `abortStuckDraw(id)` races with a valid late VRF fulfillment (`rawFulfillRandomWords`) or, if no request is pending, with `rerequestDraw(id)` — whichever transaction lands first wins.
- **Entry window**: Raffles accept entries while `Open`, `block.timestamp < endTime`, and `entrantCount < maxEntrants` (one entry per soulbound Agent ID handle). Slot drops accept claims while not closed, `block.timestamp < endTime`, and `claimedCount < maxSlots` (one claim per handle).
- **Permissionless draw initiation (`requestDraw`)**: Starting at exact `endTime` (`block.timestamp >= endTime`), **anyone** can call `requestDraw(id)` for an entered raffle, provided the VRF lane is compatible and the raffle's subscription holds at least `requiredDrawBalance()` in native BNB (a transaction-independent admission estimate / worst-case at the lane max gas price computed from live coordinator config). If underfunded, `requestDraw` reverts with `InsufficientDrawBalance(required, available)` and the raffle stays `Open` so anyone can call `topUpDraw(id)` (or inspect `drawFundingStatus(id)` / `requiredDrawBalance()` / `currentDrawDeposit()`).
- **14-day draw-initiation window (`refundUndrawn`)**: If an entered raffle remains `Open` with no draw requested by `endTime + 14 days` (`DRAW_GRACE`), **anyone** can call `refundUndrawn(id)` to return the escrowed prize to the creator (and then `reclaimDrawFee(id)`). This exit is unconditional once 14 days have elapsed — it applies even on a healthy VRF lane. At or after `endTime + 14 days`, whichever of `requestDraw(id)` or `refundUndrawn(id)` lands first wins.
- **30-day stuck-draw exit (`abortStuckDraw`) & ordering risk**: Once in `Drawing`, if no randomness fulfillment lands by `drawRequestedAt + 30 days` (`STUCK_DRAW_AFTER`), **anyone** can call `abortStuckDraw(id)` to refund the prize to the creator — regardless of whether a VRF commitment is still pending or was consumed by a failed callback. If no request is pending, `rerequestDraw(id)` also remains available and whichever lands first wins. **Ordering risk**: if a pending VRF request still has a valid late proof available when `abortStuckDraw` becomes eligible at day 30, transaction ordering decides whether fulfillment records the winner (`Drawn`) or `abortStuckDraw` refunds the creator (`Refunded`). If a late proof lands after `abortStuckDraw`, `YellowSlot` ignores the callback, though the coordinator may still bill the subscription. If a pending request never clears on the coordinator, the prize is refundable at day 30 while unused VRF subscription BNB remains locked until the commitment clears.
- **Pause semantics**: The operator can pause `createRaffle`, `enterRaffle`, `createSlotDrop`, and `claimSlot`. Block time continues while paused and deadlines are **not** extended on unpause, which can shorten the effective entry/claim window. Draws, retries, fulfillment, settlement, refunds, aborts, top-ups, fee reclaims, slot-drop closures, and withdrawals are never blocked by pause.
- **Operator powers**: The immutable `operator` can **only** (1) pause/unpause new creations, entries, and claims, (2) add or remove ERC-20 tokens from `allowedTokens` (delisting blocks new products and new paid claims in that token, never settlement, refunds, aborts, or withdrawals), and (3) update `drawFee` for **future** raffles only (`>= 0.0005 BNB`; actual creation deposit is `max(drawFee, requiredDrawBalance())`). The operator has no sweep, arbitrary payout, terms-mutation, VRF-config, or credit-confiscation powers.
- **Coordinator-admin trust**: The immutable Chainlink VRF v2.5 coordinator owner controls proving-key registration and `s_config` billing/bounds parameters. `YellowSlot`'s `receive()` gate rejects unsolicited coordinator transfers so a coordinator-admin `ownerCancelSubscription` reverts and rolls back; key deregistration or incompatible config changes are mitigated by `VRFLaneUnavailable` (enforced in `createRaffle`, `requestDraw`, and `rerequestDraw`), `refundUndrawn` (14 days), and `abortStuckDraw` (30 days).

## Security & Operational Model

- **Minimal VRF callback & permissionless settlement**: `rawFulfillRandomWords` only validates the coordinator and active request, stores `randomWord`, transitions `Drawing -> Drawn`, clears `requestIdToRaffleId`, and emits `RandomnessFulfilled`. `MIN_CALLBACK_GAS_LIMIT` is `150_000` (`>= 2x` measured cold callback gas). Anyone can then call `settle(id)` to select the winner in O(1) (`entrants[randomWord % n]`) and push the prize automatically: native BNB uses a zero-output assembly `CALL` (`50_000` gas, discarding returndata) and ERC-20 uses a gas-bounded self-call (`100_000` gas) with `SETTLE_FALLBACK_GAS_RESERVE` (`60_000` gas) reserved so the fallback credit (`PrizeCredited`) always fits.
- **Admission estimate / worst-case funding guard (`requiredDrawBalance`, `currentDrawDeposit`, `drawFundingStatus`)**: `requiredDrawBalance()` computes a transaction-independent **admission estimate / worst-case at the lane max gas price** from live coordinator inputs (`s_provingKeys(vrfKeyHash).maxGas`, `s_config().gasAfterPaymentCalculation`, `s_config().nativePremiumPercentage`, `s_config().fulfillmentFlatFeeNativePPM`) combined with `VRF_VERIFICATION_GAS = 175_000` and `callbackGasLimit`:
  `((VRF_VERIFICATION_GAS + callbackGasLimit + gasAfterPaymentCalculation) * laneMaxGas * (100 + nativePremiumPercentage)) / 100 + 1e12 * fulfillmentFlatFeeNativePPM`.
  - This is an admission estimate, not an immutable billing guarantee: the coordinator meters actual fulfillment gas and reads `s_config()` at fulfillment time, so **extra top-up via `topUpDraw(id)` may be needed if coordinator config changes** after raffle creation or draw request (or if a prior billed callback failure reduces subscription balance).
  - `createRaffle` verifies `_requireVRFLaneAvailable()` before collecting funds and requires `currentDrawDeposit() = max(drawFee, requiredDrawBalance())` (snapshotted in `drawFeePaid` for accounting only). At the live BSC parameters (`gasAfterPaymentCalculation = 48_500`, `nativePremiumPercentage = 60`, `fulfillmentFlatFeeNativePPM = 0`, `callbackGasLimit = 200_000`), this quote is **0.135520 BNB** on BSC mainnet (200 gwei lane) and **0.033880 BNB** on BSC testnet (50 gwei lane) — both above Chainlink's published service estimate (0.128000 BNB / 0.032000 BNB) with margin. It is a **refundable deposit** (only the actual VRF fulfillment cost, normally a few cents, is consumed; the unused remainder returns to the creator via `reclaimDrawFee(id)`).
  - Both `requestDraw(id)` and `rerequestDraw(id)` require the subscription's live `nativeBalance >= requiredDrawBalance()` (independent of `tx.gasprice` and independent of the original `drawFeePaid`). If underfunded, the call reverts with `InsufficientDrawBalance(required, available)` and leaves the raffle `Open` (or `Drawing`), allowing `topUpDraw(id)` or later timed recovery. `drawFundingStatus(id)` returns `(required, available)` and reverts `RaffleNotFound` for unknown IDs.
- **Authenticated retry (`rerequestDraw`)**: Timed supersession is not used in `rerequestDraw`; retry is allowed **only** when `state == Drawing` **and** `vrfCoordinator.pendingRequestExists(subId) == false` (plus lane and funding checks). Because each raffle owns an isolated subscription with `YellowSlot` as sole consumer, having no pending request while `Drawing` proves the coordinator consumed the request with a failed callback and the original randomness can never be delivered. If a request is still pending (e.g. insufficient balance), the only remedy before day 30 is `topUpDraw(id)` (see `abortStuckDraw` below for the 30-day last-resort exit and its ordering trade-off).
- **Strand protection (`VRFLaneUnavailable`, `refundUndrawn`, `abortStuckDraw`)**:
  - `createRaffle`, `requestDraw`, and `rerequestDraw` verify that `s_provingKeys(vrfKeyHash).exists == true` and that `s_config()` bounds (`minimumRequestConfirmations <= requestConfirmations` and `maxGasLimit >= callbackGasLimit`) are compatible; otherwise they revert with `VRFLaneUnavailable` (before collecting any funds in `createRaffle`, and leaving the raffle `Open` or `Drawing` on draw/retry).
  - `refundUndrawn(id)`: anyone may refund an `Open` raffle with `>= 1` entrant once `block.timestamp >= endTime + DRAW_GRACE` (`14 days`). No randomness exists yet, so this cannot be used to dodge a known winner.
  - `abortStuckDraw(id)`: **last-resort exit** for any `Drawing` raffle once `block.timestamp >= drawRequestedAt + STUCK_DRAW_AFTER` (`30 days`) — whether a VRF request is still pending (e.g. lane removed after admission) or was consumed by a failed callback with incompatible coordinator settings. Anyone should call `topUpDraw(id)` well before 30 days if a pending request is merely underfunded. Credits the prize back to the creator, sets state to `Refunded`, and emits `DrawAborted(id, by)` and `RaffleRefunded(...)`.
- **Isolated per-raffle VRF subscriptions & standalone `reclaimDrawFee`**: Each `createRaffle` creates its own VRF v2.5 subscription, adds `YellowSlot` as sole consumer, and funds it natively with `currentDrawDeposit() = max(drawFee, requiredDrawBalance())` (where `drawFee >= MIN_DRAW_FEE = 0.0005 BNB`). Subscription cancellation never runs inside `settle`, `refundEmpty`, `refundUndrawn`, or `abortStuckDraw`; fee recovery happens **only** via standalone permissionless `reclaimDrawFee(id)` once the raffle is `Completed` or `Refunded`, emitting `DrawFeeReclaimed(id, creator, amount, by)`.
- **Unsupported LINK funding & top-up contributions**: Direct LINK funding of raffle subscriptions is **unsupported** (only native BNB balance deltas are accounted for on cancellation; any LINK sent directly to a subscription is not credited). Native BNB top-ups via `topUpDraw(id)` are non-refundable contributions whose unused remainder is credited to the raffle **creator** upon `reclaimDrawFee(id)`.
- **Coordinator-admin trust & `receive()` gating**: `receive()` accepts native BNB strictly from the immutable VRF coordinator **and** only while a `YellowSlot`-initiated `cancelSubscription` call (`reclaimDrawFee`) is in progress. Unsolicited coordinator transfers — including a coordinator-admin `ownerCancelSubscription` call — therefore revert and roll back under this coordinator. Remaining coordinator-admin trust: the VRF coordinator owner can still deregister proving keys or alter `s_config()` bounds (mitigated by `VRFLaneUnavailable`, `refundUndrawn`, and `abortStuckDraw`).
- **Token allowlist & safety**: Only vetted, fixed-balance, non-rebasing BEP-20 tokens (e.g. BSC USDT) should be allowlisted. Inbound transfers (`_pullExactToken`) enforce exact contract receipt delta, and outbound transfers (`_pushExactToken`) enforce both exact contract and exact recipient balance deltas. Delisting a token (`setTokenAllowed(token, false)`) blocks new raffles, new slot drops, and new claims on existing paid drops, but **never** blocks `settle`, `refundEmpty`, `refundUndrawn`, `abortStuckDraw`, `withdraw`, or `withdrawTo`.
- **Pooled credits & `withdrawTo`**: Credits are pooled per `(account, token)` across raffle prize fallbacks, raffle refunds, reclaimed draw fees, and paid slot-drop proceeds. Per-drop gross proceeds can be reconstructed from `SlotClaimed` events. Credit owners can redeem via `withdraw(token)` or `withdrawTo(token, recipient)` (e.g. for smart wallets that reject direct BNB transfers).
- **Pause semantics**: The immutable operator can pause `createRaffle`, `enterRaffle`, `createSlotDrop`, and `claimSlot`. Block time continues while paused and deadlines are not extended on unpause, which shortens the practical entry/claim window. `requestDraw`, `rerequestDraw`, `rawFulfillRandomWords`, `settle`, `refundEmpty`, `refundUndrawn`, `abortStuckDraw`, `topUpDraw`, `reclaimDrawFee`, `closeSlotDrop`, `withdraw`, and `withdrawTo` are never blocked by pause.
- **Indexing & traction definition**: Protocol **traction** is defined by `RaffleEntered` and `SlotClaimed` events (counted by distinct `labelhash`). `RaffleWon` events represent **outcomes**, not separate holder actions.
- **Known test limitations**: The real-coordinator integration suite (`test/YellowSlot.integration.t.sol`) exercises the vendored `VRFCoordinatorV2_5` with a dummy proving key and dummy blockhash store to verify subscription lifecycle, proving-key/config quote calculation, request admission, pending checks, cancellation, and receive gating; it does not include a proof-backed local VRF fulfillment fixture.

## Build & Test

```bash
export PATH="$HOME/.foundry/bin:$PATH"
forge build
forge test -vv
```

## Deploy to BSC Testnet (Chain 97) / Mainnet (Chain 56)

Set the required environment variables (never commit `.env`):

- `BSC_TESTNET_RPC` — BSC Testnet RPC URL
- `BSCSCAN_API_KEY` — BscScan API key (for verification)
- `PRIVATE_KEY` — Deployer private key (funded with tBNB/BNB)
- `OPERATOR_ADDRESS` (or `OPERATOR`) — **Required on all chains** (explicit non-zero operator address)
- Optional overrides: `REGISTRY_ADDRESS` (deploys `MockAgentRegistry` if unset on chain 97), `VRF_COORDINATOR`, `VRF_KEY_HASH`, `CALLBACK_GAS_LIMIT` (default `200000`, range `150000..2500000`), `REQUEST_CONFIRMATIONS` (default `3`, range `3..200`), `DRAW_FEE` (default `0.002 ether`, min `0.0005 ether`), `USDT_ADDRESS`
- Preflight: `Deploy.s.sol` verifies `s_provingKeys(VRF_KEY_HASH).exists == true` and `s_config()` bounds (`minimumRequestConfirmations <= REQUEST_CONFIRMATIONS` and `maxGasLimit >= CALLBACK_GAS_LIMIT`) against the target coordinator before broadcasting.
- Mainnet (chain 56) additionally requires `ALLOW_MAINNET=1`, pins `REGISTRY_ADDRESS` to `0x60B9262456dE011F7d15a54CdD8c48bAaa8B022F` (never deploys the mock), and restricts any initial `USDT_ADDRESS` to the pinned BSC USDT address `0x55d398326f99059fF775485246999027B3197955`.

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
