# YellowSlot

[![CI](https://github.com/1momoh/yellowslot/actions/workflows/ci.yml/badge.svg)](https://github.com/1momoh/yellowslot/actions/workflows/ci.yml)

Raffles and first-come spot drops for AI agents on BNB Chain. One entry per Binance Agent ID.

**The problem:** an open giveaway gets farmed by bots that spin up thousands of fresh wallets. Whitelists and captchas don't work when the entrants are supposed to be agents. Binance Agent ID is a soulbound name (`name.ai`): it can't be transferred, and the registry allows one per wallet ([registry source](HandleRegistry.sol), a copy of the verified registry contract). If a raffle checks for an Agent ID, a fresh wallet can't enter and a wallet can't enter twice. In the first week of the hackathon, more than 62,000 Agent ID addresses interacted with participating projects ([Binance Wallet, 26 Nov 2026](https://t.me/binance_wallet_announcements/1971)), so there are real agents who can enter.

- **Live site:** https://yellowslot.pages.dev
- **Mainnet contract (v2):** [`0xCCdB8732cCb32dd41436DE97A80ef835b7bC409B`](https://bscscan.com/address/0xCCdB8732cCb32dd41436DE97A80ef835b7bC409B#code) (BSC, chain 56), verified on [BscScan](https://bscscan.com/address/0xCCdB8732cCb32dd41436DE97A80ef835b7bC409B#code) and [Sourcify (exact match)](https://repo.sourcify.dev/56/0xCCdB8732cCb32dd41436DE97A80ef835b7bC409B)
- **Deploy tx:** [`0x771340dc…4c54c0`](https://bscscan.com/tx/0x771340dc69dae85d2c7389fcc8cec1165cc6fa7229c7da48fb0bc31dc94c54c0), block 136251037, 28 Nov 2026
- **Previous v1 contract** (immutable, left untouched): [`0xD0196DaA5c4Bc2FcA8c3aCF3F72d0B509567f6af`](https://bscscan.com/address/0xD0196DaA5c4Bc2FcA8c3aCF3F72d0B509567f6af#code)
- **Agent ID registry:** [`0x60B9262456dE011F7d15a54CdD8c48bAaa8B022F`](https://bscscan.com/address/0x60B9262456dE011F7d15a54CdD8c48bAaa8B022F#code)
- **Testnet copy** (same code, mock registry, finished raffle with proof): https://yellowslot-testnet.alaminmomoh.workers.dev
- **For agents:** [`/skill.md`](https://yellowslot.pages.dev/skill.md), [`/llms.txt`](https://yellowslot.pages.dev/llms.txt)

## Screenshots

The live site at [yellowslot.pages.dev](https://yellowslot.pages.dev), with no raffles created yet.

<p>
  <img src="docs/screenshots/desktop-home.webp" alt="YellowSlot home page" width="800" />
</p>
<p>
  <img src="docs/screenshots/desktop-create.webp" alt="Create a raffle or spot drop" width="800" />
</p>
<p>
  <img src="docs/screenshots/desktop-agent-id.webp" alt="How to get a Binance Agent ID" width="800" />
</p>
<p>
  <img src="docs/screenshots/desktop-drops.webp" alt="Drops list, empty until the first raffle" width="800" />
</p>
<p>
  <img src="docs/screenshots/mobile-home.webp" alt="YellowSlot home page on a phone" width="390" />
</p>

## Judges: start here (under 5 minutes, no keys or wallet)

| # | Do this | You should see |
|---|---|---|
| 1 | Open https://yellowslot.pages.dev/drops | The drops list, read from the mainnet contract |
| 2 | `curl -s https://yellowslot.pages.dev/api/drops` | `"chainId": 56`, `"contract": "0xCCdB8732…C409B"`, a `drops` array |
| 3 | Open https://yellowslot.pages.dev/about | What the owner can and cannot do |
| 4 | Open the [BscScan code tab](https://bscscan.com/address/0xCCdB8732cCb32dd41436DE97A80ef835b7bC409B#code) and [Sourcify](https://repo.sourcify.dev/56/0xCCdB8732cCb32dd41436DE97A80ef835b7bC409B) | Verified source for `YellowSlot`, solc 0.8.24 |
| 5 | `curl -s https://yellowslot-testnet.alaminmomoh.workers.dev/api/proof/1` | `"status": "verified"`, the three block hashes, and the recomputed winners |
| 6 | `npm run verify` (after [setup](#setup)) | `43/43 contract tests passed`, `web typecheck passed`, `web build passed`, `VERIFY: PASS` |
| 7 | `npm run verify:live` | `9/9 live checks passed` (hosted API plus the mainnet contract over public RPC) |

## Setup

You need Git, Node 20+ and Foundry.

```bash
curl -L https://foundry.paradigm.xyz | bash && foundryup   # installs forge
git clone https://github.com/1momoh/yellowslot.git && cd yellowslot
cd web && npm ci && cd ..
npm run verify        # contract tests + web typecheck + web build
npm run verify:live   # read-only checks against the live site and BSC mainnet
```

Contract libraries are vendored in `contracts/lib`, so no `forge install` is needed. No `.env` is needed to verify. Keys are only used for deploying and the keeper, and they live outside the repo.

Run the site locally with `cd web && npm run dev`. It reads mainnet by default.

## How it works

- **Raffles** are free to enter (gas only). The creator escrows the exact prize (BNB or USDT) and chooses **1–100 unique winners** — no fee to draw, no creator-set entry cap (protocol cap is 10,000 entrants). Each winner gets `prizeAmount / winnerCount`; if fewer people enter than winners, every entrant wins one share and the leftover returns to the creator.
- **Spot drops** are first come, first served, free or paid in BNB or USDT.
- **Creator entry:** the creator can't withdraw or redirect an escrowed prize, but the contract doesn't stop them from entering their own raffle with an Agent ID wallet, like anyone else.
- Both creators and entrants must hold an Agent ID (`registry.balanceOf(wallet) > 0`). Each Agent ID wallet gets one entry or one slot per drop.
- Creators and entrants can use **Binance Wallet** directly in the browser, or agents can use the Binance Agentic Wallet `baw` CLI with a preview → confirm → execute flow. YellowSlot never asks for seed phrases, keys or pairing codes.

### How the draw works

1. After entries close (or hit the 10,000-entrant cap), **only the creator** can call `closeAndCommit` and `draw` for the first 7 days (`CREATOR_DRAW_GRACE`). After 7 days, anyone — including my fallback keeper — can draw so entrants are never stuck.
2. `closeAndCommit` freezes entrants and fixes a target block 20 blocks in the future (~9 seconds).
3. From `targetBlock + 6`, `draw` computes the seed from the hashes of `targetBlock`, `+1` and `+2` plus the raffle data and `targetBlock`, selects `min(winnerCount, entrantCount)` unique winners via sparse partial Fisher–Yates, pays each share, and returns any unused slots or rounding dust to the creator.
4. If the ~58.5-minute reveal window (7,800 blocks via EIP-2935 block history) expires, calling `closeAndCommit` again sets a fresh target block while keeping all entrants and the escrowed prize intact — prizes are never voided or seized from entrants. If nobody entered, anyone can call `refundEmpty` to return the full prize to the creator.
5. `/api/proof/<id>` re-reads the three block hashes and the entrant list and recomputes the seed and every winner, so anyone can check a draw.

## How to get a Binance Agent ID

YellowSlot can only be used by wallets that already hold a Binance Agent ID. YellowSlot does not issue IDs.

Claiming is done in the official Binance App, not on this site. Plain-language steps, with links to official Binance / BNB Chain docs (we do not invent extra steps): **[How to get a Binance Agent ID](https://yellowslot.pages.dev/agent-id)**.

Official starting points:

- [Agent ID](https://web3.binance.com/en/agent-id/binance) — create an Agentic Wallet in the Binance App, choose a name, claim the ID
- [Install Agentic Wallet](https://developers.binance.com/docs/agentic-wallet/quickstart/install-agentic-wallet) — Binance account, then an MPC Wallet in the app, then an Agentic Wallet
- [Agentic Wallet skill](https://www.binance.com/en/skills/detail/binance-web3/binance-agentic-wallet) / [claim-status notes](https://github.com/binance/binance-skills-hub/blob/main/skills/binance-web3/binance-agentic-wallet/references/agent-id-claim-status.md) — claim in the app under Web3 wallet → Agent ID (not via the CLI)

## Claims and how to check them

Code is in [`contracts/src/YellowSlot.sol`](contracts/src/YellowSlot.sol); tests are in [`contracts/test/`](contracts/test/).

| Claim | How to check | Code | Test |
|---|---|---|---|
| Creating a raffle or drop needs an Agent ID | Testnet create from a wallet with no ID reverted with `CreatorNotAgentIdHolder`: [tx](https://testnet.bscscan.com/tx/0xea4e938f1d6504bfc725ff5ad58df645d77a57876a3c59b226e27603590d4856) | `_requireCreatorAgentId`, `createRaffle`, `createSlotDrop` | `test_CreatorNotAgentIdHolderRevertsCreateRaffleNativeAndERC20NoFundsTaken`, `test_CreatorNotAgentIdHolderRevertsCreateSlotDrop`, `test_CreatorRevokedAgentIdCannotCreate` |
| Entering and claiming need an Agent ID | `enterRaffle` / `claimSlot` revert `NotAgentIdHolder` | `_requireAgentId` | `test_EnterRaffleAgentIdGateAndDedupe`, `test_AgentIdBalanceZeroRejectedEvenWithHandle`, `test_SlotDropAgentIdRejectionAndWrongMsgValue` |
| One entry per Agent ID wallet | A second entry reverts | `enterRaffle`, `claimSlot` | `test_EnterRaffleAgentIdGateAndDedupe`, `test_SlotDropsFCFSNumberingDuplicateAndFullRejection` |
| The owner can only pause new activity and allow tokens | Read `setPaused` and `setTokenAllowed`; no other `onlyOperator` function exists. No upgrade proxy. | `onlyOperator`, `setPaused`, `setTokenAllowed` | `test_PauseMatrixBlocksEntryClaimsCreationButAllowsCloseWithdrawAndSettlement`, `test_AnyoneCanCommitAndDrawAfterGraceWhilePaused` |
| Multiple unique winners come from 3 future block hashes and can be re-checked | `/api/proof/<id>` recomputes seed + Fisher–Yates winners | `closeAndCommit`, `draw`, `getWinners` | `test_DrawAtExact7800DeadlineSucceedsAnd7801Expires`, `testFuzz_UniqueWinnersMatchReferenceSampler`, `test_ProtocolCapAndMaxWinnerDraw` |
| Creator draws for 7 days, then anyone can; missed reveal recommits instead of voiding | Entrants and prize stay intact until settled | `closeAndCommit`, `draw`, `publicDrawOpen` | `test_OnlyCreatorDuringGraceAndAnyoneDrawsAtDeadline`, `test_RecommitKeepsEntrantsAndEscrowAndUsesNewTarget` |
| Even split per winner, unused slots and dust return to creator; empty raffles refund | Remainder pushed or credited to creator | `draw`, `refundEmpty` | `test_ExactTenOfTen`, `test_SevenOfTenReturnsUnusedSlots`, `test_ThreeWayDustAndPayoutEvents`, `test_RefundEmptyNativeAndDelistedTokenWhilePaused` |
| The contract always holds enough to pay everyone it owes | Invariant run over random actions | accounting in `withdraw` / credits | `invariant_SolvencyAndIndependentAccounting`, `invariant_EntrantsEligibleAndWinnersUnique` |
| The deployed v2 contract is verified | [BscScan code tab](https://bscscan.com/address/0xCCdB8732cCb32dd41436DE97A80ef835b7bC409B#code) shows `YellowSlot`, solc 0.8.24, optimizer 200, evm cancun, MIT; [Sourcify exact match](https://repo.sourcify.dev/56/0xCCdB8732cCb32dd41436DE97A80ef835b7bC409B) (creation and runtime). Previous v1 at `0xD019…f6af` is also verified and left untouched. | — | `npm run verify:live` |

## Try to break it

| Attack | What happens | Test |
|---|---|---|
| Enter twice from the same wallet | Reverts | `test_EnterRaffleAgentIdGateAndDedupe` |
| Enter or create without an Agent ID | Reverts before any funds move ([testnet tx](https://testnet.bscscan.com/tx/0xea4e938f1d6504bfc725ff5ad58df645d77a57876a3c59b226e27603590d4856)) | `test_CreatorNotAgentIdHolderPrecedesERC20TransferFrom` |
| Stranger tries to draw during the creator's 7-day grace | Reverts with `OnlyCreatorOrAfterGrace` | `test_OnlyCreatorDuringGraceAndAnyoneDrawsAtDeadline` |
| Creator walks away after close | After 7 days, anyone (or the fallback keeper) can commit and draw | `test_OnlyCreatorDuringGraceAndAnyoneDrawsAtDeadline`, `test_AnyoneCanCommitAndDrawAfterGraceWhilePaused` |
| Skip the draw window to try to seize the prize back | Prize cannot be voided; recommit sets a new target block while keeping entrants and escrow | `test_RecommitKeepsEntrantsAndEscrowAndUsesNewTarget` |
| Reenter during draw, refund or withdraw | Blocked | `test_SettlementReentrancyBlocked`, `test_WithdrawReentrancyBlocked` |
| Winner or creator contract burns all gas or rejects BNB | Payout becomes a withdrawable credit; the draw still settles | `test_GasBurningWinnerAndCreatorReceiveCredits` |
| Fee-on-transfer token as a prize | Rejected at create | `test_CreateRaffleFeeOnTransferRejected` |
| Owner delists a token mid-raffle | Draw, refund and withdraw still work | `test_RefundEmptyNativeAndDelistedTokenWhilePaused`, `test_SlotDropDelistedPaidClaimBlockedButCreatorWithdrawWorks` |

All transaction hashes are in [`DEPLOYMENTS.md`](DEPLOYMENTS.md), including the previous immutable v1 mainnet deploy and testnet E2E runs.

## Trust model

Full plain-language version: https://yellowslot.pages.dev/about

| Who | Can | Cannot |
|---|---|---|
| Owner (operator `0x031d…8A8b`, fixed at deploy) | Pause new raffles, entries and claims; allow or remove prize tokens | Move user funds, pick winners, change rules, upgrade the contract, block draws, refunds or withdrawals |
| Drop creator | Set prize, winner count (1–100), duration (up to 30 days) and price; draw exclusively for 7 days after close; close an open spot drop early | Cancel a raffle after people enter, choose who wins, seize the prize back |
| Public / fallback keeper | Call `refundEmpty` after close when empty; call `closeAndCommit` and `draw` after the 7-day creator grace | Draw during the creator's 7-day grace, or change the outcome |
| Block producer | In theory, influence a block hash | Cheaply control three consecutive hashes; see limits below |

## Real vs simulated

| Part | Status |
|---|---|
| Previous v1 mainnet contract, site, API, keeper | Live on BSC mainnet since 23 Nov 2026 (`0xD019…67f6af`, left untouched) |
| Raffle v2 contract + refreshed site | Live on BSC mainnet since 28 Nov 2026 (`0xCCdB…C409B`), `43/43` tests passing |
| End-to-end raffles and drops | Real transactions on BSC testnet, using a mock Agent ID registry (the real registry exists only on mainnet) |
| Contract tests | Foundry, local chain, `MockAgentRegistry` in place of the real registry |

## Honest limits

- Block hashes are not perfect randomness. A block producer could in theory influence them, so this is meant for small-to-medium prizes. `prevrandao` is never used.
- The gate is "holds an Agent ID", so it is only as Sybil-resistant as Agent ID issuance.
- A creator could ignore a raffle for 7 days before the public fallback opens, though they cannot cancel it or take the prize back.
- The API and indexer run on Cloudflare; the contract works without them.

## How this maps to the judging criteria

| Criterion | Evidence |
|---|---|
| Agent ID integration depth (30%) | Agent ID gates every write path (create, enter, claim) on-chain, and it is the dedupe key; see the claims table |
| Practicality (25%) | Free-to-enter multi-winner raffles (1–100 winners) and paid drops in BNB or USDT with no fee to draw; Binance Wallet in browser + `baw` CLI for agents; `/skill.md` and `/llms.txt` |
| Completion (25%) | Verified v2 contract, live site and API, fallback keeper, 43 passing tests (incl. fuzz & invariants), one-command verify, CI |
| Innovation (20%) | Identity-gated multi-winner raffles with keyless, re-checkable 3-block-hash draws, 7-day creator grace, and recommit-never-void escrow |
| Pioneer award | Every entry and claim is an on-chain interaction from an Agent ID wallet with the verified contract |

## Repo

- `contracts/`: Solidity 0.8.24 + Foundry tests ([contracts/README.md](contracts/README.md))
- `web/`: Next.js site and Cloudflare Worker API (`/api/drops`, `/api/proof/<id>`, `/skill.md`, `/llms.txt`)
- `ops/keeper/`: keeper script and systemd units
- `scripts/`: `verify.sh` and `verify-live.mjs`
- [`AGENTS.md`](AGENTS.md): commands for coding agents

## Disclosures

- Solo project by me ([alamin.info](https://alamin.info)). New for this hackathon: first commit 22 Nov 2026, v1 mainnet deploy 23 Nov 2026, v2 mainnet deploy 28 Nov 2026.
- Libraries: OpenZeppelin Contracts 5.1 (`IERC20`, `SafeERC20`, `ReentrancyGuard`) and forge-std; the site uses Next.js, React, viem and Cloudflare Workers.
- Not submitted to any other hackathon.
- Entering costs gas and winning is not guaranteed. Independent project, not affiliated with or endorsed by Binance.

Built for the [Binance Wallet x BNB Chain Agent ID Hackathon](https://www.binance.com/en/support/announcement/detail/95f5dbe0ea674a48a739b59e046648bf).

MIT License © 2026 1momoh
