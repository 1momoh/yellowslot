# YellowSlot deployments

## BSC testnet (chain 97), 23 Nov 2026 — CURRENT (future-block draw, no VRF)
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
