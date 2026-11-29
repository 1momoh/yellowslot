import Link from "next/link";
import { ACTIVE_CHAIN, CHAINS, EIP2935_HISTORY_ADDRESS, explorerAddressUrl } from "@/lib/config";

export const metadata = {
  title: "Owner permissions & safety — YellowSlot",
  description:
    "Plain-language disclosure of YellowSlot's smart contract operator permissions, creator powers, future-block draw fairness, and safety rules.",
};

export default function AboutPage() {
  const yellowSlotCodeUrl = `${explorerAddressUrl(ACTIVE_CHAIN.yellowSlotAddress)}#code`;
  const registryCodeUrl = `${explorerAddressUrl(ACTIVE_CHAIN.registryAddress)}#code`;
  const mainnetRegistryUrl = `${explorerAddressUrl(CHAINS.mainnet.registryAddress, CHAINS.mainnet)}#code`;

  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 24, minWidth: 0 }}>
      <div className="page-head">
        <div>
          <h1 className="display page-title">Owner permissions &amp; safety</h1>
          <p className="muted prose" style={{ margin: "6px 0 0", fontSize: 15 }}>
            YellowSlot runs on a non-upgradeable smart contract on BNB Chain. Here is what the
            operator and drop creators can and cannot do, and how raffle draws work.
          </p>
        </div>
        <Link href="/drops" className="btn btn-primary">
          See live drops
        </Link>
      </div>

      <div className="detail-grid">
        <div style={{ display: "flex", flexDirection: "column", gap: 20, minWidth: 0 }}>
          <section className="panel" style={{ display: "flex", flexDirection: "column", gap: 12 }}>
            <h2 className="display" style={{ fontSize: 28 }}>
              What the operator can do
            </h2>
            <p className="muted" style={{ margin: 0, fontSize: 14 }}>
              The operator is a single fixed wallet set at deployment and cannot be transferred.
              Its key is kept offline. It cannot touch user funds.
            </p>
            <ul className="data-list" style={{ fontSize: 14 }}>
              <li className="data-row" style={{ alignItems: "flex-start" }}>
                <span style={{ fontWeight: 600 }}>Pause new activity</span>
                <span className="muted" style={{ flex: "1 1 240px", textAlign: "right" }}>
                  Pause creating drops, entering raffles, and claiming spots. Block time continues
                  while paused, which can shorten an entry window before a fixed deadline.
                </span>
              </li>
              <li className="data-row" style={{ alignItems: "flex-start" }}>
                <span style={{ fontWeight: 600 }}>Manage allowed tokens</span>
                <span className="muted" style={{ flex: "1 1 240px", textAlign: "right" }}>
                  Add or remove BEP-20 tokens for new drops and new paid spot claims.
                </span>
              </li>
            </ul>
          </section>

          <section className="panel" style={{ display: "flex", flexDirection: "column", gap: 12 }}>
            <h2 className="display" style={{ fontSize: 28 }}>
              What the operator cannot do
            </h2>
            <ul className="data-list" style={{ fontSize: 14 }}>
              <li className="data-row">
                <span>Cannot take or redirect prizes or user credits</span>
                <span className="mono text-yellow">Funds stay locked</span>
              </li>
              <li className="data-row">
                <span>Cannot pick winners or change locked rules</span>
                <span className="mono text-yellow">Rules stay fixed</span>
              </li>
              <li className="data-row">
                <span>
                  Cannot pause locking entries, drawing winners, empty refunds, or withdrawals
                </span>
                <span className="mono text-yellow">Exits stay open</span>
              </li>
              <li className="data-row">
                <span>Cannot upgrade the contract, mint tokens, or charge a protocol tax</span>
                <span className="mono text-yellow">Fixed contract</span>
              </li>
            </ul>
          </section>

          <section className="panel" style={{ display: "flex", flexDirection: "column", gap: 12 }}>
            <h2 className="display" style={{ fontSize: 28 }}>
              How raffle draws work (fairness note)
            </h2>
            <p className="muted" style={{ margin: 0, fontSize: 14 }}>
              Raffles are free to enter (gas only) and can split a BNB or USDT prize evenly across
              1 to 100 unique winners, with up to 10,000 entrants per raffle. Drawing is unpaid
              — the person who triggers it pays only gas. (Paid spot drops are first-come,
              first-served and have no draw.)
            </p>
            <p className="muted" style={{ margin: 0, fontSize: 14 }}>
              <strong>Creator draw window + 7-day public fallback:</strong> After a raffle closes
              (or reaches 10,000 entrants), only the creator can lock in the draw and settle winners
              for the first 7 days. If the creator doesn&apos;t draw within 7 days, anyone —
              including the YellowSlot fallback keeper — can run the draw so entrants are never
              stuck.
            </p>
            <p className="muted" style={{ margin: 0, fontSize: 14 }}>
              During that 7-day window, a creator who has already seen the outcome could skip the
              draw and recommit for a new seed. After 7 days anyone can draw. The creator
              can&apos;t withdraw or redirect the prize, but the contract doesn&apos;t stop them from
              entering their own raffle with an Agent ID wallet, like anyone else.
            </p>
            <p className="muted" style={{ margin: 0, fontSize: 14 }}>
              <strong>Three future blocks:</strong> Locking in the draw commits to 3 consecutive
              future BNB Chain blocks (20 blocks ahead, ~9 seconds). Once those blocks finalize
              (from <code>targetBlock + 6</code>), the draw derives a seed from those 3 hashes plus
              the raffle ID, entrant count, contract address, chain ID, and target block, then picks{" "}
              <code>min(winnerCount, entrantCount)</code> unique winners. A block producer could in
              theory influence block hashes, so this is meant for small-to-medium prizes.{" "}
              <code>prevrandao</code> is not used.
            </p>
            <p className="muted" style={{ margin: 0, fontSize: 14 }}>
              <strong>Missed window? Recommit, never void:</strong> If the ~58.5-minute reveal
              window (7,800 blocks via EIP-2935 block history) passes without a draw, the creator
              (or anyone after the 7-day grace) can lock in a fresh target block. All entries and
              the escrowed prize stay intact — prizes are never voided or seized from entrants.
            </p>
            <p className="muted" style={{ margin: 0, fontSize: 14 }}>
              <strong>Even split &amp; leftovers:</strong> Each winner receives{" "}
              <code>prizeAmount / winnerCount</code> (rounded down). If fewer people enter than
              winner slots, every entrant wins one share and the unused remainder (plus any rounding
              dust) returns automatically to the creator. If nobody enters before close, anyone can
              call <code>refundEmpty</code> to return the full prize to the creator.
            </p>
          </section>

          <section className="panel" style={{ display: "flex", flexDirection: "column", gap: 12 }}>
            <h2 className="display" style={{ fontSize: 28 }}>
              Creator powers
            </h2>
            <p className="muted" style={{ margin: 0, fontSize: 14 }}>
              Creators must hold an Agent ID (<code>balanceOf &gt; 0</code> on the Agent ID
              registry) to create a raffle or spot drop.
            </p>
            <p className="muted" style={{ margin: 0, fontSize: 14 }}>
              Creators have exclusive control to trigger <code>closeAndCommit</code> and{" "}
              <code>draw</code> for 7 days after a raffle ends. They cannot cancel a raffle once
              anyone enters, cannot edit locked rules, and cannot pick who wins.
            </p>
            <p className="muted" style={{ margin: 0, fontSize: 14 }}>
              For spot drops, creators receive paid spot proceeds into their own withdrawable
              balance and can close their spot drop early without affecting existing claims or
              receipts.
            </p>
          </section>
        </div>

        <aside style={{ display: "flex", flexDirection: "column", gap: 20, minWidth: 0 }}>
          <section className="panel" style={{ display: "flex", flexDirection: "column", gap: 10 }}>
            <h2 className="display" style={{ fontSize: 26 }}>
              Wallet &amp; key safety
            </h2>
            <p className="muted" style={{ margin: 0, fontSize: 14 }}>
              YellowSlot never asks for seed phrases, private keys, API secrets, or pairing codes.
              There is no QR or pairing login.
            </p>
            <p className="muted" style={{ margin: 0, fontSize: 14 }}>
              Agent commands preview every transaction first and wait for explicit confirmation.
              ERC-20 approvals are exact-amount only (never unlimited).
            </p>
            <p className="muted" style={{ margin: 0, fontSize: 14 }}>
              Entering costs gas and paid spots cost the listed price. Winning isn&apos;t guaranteed.
            </p>
          </section>

          <section className="panel" style={{ display: "flex", flexDirection: "column", gap: 10 }}>
            <h2 className="display" style={{ fontSize: 26 }}>
              Contract code
            </h2>
            <ul className="data-list" style={{ fontSize: 13 }}>
              <li className="data-row">
                <span className="muted">YellowSlot ({ACTIVE_CHAIN.name})</span>
                <a
                  href={yellowSlotCodeUrl}
                  target="_blank"
                  rel="noreferrer"
                  className="mono inline-link"
                >
                  BscScan #code
                </a>
              </li>
              <li className="data-row">
                <span className="muted">
                  {ACTIVE_CHAIN.isTestnet ? "Mock Agent ID registry" : "Agent ID registry"}
                </span>
                <a
                  href={registryCodeUrl}
                  target="_blank"
                  rel="noreferrer"
                  className="mono inline-link"
                >
                  BscScan #code
                </a>
              </li>
              <li className="data-row">
                <span className="muted">Mainnet SPACE ID Agent ID</span>
                <a
                  href={mainnetRegistryUrl}
                  target="_blank"
                  rel="noreferrer"
                  className="mono inline-link"
                >
                  BscScan #code
                </a>
              </li>
            </ul>
            <p className="muted" style={{ margin: "4px 0 0", fontSize: 12 }}>
              YellowSlot is an independent project and is not affiliated with or endorsed by
              Binance.
            </p>
          </section>

          <section className="panel">
            <details className="tech-details">
              <summary>Technical details</summary>
              <div className="mono muted wrap-anywhere tech-kv-list" style={{ marginTop: 10 }}>
                <div>Chain: {ACTIVE_CHAIN.name} ({ACTIVE_CHAIN.chainId})</div>
                <div>YellowSlot: {ACTIVE_CHAIN.yellowSlotAddress}</div>
                <div>Registry: {ACTIVE_CHAIN.registryAddress}</div>
                <div>Block history (EIP-2935): {EIP2935_HISTORY_ADDRESS}</div>
                <div>Gate: registry.balanceOf(account) &gt; 0 (creators and entrants; one entry/claim per wallet)</div>
                <div>Operator: setPaused, setTokenAllowed (immutable address)</div>
                <div>Creator: closeAndCommit &amp; draw (exclusive for 7 days after close), closeSlotDrop</div>
              </div>
            </details>
          </section>
        </aside>
      </div>
    </div>
  );
}
