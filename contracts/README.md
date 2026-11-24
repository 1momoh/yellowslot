# YellowSlot Smart Contracts

Agent ID-gated raffles (free future-blockhash draw) and FCFS slot drops (free allowlists and paid slots) on BNB Chain.

## Architecture

- [`src/YellowSlot.sol`](src/YellowSlot.sol) — Core contract with immutable Agent ID registry, immutable commit-delay & EIP-2935 block-history settings (pinned to canonical `0x0000F90827F1C53a10cb7A02335B175320002935` on BSC 56/97), permissionless commit/draw/void/refund lifecycle with single-tx prize + mandatory draw-bounty payout (0.0005–0.05 BNB, with credit fallback), pull-based withdrawals (`withdraw` / `withdrawTo`), and operator pause/allowlist controls only.
- [`src/interfaces/IAgentRegistry.sol`](src/interfaces/IAgentRegistry.sol) — Minimal view interface for the soulbound Agent ID ERC-721 registry (`balanceOf(address) > 0` only; no `handleOf` or `ownerOfHandle` calls on-chain).
- [`src/mocks/MockAgentRegistry.sol`](src/mocks/MockAgentRegistry.sol) — Testnet/local soulbound Agent ID registry with `balanceOf`, display-only `handleOf`, open `mint(handle)`, and owner `mintTo(handle, to)` / `register(to, handle)`.
- [`script/Deploy.s.sol`](script/Deploy.s.sol) — Deployment script supporting only BSC Testnet (chain 97) and BSC Mainnet (chain 56) with explicit `OPERATOR` on all chains, default `COMMIT_DELAY_BLOCKS=20`, pinned EIP-2935 history contract `0x0000F90827F1C53a10cb7A02335B175320002935` (no override on 56/97), and mainnet guards (`ALLOW_MAINNET=1`, pinned mainnet registry, pinned mainnet USDT `0x55d398326f99059fF775485246999027B3197955`).

## Raffle State Machine

```text
None ──(createRaffle)──> Open ──(closeAndCommit)──> Committed ──(draw)──> Completed
                           │                            │
                           └──(refundEmpty, 0 entrants)─┼──> Refunded
                                                        └──(voidRaffle, >revealWindow)──> Voided (no re-roll)
```

## Rules Every Entrant Should Know

Raffles are free to enter. If the draw is missed, the prize goes back to the creator. (Paid slot drops are first-come-first-served and have no draw.)

- **Free entry & exact deadlines**:
  - **Entry / claim cutoff**: Entries (`enterRaffle`, free apart from gas) and slot claims (`claimSlot`) are accepted strictly while `block.timestamp < endTime` and spots remain. Membership requires `registry.balanceOf(msg.sender) > 0`, deduplicated by `bytes32(uint256(uint160(msg.sender)))`.
  - **Mandatory draw bounty**: Every raffle escrows a native BNB `drawBounty` between `MIN_DRAW_BOUNTY` (`0.0005 BNB`) and `MAX_DRAW_BOUNTY` (`0.05 BNB`), meant to cover the caller's gas at normal BSC gas prices (no guarantee during gas spikes). *(Note: the deployed contract source comment on `MIN_DRAW_BOUNTY` says "always profitable", but it is not guaranteed.)*
  - **Commit (`closeAndCommit`)**: Permissionless once `block.timestamp >= endTime` **or** `entrantCount == maxEntrants` (with `entrantCount > 0`). Freezes the entrant set and sets `targetBlock = block.number + commitDelayBlocks` (default `20` blocks, ~9s on BSC).
  - **Draw & payout (`draw`)**: Permissionless once `block.number > targetBlock + 5` (from `targetBlock + 6`, finality guard) and `block.number <= targetBlock + revealWindowBlocks` (`7,800` blocks / ~58.5 min when EIP-2935 history contract has code at deploy time, else `250` blocks). Computes `seed = keccak256(abi.encode(h0, h1, h2, id, entrantCount, address(this), block.chainid))` and `winnerIndex = uint256(seed) % entrantCount`, then pushes the prize to the winner and `drawBounty` to `msg.sender` in the same transaction (with pull-credit fallback emitting `PrizeCredited` / `BountyCredited`, and `RaffleDrawn.bountyPaidTo` reflecting the actual direct payee).
  - **Void (`voidRaffle`) — no re-roll ever**: Permissionless **only** if `state == Committed` and `block.number > targetBlock + revealWindowBlocks`. Permanently sets `Voided` and returns the full prize AND `drawBounty` to the creator (push, credit fallback emitting `ReturnCredited`). Raffles with entrants cannot be voided while uncommitted. Entrants paid only gas (entry is free).
  - **Empty refund (`refundEmpty`)**: Permissionless if `state == Open`, `block.timestamp >= endTime`, and `entrantCount == 0`. Returns prize AND `drawBounty` to the creator (push, credit fallback emitting `ReturnCredited`).
- **Honest fairness note**: Winner comes from 3 consecutive future block hashes committed after entries freeze. A block producer could in theory influence it, so this is meant for small prizes. `block.prevrandao` / `block.difficulty` is never used.

## Owner permissions

`YellowSlot` has an immutable `operator` address set at deployment: on BSC Mainnet it is a single fixed wallet (`0x031d61cdD18571B9eE034F2d8Ab39E47E0138A8b`) that cannot be transferred or rotated, and its key is kept offline. There is no owner-transfer function, no proxy/upgradability, no token minting, no protocol tax, and no sweep or arbitrary withdrawal function. All other contract parameters (`registry`, `commitDelayBlocks`, `historyContract`, `hasBlockHistory`, `revealWindowBlocks`) are `immutable`.

| Function | Who can call | What it does | Can it touch user funds? |
| --- | --- | --- | --- |
| `setPaused(bool _paused)` | Immutable `operator` | Pauses or unpauses `createRaffle`, `enterRaffle`, `createSlotDrop`, and `claimSlot`. Block time continues while paused and deadlines are not extended on unpause (which can shorten an entry window before a fixed deadline). Never pauses `closeAndCommit`, `draw`, `voidRaffle`, `refundEmpty`, `closeSlotDrop`, `withdraw`, or `withdrawTo`. | **No.** Cannot move, seize, or freeze withdrawal of any escrowed prize, bounty, or user credit. |
| `setTokenAllowed(address token, bool allowed)` | Immutable `operator` | Adds or removes an ERC-20 token from `allowedTokens` for new raffles, new slot drops, and new paid claims on existing paid drops. Never blocks `draw`, `voidRaffle`, `refundEmpty`, or withdrawals. | **No.** Cannot move, seize, or freeze withdrawal of any escrowed prize or user credit. |

**Explicitly absent powers:** The operator cannot take or redirect user funds, prizes, bounties, or credits, cannot freeze withdrawals, cannot mint or burn tokens, cannot charge a protocol tax, cannot change locked raffle/drop rules (`termsHash`, `endTime`, `prizeAmount`, `drawBounty`, `price`, `maxEntrants`, `maxSlots`), and cannot pick or influence the winner (note: pausing before a fixed deadline can shorten the entry window).

## Creator powers

- **Agent ID required**: Only Agent ID holders (`registry.balanceOf(msg.sender) > 0`) can call `createRaffle` or `createSlotDrop`; non-holders revert with `CreatorNotAgentIdHolder()` before any funds are taken or state is changed.
- **Slot proceeds**: Receives paid slot-drop proceeds into their own pooled `_credits[creator][payToken]` balance.
- **`closeSlotDrop(uint256 id)`** (`creator` only): Closes a slot drop early to stop further claims. Existing claims, receipts, and already-collected proceeds are unaffected.
- **No mid-flight raffle control**: Once a raffle is created, its creator cannot cancel it early, edit its rules or deadline, pick the winner, or take the escrowed prize/bounty back except via the documented permissionless paths (`refundEmpty` when 0 entrants after `endTime`, or `voidRaffle` if a committed raffle's reveal window expires without a draw). Raffles with entrants cannot be voided while uncommitted.
- **Withdrawals (`withdraw` / `withdrawTo`)**: Creators, keepers, and winners can only withdraw their own accrued `_credits[msg.sender][token]`.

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
- `MAINNET_DEPLOYER_PK` (chain 56 only) or `DEPLOYER_PK` / `PRIVATE_KEY` (chain 97 only; `Deploy.s.sol` never reads `MAINNET_DEPLOYER_PK` on testnet) — Deployer private key read from the environment inside `Deploy.s.sol` via `vm.envOr` (never passed on argv). Set optional `EXPECTED_DEPLOYER` to enforce the deployer address whenever supplied.
- `OPERATOR_ADDRESS` (or `OPERATOR`) — **Required on all chains** (explicit non-zero operator address)
- Optional overrides: `REGISTRY_ADDRESS` (deploys `MockAgentRegistry` if unset on chain 97), `COMMIT_DELAY_BLOCKS` (default `20`, range `16..64`), `USDT_ADDRESS`. The EIP-2935 history contract is unconditionally pinned to `0x0000F90827F1C53a10cb7A02335B175320002935` on chains 56 and 97.
- Mainnet (chain 56) additionally requires `ALLOW_MAINNET=1`, pins `REGISTRY_ADDRESS` to `0x60B9262456dE011F7d15a54CdD8c48bAaa8B022F` (never deploys the mock), and restricts any initial `USDT_ADDRESS` to the pinned BSC USDT address `0x55d398326f99059fF775485246999027B3197955`.

```bash
forge script script/Deploy.s.sol:Deploy \
  --rpc-url bsc_testnet \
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
    "constructor(address,address,address[],uint64,address)" \
    <REGISTRY> <OPERATOR> "[]" 20 0x0000F90827F1C53a10cb7A02335B175320002935)
```
