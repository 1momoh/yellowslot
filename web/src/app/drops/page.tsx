"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import Link from "next/link";
import { fetchAllDrops, type DropSummary } from "@/lib/chain";
import { getRaffleStatus, getSlotStatus } from "@/lib/dropStatus";
import { fetchAndVerifyTerms } from "@/lib/terms";
import { ACTIVE_CHAIN } from "@/lib/config";
import { formatCountdown, formatSerial } from "@/lib/format";
import { useChainNow } from "@/lib/useNow";
import { DropRow } from "@/components/DropRow";
import { EmptyState, ErrorState, StubSkeleton } from "@/components/StateBlocks";

type DropsTab = "all" | "raffle" | "slot" | "ended";

function dropKey(d: DropSummary): string {
  return `${d.kind}-${d.id.toString()}`;
}

function getDropStatus(d: DropSummary, nowSec: number, paused: boolean) {
  return d.kind === "raffle"
    ? getRaffleStatus(d, nowSec, paused)
    : getSlotStatus(d, nowSec, paused);
}

function isOpenDrop(d: DropSummary, nowSec: number, paused: boolean): boolean {
  return getDropStatus(d, nowSec, paused).isOpen;
}

function isEndedDrop(d: DropSummary, nowSec: number, paused: boolean): boolean {
  return getDropStatus(d, nowSec, paused).isEnded;
}

export default function DropsPage() {
  const [drops, setDrops] = useState<DropSummary[]>([]);
  const [paused, setPaused] = useState(false);
  const [failedCount, setFailedCount] = useState(0);
  const [blockTimestamp, setBlockTimestamp] = useState<number | null>(null);
  const [snapshotLocalMs, setSnapshotLocalMs] = useState<number | null>(null);
  const [descriptions, setDescriptions] = useState<Record<string, string>>({});
  const [activeTab, setActiveTab] = useState<DropsTab>("all");
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<unknown>(null);

  const nowSec = useChainNow(blockTimestamp, snapshotLocalMs, 1000);
  const loadSeqRef = useRef(0);
  const inFlightRef = useRef(false);
  const hasLoadedRef = useRef(false);

  const load = useCallback(async (silent = false) => {
    const seq = ++loadSeqRef.current;
    inFlightRef.current = true;
    if (!silent) {
      setLoading(true);
      setError(null);
    }
    try {
      const res = await fetchAllDrops();
      if (seq !== loadSeqRef.current) return;
      const combined: DropSummary[] = [...res.raffles, ...res.slots];
      setDrops(combined);
      setPaused(res.paused);
      setFailedCount(res.failedCount);
      setBlockTimestamp(res.blockTimestamp);
      setSnapshotLocalMs(Date.now());
      hasLoadedRef.current = true;
      setError(null);
    } catch (err) {
      if (seq !== loadSeqRef.current) return;
      if (!silent || !hasLoadedRef.current) {
        setError(err);
      }
    } finally {
      if (seq === loadSeqRef.current) {
        inFlightRef.current = false;
        setLoading(false);
      }
    }
  }, []);

  useEffect(() => {
    load(false);
    const refreshIfIdle = () => {
      if (!inFlightRef.current) {
        void load(true);
      }
    };
    const intervalId = window.setInterval(refreshIfIdle, 20_000);
    window.addEventListener("focus", refreshIfIdle);
    return () => {
      loadSeqRef.current += 1;
      inFlightRef.current = false;
      window.clearInterval(intervalId);
      window.removeEventListener("focus", refreshIfIdle);
    };
  }, [load]);

  const sortedDrops = useMemo(() => {
    return [...drops].sort((a, b) => {
      const aOpen = isOpenDrop(a, nowSec, paused);
      const bOpen = isOpenDrop(b, nowSec, paused);
      if (aOpen !== bOpen) return aOpen ? -1 : 1;
      // Open drops: soonest closing first; ended drops: most recent first
      return aOpen ? a.endTime - b.endTime : b.endTime - a.endTime;
    });
  }, [drops, nowSec, paused]);

  const counts = useMemo(() => {
    let activeRaffles = 0;
    let activeSlots = 0;
    let ended = 0;
    for (const d of drops) {
      if (isEndedDrop(d, nowSec, paused)) {
        ended += 1;
      } else if (d.kind === "raffle") {
        activeRaffles += 1;
      } else {
        activeSlots += 1;
      }
    }
    return {
      all: drops.length,
      raffle: activeRaffles,
      slot: activeSlots,
      ended,
    };
  }, [drops, nowSec, paused]);

  const filtered = useMemo(() => {
    return sortedDrops.filter((d) => {
      const ended = isEndedDrop(d, nowSec, paused);
      if (activeTab === "ended") return ended;
      if (activeTab === "raffle") return !ended && d.kind === "raffle";
      if (activeTab === "slot") return !ended && d.kind === "slot";
      return true;
    });
  }, [sortedDrops, activeTab, nowSec, paused]);

  const nextClosing = useMemo(() => {
    return sortedDrops.find((d) => isOpenDrop(d, nowSec, paused)) ?? null;
  }, [sortedDrops, nowSec, paused]);

  const visibleKeys = filtered.map(dropKey).join(",");
  useEffect(() => {
    if (filtered.length === 0) return;
    let active = true;

    Promise.all(
      filtered.map(async (d) => {
        const key = dropKey(d);
        const expected =
          d.kind === "raffle"
            ? {
                kind: "raffle" as const,
                chainId: ACTIVE_CHAIN.chainId,
                endTime: d.endTime,
                maxEntrants: d.maxEntrants,
                prizeAmount: d.prizeAmount,
                prizeToken: d.prizeToken,
              }
            : {
                kind: "slot" as const,
                chainId: ACTIVE_CHAIN.chainId,
                endTime: d.endTime,
                maxSlots: d.maxSlots,
                payToken: d.payToken,
                price: d.price,
              };
        const v = await fetchAndVerifyTerms(d.termsHash, expected);
        return [key, v.status === "verified" && v.doc ? v.doc.description : ""] as const;
      })
    ).then((entries) => {
      if (!active) return;
      setDescriptions((prev) => ({ ...prev, ...Object.fromEntries(entries) }));
    });

    return () => {
      active = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [visibleKeys]);

  const tabs: Array<{ id: DropsTab; label: string; count: number }> = [
    { id: "all", label: "All", count: counts.all },
    { id: "raffle", label: "Raffles", count: counts.raffle },
    { id: "slot", label: "Spots", count: counts.slot },
    { id: "ended", label: "Ended", count: counts.ended },
  ];

  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 28 }}>
      <div className="page-head">
        <div>
          <span className="ticket-kicker mono">SCHEDULE · LIVE &amp; PAST</span>
          <h1 className="display page-title">Drops</h1>
          <p className="muted prose" style={{ margin: "6px 0 0", fontSize: 15 }}>
            Raffles and first-come, first-served spots for registered .ai agents.
          </p>
        </div>
        <Link href="/create" className="btn btn-primary">
          Create a drop
        </Link>
      </div>

      {!loading && !error && nextClosing && (
        <div className="next-drop-bar">
          <div className="next-drop-left">
            <span className="mono ticket-kicker">NEXT DROP CLOSES IN</span>
            <span className="next-drop-timer mono tabular text-yellow">
              {formatCountdown(nextClosing.endTime, nowSec)}
            </span>
          </div>
          <div className="next-drop-right">
            <span className="mono muted" style={{ fontSize: 13 }}>
              {formatSerial(nextClosing.kind, nextClosing.id)}
            </span>
            <Link
              href={
                nextClosing.kind === "raffle"
                  ? `/raffle?id=${nextClosing.id.toString()}`
                  : `/slot?id=${nextClosing.id.toString()}`
              }
              className="btn btn-primary btn-sm"
            >
              {nextClosing.kind === "raffle" ? "Enter" : "Claim"}
            </Link>
          </div>
        </div>
      )}

      {paused && (
        <div className="notice notice-error">
          YellowSlot is temporarily paused. New entries and claims are on hold.
        </div>
      )}

      {failedCount > 0 && (
        <div className="notice">
          Some drops couldn&apos;t be loaded.{" "}
          <button type="button" className="text-btn-link" onClick={() => load(false)}>
            Try again
          </button>
        </div>
      )}

      <div className="tab-row" role="tablist" aria-label="Filter drops">
        {tabs.map((t) => (
          <button
            key={t.id}
            type="button"
            role="tab"
            aria-selected={activeTab === t.id}
            className={`tab-btn${activeTab === t.id ? " active" : ""}`}
            onClick={() => setActiveTab(t.id)}
          >
            <span>{t.label}</span>
            <span className="tab-count mono tabular">{t.count}</span>
          </button>
        ))}
      </div>

      {loading ? (
        <StubSkeleton count={3} />
      ) : Boolean(error) ? (
        <ErrorState message={error} onRetry={() => load(false)} />
      ) : filtered.length === 0 ? (
        <EmptyState
          message={
            activeTab === "raffle"
              ? "No open raffles right now."
              : activeTab === "slot"
              ? "No open spot drops right now."
              : activeTab === "ended"
              ? "No ended drops yet."
              : "No drops found yet."
          }
        />
      ) : (
        <div className="drops-table-wrap">
          <div className="drop-row-header mono" aria-hidden="true">
            <span>TICKET</span>
            <span>DROP</span>
            <span>PRIZE / PRICE</span>
            <span>CLOSES IN</span>
            <span>CAPACITY</span>
            <span style={{ textAlign: "right" }}>ACTION</span>
          </div>
          <div className="drops-list">
            {filtered.map((d) => (
              <DropRow
                key={dropKey(d)}
                drop={d}
                nowSec={nowSec}
                paused={paused}
                description={descriptions[dropKey(d)]}
              />
            ))}
          </div>
        </div>
      )}
    </div>
  );
}
