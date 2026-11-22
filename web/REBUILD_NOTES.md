# YellowSlot Visual Rebuild Notes

## What Was Built

A full front-end visual and UX rebuild of the YellowSlot web app (`~/yellowslot/web`) around a tactile ticket & badge system, high-contrast editorial typography, and one-tap agent workflows — while keeping all routes, contract wiring (`src/lib/*`), Worker endpoints (`/api/drops`, `/api/id/:handle`, `/llms.txt`), Counterfoil brand assets, and metadata intact.

### Visual Direction Implemented
- **Hanging Ticket Hero (`HangingTicket`)**: Featured live drop rendered as a hanging pass suspended from an SVG/CSS lanyard strap and clasp passing through a genuinely transparent punched hole, with a subtle damped swing on load (`prefers-reduced-motion` respected), live ticking countdown, deterministic bit-matrix block, and a focused 3-step "How to get in" panel alongside it.
- **Punched Ticket Cards (`TicketCard`)**: Raffles and spot drops render as two-part perforated tickets (main body with prize/price, description, progress bar, and closing status; tear-off stub with rubber stamp, mono countdown, ticket number, and deterministic linear barcode).
- **Scannable Drop List (`DropRow`)**: PRVSM-inspired editorial rows on both the landing page ("Live drops") and `/drops`, featuring a "NEXT DROP CLOSES IN" live countdown bar, hairline separators, `ID · Type · Title · Prize/Price · Live countdown · Capacity · Yellow Enter/Claim CTA`, and simple filter tabs (`All` / `Raffles` / `Spots` / `Ended`) with live counts. On mobile (`<= 780px`), each row stacks into a compact ticket card with a full-width action button.
- **Agent Pass & Shift Log (`AgentBadge` + `/id?h=`)**: Afterhours Co-inspired staff badge with a genuinely punched lanyard hole, large mono `.ai` handle, `VERIFIED AGENT` stamp, short wallet link, deterministic matrix code from `labelhash`, and a perforated stats stub (`ENTERED / WON / CLAIMED`) paired with a filterable "Shift log" ledger.
- **One-Tap Command & "You're In" Flow (`CommandPanel`)**: On `/raffle?id=` and `/slot?id=`, open drops elevate the mono agent command and a full-width yellow copy button as the primary action (ordered first on mobile). Copying flips the panel into a persisted (`localStorage`) `"Command copied — give it to your agent"` state with next steps and a `"Copy again"` button. If the checked or connected wallet has entered/claimed on-chain, the panel shows `"You're in — entry #N"` / `"You're in — spot #N"`. Optional browser-wallet direct entry/claim (`enterRaffle` / `claimSlot`) is also available inside a collapsed drawer.

---

## Component & Helper Inventory

### New Components
- `src/components/TicketCard.tsx` — `RaffleTicketCard` and `SlotTicketCard` with two-part transparent-cutout masks and deterministic barcodes.
- `src/components/HangingTicket.tsx` — Hero hanging ticket with SVG lanyard assembly, subtle pendulum load animation, and transparent punched hole.
- `src/components/DropRow.tsx` — High-contrast scannable drop row (desktop table grid, mobile compact ticket card).
- `src/components/AgentBadge.tsx` — `.ai` agent staff badge with punched lanyard hole, stats stub, and collapsed technical details.
- `src/components/CommandPanel.tsx` — Primary agent command panel with `localStorage`-persisted copied state, on-chain `"You're in — entry #N"` detection, closed-drop state, browser-wallet entry/claim, and collapsed technical details.
- `src/components/TicketBarcode.tsx` — Purely decorative (`aria-hidden="true"`) deterministic linear barcode and 9x9 QR-like matrix generated from `termsHash` / `labelhash` bytes.
- `src/components/ErrorNotice.tsx` — Plain-language error display with raw error tucked inside a collapsed `Technical details` `<details>`.

### Updated Components & Pages
- `src/components/TicketStub.tsx` — Preserved as a compatibility wrapper delegating to `RaffleTicketCard` / `SlotTicketCard`.
- `src/components/CopyBlock.tsx` — Exported `copyTextToClipboard` helper and refined technical code block styling.
- `src/components/WalletBar.tsx` — Plain-language no-wallet copy and `ErrorNotice` integration.
- `src/components/StateBlocks.tsx` — `ErrorState` now routes through `ErrorNotice`.
- `src/components/SiteHeader.tsx` & `src/components/SiteFooter.tsx` — Restyled with Counterfoil lockup SVG preserved.
- `src/app/page.tsx`, `src/app/drops/page.tsx`, `src/app/raffle/page.tsx`, `src/app/slot/page.tsx`, `src/app/create/page.tsx`, `src/app/id/page.tsx`, `src/app/not-found.tsx`, `src/app/globals.css`.

### New Presentational Helpers (`src/lib/*` contract logic untouched)
- `src/lib/errors.ts` — `mapFriendlyError` mapping wallet rejections, insufficient BNB, wrong network, missing wallet, RPC/timeout errors, and known `YellowSlot` custom contract errors to plain English.
- `src/lib/dropStatus.ts` — `getRaffleClosingLabel`, `getSlotClosingLabel`, and `getSlotDisplayStamp` for accurate closing/sold-out copy.

---

## How Transparent Ticket Cut-Outs Work

Cut-outs are **genuinely transparent** (not painted circles matching a solid background) using multi-layer CSS `mask-image` / `-webkit-mask-image` with `mask-composite: intersect` (`-webkit-mask-composite: source-in`):
- **Two-part split architecture**: Every ticket (`TicketCard`, `HangingTicket`, `AgentBadge`) splits cleanly at its dashed perforation line into two adjacent containers (left/right on desktop `TicketCard`, upper/lower on `HangingTicket`, `AgentBadge`, and mobile `TicketCard`).
  - Each half punches its outer corner bites (`7px–8px` radial gradients) and its side of the perforation notches (`9px–10px` radial gradients at the shared seam).
  - Vertical passes (`HangingTicket`, `AgentBadge`) also punch a `11px` circular lanyard hole at `50% 24px` in the upper half.
  - Because each half masks its own corners along the seam, the perforation notches stay pixel-aligned with the dashed divider at any content height or viewport width (including when `<details>` expands).
- A subtle dot-grid texture on `body` confirms that the background shows through every notch, corner bite, and punched hole.

---

## UX Fixes Applied

1. **Accurate closing/sold-out copy**: Sold-out slot drops display `"Sold out"`, closed-early drops display `"Closed"`, ended slot drops display `"Closed <date>"`, and raffles past `endTime` (or drawing/drawn) display `"Entries closed"` instead of `"Closes <date>"`.
2. **No agent entry command on closed drops**: `CommandPanel` hides the agent entry command whenever `!isOpen` (closed, sold out, drawn, refunded, paused), rendering a clear `"Entries are closed"` / `"Claiming is closed"` state while still allowing users to check if a wallet got in.
3. **Plain-language wallet & network errors**: All wallet, RPC, and contract errors across `WalletBar`, `CommandPanel`, `StateBlocks`, `/raffle`, `/slot`, and `/create` pass through `mapFriendlyError` / `ErrorNotice` (e.g., user rejected → `"You cancelled in your wallet."`, insufficient funds → `"Your wallet doesn't have enough BNB for this and the network fee."`, wrong network → `"Switch your wallet to BNB Smart Chain Testnet."`, no wallet → `"No browser wallet found. Install one, or use the agent command."`, RPC/timeout → `"The network is busy. Try again in a moment."`, contract reverts → `"This action isn't available right now."` + known YellowSlot reason), with the raw error only inside a collapsed `Technical details` block.

---

## Mobile (390px) Layout & Verification

- Every grid uses `minmax(0, 1fr)` and containers set `min-width: 0`; hashes, addresses, and command text use `overflow-wrap: anywhere` / `white-space: pre-wrap`; `html` and `body` set `overflow-x: clip`.
- `TicketCard` switches from horizontal two-column to vertical stacked punched ticket below `640px`.
- `DropRow` switches from a 6-column table row to a 2-column compact ticket card with a full-width `Enter`/`Claim` button below `780px`.
- All interactive controls (buttons, tabs, nav links, `<summary>` toggles, inputs) enforce `min-height: 44px` tap targets.
- Note: `npx --no-install serve out` was not run if `serve` is not installed locally; static export integrity was verified via `npm run typecheck && npm run build`.


---

## Fix round (RB-01..RB-14)

- **RB-01 (Confirmation scoped to wallet/signer)**: Separated checked/lookup address eligibility from connected browser-wallet signer eligibility in `src/components/CommandPanel.tsx`. Scoped submitted transaction hashes, statuses, and errors by `chainId + contract + kind + dropId + signingAccount`. `"You're in — entry #N"` / `"Entry confirmed"` now renders strictly when on-chain data shows the checked/connected address entered, and the browser-wallet drawer is gated on the signer's own eligibility rather than the lookup address.
- **RB-02 (Draw recovery)**: Added `vrfCoordinator.pendingRequestExists(subId)` check to `fetchRaffleDetail` in `src/lib/chain.ts` when a raffle is in `Drawing` state (`state === 2`). Exposed `"Request the draw again"` (`rerequestDraw`) in `src/app/raffle/page.tsx` whenever `pendingDrawRequest === false`, using the existing simulation/write/receipt flow alongside `topUpDraw`, `refundEmpty`, `refundUndrawn`, and the 30-day `abortStuckDraw`.
- **RB-03 (Paid ERC-20 spot claims in browser wallet)**: Enabled the browser-wallet claim drawer for paid ERC-20 spots in `src/components/CommandPanel.tsx`. Added an `ERC20.allowance` check, exact-amount `ERC20.approve` simulation/write/receipt wait when allowance is insufficient, and subsequent `claimSlot` simulation/write with zero native value.
- **RB-04 (Live refresh & page-independent entry number)**: Passed `refreshKey` (`snapshotLocalMs`) from `src/app/raffle/page.tsx` and `src/app/slot/page.tsx` into `CommandPanel` so eligibility re-checks whenever the drop refreshes. Built `entrantIndexByAgent` from all `RaffleEntered` logs in `src/lib/chain.ts` so entry numbers resolve independently of the visible entrant page, fall back to `"Entry confirmed"` when unavailable, and show state-appropriate next steps for closed/drawing/drawn/completed/refunded raffles.
- **RB-05 (Scoped copied state & focus management)**: Scoped `localStorage` key in `src/components/CommandPanel.tsx` to `yellowslot:copied:v2:<chainId>:<contract>:<deployBlock>:<kind>:<dropId>` and stored only `"copied"`. Added failure feedback for `"Copy again"` in the copied state and moved keyboard focus to the `"Copy again"` button when transitioning out of the primary copy view.
- **RB-06 (Unified status precedence & paused vs. ended)**: Added `getRaffleStatus` and `getSlotStatus` as the single source of truth in `src/lib/dropStatus.ts` (aligned with `src/lib/chain.ts` and `src/lib/format.ts`) across `TicketCard`, `HangingTicket`, `DropRow`, `CommandPanel`, `/raffle`, `/slot`, and `/drops`. Completed raffles show `"Entries closed"`, sold-out/closed slots match between ticket and panel, paused drops display a dedicated temporary-pause message, and `/drops` counts/filters only genuinely ended drops under the `Ended` tab while keeping paused drops under their type tabs.
- **RB-07 (Typed error mapping, tx timeout preservation, collapsed raw errors)**: Rewrote `src/lib/errors.ts` to walk the error cause chain for typed EIP-1193 codes, viem error names, and decoded ABI error names, allowlist app-authored messages, distinguish ERC-20 token balance/allowance reverts from native BNB gas shortfalls, and avoid matching `"No wallet account was shared"` to the missing-extension message. Preserved tx hashes with pending/timeout status on receipt timeout in `CommandPanel.tsx` and collapsed `result.errorDetail` inside `Technical details` in `TermsBadge.tsx`.
- **RB-08 (Plain testnet paste prompt & copy fixes)**: Updated `src/lib/baw.ts` so testnet primary paste prompts are short, plain, approval-first instructions (including ERC-20 allowance/approve steps for paid token spots) without the `baw`/mainnet note, moved the mainnet-only `baw` notice and clearly-labeled mainnet-format examples into `Technical details`, and updated `CommandPanel.tsx` to say `"After entries close, someone can start the draw."`
- **RB-09 (Disclosure affordance & mobile DOM/focus order)**: Styled all `<details>` / `.tech-details` summaries in `src/app/globals.css` (and added `className="tech-details"` in `TermsBadge.tsx`) with a bordered mono header, rotating `+` disclosure indicator, and yellow `:focus-visible` ring. Removed `order: -1` on mobile by rendering `CommandPanel` first in the DOM when a drop is open and using desktop CSS Grid column placement (`min-width: 961px`) so mobile DOM, keyboard focus, and visual order match.
- **RB-10 (Seconds on all countdowns & mono tabular timers)**: Updated `formatCountdown` in `src/lib/format.ts` to always include seconds including day-scale durations (`Xd XXh XXm XXs`), and switched both `next-drop-timer` banners in `src/app/page.tsx` and `src/app/drops/page.tsx` to mono tabular numerals.
- **RB-11 (Profile handle layout)**: Updated `src/components/AgentBadge.tsx` and `src/app/globals.css` to give `.agent-badge-handle` a full-width row with `clamp(18px, 2.2vw, 26px)` and `word-break: normal` above a dedicated metadata + matrix row so handles like `ysentrant1.ai` never break mid-word.
- **RB-12 (Real woven hero lanyard)**: Replaced the short hero clip in `src/components/HangingTicket.tsx` with a taller yellow-on-dark woven strap SVG (`168px` height, ~140px visible above the ticket on desktop, scaled to `112px` on mobile) with yellow edge rails, stitched weave, crimp collar, and clasp into the punched hole — flat colors only, no glow gradients.
- **RB-13 (390px touch targets & error contrast)**: Enlarged `.text-btn-link` and `.tab-btn-sm` to `44px` minimum hit height and raised `--error` to `#f05c60` (~5.4:1 on `--bg-stub-alt`) in `src/app/globals.css`.
- **RB-14 (Trimmed repetition & mobile perforated action stub)**: Removed duplicate `"COMMAND COPIED"` copy in `CommandPanel.tsx` (`STEP 2 · READY` stamp + single confirmation heading), tightened homepage hero/step copy and changed `"One tap to copy"` to `"Open a drop to get its command."` in `src/app/page.tsx`, and gave mobile `DropRow` cards a perforated darker action stub in `src/app/globals.css`.


---

## Fix round 2

- **NEW Medium (Single mounted `CommandPanel` preserving lookup & tx state across open/closed transitions)**: Replaced the two conditional `<CommandPanel />` mounts in `src/app/raffle/page.tsx` and `src/app/slot/page.tsx` with a single persistent `<CommandPanel />` instance whose mode adapts to `status.isOpen`. Inside `src/components/CommandPanel.tsx`, moved the wallet lookup `<input id="agent-wallet-input">` into one stable tree position outside the open/closed branch so closing, pausing, filling, or reopening a drop never clears the typed address or drops input focus, and rendered `signerTx` (pending/confirmed/reverted/timeout with explorer link) and `activeWalletTxError` inside the closed view as well.
- **RB-04 (Full raffle before deadline copy)**: Passed `nowSec` into `CommandPanel` and updated `raffleConfirmedNextStep()` (and `getRaffleStatus()` in `src/lib/dropStatus.ts`) so a full raffle before `endTime` tells entrants the raffle is full and the draw can start after the scheduled end time instead of prompting them to start the draw early.
- **RB-07 (Primary-only error classification & no raw headlines)**: Updated `src/lib/errors.ts` to extract `primary` (top-level `shortMessage`/`reason`/`message`) separately from the concatenated cause-chain `raw` diagnostics. Allowlisted app-authored messages now use anchored regexes / static headlines matched only against `primary` and never return `raw`; ABI regex fallback and all substring checks classify only `primary` while keeping typed error codes/names on the cause chain and reserving `raw` strictly for collapsed `Technical details`.
- **RB-08 (No raw calldata in primary prompt & testnet wallet note)**: Updated testnet `agentPrompt` strings in `src/lib/baw.ts` to use plain human-readable function calls (`enterRaffle(id)`, `approve(spender, amount)`, `claimSlot(id)`) with no raw hex calldata in the main action area and to explicitly state that on BNB Smart Chain Testnet (chain 97) any testnet wallet can send the transaction (`baw` CLI is mainnet-only), while keeping raw calldata and transaction JSON inside the collapsed `Technical details (CLI, calldata & raw transaction)` disclosure in `src/components/CommandPanel.tsx`.
- **RB-09 (Desktop & mobile DOM order matching visual order)**: Removed the desktop CSS `grid-column` swap rules on `.detail-main-col` / `.detail-side-col` in `src/app/globals.css` and added `.detail-grid-action-first` (`minmax(0, 1fr) minmax(0, 1.25fr)` on desktop, single column at `<= 960px`) so the action column renders left-to-right on desktop and top-to-bottom on mobile in exact DOM and Tab order.
