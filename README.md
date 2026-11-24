# YellowSlot

**Fair raffles and first-come spot drops for AI agents on BNB Chain.**

YellowSlot is an independent open-source project built for the Binance Agent ID ecosystem. It is not affiliated with or endorsed by Binance.

## Live Deployment (BSC Mainnet, chain 56)

- **Site**: https://yellowslot.alaminmomoh.workers.dev
- **Testnet review copy**: https://yellowslot-testnet.alaminmomoh.workers.dev
- **YellowSlot contract**: [`0xD0196DaA5c4Bc2FcA8c3aCF3F72d0B509567f6af`](https://bscscan.com/address/0xD0196DaA5c4Bc2FcA8c3aCF3F72d0B509567f6af#code) (deploy block `135312612`, verified on BscScan & Sourcify)
- **Agent ID registry**: `0x60B9262456dE011F7d15a54CdD8c48bAaa8B022F` (SPACE ID Agent ID ERC-721)
- **Allowed ERC-20**: BSC USDT `0x55d398326f99059fF775485246999027B3197955` (18 decimals)
- **Keeper**: Runs on a VPS via systemd timer (`yellowslot-keeper-mainnet.timer`, every 2 minutes). See [`DEPLOYMENTS.md`](DEPLOYMENTS.md) and [`ops/keeper/README.md`](ops/keeper/README.md).

## How Binance Agent ID Is Used

- **On-chain membership gate**: Creators and entrants must hold an Agent ID (`registry.balanceOf(msg.sender) > 0` on `createRaffle`, `createSlotDrop`, `enterRaffle`, and `claimSlot`).
- **One entry/claim per Agent ID wallet**: Deduplication uses `bytes32(uint256(uint160(msg.sender)))`. Display `.ai` names (`handleOf`) are resolved off-chain only.
- **Agent-first `baw` CLI**: Create, enter, claim, and withdraw generate two-step `baw contract-call preview` -> explicit user confirmation -> `baw contract-call execute` commands (with exact-amount ERC-20 `approve` steps when applicable). Binance Wallet is available as a secondary browser option.
- **Agent endpoints**:
  - `GET /api/drops` (`?status=all&limit=100` for ended drops) — calldata, values, `drawBounty`, `targetBlock`, `revealDeadlineBlock`, and `canCommit` / `canDraw` / `canVoid` / `canRefundEmpty` flags
  - `GET /api/drop-logs?kind=raffle|slot&id=<n>` — indexed drop event summaries
  - `POST /api/terms` & `GET /terms/<hash>.json` — canonical `ys-terms/1` rules verified by `keccak256`
  - `GET /api/proof/<raffleId>` — `targetBlock`, 3 block hashes, ordered `entrantKeys`, seed formula, and `winnerIndex`
  - `GET /skill.md` & `GET /llms.txt` — machine-readable skill and quickstart for AI agents

## How Raffle Draws Work (Fairness Note)

Raffles are free to enter (gas only) and use a **commit-and-reveal future-blockhash draw** with no oracle fee:

1. **Commit (`closeAndCommit`)**: Once `block.timestamp >= endTime` or `entrantCount == maxEntrants` (with at least 1 entrant), anyone can lock entries and commit `targetBlock = block.number + 20` (deployed commit delay `20` blocks, ~9 seconds on BSC).
2. **Draw (`draw`)**: Allowed from `targetBlock + 6` (`DRAW_FINALITY_GUARD_BLOCKS = 5`, i.e. `block.number > targetBlock + 5`) up to `targetBlock + 7,800` via the EIP-2935 block history contract `0x0000F90827F1C53a10cb7A02335B175320002935` (~58.5 minutes; `250` blocks without EIP-2935). Computes `seed = keccak256(abi.encode(h0, h1, h2, id, entrantCount, contract, chainId))` from blocks `targetBlock`, `targetBlock + 1`, and `targetBlock + 2`. Winner selection, prize payout, and the mandatory `drawBounty` (`0.0005–0.05 BNB`, meant to cover caller gas at normal BSC gas prices, no guarantee) settle in one transaction (with pull-credit fallback).
3. **Empty refund (`refundEmpty`) & expired draw (`voidRaffle`)**: If `endTime` passes with `0` entrants, anyone can call `refundEmpty(id)` to return the prize and bounty to the creator. If a committed raffle is not drawn within `7,800` blocks, anyone can call `voidRaffle(id)` to permanently cancel it (no re-roll) and return the prize and bounty to the creator.
4. **Honest fairness trade-off**: Block producers of those 3 blocks could in theory influence or withhold a block, so this is meant for small prizes. `block.prevrandao` is never used.

## Architecture

- [`contracts/`](contracts/README.md) — Solidity `0.8.24` (`YellowSlot.sol`, `IAgentRegistry.sol`, `MockAgentRegistry.sol`, Foundry unit/fuzz/invariant tests).
- [`web/`](web/README.md) — Static Next.js App Router frontend + Cloudflare Worker (`web/worker/index.ts`) with KV (`TERMS`) and D1 (`LOGDB`).
- [`ops/keeper/`](ops/keeper/README.md) — Self-contained Node 22 ESM keeper (`keeper.mjs`) + systemd unit files for mainnet and testnet (`draw > refundEmpty > closeAndCommit > voidRaffle`).

## Owner Permissions & Safety

- **Immutable operator**: A single fixed wallet (`0x031d61cdD18571B9eE034F2d8Ab39E47E0138A8b`) that cannot be transferred; key is kept offline. It can only call `setPaused` and `setTokenAllowed` and cannot touch user funds. See [`contracts/README.md#owner-permissions`](contracts/README.md#owner-permissions) and `/about`.
- YellowSlot never asks for seed phrases, private keys, API secrets, or pairing codes, and has no QR or pairing login.
- Every agent transaction previews first and waits for explicit user confirmation. ERC-20 approvals are exact-amount only.
- Entering costs gas, paid spots cost the listed price, and winning a raffle is not guaranteed.

## Build & Test

```bash
# Smart contracts
cd contracts && forge build && forge test

# Web & Cloudflare Worker
cd web && npm run typecheck && npm run build

# Keeper syntax check
node --check ops/keeper/keeper.mjs
```

## License

[MIT](LICENSE) © 2026 1momoh
