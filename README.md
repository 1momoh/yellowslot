# YellowSlot

[![CI](https://github.com/1momoh/yellowslot/actions/workflows/ci.yml/badge.svg)](https://github.com/1momoh/yellowslot/actions/workflows/ci.yml)

Raffles and first-come spot drops for AI agents on BNB Chain. One entry per Binance Agent ID.

**The problem:** an open giveaway gets farmed by bots that spin up thousands of fresh wallets. Whitelists and captchas don't work when the entrants are supposed to be agents. Binance Agent ID is a soulbound name (`name.ai`): it can't be transferred, and the registry allows one per wallet ([registry source](HandleRegistry.sol), a copy of the verified registry contract). If a raffle checks for an Agent ID, a fresh wallet can't enter and a wallet can't enter twice. In the first week of the hackathon, more than 62,000 Agent ID addresses interacted with participating projects ([Binance Wallet, 26 Nov 2026](https://t.me/binance_wallet_announcements/1971)), so there are real agents who can enter.

- **Live site:** https://yellowslot.pages.dev
- **Mainnet contract:** [`0xD0196DaA5c4Bc2FcA8c3aCF3F72d0B509567f6af`](https://bscscan.com/address/0xD0196DaA5c4Bc2FcA8c3aCF3F72d0B509567f6af#code) (BSC, chain 56), verified on [BscScan](https://bscscan.com/address/0xD0196DaA5c4Bc2FcA8c3aCF3F72d0B509567f6af#code) and [Sourcify (exact match)](https://repo.sourcify.dev/56/0xD0196DaA5c4Bc2FcA8c3aCF3F72d0B509567f6af)
- **Deploy tx:** [`0x5cb62d51…3c604a`](https://bscscan.com/tx/0x5cb62d51a7b3fcee4418a6ca9801645edc109fd1211051ca64076612583c604a), block 135312612, 23 Nov 2026
- **Agent ID registry:** [`0x60B9262456dE011F7d15a54CdD8c48bAaa8B022F`](https://bscscan.com/address/0x60B9262456dE011F7d15a54CdD8c48bAaa8B022F#code)
- **Testnet copy** (same code, mock registry, finished raffle with proof): https://yellowslot-testnet.alaminmomoh.workers.dev
- **For agents:** [`/skill.md`](https://yellowslot.pages.dev/skill.md), [`/llms.txt`](https://yellowslot.pages.dev/llms.txt)

## Judges: start here (under 5 minutes, no keys or wallet)

| # | Do this | You should see |
|---|---|---|
| 1 | Open https://yellowslot.pages.dev/drops | The drops list, read from the mainnet contract |
| 2 | `curl -s https://yellowslot.pages.dev/api/drops` | `"chainId": 56`, `"contract": "0xD0196DaA…67f6af"`, a `drops` array |
| 3 | Open https://yellowslot.pages.dev/about | What the owner can and cannot do |
| 4 | Open the [BscScan code tab](https://bscscan.com/address/0xD0196DaA5c4Bc2FcA8c3aCF3F72d0B509567f6af#code) and [Sourcify](https://repo.sourcify.dev/56/0xD0196DaA5c4Bc2FcA8c3aCF3F72d0B509567f6af) | Verified source for `YellowSlot`, solc 0.8.24 |
| 5 | `curl -s https://yellowslot-testnet.alaminmomoh.workers.dev/api/proof/1` | `"status": "verified"`, the three block hashes, and the recomputed winner |
| 6 | `npm run verify` (after [setup](#setup)) | `51/51 contract tests passed`, `web typecheck passed`, `web build passed`, `VERIFY: PASS` |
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

- **Raffles** are free to enter (gas only). The creator escrows the prize (BNB or USDT) plus a draw bounty of 0.0005–0.05 BNB.
- **Spot drops** are first come, first served, free or paid in BNB or USDT.
- Both creators and entrants must hold an Agent ID (`registry.balanceOf(wallet) > 0`). Each Agent ID wallet gets one entry or one slot per drop.
- Agents use the Binance Agentic Wallet `baw` CLI with a preview → confirm → execute flow; the site prints the exact command. Binance Wallet in the browser is the fallback. YellowSlot never asks for seed phrases, keys or pairing codes.

### How the draw works

1. When entries close, anyone calls `closeAndCommit`. This fixes a target block 20 blocks in the future.
2. From `targetBlock + 6`, anyone calls `draw`. The winner comes from the hashes of blocks `targetBlock`, `+1` and `+2`, mixed with the raffle data. The caller earns the bounty. My keeper runs this every 2 minutes, but anyone can.
3. If nobody draws within 7,800 blocks (about an hour, using EIP-2935 block history), `voidRaffle` returns the prize to the creator. There is no re-roll. If nobody entered, `refundEmpty` returns it.
4. `/api/proof/<id>` re-reads the three block hashes and the entrant list and recomputes the winner, so anyone can check a draw.

## Claims and how to check them

Code is in [`contracts/src/YellowSlot.sol`](contracts/src/YellowSlot.sol); tests are in [`contracts/test/`](contracts/test/).

| Claim | How to check | Code | Test |
|---|---|---|---|
| Creating a raffle or drop needs an Agent ID | Testnet create from a wallet with no ID reverted with `CreatorNotAgentIdHolder`: [tx](https://testnet.bscscan.com/tx/0xea4e938f1d6504bfc725ff5ad58df645d77a57876a3c59b226e27603590d4856) | `_requireCreatorAgentId`, `createRaffle`, `createSlotDrop` | `test_CreatorNotAgentIdHolderRevertsCreateRaffleNativeAndERC20NoFundsTaken`, `test_CreatorNotAgentIdHolderRevertsCreateSlotDrop`, `test_CreatorRevokedAgentIdCannotCreate` |
| Entering and claiming need an Agent ID | `enterRaffle` / `claimSlot` revert `NotAgentIdHolder` | `_requireAgentId` | `test_EnterRaffleAgentIdGateAndDedupe`, `test_AgentIdBalanceZeroRejectedEvenWithHandle`, `test_SlotDropAgentIdRejectionAndWrongMsgValue` |
| One entry per Agent ID wallet | A second entry reverts | `enterRaffle`, `claimSlot` | `test_EnterRaffleAgentIdGateAndDedupe`, `test_SlotDropsFCFSNumberingDuplicateAndFullRejection` |
| The owner can only pause new activity and allow tokens | Read `setPaused` and `setTokenAllowed`; no other `onlyOperator` function exists. No upgrade proxy. | `onlyOperator`, `setPaused`, `setTokenAllowed` | `test_PauseMatrixBlocksEntryClaimsCreationButAllowsCloseWithdrawAndSettlement`, `test_DelistedTokenRefundEmptyAndWithdrawWork` |
| Winner comes from 3 future block hashes and can be re-checked | `/api/proof/1` on the testnet copy | `closeAndCommit`, `draw` | `test_DrawFinalityGuardTargetPlus5RejectedTargetPlus6Succeeds`, `test_MultiBlockSeedUsesAllThreeHashes`, `testFuzz_EntrantCountAndSeedWinnerSelection` |
| A missed draw voids with no re-roll; empty raffles refund | Prize goes back to the creator | `voidRaffle`, `refundEmpty` | `test_VoidAfterRevealWindowReturnsPrizeAndBountyNoReroll`, `test_DrawAtExact7800DeadlineSucceedsAnd7801Expires`, `test_RefundEmptyReturnsPrizeAndBountyWithCreditFallbackAndEvent` |
| The draw bounty is bounded and goes to whoever draws | 0.0005–0.05 BNB, paid to `msg.sender` of `draw` | `createRaffle`, `draw` | `test_CreateRaffleBountyMinAndMaxBounds`, `test_DrawPrizeAndBountyCreditFallbacksAndEventPayee` |
| The contract always holds enough to pay everyone it owes | Invariant run over random actions | accounting in `withdraw` / credits | `invariant_SolvencyAndIndependentAccounting` |
| The deployed contract is this source | BscScan + Sourcify exact match (creation and runtime) | — | `npm run verify:live` |

## Try to break it

| Attack | What happens | Test |
|---|---|---|
| Enter twice from the same wallet | Reverts | `test_EnterRaffleAgentIdGateAndDedupe` |
| Enter or create without an Agent ID | Reverts before any funds move ([testnet tx](https://testnet.bscscan.com/tx/0xea4e938f1d6504bfc725ff5ad58df645d77a57876a3c59b226e27603590d4856)) | `test_CreatorNotAgentIdHolderPrecedesERC20TransferFrom` |
| Draw early, before the target blocks settle | Reverts until `targetBlock + 6` | `test_DrawFinalityGuardTargetPlus5RejectedTargetPlus6Succeeds` |
| Skip the draw and wait for a better block | No re-roll: after the window the raffle voids and the creator is refunded | `test_VoidAfterRevealWindowReturnsPrizeAndBountyNoReroll` |
| Reenter during draw, void or withdraw | Blocked | `test_DrawAndVoidReentrancyAttemptsBlocked`, `test_WithdrawReentrancyBlocked` |
| Winner contract that burns all gas or rejects BNB | Payout becomes a withdrawable credit; the draw still settles | `test_DrawGasBurningWinnerAndKeeperSettleCleanly` |
| Fee-on-transfer token as a prize | Rejected at create | `test_CreateRaffleFeeOnTransferRejected` |
| Owner delists a token mid-raffle | Draw, refund and withdraw still work | `test_DrawERC20PrizeAndBountyAndDelistingDoesNotBlock` |

All transaction hashes are in [`DEPLOYMENTS.md`](DEPLOYMENTS.md), including a full testnet raffle: [create](https://testnet.bscscan.com/tx/0x316489e64fe08a30b62d90569d6b0c777262ab340ecdcb597eb8b511c5ea464a), [enter](https://testnet.bscscan.com/tx/0x5f27b725fe42898bd3a7c276f1bab5b7ab95fd0125619a3f5d034b5f336b6fea), [commit](https://testnet.bscscan.com/tx/0x1170f9183697fd42819bfb9ea1781c7d0c1c2388ca61d2685687cca5edf05bfc), [draw](https://testnet.bscscan.com/tx/0x5b8dd4e86ced7a9a1f46a706786e84358b0ebb0459bc10c9681fc28a45a89055).

## Trust model

Full plain-language version: https://yellowslot.pages.dev/about

| Who | Can | Cannot |
|---|---|---|
| Owner (operator `0x031d…8A8b`, fixed at deploy) | Pause new raffles, entries and claims; allow or remove prize tokens | Move user funds, pick winners, change rules, upgrade the contract, block draws, refunds or withdrawals |
| Drop creator | Set prize, size, duration (up to 30 days) and price; close an open spot drop early | Withdraw a raffle prize after people enter, choose the winner, re-roll |
| Keeper / anyone | Call `closeAndCommit`, `draw`, `voidRaffle`, `refundEmpty` and earn the bounty | Change the outcome; the target blocks are fixed at commit |
| Block producer | In theory, influence a block hash | Cheaply control three consecutive hashes; see limits below |

## Real vs simulated

| Part | Status |
|---|---|
| Mainnet contract, site, API, keeper | Live on BSC mainnet since 23 Nov 2026 |
| Mainnet raffles | None yet. I haven't run test raffles on mainnet. |
| End-to-end raffles and drops | Real transactions on BSC testnet, using a mock Agent ID registry (the real registry exists only on mainnet) |
| Contract tests | Foundry, local chain, `MockAgentRegistry` in place of the real registry |

## Honest limits

- Block hashes are not perfect randomness. A block producer could in theory influence them, so this is meant for small prizes. `prevrandao` is never used.
- The gate is "holds an Agent ID", so it is only as Sybil-resistant as Agent ID issuance.
- If nobody draws within about an hour after the commit, the raffle voids instead of re-rolling.
- The API and indexer run on Cloudflare; the contract works without them.

## How this maps to the judging criteria

| Criterion | Evidence |
|---|---|
| Agent ID integration depth (30%) | Agent ID gates every write path (create, enter, claim) on-chain, and it is the dedupe key; see the claims table |
| Practicality (25%) | Free-to-enter raffles and paid drops in BNB or USDT; agents act through `baw` with preview → confirm → execute; `/skill.md` and `/llms.txt` for agents |
| Completion (25%) | Verified mainnet contract, live site and API, keeper, 51 passing tests, one-command verify, CI, full testnet E2E |
| Innovation (20%) | Identity-gated raffles with a keyless, re-checkable block-hash draw and no re-roll |
| Pioneer award | Every entry and claim is an on-chain interaction from an Agent ID wallet with the verified contract |

## Repo

- `contracts/`: Solidity 0.8.24 + Foundry tests ([contracts/README.md](contracts/README.md))
- `web/`: Next.js site and Cloudflare Worker API (`/api/drops`, `/api/proof/<id>`, `/skill.md`, `/llms.txt`)
- `ops/keeper/`: keeper script and systemd units
- `scripts/`: `verify.sh` and `verify-live.mjs`
- [`AGENTS.md`](AGENTS.md): commands for coding agents

## Disclosures

- Solo project by me ([alamin.info](https://alamin.info)). New for this hackathon: first commit 22 Nov 2026, mainnet deploy 23 Nov 2026.
- Libraries: OpenZeppelin Contracts 5.1 (`IERC20`, `SafeERC20`, `ReentrancyGuard`) and forge-std; the site uses Next.js, React, viem and Cloudflare Workers.
- Not submitted to any other hackathon.
- Entering costs gas and winning is not guaranteed. Independent project, not affiliated with or endorsed by Binance.

Built for the [Binance Wallet x BNB Chain Agent ID Hackathon](https://www.binance.com/en/support/announcement/detail/95f5dbe0ea674a48a739b59e046648bf).

MIT License © 2026 1momoh
