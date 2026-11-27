#!/usr/bin/env bash
# One-command check: contract tests, web typecheck, web build. No keys, wallet or network RPC needed.
set -uo pipefail
cd "$(dirname "$0")/.."
export PATH="$HOME/.foundry/bin:$PATH"
fail=0

if ! command -v forge >/dev/null 2>&1; then
  echo "forge not found. Install Foundry: curl -L https://foundry.paradigm.xyz | bash && foundryup"
  exit 1
fi

echo "== Contract tests (forge test) =="
out=$(cd contracts && forge test 2>&1)
code=$?
summary=$(printf '%s\n' "$out" | grep -E "tests passed, [0-9]+ failed" | tail -1)
passed=$(printf '%s\n' "$summary" | sed -E 's/.*: ([0-9]+) tests passed, ([0-9]+) failed.*/\1/')
failed=$(printf '%s\n' "$summary" | sed -E 's/.*: ([0-9]+) tests passed, ([0-9]+) failed.*/\2/')
if [ "$code" -ne 0 ] || [ -z "$summary" ] || [ "$failed" != "0" ]; then
  printf '%s\n' "$out" | tail -40
  echo "FAIL: contract tests (${passed:-?} passed, ${failed:-?} failed)"
  fail=1
else
  echo "$passed/$((passed + failed)) contract tests passed"
fi

echo "== Web (typecheck + build) =="
if [ ! -d web/node_modules ]; then (cd web && npm ci --no-audit --no-fund >/dev/null 2>&1) || { echo "FAIL: npm ci in web/"; exit 1; }; fi
if (cd web && npm run -s typecheck >/tmp/ys-typecheck.log 2>&1); then echo "web typecheck passed"; else tail -20 /tmp/ys-typecheck.log; echo "FAIL: web typecheck"; fail=1; fi
if (cd web && npm run -s build >/tmp/ys-build.log 2>&1); then echo "web build passed"; else tail -20 /tmp/ys-build.log; echo "FAIL: web build"; fail=1; fi

if [ "$fail" -eq 0 ]; then echo "VERIFY: PASS"; else echo "VERIFY: FAIL"; exit 1; fi
