# YellowSlot Keeper

Permissionless Node 22 (ESM) keeper that watches YellowSlot raffles and triggers `draw(id)`, `refundEmpty(id)`, `closeAndCommit(id)`, and `voidRaffle(id)` in strict priority order:

`draw > refundEmpty > closeAndCommit > voidRaffle`

Because YellowSlot's future-blockhash draw is permissionless and every raffle escrows a mandatory `drawBounty` (0.0005–0.05 BNB), anyone can run a keeper (or trigger a draw directly) and collect the bounty on settlement.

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

`yellowslot-keeper.service` sets `StateDirectory=yellowslot-keeper`, so systemd automatically provisions writable `/var/lib/yellowslot-keeper` owned by `yskeeper:yskeeper` under `ProtectSystem=strict` (matching `STATE_DIR=/var/lib/yellowslot-keeper` in `keeper.env.example`).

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
- **Global draw priority**: collects eligible actions across all active raffles first and runs all `draw` actions before any `refundEmpty`, `closeAndCommit`, or `voidRaffle`.
- **Process-lifetime lock & pending reconciliation**: acquires an exclusive lock (`STATE_DIR/lock-*.lock`) released on exit/signals (with stale lock takeover if PID is dead or >10 min old), stops broadcasting while any send is unresolved, distinguishes RPC errors from missing txs, clears consumed nonces after 10 min, and replaces stuck unconsumed nonces with higher capped gas (max 2 retries).
- **Pinned batched scans**: skips known terminal raffles (`Completed`, `Voided`, `Refunded`) and reads active raffles via `multicall` (with pinned sequential fallback) at one block height.
- **Post-commit follow-up**: reads the mined `DrawCommitted` event (or confirmed `getRaffle`) for `targetBlock` and polls through `targetBlock + 6` (up to 90s), stopping immediately on terminal state.
- **Structured secret-free logs**: outputs JSON with whitelisted fields only (`action`, `raffleId`, `txHash`, `gasUsed`, `status`, `errorCategory`); never prints raw provider errors or RPC URLs.
- **Exit codes**: exits non-zero if any action fails or reverts so `systemd` surfaces failures.

## Systemd Installation (Every 2 Minutes)

Included unit files:
- [`yellowslot-keeper.service`](yellowslot-keeper.service)
- [`yellowslot-keeper.timer`](yellowslot-keeper.timer)

```bash
sudo cp yellowslot-keeper.service yellowslot-keeper.timer /etc/systemd/system/
sudo systemctl daemon-reload
sudo systemctl enable --now yellowslot-keeper.timer
sudo systemctl list-timers yellowslot-keeper.timer
journalctl -u yellowslot-keeper.service -n 50 --no-pager
```

## Gas-Per-Run Estimate (Foundry Gas Report)

Measured from `cd contracts && forge test --gas-report`:

| Action | Min Gas | Median Gas | Max Gas |
| --- | --- | --- | --- |
| `closeAndCommit(id)` | 23,790 | 31,275 | 31,415 |
| `draw(id)` (prize + bounty push / fallback) | 28,842 | 159,601 | 223,237 |
| `refundEmpty(id)` (prize + bounty return) | 28,886 | 31,386 | 82,328 |
| `voidRaffle(id)` (prize + bounty return) | 28,863 | 53,381 | 153,354 |

- **Idle run** (no eligible raffles): **0 gas** (read-only RPC calls only).
- **Full normal raffle lifecycle** (`closeAndCommit` + `draw`): **~190,876 gas median (~254,652 gas max)**:
  - At **0.1 gwei** (typical BSC mainnet): `~0.000019 – 0.000025 BNB`
  - At **1 gwei**: `~0.00019 – 0.00025 BNB`
  - At **3 gwei**: `~0.00057 – 0.00076 BNB`
- The mandatory minimum `0.0005 BNB` draw bounty exceeds gas cost across typical BSC gas prices (0.1–2 gwei).

Note: on the VPS node lives under nvm, so a copy of the node binary is placed at /opt/yellowslot-keeper/bin/node (ProtectHome blocks /home). Adjust ExecStart if node is at /usr/bin/node.
