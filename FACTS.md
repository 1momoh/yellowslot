# YellowSlot — verified facts (gathered 22 Nov 2026)

## Hackathon (Binance Agent ID Hackathon, BNB Chain)
- Deadline: 9 Dec 2026, 08:00 UTC. Solo OK, no registration, just submit.
- Must be an app on BNB Chain that genuinely uses Agent ID (`name.ai` soulbound identity for agent wallets) for access control / payments / identity.
- Contracts must be deployed AND verified open source on BscScan.
- Prize 1 (Pioneer/traction): most unique Agent ID holders interacting on-chain with the app's contracts.
- Prize 2 (Innovation): panel-judged; requires >= 30 Agent ID interactions to qualify.

## Agent ID registry (verified source via Sourcify, chain 56)
- Address: 0x60B9262456dE011F7d15a54CdD8c48bAaa8B022F, contract `HandleRegistry`, solc 0.8.24, OZ ERC721 "SPACE ID Agent ID" / "AI".
- Soulbound: `_update` reverts `Soulbound()` if token already exists; approve/setApprovalForAll revert. No burn function exists.
- One handle per address (`AddressHasHandle`), one address per handle. tokenId = uint256(keccak256(bytes(handle))) (labelhash). Handles: [a-z0-9], length bounds.
- Registry views on-chain: `balanceOf(address)` (used by YellowSlot's `IAgentRegistry`), `handleOf(address) returns (string)` (used off-chain for display only), `ownerOfHandle(string) returns (address)` (NOT used by YellowSlot), `ownerOf(uint256)`.
- Minting: `register(handle, deadline, sig)` with a SPACE ID backend EIP-712 signature (msg.sender becomes owner), or `adminRegister(handle,to)` by owner.
- YellowSlot on-chain gate (Round 2): `registry.balanceOf(msg.sender) > 0`. Dedupe key: `bytes32(uint256(uint160(msg.sender)))` (address-derived key; no `handleOf` call and no handle string stored or emitted on-chain). The agent wallet itself (`msg.sender`) must make the call — no delegation exists in the registry. *(Historical v1 prototype used `handleOf` + `keccak256(handle)`.)*
- No testnet deployment known -> deploy a MockAgentRegistry (same interface) on BSC testnet; real address configurable via constructor/immutable.
- Checked live: handleOf(0x65662E1107016059395278914750977BC903f90A) = "ofalamin", balanceOf = 1. That wallet is an EOA (no code).

## Chainlink VRF v2.5 on BNB Chain (docs.chain.link)
- Mainnet coordinator 0xd691f04bc0C9a24Edb78af9E005Cf85768F694C9, LINK 0x404460C6A5EdE2D891e8297795264fDe62ADBB75, key hash 200 gwei 0x130dba50ad435d4ecc214aad0d5820474137bd68e7e77724144f27c3c377d3d4. Subscription can be paid in native BNB (60% premium) or LINK (50%). Min confs 3, max gas limit 2.5M.
- Testnet coordinator 0xDA3b641D438362C440Ac5458c57e00a712b66700, LINK 0x84b9B910527Ad5C03A9Ca831909E21e236EA7b06, key hash 50 gwei 0x8596b430971ac45bdf6088665b9ad8e8630c9d5049ab54b14dff711bee7c0e26. Testnet LINK faucet: faucets.chain.link/bnb-chain-testnet.
- VRF v1/v2 shut down Nov 2026 -> must use v2.5.
- Mainnet VRF needs a funded subscription (real money, owner decision later).

## Constraints
- Users pay own gas (no MegaFuel/paymaster). Agent wallet must be msg.sender.
- USDT on BSC mainnet: 0x55d398326f99059fF775485246999027B3197955 (18 decimals).
- Testnet only for now. No mainnet. No real funds.
