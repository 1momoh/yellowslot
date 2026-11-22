"use client";

import { Suspense, useCallback, useEffect, useMemo, useRef, useState } from "react";
import Link from "next/link";
import { useRouter, useSearchParams } from "next/navigation";
import { fetchProfile, type ProfileData } from "@/lib/chain";
import {
  formatSerial,
  formatTokenAmount,
  normalizeHandle,
  shortHash,
} from "@/lib/format";
import { explorerTxUrl } from "@/lib/config";
import { AgentBadge } from "@/components/AgentBadge";
import { EmptyState, ErrorState, StubSkeleton } from "@/components/StateBlocks";

type ShiftFilter = "all" | "wins" | "entries" | "claims";

interface ShiftLogEntry {
  key: string;
  kind: "win" | "entry" | "claim";
  serial: string;
  href: string;
  label: string;
  detail: string;
  receipt?: string;
  txHash: string;
  blockNumber: bigint;
}

function ProfileInner() {
  const searchParams = useSearchParams();
  const router = useRouter();
  const rawParam = searchParams.get("h") ?? "";
  const handle = normalizeHandle(rawParam);

  const [lookupInput, setLookupInput] = useState(rawParam);
  const [profile, setProfile] = useState<ProfileData | null>(null);
  const [shiftFilter, setShiftFilter] = useState<ShiftFilter>("all");
  const [loading, setLoading] = useState(Boolean(handle));
  const [error, setError] = useState<unknown>(null);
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
      setError(err);
    } finally {
      if (reqId === reqIdRef.current) {
        setLoading(false);
      }
    }
  }, [handle]);

  useEffect(() => {
    setLookupInput(rawParam);
    setShiftFilter("all");
    load();
  }, [rawParam, load]);

  function handleSearch(e: React.FormEvent) {
    e.preventDefault();
    const clean = normalizeHandle(lookupInput);
    if (!clean) return;
    router.push(`/id?h=${encodeURIComponent(clean)}`);
  }

  const shiftLog = useMemo<ShiftLogEntry[]>(() => {
    if (!profile) return [];
    const items: ShiftLogEntry[] = [];

    for (const w of profile.wins) {
      items.push({
        key: `win-${w.raffleId.toString()}-${w.txHash}`,
        kind: "win",
        serial: formatSerial("raffle", w.raffleId),
        href: `/raffle?id=${w.raffleId.toString()}`,
        label: "WON",
        detail: `Won ${formatTokenAmount(w.prizeAmount, w.prizeToken)}`,
        txHash: w.txHash,
        blockNumber: w.blockNumber,
      });
    }

    for (const e of profile.entries) {
      items.push({
        key: `entry-${e.raffleId.toString()}-${e.txHash}`,
        kind: "entry",
        serial: formatSerial("raffle", e.raffleId),
        href: `/raffle?id=${e.raffleId.toString()}`,
        label: "ENTERED",
        detail: `Entered raffle #${e.raffleId.toString()}`,
        txHash: e.txHash,
        blockNumber: e.blockNumber,
      });
    }

    for (const c of profile.claims) {
      items.push({
        key: `claim-${c.receiptId}`,
        kind: "claim",
        serial: formatSerial("slot", c.slotId),
        href: `/slot?id=${c.slotId.toString()}`,
        label: "CLAIMED",
        detail: `Spot #${c.slotNumber} · ${
          c.amount === 0n ? "Free" : formatTokenAmount(c.amount, c.payToken)
        }`,
        receipt: c.receiptId,
        txHash: c.txHash,
        blockNumber: c.blockNumber,
      });
    }

    items.sort((a, b) => {
      if (a.blockNumber !== b.blockNumber) return a.blockNumber > b.blockNumber ? -1 : 1;
      return a.kind === "win" ? -1 : 1;
    });
    return items;
  }, [profile]);

  const filteredShiftLog = useMemo(() => {
    if (shiftFilter === "all") return shiftLog;
    if (shiftFilter === "wins") return shiftLog.filter((i) => i.kind === "win");
    if (shiftFilter === "entries") return shiftLog.filter((i) => i.kind === "entry");
    return shiftLog.filter((i) => i.kind === "claim");
  }, [shiftLog, shiftFilter]);

  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 28, minWidth: 0 }}>
      <form onSubmit={handleSearch} className="agent-lookup-bar">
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
          message="Enter a .ai name above to view its agent badge and shift log."
          showCreateLink={false}
        />
      ) : loading ? (
        <StubSkeleton count={2} />
      ) : Boolean(error) ? (
        <ErrorState message={error} onRetry={load} />
      ) : profile ? (
        <div className="profile-layout">
          {/* Left column: Hanging Paper Agent Badge */}
          <div className="profile-badge-col">
            <AgentBadge profile={profile} onRetry={load} />
          </div>

          {/* Right column: Shift Log */}
          <section className="panel shift-log-panel" aria-label="Agent shift log">
            <div className="shift-log-head">
              <div>
                <span className="ticket-kicker mono">ACTIVITY LEDGER</span>
                <h2 className="display" style={{ fontSize: 34, marginTop: 2 }}>
                  Shift log
                </h2>
              </div>

              <div className="tab-row" role="tablist" aria-label="Filter shift log">
                {(
                  [
                    ["all", "All", shiftLog.length],
                    ["wins", "Wins", profile.wins.length],
                    ["entries", "Entries", profile.entries.length],
                    ["claims", "Spots", profile.claims.length],
                  ] as const
                ).map(([id, label, count]) => (
                  <button
                    key={id}
                    type="button"
                    role="tab"
                    aria-selected={shiftFilter === id}
                    className={`tab-btn tab-btn-sm${shiftFilter === id ? " active" : ""}`}
                    onClick={() => setShiftFilter(id)}
                  >
                    <span>{label}</span>
                    <span className="tab-count mono tabular">{count}</span>
                  </button>
                ))}
              </div>
            </div>

            {profile.historyError && (
              <div className="notice notice-error" style={{ marginBottom: 14 }}>
                Some history couldn&apos;t be loaded right now.{" "}
                <button type="button" className="text-btn-link" onClick={load}>
                  Try again
                </button>
              </div>
            )}

            {filteredShiftLog.length === 0 ? (
              <p className="muted" style={{ margin: "8px 0 0", fontSize: 14 }}>
                {profile.historyError
                  ? "Activity history couldn't be loaded right now."
                  : "No recorded activity in this view."}
              </p>
            ) : (
              <ul className="shift-log-list">
                {filteredShiftLog.map((item) => (
                  <li key={item.key} className="shift-log-row">
                    <div className="shift-log-main">
                      <span
                        className={`shift-tag mono${
                          item.kind === "win" ? " is-win" : ""
                        }`}
                      >
                        {item.label}
                      </span>
                      <Link
                        href={item.href}
                        className="mono text-yellow inline-link"
                        style={{ fontWeight: 600 }}
                      >
                        {item.serial}
                      </Link>
                      <span className="wrap-anywhere">{item.detail}</span>
                    </div>

                    <div className="shift-log-meta mono">
                      {item.receipt && (
                        <span className="muted" title={item.receipt}>
                          {shortHash(item.receipt, 8, 4)}
                        </span>
                      )}
                      <a
                        href={explorerTxUrl(item.txHash)}
                        target="_blank"
                        rel="noreferrer"
                        className="muted inline-link"
                      >
                        View tx
                      </a>
                    </div>
                  </li>
                ))}
              </ul>
            )}
          </section>
        </div>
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
