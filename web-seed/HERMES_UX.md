All read-only; checked against the bundled skill docs (v1.15.0, CLI >=1.12.0), not a live wallet.

1) Commands
baw contract-call preview --binanceChainId 56 --from <AGENT_WALLET> --to <CONTRACT> --value <WEI_DECIMAL> --inputData <CALLDATA> --json
baw contract-call execute --requestId <REQUEST_ID> --json

enterRaffle(uint256) selector 0x2e519f90, claimSlot(uint256) 0x8ffe969a. Calldata is selector plus id padded to 64 hex digits; id 12 gives 0x2e519f90000000000000000000000000000000000000000000000000000000000000000c

enterRaffle: --value 0. BNB slot: --value is integer wei, not ether (1 BNB = 1000000000000000000); decimals rejected. USDT slot: preview and execute approve on USDT 0x55d398326f99059fF775485246999027B3197955 (0x095ea7b3 + spender + amount, value 0), then claimSlot with value 0. --from is your wallet, verified by the backend; execute needs only --requestId.

2) Preview JSON
data.requestId; data.parsedTx (transactionType, amount in wei, recipient, contractAddress); data.simulationResult (simulationCode 000000000 = pass, simulationErrorDetail, balanceChanges, allowanceChanges, authorityChanges, preCheckCode); data.risks (riskDetails[], addresses{}, riskBehaviors[]); tokenInfos; requireConfirmation; expiresAt. Execute returns data.txHash when status=BROADCASTED; status=PENDING_CONFIRMATION means txHash stays null until the user approves in the App.

3) Copy
351801/351802: Developer Mode is off or expired. Binance App, Agentic Wallet, Settings, Developer Mode, accept the warning, approve. It lasts 7 days.
351803: Blocked by risk control: <blockReason>. Nothing was sent, do not retry.
351804: Balance is above the Developer Mode cap, so it was switched off. Bring the balance under the cap and re-enable.
NOT_LOGGED_IN (10003000): Wallet not signed in. Run baw auth signin, then baw auth verify.
Hints: Developer Mode is App-only, 7-day expiry, each use extends it. requireConfirmation=true gives PENDING_CONFIRMATION, approve in App; wallets set to auto-reject fail with 351818.

4) Agent prompt
On BSC mainnet chain 56, call enterRaffle(12) on 0x<contract> with value 0 from my wallet 0x<addr>. Preview with baw, show parsedTx and risks, then execute after I confirm. Testnet is not supported.

5) Common failures
wei vs BNB; chain 97 unsupported (documented set 56/1/CT_501/8453/42161/137/4663); --from not the wallet; unpadded id; expired preview 351806/351820, re-preview; no requestId on 351803; Dev Mode daily limit 351807; reverted after preview (txHash exists, nothing happened).