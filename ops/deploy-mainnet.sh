#!/bin/bash
# YellowSlot BSC MAINNET deploy. Dry-run by default.
#   ./ops/deploy-mainnet.sh            -> simulate only (no transactions)
#   CONFIRM=DEPLOY_MAINNET ./ops/deploy-mainnet.sh   -> broadcast + verify on BscScan
# Reads MAINNET_DEPLOYER_PK, ETHERSCAN_API_KEY from ~/yellowslot/.env (never printed).
set -euo pipefail
export PATH=$HOME/.foundry/bin:$PATH
cd "$(dirname "$0")/.."
set -a; . ./.env; set +a
RPC=${BSC_MAINNET_RPC:-https://bsc-dataseed.bnbchain.org}
REG=0x60b9262456de011f7d15a54cdd8c48baaa8b022f
HISTORY=0x0000F90827F1C53a10cb7A02335B175320002935
USDT=0x55d398326f99059fF775485246999027B3197955
COMMIT_DELAY=${COMMIT_DELAY_BLOCKS:-20}
OPERATOR_ADDR=${OPERATOR:-$MAINNET_DEPLOYER_ADDR}   # set OPERATOR=<your multisig/hardware wallet> to override
DEPLOYER="$MAINNET_DEPLOYER_ADDR"
[ -n "${MAINNET_DEPLOYER_PK:-}" ] || { echo "MAINNET_DEPLOYER_PK is not set in .env"; exit 1; }

echo "== Preflight (read-only) =="
[ "$(cast chain-id --rpc-url "$RPC")" = "56" ] || { echo "RPC is not BSC mainnet"; exit 1; }
echo "deployer  $DEPLOYER  balance $(cast balance --ether "$DEPLOYER" --rpc-url "$RPC") BNB"
echo "operator  $OPERATOR_ADDR"
echo "registry  $(cast call "$REG" 'name()(string)' --rpc-url "$RPC") / $(cast call "$REG" 'symbol()(string)' --rpc-url "$RPC")"
HIST_CODE=$(cast code "$HISTORY" --rpc-url "$RPC")
[ -n "$HIST_CODE" ] && [ "$HIST_CODE" != "0x" ] || { echo "EIP-2935 history contract has no code at $HISTORY"; exit 1; }
echo "EIP-2935  $HISTORY code bytes $(( (${#HIST_CODE} - 2) / 2 ))"
echo "USDT      $(cast call "$USDT" 'symbol()(string)' --rpc-url "$RPC") decimals $(cast call "$USDT" 'decimals()(uint8)' --rpc-url "$RPC")"
echo "gas price $(cast gas-price --rpc-url "$RPC") wei"
( cd contracts && forge test -q )
echo "tests: all passed"

# Deploy.s.sol reads MAINNET_DEPLOYER_PK from the environment and checks EXPECTED_DEPLOYER via vm.addr(pk)
# so the private key is never passed on argv.
export ALLOW_MAINNET=1 OPERATOR="$OPERATOR_ADDR" EXPECTED_DEPLOYER="$DEPLOYER" USDT_ADDRESS="$USDT" REGISTRY_ADDRESS="$REG" COMMIT_DELAY_BLOCKS="$COMMIT_DELAY"
cd contracts
if [ "${CONFIRM:-}" != "DEPLOY_MAINNET" ]; then
  echo "== Simulation only (no broadcast) =="
  forge script script/Deploy.s.sol:Deploy --rpc-url "$RPC" 2>&1 | grep -viE "private|key" | grep -E "Deployer|YellowSlot|Estimated|gas|SIMULATION|rror" | tail -12
  echo "Dry run only. To deploy: CONFIRM=DEPLOY_MAINNET $0"
  exit 0
fi
echo "== BROADCASTING TO BSC MAINNET =="
forge script script/Deploy.s.sol:Deploy --rpc-url "$RPC" --broadcast --slow \
  --verify --verifier etherscan --chain 56 --etherscan-api-key "$ETHERSCAN_API_KEY" 2>&1 | grep -viE "private|key" | tail -30
python3 - <<'PY'
import json
d=json.load(open('broadcast/Deploy.s.sol/56/run-latest.json'))
for t,r in zip(d['transactions'],d['receipts']):
    print(t.get('contractName'),t.get('contractAddress'),t['hash'],'block',int(r['blockNumber'],16),'gas',int(r['gasUsed'],16))
PY
