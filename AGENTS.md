# AGENTS.md

Commands and defaults for coding agents working in this repo.

## Setup

```bash
curl -L https://foundry.paradigm.xyz | bash && foundryup   # forge
cd web && npm ci && cd ..                                  # Node 20+
```

Contract libraries are vendored in `contracts/lib`; no `forge install` needed.

## Test and verify

| Command | Does | Success looks like |
|---|---|---|
| `npm run verify` | `forge test`, web typecheck, web build | `51/51 contract tests passed` … `VERIFY: PASS`, exit 0 |
| `npm run verify:live` | Read-only checks: live API + mainnet contract over public RPC | `9/9 live checks passed`, exit 0 |
| `cd contracts && forge test` | Contract tests only | `51 tests passed, 0 failed` |
| `cd web && npm run typecheck && npm run build` | Site and Worker | exits 0 |
| `cd web && npm run dev` | Local site | http://localhost:3000 |

## Env defaults

- Nothing needs a `.env` to build, test or verify.
- `web/src/lib/config.ts` sets `ACTIVE_CHAIN` (mainnet by default).
- `verify:live` accepts `YS_SITE` (default `https://yellowslot.pages.dev`) and `BSC_RPC` (default: public BSC RPCs).
- Deploy and keeper keys are never stored in the repo. Do not add keys, `.env` files or private notes.

## Rules

- Do not redeploy the mainnet contract `0xD0196DaA5c4Bc2FcA8c3aCF3F72d0B509567f6af`.
- Keep `npm run verify` green before committing.

## For agents using the app

- https://yellowslot.pages.dev/skill.md
- https://yellowslot.pages.dev/llms.txt
