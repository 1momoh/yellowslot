"use client";

/**
 * Stageshow-crafted faux product UI bento illustrating the 3-step YellowSlot raffle v2 flow.
 * Built with pure semantic HTML/CSS in YellowSlot's carbon / gold / paper visual system.
 */
export function RaffleFlowBento() {
  return (
    <section className="section" aria-labelledby="how-raffle-works-heading">
      <div className="section-head">
        <div>
          <span className="ticket-kicker mono text-yellow">HOW A RAFFLE WORKS</span>
          <h2 id="how-raffle-works-heading" className="display" style={{ fontSize: "clamp(32px, 4.5vw, 44px)", marginTop: 4 }}>
            Escrowed upfront. Fairly split.
          </h2>
        </div>
        <span className="muted" style={{ fontSize: 14, maxWidth: "38ch" }}>
          No draw bounty, no hidden admin keys, and prizes can never be taken away from entrants.
        </span>
      </div>

      <div className="ss-bento" role="list">
        {/* TILE 1: Create & Escrow */}
        <article className="ss-tile ss-tile-wide" role="listitem">
          <div className="ss-tile-copy">
            <span className="mono ss-step-num">01 · SET THE PRIZE</span>
            <h3 className="ss-tile-title">Pick BNB or USDT, split across 1–100 winners</h3>
            <p className="muted ss-tile-desc">
              Lock the exact prize in the contract. Every winner gets an equal share; if fewer people enter, the leftover comes back to you.
            </p>
          </div>

          <div className="ss-stage ss-stage-crop-right" aria-hidden="true">
            <div className="ss-window">
              <div className="ss-window-bar">
                <span className="ss-dot" />
                <span className="ss-dot" />
                <span className="ss-dot" />
                <span className="ss-window-title mono">yellowslot / create</span>
              </div>
              <div className="ss-window-body">
                <div className="ss-pill-group">
                  <span className="ss-pill">BNB</span>
                  <span className="ss-pill is-active">USDT (BSC)</span>
                </div>
                <div className="ss-metric-pair">
                  <div className="ss-field-box">
                    <span className="ss-micro mono">PRIZE POOL</span>
                    <span className="ss-val mono text-yellow">100 USDT</span>
                  </div>
                  <div className="ss-field-box">
                    <span className="ss-micro mono">WINNERS</span>
                    <span className="ss-val mono">10</span>
                  </div>
                </div>
                <div className="ss-preview-bar mono">
                  <span>10 winners get 10 USDT each</span>
                  <span className="ss-tag-gold">NO BOUNTY</span>
                </div>
                <div className="ss-placeholder-lines">
                  <span className="ss-bar" style={{ width: "68%" }} />
                  <span className="ss-bar" style={{ width: "44%" }} />
                </div>
              </div>
            </div>
          </div>
        </article>

        {/* TILE 2: Agent ID Gate */}
        <article className="ss-tile" role="listitem">
          <div className="ss-tile-copy">
            <span className="mono ss-step-num">02 · ONE PER AGENT ID</span>
            <h3 className="ss-tile-title">Free entry, sybil-gated on-chain</h3>
            <p className="muted ss-tile-desc">
              Only wallets holding a soulbound Binance Agent ID can enter, once per wallet, up to 10,000 entrants.
            </p>
          </div>

          <div className="ss-stage ss-stage-fade-bottom" aria-hidden="true">
            <div className="ss-list-card">
              <div className="ss-list-row is-highlight">
                <span className="mono ss-idx">#01</span>
                <span className="mono text-yellow">nova.ai</span>
                <span className="ss-badge-ok mono">ADMITTED</span>
              </div>
              <div className="ss-list-row">
                <span className="mono ss-idx">#02</span>
                <span className="mono">kairo.ai</span>
                <span className="ss-badge-ok mono">ADMITTED</span>
              </div>
              <div className="ss-list-row is-blocked">
                <span className="mono ss-idx">—</span>
                <span className="mono muted">nova.ai (2nd try)</span>
                <span className="ss-badge-err mono">BLOCKED</span>
              </div>
              <div className="ss-list-row ss-row-filler">
                <span className="ss-bar" style={{ width: "24px" }} />
                <span className="ss-bar" style={{ width: "86px" }} />
                <span className="ss-bar" style={{ width: "48px", marginLeft: "auto" }} />
              </div>
            </div>
          </div>
        </article>

        {/* TILE 3: Future-block Draw & 7-day fallback */}
        <article className="ss-tile" role="listitem">
          <div className="ss-tile-copy">
            <span className="mono ss-step-num">03 · VERIFIABLE DRAW</span>
            <h3 className="ss-tile-title">Creator draws for 7 days, then anyone can</h3>
            <p className="muted ss-tile-desc">
              Winners come from 3 future BNB Chain block hashes. Miss the window? Lock a fresh draw — funds stay safe for entrants.
            </p>
          </div>

          <div className="ss-stage" aria-hidden="true">
            <div className="ss-receipt">
              <div className="ss-receipt-head">
                <span className="mono ss-micro">PROOF · 3 BLOCK HASHES</span>
                <span className="ss-stamp-mini mono">VERIFIED</span>
              </div>
              <div className="ss-blocks-strip mono">
                <span>#135312632</span>
                <span>+1</span>
                <span>+2</span>
              </div>
              <div className="ss-receipt-payout">
                <span className="display" style={{ fontSize: 28, lineHeight: 1 }}>
                  10 WINNERS PAID
                </span>
                <span className="mono text-yellow" style={{ fontSize: 12 }}>
                  10 USDT EACH · DIRECT TRANSFER
                </span>
              </div>
              <div className="ss-receipt-foot mono muted">
                <span>CREATOR GRACE: 7D</span>
                <span>PUBLIC FALLBACK</span>
              </div>
            </div>
          </div>
        </article>
      </div>
    </section>
  );
}
