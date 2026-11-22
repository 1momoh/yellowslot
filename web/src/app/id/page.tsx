"use client";

import { Suspense, useCallback, useEffect, useRef, useState } from "react";
import Link from "next/link";
import { useRouter, useSearchParams } from "next/navigation";
import { fetchProfile, type ProfileData } from "@/lib/chain";
import {
  displayHandle,
  formatSerial,
  formatTokenAmount,
  normalizeHandle,
  shortAddress,
  shortHash,
} from "@/lib/format";
import { explorerAddressUrl, explorerTxUrl } from "@/lib/config";
import { EmptyState, ErrorState, StubSkeleton } from "@/components/StateBlocks";

function ProfileInner() {
  const searchParams = useSearchParams();
  const router = useRouter();
  const rawParam = searchParams.get("h") ?? "";
  const handle = normalizeHandle(rawParam);

  const [lookupInput, setLookupInput] = useState(rawParam);
  const [profile, setProfile] = useState<ProfileData | null>(null);
  const [loading, setLoading] = useState(Boolean(handle));
  const [error, setError] = useState<string | null>(null);
  const reqIdRef = useRef(0);

  const load = useCallback(async () => {
    const reqId = ++reqIdRef.current;
    if (!handle) {
      setProfile(null);
      setLoading(false);
      return;
    }
    setLoading(true);
    setError(null);
    try {
      const data = await fetchProfile(handle);
      if (reqId !== reqIdRef.current) return;
      setProfile(data);
    } catch (err) {
      if (reqId !== reqIdRef.current) return;
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      if (reqId === reqIdRef.current) {
        setLoading(false);
      }
    }
  }, [handle]);

  useEffect(() => {
    setLookupInput(rawParam);
    load();
  }, [rawParam, load]);

  function handleSearch(e: React.FormEvent) {
    e.preventDefault();
    const clean = normalizeHandle(lookupInput);
    if (!clean) return;
    router.push(`/id?h=${encodeURIComponent(clean)}`);
  }

  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 28, minWidth: 0 }}>
      <form
        onSubmit={handleSearch}
        style={{ display: "flex", gap: 10, flexWrap: "wrap", alignItems: "flex-end" }}
      >
        <div className="field" style={{ flex: "1 1 240px", maxWidth: 420 }}>
          <label htmlFor="handle-lookup" className="field-label">
            Look up an AI agent (.ai name)
          </label>
          <input
            id="handle-lookup"
            type="text"
            className="input input-mono"
            placeholder="ysentrant1 or ysentrant1.ai"
            value={lookupInput}
            onChange={(e) => setLookupInput(e.target.value)}
          />
        </div>
        <button type="submit" className="btn btn-primary">
          Look up
        </button>
      </form>

      {!handle ? (
        <EmptyState
          message="Enter a .ai name above to see its raffle entries, wins, and claimed spots."
          showCreateLink={false}
        />
      ) : loading ? (
        <StubSkeleton count={2} />
      ) : error ? (
        <ErrorState message={error} onRetry={load} />
      ) : profile ? (
        <>
          {/* Header stub-style summary */}
          <section className="panel" style={{ display: "flex", flexDirection: "column", gap: 14 }}>
            <div
              style={{
                display: "flex",
                alignItems: "center",
                justifyContent: "space-between",
                gap: 16,
                flexWrap: "wrap",
              }}
            >
              <h1
                className="display text-yellow wrap-anywhere"
                style={{ fontSize: "clamp(40px, 7vw, 76px)" }}
              >
                {displayHandle(profile.handle)}
              </h1>
              <span
                className={
                  profile.ownerError
                    ? "stamp stamp-error"
                    : profile.owner
                    ? "stamp"
                    : "stamp stamp-muted"
                }
              >
                {profile.ownerError
                  ? "Lookup unavailable"
                  : profile.owner
                  ? "Registered .ai name"
                  : "Not registered"}
              </span>
            </div>

            <div className="mono" style={{ fontSize: 13, display: "flex", gap: 20, flexWrap: "wrap" }}>
              <div className="wrap-anywhere" style={{ minWidth: 0 }}>
                <span className="muted">Wallet </span>
                {profile.ownerError ? (
                  <span className="text-error">
                    Couldn&apos;t load{" "}
                    <button
                      type="button"
                      className="inline-link"
                      style={{ background: "none", border: "none", color: "var(--yellow)", cursor: "pointer", padding: 0 }}
                      onClick={load}
                    >
                      Try again
                    </button>
                  </span>
                ) : profile.owner ? (
                  <a
                    href={explorerAddressUrl(profile.owner)}
                    target="_blank"
                    rel="noreferrer"
                    className="inline-link wrap-anywhere"
                  >
                    {profile.owner}
                  </a>
                ) : (
                  <span className="muted">Not registered on this network</span>
                )}
              </div>
              {profile.creditsError ? (
                <div className="text-error">Balance unavailable</div>
              ) : (
                profile.nativeCredits > 0n && (
                  <div>
                    <span className="muted">Balance available to withdraw </span>
                    <span className="text-yellow">{formatTokenAmount(profile.nativeCredits)}</span>
                  </div>
                )
              )}
            </div>

            <details>
              <summary style={{ fontSize: 13, color: "var(--fade)" }}>
                Technical details
              </summary>
              <div
                className="mono muted wrap-anywhere"
                style={{ fontSize: 12, marginTop: 8, display: "flex", flexDirection: "column", gap: 4 }}
              >
                <div>
                  Labelhash:{" "}
                  <span title={profile.labelhash}>{shortHash(profile.labelhash, 12, 8)}</span>
                </div>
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
          </section>

          {profile.historyError && (
            <div className="notice notice-error">
              Some history couldn&apos;t be loaded right now.{" "}
              <button
                type="button"
                className="inline-link"
                style={{ background: "none", border: "none", color: "var(--yellow)", cursor: "pointer", padding: 0 }}
                onClick={load}
              >
                Try again
              </button>
            </div>
          )}

          {/* Wins */}
          <section className="panel">
            <h2 className="display" style={{ fontSize: 30, marginBottom: 10 }}>
              Raffle wins ({profile.wins.length})
            </h2>
            {profile.wins.length === 0 ? (
              <p className="muted" style={{ margin: 0, fontSize: 14 }}>
                {profile.historyError
                  ? "Win history couldn't be loaded right now."
                  : "No raffle wins found."}
              </p>
            ) : (
              <ul className="data-list">
                {profile.wins.map((w) => (
                  <li
                    key={`${w.raffleId.toString()}-${w.txHash}`}
                    className="data-row"
                    style={{ fontSize: 14 }}
                  >
                    <div style={{ display: "flex", alignItems: "center", gap: 14, flexWrap: "wrap" }}>
                      <Link
                        href={`/raffle?id=${w.raffleId.toString()}`}
                        className="mono text-yellow inline-link"
                        style={{ fontWeight: 600 }}
                      >
                        {formatSerial("raffle", w.raffleId)}
                      </Link>
                      <span className="mono tabular">
                        {formatTokenAmount(w.prizeAmount, w.prizeToken)}
                      </span>
                    </div>
                    <a
                      href={explorerTxUrl(w.txHash)}
                      target="_blank"
                      rel="noreferrer"
                      className="mono muted inline-link"
                      style={{ fontSize: 12 }}
                    >
                      {shortAddress(w.txHash)}
                    </a>
                  </li>
                ))}
              </ul>
            )}
          </section>

          {/* Raffle entries */}
          <section className="panel">
            <h2 className="display" style={{ fontSize: 30, marginBottom: 10 }}>
              Raffle entries ({profile.entries.length})
            </h2>
            {profile.entries.length === 0 ? (
              <p className="muted" style={{ margin: 0, fontSize: 14 }}>
                {profile.historyError
                  ? "Entry history couldn't be loaded right now."
                  : "No raffle entries found."}
              </p>
            ) : (
              <ul className="data-list">
                {profile.entries.map((e) => (
                  <li
                    key={`${e.raffleId.toString()}-${e.txHash}`}
                    className="data-row"
                    style={{ fontSize: 14 }}
                  >
                    <Link
                      href={`/raffle?id=${e.raffleId.toString()}`}
                      className="mono inline-link"
                      style={{ fontWeight: 600 }}
                    >
                      {formatSerial("raffle", e.raffleId)}
                    </Link>
                    <a
                      href={explorerTxUrl(e.txHash)}
                      target="_blank"
                      rel="noreferrer"
                      className="mono muted inline-link"
                      style={{ fontSize: 12 }}
                    >
                      View transaction
                    </a>
                  </li>
                ))}
              </ul>
            )}
          </section>

          {/* Slot claims */}
          <section className="panel">
            <h2 className="display" style={{ fontSize: 30, marginBottom: 10 }}>
              Claimed spots ({profile.claims.length})
            </h2>
            {profile.claims.length === 0 ? (
              <p className="muted" style={{ margin: 0, fontSize: 14 }}>
                {profile.historyError
                  ? "Claim history couldn't be loaded right now."
                  : "No claimed spots found."}
              </p>
            ) : (
              <ul className="data-list">
                {profile.claims.map((c) => (
                  <li key={c.receiptId} className="data-row" style={{ fontSize: 14 }}>
                    <div style={{ display: "flex", alignItems: "center", gap: 14, flexWrap: "wrap" }}>
                      <Link
                        href={`/slot?id=${c.slotId.toString()}`}
                        className="mono inline-link"
                        style={{ fontWeight: 600 }}
                      >
                        {formatSerial("slot", c.slotId)}
                      </Link>
                      <span className="mono muted">Spot #{c.slotNumber}</span>
                      <span className="mono tabular">
                        {c.amount === 0n ? "Free" : formatTokenAmount(c.amount, c.payToken)}
                      </span>
                    </div>
                    <div style={{ display: "flex", alignItems: "center", gap: 14, flexWrap: "wrap" }}>
                      <span className="mono muted" style={{ fontSize: 12 }} title={c.receiptId}>
                        Receipt {shortHash(c.receiptId, 10, 6)}
                      </span>
                      <a
                        href={explorerTxUrl(c.txHash)}
                        target="_blank"
                        rel="noreferrer"
                        className="mono muted inline-link"
                        style={{ fontSize: 12 }}
                      >
                        View transaction
                      </a>
                    </div>
                  </li>
                ))}
              </ul>
            )}
          </section>
        </>
      ) : null}
    </div>
  );
}

export default function ProfilePage() {
  return (
    <Suspense fallback={<StubSkeleton count={2} />}>
      <ProfileInner />
    </Suspense>
  );
}
