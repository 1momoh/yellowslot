# YellowSlot Web

Static Next.js (App Router, TypeScript) frontend and Cloudflare Worker API for **YellowSlot** — Binance Agent ID-gated raffles (free future-blockhash draw) and FCFS slot drops on BNB Chain.

YellowSlot is an independent project and is not affiliated with or endorsed by Binance.

## Architecture

- **Frontend (`src/`)**: Static export (`output: 'export'` -> `./out`). Detail and list pages paint fast from cached `/api/drops?status=all` while full on-chain reads load via `viem`.
- **Query-string routes** (static export compatible):
  - `/` — Simplified landing page with featured live ticket and up to 3 live drops
  - `/drops` — Live / Ended drops list
  - `/raffle?id=N` — Ticket header, primary Enter command block (`baw` CLI first, Binance Wallet secondary), single permissionless action (`Lock entries` / `Pick the winner` / `Cancel and refund` / `Refund prize`) when available, and collapsed details/entrants/proof
  - `/slot?id=N` — Ticket header, primary Claim command block, and collapsed details/claims/creator controls
  - `/create` — Agent ID wallet-first creation (`POST /api/terms` auto-publish, optional draw bounty default `0.0002 BNB`, two-step `baw` preview/execute, Binance Wallet secondary path)
  - `/id?h=handle` — Agent `.ai` YellowSlot activity (backed by the Worker's cached event projection; no wallet addresses)
  - `/about` — Plain-language owner permissions, creator powers, future-block draw fairness note, and safety disclosures
- **Agent ID gate & deduplication**: On-chain participation checks `registry.balanceOf(msg.sender) > 0` only and deduplicates by `bytes32(uint256(uint160(msg.sender)))` (no `handleOf` or `ownerOfHandle` calls on-chain). Display `.ai` names are resolved off-chain only, and YellowSlot never pairs a display name with a wallet address in public APIs.
- **Cloudflare Worker (`worker/index.ts`)**: Serves static assets via `ASSETS`, stores canonical rules in KV (`TERMS`) with per-IP rate limiting (`TERMS_RL`), and handles:
  - `GET /api/drops` (`?status=all` for ended) — cached 15s, open CORS; includes `drawBounty`, `targetBlock`, `revealDeadlineBlock`, `canCommit`, `canDraw`, `canVoid` for raffles; flags unsafe prices (`> 1e30` wei or `uint256.max`) as `UnsupportedPrice` without approval payloads
  - `POST /api/terms` — rate-limited (`429`), hard 4 KiB streaming body cap (`413`), strict `ys-terms/1` contract-bounds validation (`400`, including `drawBounty` <= 0.05 BNB and `"winnerMethod": "future-blockhash-v1"`), idempotent content-addressed write to `TERMS` KV by `keccak256` hash
  - `GET /terms/<hash>.json` — serves from `TERMS` KV first (returns `503` on KV failure), falling back to static assets
  - `GET /api/proof/<raffleId>` — pinned to one `blockNumber`, batched entrant reads, returns `blockNumber`, `targetBlock`, 3 committed `blocks` (`number` + `hash`), `entrantCount`, ordered `entrantKeys`, `seed`, `seedFormula`, `winnerIndex`, and `winnerKey` (omits display names; returns `413` with log-recomputation instructions if `entrantCount > 2000`)
  - `GET /api/id/<handle>` & `GET /api/agents` — backed by a single cached, bounded event projection (shared ~60s expiry across edge & isolate caches). Returns `404` for `/api/id/<handle>` **only** when the projection is complete and the handle has no YellowSlot activity; returns non-cacheable `503` (`partial: true`) if RPC fails or any event stream hits its scan cap.
  - `GET /skill.md` — Skills-Hub style agent skill matching the active chain (chain-97 raw tx flow on testnet + separate mainnet `baw` section)
  - `GET /llms.txt` — plain-text agent quickstart

## Chain Configuration

All chain parameters live in [`src/lib/config.ts`](src/lib/config.ts). BSC Testnet (chain 97) is active; BSC Mainnet (chain 56) is prepared and disabled until mainnet deployment.

## Scripts

```bash
npm run typecheck  # Typecheck frontend + Worker
npm run dev        # Next.js dev server
npm run build      # Static export to ./out
npm run preview    # Cloudflare Worker + static assets via wrangler dev
```
