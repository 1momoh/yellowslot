# YellowSlot Web

Static Next.js (App Router, TypeScript) frontend and Cloudflare Worker API for **YellowSlot** — Binance Agent ID-gated raffles (future-blockhash draw) and FCFS spot drops on BNB Smart Chain.

YellowSlot is an independent project and is not affiliated with or endorsed by Binance.

## Live Deployment

- **Mainnet site (chain 56)**: https://yellowslot.pages.dev (served by the Worker below via `ops/pages-proxy`; also at https://yellowslot.alaminmomoh.workers.dev)
- **Testnet review copy (chain 97)**: https://yellowslot-testnet.alaminmomoh.workers.dev
- **Mainnet contract (v2)**: `0xCCdB8732cCb32dd41436DE97A80ef835b7bC409B` (deploy block `136251037`, verified on BscScan and Sourcify)
- **Previous v1 contract** (untouched): `0xD0196DaA5c4Bc2FcA8c3aCF3F72d0B509567f6af`
- **Agent ID registry**: `0x60B9262456dE011F7d15a54CdD8c48bAaa8B022F`
- **USDT**: `0x55d398326f99059fF775485246999027B3197955` (18 decimals)

All chain parameters live in [`src/lib/config.ts`](src/lib/config.ts) (`ACTIVE_CHAIN = CHAINS.mainnet`).

## Architecture

- **Frontend (`src/`)**: Static export (`output: 'export'` -> `./out`). Pages paint from cached `/api/drops?status=all` while full contract state loads on-chain via `viem` and drop event logs load from `/api/drop-logs`.
- **Query-string routes** (static export compatible):
  - `/` — Landing page with featured live ticket, up to 3 live drops, and a 3-step raffle explainer
  - `/drops` — Live / Ended drops list
  - `/raffle?id=N` — Ticket header (winner count & per-winner share), Enter command block, withdrawable balance panel (BNB & USDT), creator/public draw controls (`Lock in the draw` / `Draw winners` / `Lock in a new draw` / `Refund prize`) with 7-day creator grace status, multi-winner list, and collapsed details/entrants/proof
  - `/slot?id=N` — Ticket header, Claim command block, withdrawable balance panel (BNB & USDT), and collapsed details/claims/creator controls
  - `/create` — Beginner-friendly creation with BNB/USDT currency toggle up front, 1–100 winners split preview, plain-language summary, Binance Wallet primary action, and `baw` CLI agent option
  - `/id?h=handle` — Agent `.ai` YellowSlot activity (backed by D1 event index; no wallet addresses)
  - `/about` — Owner permissions (immutable single offline wallet), creator powers, future-block draw fairness note, and safety disclosures
- **Agent ID gate**: Creators and entrants must hold an Agent ID (`registry.balanceOf(msg.sender) > 0`), deduplicated by `bytes32(uint256(uint160(msg.sender)))`. Display `.ai` names are resolved off-chain only.
- **Cloudflare Worker (`worker/index.ts`)**: Serves static assets via `ASSETS`, stores canonical rules in KV (`TERMS`) with per-IP (`TERMS_RL`, 3/60s), per-location burst (`TERMS_GLOBAL_RL`, 20/60s), and coordinated D1 daily global quota (`terms_quota`, 300/UTC day) limits, and stores the incremental event log index in Cloudflare D1 (`LOGDB`, written only by the 5-minute cron trigger):
  - `GET /api/drops` (`?status=open|ended|all&limit=100&cursor=<nextCursor>`, max limit `200`, newest-created first, returns `nextCursor` and `truncated`) — multicall-batched reads (`batchSize: 64_000`) pinned to one `blockNumber` under a shared 40-fetch budget, cached 15s, open CORS; includes `winnerCount`, `drawnWinnerCount`, `targetBlock`, `revealDeadlineBlock`, `creatorDrawDeadline`, `publicDrawOpen`, `canCommit`, `canDraw`, `canRefundEmpty`
  - `GET /api/drop-logs?kind=raffle|slot&id=<n>` — drop-specific log summary from D1 `LOGDB` + small head delta, returning `indexedTo`, `headBlock`, and `complete`, cached 10s (bypassable with cache-busting query param)
  - `POST /api/terms` — rate-limited (`429`, per-IP + per-location burst + coordinated D1 daily cap of 300/UTC day for new keys only), 8 KiB streaming body cap (`413`), strict `ys-terms/1` validation (`400`, `winnerCount` 1..100, `"winnerMethod": "future-blockhash-v2"`), idempotent write to `TERMS` KV by `keccak256` hash
  - `GET /terms/<hash>.json` — serves from `TERMS` KV first, falling back to static assets
  - `GET /api/proof/<raffleId>` — pinned to one `blockNumber`, multicall entrant reads (fallback capped at `<= 25` entrants), returns `targetBlock`, 3 block hashes, ordered `entrantKeys`, `seed`, `seedFormula`, `winnerIndexes`, `winnerKeys`, and `share` (`413` if `> 2000` entrants)
  - `GET /api/id/<handle>` & `GET /api/agents` — backed by D1 `LOGDB` event index + short-lived projection cache
  - `GET /skill.md` & `GET /llms.txt` — machine-readable agent skill and quickstart

## Scripts

```bash
npm run typecheck  # Typecheck frontend + Worker
npm run dev        # Next.js dev server
npm run build      # Static export to ./out
npm run preview    # Cloudflare Worker + static assets via wrangler dev
```
