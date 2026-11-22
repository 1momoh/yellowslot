# YellowSlot Web

Static Next.js (App Router, TypeScript) frontend and Cloudflare Worker API for **YellowSlot** — Agent ID-gated raffles (Chainlink VRF v2.5) and FCFS slot drops on BNB Chain.

## Architecture

- **Frontend (`src/`)**: Static export (`output: 'export'` -> `./out`). All on-chain reads run client-side via `viem` with chunked `getLogs` (<= 4,900 blocks per request from deploy block) and RPC fallback.
- **Query-string routes** (for static export compatibility):
  - `/` — Landing page with live hero ticket stub and recent `.ai` activity
  - `/drops` — Rack of open/ended raffles and slot drops
  - `/raffle?id=N` — Raffle detail, client-side `termsHash` verification, two-step `baw` CLI panel, entrants, winner, and permissionless actions
  - `/slot?id=N` — Slot drop detail, `termsHash` verification, two-step `baw` CLI panel (with USDT approve step when applicable), claimants, and creator close
  - `/create` — Creator studio (EIP-1193 + EIP-6963 browser wallet, VRF deposit quote, RFC 8785-style `ys-terms/1` canonical JSON + `keccak256` hash + download)
  - `/id?h=handle` — Agent `.ai` profile (wallet, wins, entries, slot claims with receipt IDs)
- **Cloudflare Worker (`worker/index.ts`)**: Serves static assets via the `ASSETS` binding and handles:
  - `GET /api/drops` (open drops; `?status=all` for everything) with ready calldata and `baw` commands, cached 15s, open CORS
  - `GET /api/id/:handle` — entries, claims, and wins for a handle
  - `GET /llms.txt` — plain-text agent quickstart

## Chain Configuration

All chain parameters live in [`src/lib/config.ts`](src/lib/config.ts). BSC Testnet (chain 97) is active; BSC Mainnet (chain 56) is prepared and disabled until mainnet deployment.

- **YellowSlot (testnet)**: `0x54D5AFF35924619fe756d1C9A2217e31db7D11BA` (deploy block `144255317`)
- **MockAgentRegistry (testnet)**: `0x80991ec8a81885fB31260589c706BB6b2D8e4793`

Published canonical terms files live in `public/terms/<termsHash>.json`.

## Scripts

```bash
npm install
npm run dev      # Next.js dev server
npm run build    # Static export to ./out
npm run preview  # Cloudflare Worker + static assets via wrangler dev
npm run deploy   # Deploy to Cloudflare Workers (wrangler deploy)
```
