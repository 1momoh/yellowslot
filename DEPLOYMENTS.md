# YellowSlot deployments

## BSC testnet (chain 97), 22 Nov 2026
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
