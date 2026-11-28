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
| `npm run verify` | `forge test`, web typecheck, web build | `43/43 contract tests passed` … `VERIFY: PASS`, exit 0 |
| `npm run verify:live` | Read-only checks: live API + mainnet contract over public RPC | `9/9 live checks passed`, exit 0 |
| `cd contracts && forge test` | Contract tests only | `43 tests passed, 0 failed` |
| `cd web && npm run typecheck && npm run build` | Site and Worker | exits 0 |
| `cd web && npm run dev` | Local site | http://localhost:3000 |

## Env defaults

- Nothing needs a `.env` to build, test or verify.
- `web/src/lib/config.ts` sets `ACTIVE_CHAIN` (mainnet by default).
- `verify:live` accepts `YS_SITE` (default `https://yellowslot.pages.dev`) and `BSC_RPC` (default: public BSC RPCs).
- Deploy and keeper keys are never stored in the repo. Do not add keys, `.env` files or private notes.

## Rules

- Leave the previous immutable v1 mainnet contract (`0xD0196DaA5c4Bc2FcA8c3aCF3F72d0B509567f6af`) untouched. The live raffle-v2 contract is `0xCCdB8732cCb32dd41436DE97A80ef835b7bC409B`. Do not redeploy it unless the owner explicitly asks.
- Keep `npm run verify` green before committing.
- Do not commit secrets, `.env` files, or audit/review notes into git.

## For agents using the app

- https://yellowslot.pages.dev/skill.md
- https://yellowslot.pages.dev/llms.txt
