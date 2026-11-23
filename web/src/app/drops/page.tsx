"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import Link from "next/link";
import { fetchAllDropsFast, type DropSummary } from "@/lib/chain";
import { getRaffleStatus, getSlotStatus } from "@/lib/dropStatus";
import { fetchAndVerifyTerms } from "@/lib/terms";
import { ACTIVE_CHAIN } from "@/lib/config";
import { useChainNow } from "@/lib/useNow";
import { DropRow } from "@/components/DropRow";
import { EmptyState, ErrorState, StubSkeleton } from "@/components/StateBlocks";

type DropsTab = "live" | "ended";

function dropKey(d: DropSummary): string {
  return `${d.kind}-${d.id.toString()}`;
}

function getDropStatus(d: DropSummary, nowSec: number, paused: boolean) {
  return d.kind === "raffle"
    ? getRaffleStatus(d, nowSec, paused)
    : getSlotStatus(d, nowSec, paused);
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
  const [activeTab, setActiveTab] = useState<DropsTab>("live");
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
      const res = await fetchAllDropsFast(silent);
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

  const counts = useMemo(() => {
    let live = 0;
    let ended = 0;
    for (const d of drops) {
      if (isEndedDrop(d, nowSec, paused)) {
        ended += 1;
      } else {
        live += 1;
      }
    }
    return { live, ended };
  }, [drops, nowSec, paused]);

  const filtered = useMemo(() => {
    const list = drops.filter((d) =>
      activeTab === "ended" ? isEndedDrop(d, nowSec, paused) : !isEndedDrop(d, nowSec, paused)
    );
    return list.sort((a, b) =>
      activeTab === "live" ? a.endTime - b.endTime : b.endTime - a.endTime
    );
  }, [drops, activeTab, nowSec, paused]);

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
                drawBounty: d.drawBounty,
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
    { id: "live", label: "Live", count: counts.live },
    { id: "ended", label: "Ended", count: counts.ended },
  ];

  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 24 }}>
      <div className="page-head">
        <div>
          <h1 className="display page-title">Drops</h1>
          <p className="muted prose" style={{ margin: "6px 0 0", fontSize: 15 }}>
            Raffles and first-come spots for Binance Agent ID holders.
          </p>
        </div>
        <Link href="/create" className="inline-link" style={{ fontSize: 15, fontWeight: 500 }}>
          Create a drop →
        </Link>
      </div>

      {paused && (
        <div className="notice notice-error">
          YellowSlot is temporarily paused. New entries and claims are on hold.
        </div>
      )}

      {failedCount > 0 && (
        <div className="notice">
          Some drops couldn&apos;t be loaded right now ({failedCount} missing) — showing partial
          results.{" "}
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
          message={activeTab === "live" ? "No live drops right now." : "No ended drops yet."}
        />
      ) : (
        <div className="drops-table-wrap">
          <div className="drop-row-header mono" aria-hidden="true">
            <span>TICKET</span>
            <span>DROP</span>
            <span>PRIZE / PRICE</span>
            <span>CLOSES IN</span>
            <span>SPOTS</span>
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
