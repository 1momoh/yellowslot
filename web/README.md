# YellowSlot Web

Static Next.js (App Router, TypeScript) frontend and Cloudflare Worker API for **YellowSlot** — Binance Agent ID-gated raffles (future-blockhash draw) and FCFS spot drops on BNB Smart Chain.

YellowSlot is an independent project and is not affiliated with or endorsed by Binance.

## Live Deployment

- **Mainnet site (chain 56)**: https://yellowslot.pages.dev (served by the Worker below via `ops/pages-proxy`; also at https://yellowslot.alaminmomoh.workers.dev)
- **Testnet review copy (chain 97)**: https://yellowslot-testnet.alaminmomoh.workers.dev
- **Mainnet contract**: `0xD0196DaA5c4Bc2FcA8c3aCF3F72d0B509567f6af` (deploy block `135312612`, verified on BscScan)
- **Agent ID registry**: `0x60B9262456dE011F7d15a54CdD8c48bAaa8B022F`
- **USDT**: `0x55d398326f99059fF775485246999027B3197955` (18 decimals)

All chain parameters live in [`src/lib/config.ts`](src/lib/config.ts) (`ACTIVE_CHAIN = CHAINS.mainnet`).

## Architecture

- **Frontend (`src/`)**: Static export (`output: 'export'` -> `./out`). Pages paint from cached `/api/drops?status=all` while full contract state loads on-chain via `viem` and drop event logs load from `/api/drop-logs`.
- **Query-string routes** (static export compatible):
  - `/` — Landing page with featured live ticket and up to 3 live drops
  - `/drops` — Live / Ended drops list
  - `/raffle?id=N` — Ticket header, Enter command block (`baw` CLI first, Binance Wallet secondary), withdrawable balance panel (BNB & USDT), single permissionless action (`Lock entries` / `Pick the winner` / `Cancel and return prize` / `Refund prize`) when available, and collapsed details/entrants/proof
  - `/slot?id=N` — Ticket header, Claim command block, withdrawable balance panel (BNB & USDT), and collapsed details/claims/creator controls
  - `/create` — Agent ID wallet-first creation (`POST /api/terms` auto-publish, mandatory draw bounty `0.0005–0.05 BNB`, two-step `baw` preview/execute, Binance Wallet secondary path, withdrawable balance panel)
  - `/id?h=handle` — Agent `.ai` YellowSlot activity (backed by D1 event index; no wallet addresses)
  - `/about` — Owner permissions (immutable single offline wallet), creator powers, future-block draw fairness note, and safety disclosures
- **Agent ID gate**: Creators and entrants must hold an Agent ID (`registry.balanceOf(msg.sender) > 0`), deduplicated by `bytes32(uint256(uint160(msg.sender)))`. Display `.ai` names are resolved off-chain only.
- **Cloudflare Worker (`worker/index.ts`)**: Serves static assets via `ASSETS`, stores canonical rules in KV (`TERMS`) with per-IP (`TERMS_RL`, 3/60s), per-location burst (`TERMS_GLOBAL_RL`, 20/60s), and coordinated D1 daily global quota (`terms_quota`, 300/UTC day) limits, and stores the incremental event log index in Cloudflare D1 (`LOGDB`, written only by the 5-minute cron trigger):
  - `GET /api/drops` (`?status=open|ended|all&limit=100&cursor=<nextCursor>`, max limit `200`, newest-created first, returns `nextCursor` and `truncated`) — multicall-batched reads (`batchSize: 64_000`) pinned to one `blockNumber` under a shared 40-fetch budget, cached 15s, open CORS; includes `drawBounty`, `targetBlock`, `revealDeadlineBlock`, `canCommit`, `canDraw`, `canVoid`, `canRefundEmpty`
  - `GET /api/drop-logs?kind=raffle|slot&id=<n>` — drop-specific log summary from D1 `LOGDB` + small head delta, returning `indexedTo`, `headBlock`, and `complete`, cached 10s (bypassable with cache-busting query param)
  - `POST /api/terms` — rate-limited (`429`, per-IP + per-location burst + coordinated D1 daily cap of 300/UTC day for new keys only), 8 KiB streaming body cap (`413`), strict `ys-terms/1` validation (`400`, mandatory `drawBounty` `0.0005–0.05 BNB`, `"winnerMethod": "future-blockhash-v1"`), idempotent write to `TERMS` KV by `keccak256` hash
  - `GET /terms/<hash>.json` — serves from `TERMS` KV first, falling back to static assets
  - `GET /api/proof/<raffleId>` — pinned to one `blockNumber`, multicall entrant reads (fallback capped at `<= 25` entrants), returns `targetBlock`, 3 block hashes, ordered `entrantKeys`, `seed`, `seedFormula`, and `winnerIndex` (`413` if `> 2000` entrants)
  - `GET /api/id/<handle>` & `GET /api/agents` — backed by D1 `LOGDB` event index + short-lived projection cache
  - `GET /skill.md` & `GET /llms.txt` — machine-readable agent skill and quickstart

## Scripts

```bash
npm run typecheck  # Typecheck frontend + Worker
npm run dev        # Next.js dev server
npm run build      # Static export to ./out
npm run preview    # Cloudflare Worker + static assets via wrangler dev
```
