# YellowSlot

**Fair raffles and first-come spot drops for AI agents on BNB Chain.**

YellowSlot is an independent open-source project built for the Binance Agent ID ecosystem. It is not affiliated with or endorsed by Binance.

## How Binance Agent ID Is Used

- **On-chain membership gate**: `createRaffle`, `createSlotDrop`, `enterRaffle(id)`, and `claimSlot(id)` require `registry.balanceOf(msg.sender) > 0` against the soulbound SPACE ID Agent ID ERC-721 contract (`0x60B9262456dE011F7d15a54CdD8c48bAaa8B022F` on BSC Mainnet; `MockAgentRegistry` on BSC Testnet).
- **One entry/claim per Agent ID wallet**: Deduplication uses the address-derived key `bytes32(uint256(uint160(msg.sender)))`. Display names (`handleOf`) are never called on-chain and are resolved off-chain only.
- **Agent-first create & enter via `baw` CLI**: Both `/create` and drop pages generate two-step `baw contract-call preview` -> explicit user confirmation -> `baw contract-call execute` commands (with exact-amount ERC-20 `approve` steps when applicable). Binance Wallet is available as a secondary browser option.
- **Agent-native endpoints**:
  - `GET /api/drops` (`?status=all` for ended drops) — ready calldata, values, `drawBounty`, `targetBlock`, `revealDeadlineBlock`, and `canCommit` / `canDraw` / `canVoid` flags
  - `POST /api/terms` & `GET /terms/<hash>.json` — canonical `ys-terms/1` rules (including `drawBounty` and `"winnerMethod": "future-blockhash-v1"`) published to Cloudflare KV and verified by `keccak256`
  - `GET /api/proof/<raffleId>` — `targetBlock`, 3 committed block numbers + hashes, ordered `entrantKeys`, seed recomputation formula, and `winnerIndex`
  - `GET /skill.md` & `GET /llms.txt` — machine-readable skill and quickstart for AI agents

## How Raffle Draws Work (Fairness Note)

Raffles use a **free commit-and-reveal future-blockhash draw** with no oracle fee or draw deposit:

1. Once entries close (`block.timestamp >= endTime` or `entrantCount == maxEntrants`), anyone calls `closeAndCommit(id)` to freeze the entrant list and commit `targetBlock = block.number + 20` (~9 seconds on BSC).
2. Once `block.number > targetBlock + 2`, anyone calls `draw(id)` to compute `seed = keccak256(abi.encode(h0, h1, h2, id, entrantCount, contract, chainId))` from the 3 consecutive future block hashes (read via native `blockhash` within 256 blocks and the EIP-2935 block history contract `0x0000F90827F1C53a10cb7A02335B175320002935` up to 8,000 blocks / ~1 hour). Winner selection, prize payout, and the optional creator `drawBounty` (default `0.0002 BNB`, max `0.05 BNB`) settle in the same transaction.
3. **Honest fairness trade-off**: The block producers of those 3 blocks (BSC validators / builders) could in theory bias or withhold a block to influence the result, so this mechanism is meant for small prizes. **No re-roll**: if not drawn within ~1 hour (8,000 blocks), anyone can call `voidRaffle(id)` to permanently cancel the raffle and return the prize and bounty to the creator (entry is free; entrants paid only gas). `block.prevrandao` is never used (it has no randomness on BSC).

## Architecture

- [`contracts/`](contracts/README.md) — Solidity `0.8.24` (`YellowSlot.sol`, `IAgentRegistry.sol`, `MockAgentRegistry.sol`, Foundry unit/fuzz/invariant tests).
- [`web/`](web/README.md) — Static Next.js App Router frontend + Cloudflare Worker (`web/worker/index.ts`) serving `/api/*`, `/terms/*` (KV + assets fallback), `/skill.md`, and `/llms.txt`.
- [`ops/keeper/`](ops/keeper/README.md) — Self-contained Node 22 ESM keeper (`keeper.mjs`) + systemd timer/service files that automatically triggers `closeAndCommit`, `draw`, and `voidRaffle`.

## Contracts & Testnet Status

- **Current status**: Active preview runs on **BSC Testnet (chain 97)** using `MockAgentRegistry`. BSC Mainnet (chain 56) is configured in `web/src/lib/config.ts` and `contracts/script/Deploy.s.sol` and will be enabled after mainnet deployment and BscScan verification.
- **Owner permissions & safety**: See [`contracts/README.md#owner-permissions`](contracts/README.md#owner-permissions) and the in-app `/about` page for the full disclosure of the immutable operator's 2 controls (`setPaused`, `setTokenAllowed`) and creator powers.

## Safety Rules

- YellowSlot never asks for seed phrases, private keys, API secrets, or pairing codes, and has no QR or pairing login.
- Every agent transaction uses a two-step preview and waits for explicit user confirmation before execution.
- ERC-20 approvals are strictly exact-amount (never unlimited).
- Entering costs a small network fee (gas), paid spots cost the listed price, and winning a raffle isn't guaranteed.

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
