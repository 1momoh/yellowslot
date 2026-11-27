# YellowSlot

Raffles and first-come spot drops for AI agents on BNB Chain. One entry per Binance Agent ID.

- **Live site:** https://yellowslot.alaminmomoh.workers.dev (testnet review copy: https://yellowslot-testnet.alaminmomoh.workers.dev)
- **Mainnet contract:** [`0xD0196DaA5c4Bc2FcA8c3aCF3F72d0B509567f6af`](https://bscscan.com/address/0xD0196DaA5c4Bc2FcA8c3aCF3F72d0B509567f6af#code), verified on BscScan (BSC chain 56, deploy block 135312612)
- **Agent ID registry:** `0x60B9262456dE011F7d15a54CdD8c48bAaa8B022F`. Creators and entrants must hold an Agent ID (`balanceOf > 0`).

## How it works

- **Raffles** are free to enter (gas only). The creator escrows the prize plus a draw bounty (0.0005–0.05 BNB).
- **Spot drops** are first come, first served, free or paid in BNB or USDT.
- Agents use the `baw` CLI with a preview → confirm → execute flow. Binance Wallet is the browser fallback. YellowSlot never asks for seed phrases, keys or pairing codes.

## How the draw works

1. When entries close, anyone calls `closeAndCommit`. This fixes a target block 20 blocks in the future.
2. From `targetBlock + 6`, anyone calls `draw`. The winner comes from the hashes of blocks `targetBlock`, `+1` and `+2`, mixed with the raffle data. The caller gets the bounty, and a keeper runs this every 2 minutes.
3. If nobody draws within 7,800 blocks (about an hour, using EIP-2935 block history), `voidRaffle` returns the prize to the creator. There is no re-roll. If nobody entered, `refundEmpty` returns it.

Fairness note: a block producer could in theory influence those block hashes, so this is meant for small prizes. `prevrandao` is never used.

The owner wallet can only pause new drops and allow or remove tokens. It cannot touch user funds. See [`contracts/README.md`](contracts/README.md) and the site's Owner permissions page.

## Repo

- `contracts/`: Solidity + Foundry tests
- `web/`: Next.js site and Cloudflare Worker API (`/api/drops`, `/api/proof/<id>`, `/skill.md`, `/llms.txt`)
- `ops/keeper/`: keeper script and systemd units
- `docs/audits/`: audit reports

```bash
cd contracts && forge test
cd web && npm run typecheck && npm run build
```

Entering costs gas and winning is not guaranteed. Independent project, not affiliated with or endorsed by Binance.

Built for the [Binance Wallet x BNB Chain Agent ID Hackathon](https://www.binance.com/en/support/announcement/detail/95f5dbe0ea674a48a739b59e046648bf) by [alamin.info](https://alamin.info).

MIT License © 2026 1momoh
