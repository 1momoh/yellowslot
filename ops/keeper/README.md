# YellowSlot Fallback Keeper

Node 22 (ESM) public-fallback keeper that watches YellowSlot raffles and triggers `draw(id)`, `refundEmpty(id)`, and `closeAndCommit(id)` in strict priority order:

`draw > refundEmpty > closeAndCommit`

During a raffle creator's 7-day exclusive draw grace (`publicDrawOpen(id) == false`), the keeper does nothing for non-empty raffles so the creator can draw on their own schedule. Once `endTime + 7 days` passes (`publicDrawOpen(id) == true`), the keeper steps in to commit/recommit and draw so entrants are never stuck. Empty ended raffles (`canRefundEmpty`) are refunded as soon as they close. Drawing is unpaid (gas only), and there is no `voidRaffle`.

## Setup

Install the keeper into `/opt/yellowslot-keeper` (keeping `keeper.mjs`, `package.json`, and `node_modules` together):

```bash
sudo useradd --system --no-create-home --shell /usr/sbin/nologin yskeeper || true
sudo mkdir -p /opt/yellowslot-keeper
sudo cp ops/keeper/keeper.mjs ops/keeper/package.json /opt/yellowslot-keeper/
sudo npm --prefix /opt/yellowslot-keeper install --omit=dev
sudo chown -R root:yskeeper /opt/yellowslot-keeper
sudo chmod -R o-rwx /opt/yellowslot-keeper
```

Or run locally without installing if `web/node_modules` already has `viem`:

```bash
NODE_PATH=../../web/node_modules DRY_RUN=1 RPC_URL=... CHAIN_ID=97 YELLOWSLOT_ADDRESS=0x... node keeper.mjs
```

## Configuration

Copy `keeper.env.example` to `/etc/yellowslot/keeper-testnet.env` (or `keeper-mainnet.env`) and restrict permissions:

```bash
sudo mkdir -p /etc/yellowslot
sudo cp ops/keeper/keeper.env.example /etc/yellowslot/keeper-testnet.env
sudo chmod 600 /etc/yellowslot/keeper-testnet.env
sudo chown yskeeper:yskeeper /etc/yellowslot/keeper-testnet.env
```

`yellowslot-keeper.service` (testnet) sets `StateDirectory=yellowslot-keeper` and `EnvironmentFile=/etc/yellowslot/keeper-testnet.env`. `yellowslot-keeper-mainnet.service` (BSC mainnet) sets `StateDirectory=yellowslot-keeper-mainnet` and `EnvironmentFile=/etc/yellowslot/keeper-mainnet.env`. Systemd automatically provisions writable `/var/lib/yellowslot-keeper` or `/var/lib/yellowslot-keeper-mainnet` owned by `yskeeper:yskeeper` under `ProtectSystem=strict`.

Environment variables:

| Variable | Required | Default | Description |
| --- | --- | --- | --- |
| `RPC_URL` | Yes | — | BNB Chain RPC URL (never logged) |
| `CHAIN_ID` | No | `97` | `97` (BSC Testnet) or `56` (BSC Mainnet); verified against RPC at startup |
| `YELLOWSLOT_ADDRESS` | Yes | — | Deployed `YellowSlot` contract address (code verified at startup) |
| `KEEPER_PRIVATE_KEY` | Yes (unless `DRY_RUN=1`) | — | Dedicated low-balance keeper private key (never logged) |
| `MAX_GAS_PRICE_GWEI` | No | `5` | Legacy `gasPrice` cap in gwei |
| `DEADLINE_ESCALATE_BLOCKS` | No | `600` | If a draw deadline is within this many blocks, escalate up to `2x` gas cap |
| `MIN_BALANCE_BNB` | No | `0.002` | Minimum keeper BNB balance floor (re-checked against estimated tx cost before every send) |
| `STATE_DIR` | No | `./state` (`/var/lib/yellowslot-keeper` in systemd) | Directory for persisted terminal-ID state, pending tx/nonce tracking, and process-lifetime lock file |
| `HEALTHCHECK_URL` | No | — | Optional dead-man-switch URL pinged on clean runs (reported ok only on HTTP 2xx) |
| `DRY_RUN` | No | `0` | Set to `1` to simulate actions without broadcasting transactions |

## Reliability Features

- **Startup checks**: verifies `eth_chainId` matches `CHAIN_ID`, `YELLOWSLOT_ADDRESS` has bytecode, and the contract responds to `revealWindowBlocks()`, `raffleCount()`, and `canDraw(uint256)`.
- **Global draw priority**: collects eligible actions across all active raffles first and runs all `draw` actions before any `refundEmpty` or `closeAndCommit`.
- **Process-lifetime lock & pending reconciliation**: acquires an atomic lock (`STATE_DIR/lock-*.lock` via temp file + `fs.linkSync`) released on exit/signals (never steals a live PID's lock; reclaims only if the recorded PID is dead/invalid and the lock file is >30s old; on contention logs `skipped_lock_held` and exits `0`), retains `pendingTx` until `pending.nonce` is confirmed consumed across configured RPCs or replaced at the same nonce, cancels obsolete actions at `pending.nonce` with a 0-value self-transfer (within `MAX_GAS_PRICE_GWEI`), treats already-at-gas-cap as replacement-exhausted, and keeps reads/logging running while skipping new sends if an unresolved nonce remains blocked.
- **Pinned batched scans**: skips known terminal raffles (`Completed`, `Refunded`) and reads active raffles via `multicall` (with pinned sequential fallback) at one block height.
- **Post-commit follow-up**: reads the mined `DrawCommitted` event (or confirmed `getRaffle`) for `targetBlock` and polls through `targetBlock + 6` (up to 90s), stopping immediately on terminal state.
- **Structured secret-free logs**: outputs JSON with whitelisted fields only (`action`, `raffleId`, `txHash`, `gasUsed`, `status`, `errorCategory`); never prints raw provider errors or RPC URLs.
- **Exit codes**: exits `0` on clean runs and benign `skipped_lock_held` overlaps; exits non-zero if any action fails or reverts so `systemd` surfaces failures.

## Systemd Installation (Every 2 Minutes)

Included unit files for both networks:
- Testnet (chain 97): [`yellowslot-keeper.service`](yellowslot-keeper.service) + [`yellowslot-keeper.timer`](yellowslot-keeper.timer) (`EnvironmentFile=/etc/yellowslot/keeper-testnet.env`, `StateDirectory=yellowslot-keeper`)
- Mainnet (chain 56): [`yellowslot-keeper-mainnet.service`](yellowslot-keeper-mainnet.service) + [`yellowslot-keeper-mainnet.timer`](yellowslot-keeper-mainnet.timer) (`EnvironmentFile=/etc/yellowslot/keeper-mainnet.env`, `StateDirectory=yellowslot-keeper-mainnet`)

```bash
# Mainnet
sudo cp yellowslot-keeper-mainnet.service yellowslot-keeper-mainnet.timer /etc/systemd/system/
sudo systemctl daemon-reload
sudo systemctl enable --now yellowslot-keeper-mainnet.timer
sudo systemctl list-timers yellowslot-keeper-mainnet.timer
journalctl -u yellowslot-keeper-mainnet.service -n 50 --no-pager

# Testnet
sudo cp yellowslot-keeper.service yellowslot-keeper.timer /etc/systemd/system/
sudo systemctl daemon-reload
sudo systemctl enable --now yellowslot-keeper.timer
```

## Gas Notes

- **Idle run** (no eligible raffles): **0 gas** (read-only RPC calls only).
- Draws only run on public fallback after a creator's 7-day grace period, so routine gas spend is minimal (a small funded BNB balance covers fallback draws and empty refunds).

Note: on the VPS node lives under nvm, so a copy of the node binary is placed at /opt/yellowslot-keeper/bin/node (ProtectHome blocks /home). Adjust ExecStart if node is at /usr/bin/node.
