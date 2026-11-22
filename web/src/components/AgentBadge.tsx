"use client";

import type { ProfileData } from "@/lib/chain";
import { explorerAddressUrl } from "@/lib/config";
import { displayHandle, formatTokenAmount, shortAddress, shortHash } from "@/lib/format";
import { TicketBarcode } from "./TicketBarcode";

export function AgentBadge({
  profile,
  onRetry,
}: {
  profile: ProfileData;
  onRetry: () => void;
}) {
  const fullHandle = displayHandle(profile.handle);
  const stampLabel = profile.ownerError
    ? "Lookup unavailable"
    : profile.owner
    ? "Verified agent"
    : "Not registered";
  const stampClass = profile.ownerError
    ? "stamp stamp-error"
    : profile.owner
    ? "stamp stamp-solid"
    : "stamp stamp-muted";

  return (
    <div className="agent-badge-rig">
      <div className="agent-badge-frame">
        <section className="agent-badge" aria-label={`Agent badge for ${fullHandle}`}>
          <div className="agent-badge-upper">
            {/* Top punched lanyard hole zone */}
            <div className="agent-badge-top">
              <div className="hanging-hole-spacer" aria-hidden="true" />
              <div className="ticket-meta-row">
                <span className="ticket-kicker mono">AGENT PASS · .AI REGISTRY</span>
                <span className={stampClass}>{stampLabel}</span>
              </div>
            </div>

            {/* Identity body: full-width handle above metadata + matrix */}
            <div className="agent-badge-body">
              <h1 className="agent-badge-handle mono text-yellow">
                {fullHandle}
              </h1>

              <div className="agent-badge-meta-row">
                <div className="agent-badge-id-block">
                  <div className="agent-badge-wallet mono">
                    <span className="muted">WALLET</span>
                    {profile.ownerError ? (
                      <span className="text-error">
                        Unavailable{" "}
                        <button type="button" className="text-btn-link" onClick={onRetry}>
                          Try again
                        </button>
                      </span>
                    ) : profile.owner ? (
                      <a
                        href={explorerAddressUrl(profile.owner)}
                        target="_blank"
                        rel="noreferrer"
                        className="inline-link"
                        title={profile.owner}
                      >
                        {shortAddress(profile.owner)}
                      </a>
                    ) : (
                      <span className="muted">Not registered on this network</span>
                    )}
                  </div>

                  {!profile.creditsError && profile.nativeCredits > 0n && (
                    <div className="agent-badge-credits mono">
                      <span className="muted">READY TO WITHDRAW</span>
                      <span className="text-yellow tabular">
                        {formatTokenAmount(profile.nativeCredits)}
                      </span>
                    </div>
                  )}
                  {profile.creditsError && (
                    <div className="text-error mono" style={{ fontSize: 12 }}>
                      Withdrawable balance unavailable
                    </div>
                  )}
                </div>

                <div className="agent-badge-code">
                  <TicketBarcode hash={profile.labelhash} variant="matrix" width={72} />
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

            <details className="tech-details" style={{ marginTop: 14 }}>
              <summary>Technical details</summary>
              <div className="mono muted wrap-anywhere tech-kv-list">
                <div>
                  Labelhash:{" "}
                  <span title={profile.labelhash}>
                    {shortHash(profile.labelhash, 12, 8)}
                  </span>
                </div>
                {profile.owner && <div>Full wallet: {profile.owner}</div>}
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
