# Mainnet checklist (BSC, chain 56) — v2 live at 0xCCdB8732cCb32dd41436DE97A80ef835b7bC409B (28 Nov 2026). BscScan verified (standard JSON input, solc 0.8.24, optimizer 200, evm cancun, MIT) and Sourcify exact match. Previous v1 at 0xD0196DaA5c4Bc2FcA8c3aCF3F72d0B509567f6af is immutable and left untouched. Historical deploy steps below are kept as a record.

Status: previous immutable v1 contract deployed at `0xD0196DaA5c4Bc2FcA8c3aCF3F72d0B509567f6af` (left untouched). For v2 (multi-winner raffles, no draw bounty, 7-day creator grace + public fallback), deploy a fresh contract using the steps below and point `web/src/lib/config.ts`, `scripts/verify-live.mjs`, and the VPS fallback keeper at the new address.

Addresses (checked read-only on 23 Nov 2026):
- Agent ID registry 0x60B9262456dE011F7d15a54CdD8c48bAaa8B022F — "SPACE ID Agent ID" / "AI"
- USDT 0x55d398326f99059fF775485246999027B3197955 — "USDT", 18 decimals
- EIP-2935 history 0x0000F90827F1C53a10cb7A02335B175320002935 — code present (83 bytes)
- No VRF, no subscription, no deposit.

Wallets:
- Deployer 0x031d61cdD18571B9eE034F2d8Ab39E47E0138A8b (key only in gitignored .env — back it up offline).
- Mainnet keeper 0x8B0C678eB26b71553A6C7bD86d1Dd30533624aFc: key in /etc/yellowslot/keeper-mainnet.env on the VPS (root, chmod 600). Units yellowslot-keeper-mainnet.service/.timer installed but DISABLED. After deploy: set YELLOWSLOT_ADDRESS in that file, fund ~0.005 BNB, then `systemctl enable --now yellowslot-keeper-mainnet.timer`.
- Testnet review copy of the site: https://yellowslot-testnet.alaminmomoh.workers.dev (`npx wrangler deploy --name yellowslot-testnet` with the testnet config).

Cost: simulation 4,499,517 gas → 0.000225 BNB at 0.05 gwei (0.0045 BNB at 1 gwei). Verification is free. Fund the deployer with 0.01 BNB.

Steps:
1. Fund deployer with 0.01 BNB.
2. Optional: set OPERATOR=<hardware/multisig wallet> (default = deployer).
3. Dry run: `./ops/deploy-mainnet.sh` (simulation only, prints preflight + gas).
4. Deploy + verify: `CONFIRM=DEPLOY_MAINNET ./ops/deploy-mainnet.sh`.
5. Confirm "Contract Source Code Verified" on bscscan.com for the new address. **Done** for v2 `0xCCdB8732cCb32dd41436DE97A80ef835b7bC409B` (BscScan standard JSON input + Sourcify exact match).
6. web/src/lib/config.ts: CHAINS.mainnet.enabled = true, yellowSlotAddress, deployBlock, bawSupported = true, ACTIVE_CHAIN = "mainnet". Build + `npx wrangler deploy`.
7. Keeper: new key, /etc/yellowslot/keeper-mainnet.env (chmod 600, CHAIN_ID=56, RPC https://bsc-dataseed.bnbchain.org), copy the unit as yellowslot-keeper-mainnet.service/.timer.
8. Create the real raffle yourself (Agent ID wallet: baw preview → confirm → execute).
9. Post on X with #BinanceWalletHackathon #AgenticWallet, fill the form with your KYC'd Binance UID, submit before 9 Dec 2026 08:00 UTC.
