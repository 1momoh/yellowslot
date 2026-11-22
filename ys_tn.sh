#!/bin/bash
# testnet helper: sourced env, never prints keys
export PATH=$HOME/.foundry/bin:$PATH
cd ~/yellowslot; set -a; . ./.env; set +a
R=$BSC_TESTNET_RPC; REG=0x80991ec8a81885fB31260589c706BB6b2D8e4793; YS=0x54D5AFF35924619fe756d1C9A2217e31db7D11BA
G=(--gas-price 1000000000 --legacy --rpc-url $R)
snd(){ # snd KEYVAR args...
  local k=$1; shift
  cast send "$@" --private-key "${!k}" "${G[@]}" --json | python3 -c "import json,sys;d=json.load(sys.stdin);d=d.get('data',d) if 'schema_version' in d else d;print('tx',d.get('transactionHash'),'status',d.get('status')) if isinstance(d,dict) else print(d)" 2>&1 || true
}
