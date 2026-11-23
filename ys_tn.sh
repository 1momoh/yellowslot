#!/bin/bash
# testnet helper: sourced env, never prints keys
export PATH=$HOME/.foundry/bin:$PATH
cd ~/yellowslot; set -a; . ./.env; set +a
R=$BSC_TESTNET_RPC; REG=0x9fB7794978a72f0F4E21041b11dB07b793d0e217; YS=0xCE04878aB534702b78937F04cCC17AF0B709Ffd0
G=(--gas-price 1000000000 --legacy --rpc-url $R)
snd(){ # snd KEYVAR args...
  local k=$1; shift
  cast send "$@" --private-key "${!k}" "${G[@]}" --json | python3 -c "import json,sys;d=json.load(sys.stdin);d=d.get('data',d) if 'schema_version' in d else d;print('tx',d.get('transactionHash'),'status',d.get('status')) if isinstance(d,dict) else print(d)" 2>&1 || true
}
