# Deployments

## BSC mainnet (chain 56), 28 Nov 2026 — raffle v2 (current)

- YellowSlot (v2): 0xCCdB8732cCb32dd41436DE97A80ef835b7bC409B — https://bscscan.com/address/0xCCdB8732cCb32dd41436DE97A80ef835b7bC409B#code
- Deploy tx 0x771340dc69dae85d2c7389fcc8cec1165cc6fa7229c7da48fb0bc31dc94c54c0, block 136251037, 3,607,646 gas at 0.05 gwei
- Verified: BscScan code tab (YellowSlot, solc 0.8.24, optimizer 200, evm cancun, MIT license; verified via BscScan standard JSON input) and Sourcify exact match (creation + runtime) — https://repo.sourcify.dev/56/0xCCdB8732cCb32dd41436DE97A80ef835b7bC409B
- Registry 0x60B9262456dE011F7d15a54CdD8c48bAaa8B022F, USDT allowlisted 0x55d398326f99059fF775485246999027B3197955, operator 0x031d61cdD18571B9eE034F2d8Ab39E47E0138A8b, commit delay 20, EIP-2935 history, reveal window 7800, MAX_WINNERS 100, CREATOR_DRAW_GRACE 7 days
- Site: https://yellowslot.pages.dev points at this contract

## BSC testnet (chain 97), 28 Nov 2026 — raffle v2

- YellowSlot (v2): 0xf5eBb2fa8e43428bbD4C56cF5673A2815883Af6A — https://testnet.bscscan.com/address/0xf5eBb2fa8e43428bbD4C56cF5673A2815883Af6A#code
- Deploy tx 0xd91e58181044049d646e455c839bc2ba1ada77cead14b7a2df234130a93704f6, block 145381985
- Sourcify exact match — https://repo.sourcify.dev/97/0xf5eBb2fa8e43428bbD4C56cF5673A2815883Af6A
- Reuses mock Agent ID registry 0x9fB7794978a72f0F4E21041b11dB07b793d0e217 (operator 0x1bc4e14b400058000534b27e7952DfA0989205eD)
- End-to-end raffle #1 (0.001 tBNB, 2 winners, both entrants won 0.0005 tBNB each): create 0x7fe95e12d43cebbf67cce63ccd345032713b7762ad717da6a8e8dbb037fc9ed4, enter 0x9c5383875d5386e0af54ee118e5a176f18aad7a14253dc920809ac68e979159e and 0x6c563ff18fbcf53eccabfc7c7241db946f8adf1506fbebfbf083e6fad0b42d2f, closeAndCommit 0xcec02e1101724df0bf9628cf2efe5b04583c06ba801cd68484ba081d1b752aea, draw 0x19ab01899ebbf303494503961721fc89dd343a6dbe3a6f042400247b1da37e2b

## Unused mainnet deploy, 28 Nov 2026

- 0xE9fDeC2FF1B66FC181Ee9A99F00dB20cA6429B31 (tx 0x26e8875158c3a2e322011c33c7000526ef08cfbc3e3ec24152ca122a20901019, block 136250654) was broadcast with the wrong operator and is not used. Left on-chain, not referenced by the site.

# YellowSlot deployments

## BSC MAINNET (chain 56) — v2 raffle contract (current; see top of this file)
- Multi-winner raffles (1–100 winners), no fee to draw, 7-day creator draw grace with public fallback, recommit on expired reveal (no voiding).
- Live address: 0xCCdB8732cCb32dd41436DE97A80ef835b7bC409B, BscScan and Sourcify verified.

## BSC MAINNET (chain 56), 23 Nov 2026 — previous immutable v1 contract (left untouched)
- YellowSlot (v1): 0xD0196DaA5c4Bc2FcA8c3aCF3F72d0B509567f6af — https://bscscan.com/address/0xD0196DaA5c4Bc2FcA8c3aCF3F72d0B509567f6af#code
- Deploy tx 0x5cb62d51a7b3fcee4418a6ca9801645edc109fd1211051ca64076612583c604a, block 135312612, 3,500,905 gas at 0.05 gwei = 0.000175 BNB
- Source: BscScan verified (YellowSlot, solc 0.8.24); Sourcify exact match (creation + runtime).
- Constructor: real Agent ID registry 0x60B9262456dE011F7d15a54CdD8c48bAaa8B022F, operator = deployer 0x031d61cdD18571B9eE034F2d8Ab39E47E0138A8b, initial token USDT 0x55d398326f99059fF775485246999027B3197955, commit delay 20, EIP-2935 history (reveal window 7,800).
- Site: https://yellowslot.pages.dev (mainnet; Pages project `yellowslot` forwards to the `yellowslot` Worker, also at https://yellowslot.alaminmomoh.workers.dev). Testnet review copy: https://yellowslot-testnet.alaminmomoh.workers.dev
- Mainnet keeper 0x8B0C678eB26b71553A6C7bD86d1Dd30533624aFc (VPS timer yellowslot-keeper-mainnet, every 2 min, ON since 23 Nov 18:47 WAT).
- No raffles or drops created by us on mainnet.

## BSC testnet (chain 97), 23 Nov 2026 (afternoon): CURRENT (creator Agent ID gate + future-block draw)
- YellowSlot: 0xCE04878aB534702b78937F04cCC17AF0B709Ffd0 (tx 0xf14da7350f58b1d02428dc1f4111fbc73a24082fecc06a7bb288d2aedf76fac0, block 144404325, 3,476,538 gas)
- MockAgentRegistry: 0x9fB7794978a72f0F4E21041b11dB07b793d0e217 (tx 0x07cbeadf6912dc6b8a25f75cd9c3845d9343915e26aaac0c54d5dea199d16a23, block 144404318)
- Same constructor settings as below (operator = testnet deployer, commit delay 20, EIP-2935 history). Keeper on the VPS points here.
- Creators and entrants both need balanceOf > 0 on the registry (CreatorNotAgentIdHolder / NotAgentIdHolder).

### Creator gate check + end-to-end raffle #1
- Non-holder createRaffle (deployer before registering) reverted on-chain with CreatorNotAgentIdHolder (0x1032c984): 0xea4e938f1d6504bfc725ff5ad58df645d77a57876a3c59b226e27603590d4856; createSlotDrop simulation reverts with the same error.
- Register ysentrant1: 0x0a2f253998383380a8e5292f50f9ead2550695f8035bc05155fe8d2a13e74aad; register yscreator1 (deployer): 0xfc7e62620d08eed3f6d1b3f43f91bb1b9351efe8e6aa2c24f137a7a10cba74a1
- createRaffle by holder (0.001 tBNB + 0.0005 bounty, 1 entrant): 0x316489e64fe08a30b62d90569d6b0c777262ab340ecdcb597eb8b511c5ea464a
- enterRaffle by ysentrant1: 0x5f27b725fe42898bd3a7c276f1bab5b7ab95fd0125619a3f5d034b5f336b6fea
- Keeper closeAndCommit: 0x1170f9183697fd42819bfb9ea1781c7d0c1c2388ca61d2685687cca5edf05bfc (31,415 gas)
- Keeper draw: 0x5b8dd4e86ced7a9a1f46a706786e84358b0ebb0459bc10c9681fc28a45a89055 (132,617 gas): prize to ysentrant1, bounty to keeper; /api/proof/1 verified.

## BSC testnet (chain 97), 23 Nov 2026 (superseded: no creator gate)
- YellowSlot: 0x2a999286Aa06C25A9015a9F9376c854597Febb80 (tx 0x1289428a8f93fa7df2ba3012c0499c65a6f6af07680f10b1b5e6e178058e91a1, block 144380157, 3,436,800 gas)
- MockAgentRegistry (testnet stand-in for the mainnet Agent ID registry; balanceOf > 0 check): 0xeff73691138145eb621c8Df309bF8C0Aff69ba1b (tx 0x11dd45cb4a27754bffe6a1a0897efda6f4232b03ca527f050e050c285e67e837, block 144380146)
- Constructor: registry above, operator 0x1bc4e14b400058000534b27e7952DfA0989205eD (testnet deployer), no initial tokens, commit delay 20 blocks, EIP-2935 history 0x0000F90827F1C53a10cb7A02335B175320002935 (reveal window 7,800 blocks). Live check: history(head-300) == RPC block hash.
- Source: Sourcify verified; BscScan testnet verification submitted (queue was slow).
- Keeper (testnet, VPS systemd timer every 2 min): 0xc08AE5231d16CBdA26070d940E9a241c0d709ddf

### Seed (23 Nov)
- ysentrant1 registered: 0x4b479ece77a4da9e4c7c9bcb1e063af7762fa2d3338b5c3fdbff08e8075e3f98
- Raffle #1 demo (0.002 tBNB, 500 max, 5 days): 0x0b7a658f17591f4b73cd688fe2eea57c2be8653c30d62f31f225e79b8943eadb
- Raffle #2 end-to-end (0.001 tBNB, 1 max): 0x08a3ede8cfdb89c329d518bef7e9cfc82665be1d4a9c7c3e80a6c967d7cc2a1d
- Slot drop #1 free (100): 0x5d57db573e479c60ac90c0fe526f539bf47efe329b0e5be6532f73510afc79ca
- Slot drop #2 paid 0.0001 tBNB (25): 0x422f282f827bdd970dbce2c69e2be664ebd54b44d138c47f19bb74686056b0f4
- ysentrant1 entered #1 0xe9899b56…, #2 0xed69fb41…; claimed slot #1 0x3fc8ff14…, slot #2 0x72f7b6ae…

### End-to-end raffle #2 (block draw, run by the VPS keeper)
1. closeAndCommit by keeper — 0xfc6b28971a9570572f91338760072733a722ad287d4ba1d0ca85561bdeaf0f40 (31,415 gas), targetBlock 144383803
2. draw by keeper — 0x634feec8547a8a3b00207768008d38559f4f85fdf1446d48d0212115b3e5ac20 (132,617 gas): 0.001 tBNB to ysentrant1, 0.0005 bounty to keeper
3. /api/proof/2 → status verified, recomputed seed equals stored seed.

## Older testnet deployments (obsolete)
- VRF + balanceOf interim: YellowSlot 0x1d2B9515Af076b93B60a1Ff1Bc66d7211205D907, registry 0xA97F8021eC05FBAA382b2dc42E007264376B1344

## BSC testnet (chain 97), 22 Nov 2026 — obsolete VRF version
- YellowSlot: 0x54D5AFF35924619fe756d1C9A2217e31db7D11BA (deploy tx 0x5a813a6dff2d092b943671fc40a128df1b4f59a109d641a348c6b3f29b3e6005)
- MockAgentRegistry (testnet stand-in; the real Agent ID registry exists only on mainnet): 0x80991ec8a81885fB31260589c706BB6b2D8e4793 (tx 0x93ebd3f4a2656b08ccde662983c373026c2fd2aa38153bf443566abdf3723ea1)
- Config: VRF v2.5 coordinator 0xDA3b641D438362C440Ac5458c57e00a712b66700, 50 gwei key hash, callback gas 200k, 3 confirmations, draw fee floor 0.002, deposit quote 0.03388 tBNB. Operator/deployer = throwaway testnet key 0x1bc4…05eD.
- Source verified on Sourcify (exact match) for both. BscScan testnet verification pending an Etherscan v2 API key.

## E2E raffle #1 (testnet)
1. mint mock handle `ysentrant1` to entrant 0x92a345210cdD57c0d23D20A012CAA3Aa4909386C — 0x0b1ddfd696998eb30b03a79b4e5031136d197c1391f4dec8fa47582d35802b84
2. createRaffle (prize 0.002 tBNB + 0.03388 deposit; own VRF subscription created & funded) — 0xda2ebbb50792a6615501ec9d822b182cc4753bea8b4f3b95a23095888f880722
3. enterRaffle by ysentrant1 — 0xf92bf26185de3dbdc70fe969f208c7545100b2ba02bb416eb799e4647e7d6701
4. requestDraw — 0xd149cbfd4a6246b2741cb2f3769da00704489a2c1c720bab3eaa9b2411b59274
5. Chainlink VRF fulfilment (RandomnessFulfilled) — 0x502b1ce38bef5cedfa78d5d404249c98cc111b72e163bc5c4ac7a7d2c09af101
6. settle → prize 0.002 tBNB pushed to winner — 0x75e14d2a0058d716ba459ad4e8ecfd02b5a6f4c3f1cf3831e514a2f192e51267
7. reclaimDrawFee → 0.0336607 tBNB credited back to creator (actual VRF cost 0.000219 tBNB) — 0x932279145cdcf04e183ace94febd53bf572dca68549ca9ca43e284c6826205b0
8. withdraw — 0xa417ba2cf74759996452989219b5ca709646792e66be115b14092189dd598345
