"use client";

import { keccak256, toBytes } from "viem";
import type { ProfileData } from "@/lib/chain";
import { displayHandle } from "@/lib/format";
import { TicketBarcode } from "./TicketBarcode";

export function AgentBadge({ profile }: { profile: ProfileData }) {
  const fullHandle = displayHandle(profile.handle);
  const createdCount = profile.createdRaffles.length + profile.createdSlots.length;
  const visualSeed = keccak256(toBytes(`yellowslot-agent:${profile.handle}`));

  return (
    <div className="agent-badge-rig">
      <div className="agent-badge-frame">
        <section className="agent-badge" aria-label={`Agent badge for ${fullHandle}`}>
          <div className="agent-badge-upper">
            {/* Top punched lanyard hole zone */}
            <div className="agent-badge-top">
              <div className="hanging-hole-spacer" aria-hidden="true" />
              <div className="ticket-meta-row">
                <span className="ticket-kicker mono">YELLOWSLOT ACTIVITY</span>
                <span className="stamp stamp-solid">Active agent</span>
              </div>
            </div>

            {/* Identity body: handle + visual barcode (no wallet address) */}
            <div className="agent-badge-body">
              <h1 className="agent-badge-handle mono text-yellow">
                {fullHandle}
              </h1>

              <div className="agent-badge-meta-row">
                <div className="agent-badge-id-block">
                  <p className="muted" style={{ margin: 0, fontSize: 13 }}>
                    Recorded YellowSlot participation for this <span className="mono">.ai</span>{" "}
                    name. Wallet addresses are intentionally omitted.
                  </p>
                </div>

                <div className="agent-badge-code">
                  <TicketBarcode hash={visualSeed} variant="matrix" width={72} />
                </div>
              </div>
            </div>
          </div>

          {/* Perforated stats stub */}
          <div className="agent-badge-stub">
            <div className="agent-stats-grid">
              <div className="agent-stat">
                <span className="agent-stat-num display tabular">
                  {profile.entries.length}
                </span>
                <span className="ticket-micro mono muted">ENTERED</span>
              </div>
              <div className="agent-stat">
                <span className="agent-stat-num display tabular text-yellow">
                  {profile.wins.length}
                </span>
                <span className="ticket-micro mono muted">WON</span>
              </div>
              <div className="agent-stat">
                <span className="agent-stat-num display tabular">
                  {profile.claims.length}
                </span>
                <span className="ticket-micro mono muted">CLAIMED</span>
              </div>
            </div>

            {createdCount > 0 && (
              <div className="mono muted" style={{ fontSize: 12, marginTop: 10 }}>
                Drops created: <span className="text-yellow tabular">{createdCount}</span>
              </div>
            )}

            <details className="tech-details" style={{ marginTop: 14 }}>
              <summary>Technical details</summary>
              <div className="mono muted wrap-anywhere tech-kv-list">
                <div>
                  JSON endpoint:{" "}
                  <a
                    href={`/api/id/${encodeURIComponent(profile.handle)}`}
                    className="inline-link wrap-anywhere"
                  >
                    /api/id/{profile.handle}
                  </a>
                </div>
              </div>
            </details>
          </div>
        </section>
      </div>
    </div>
  );
}
