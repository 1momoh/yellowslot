#!/bin/bash
# testnet helper: sourced env, never prints keys
export PATH=$HOME/.foundry/bin:$PATH
cd ~/yellowslot; set -a; . ./.env; set +a
R=$BSC_TESTNET_RPC; REG=0xeff73691138145eb621c8Df309bF8C0Aff69ba1b; YS=0x2a999286Aa06C25A9015a9F9376c854597Febb80
G=(--gas-price 1000000000 --legacy --rpc-url $R)
snd(){ # snd KEYVAR args...
  local k=$1; shift
  cast send "$@" --private-key "${!k}" "${G[@]}" --json | python3 -c "import json,sys;d=json.load(sys.stdin);d=d.get('data',d) if 'schema_version' in d else d;print('tx',d.get('transactionHash'),'status',d.get('status')) if isinstance(d,dict) else print(d)" 2>&1 || true
}
