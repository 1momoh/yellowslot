"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import Link from "next/link";
import {
  fetchAllDrops,
  isRaffleOpenNow,
  isSlotOpenNow,
  type DropSummary,
} from "@/lib/chain";
import { fetchAndVerifyTerms } from "@/lib/terms";
import { ACTIVE_CHAIN } from "@/lib/config";
import { useChainNow } from "@/lib/useNow";
import { RaffleStub, SlotStub } from "@/components/TicketStub";
import { EmptyState, ErrorState, StubSkeleton } from "@/components/StateBlocks";

type StatusFilter = "open" | "ended" | "all";
type KindFilter = "all" | "raffle" | "slot";

function dropKey(d: DropSummary): string {
  return `${d.kind}-${d.id.toString()}`;
}

export default function DropsPage() {
  const [drops, setDrops] = useState<DropSummary[]>([]);
  const [paused, setPaused] = useState(false);
  const [failedCount, setFailedCount] = useState(0);
  const [blockTimestamp, setBlockTimestamp] = useState<number | null>(null);
  const [snapshotLocalMs, setSnapshotLocalMs] = useState<number | null>(null);
  const [descriptions, setDescriptions] = useState<Record<string, string>>({});
  const [statusFilter, setStatusFilter] = useState<StatusFilter>("open");
  const [kindFilter, setKindFilter] = useState<KindFilter>("all");
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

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
      const combined: DropSummary[] = [...res.raffles, ...res.slots].sort(
        (a, b) => b.endTime - a.endTime
      );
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
        setError(err instanceof Error ? err.message : String(err));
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

  const filtered = useMemo(() => {
    return drops.filter((d) => {
      if (kindFilter !== "all" && d.kind !== kindFilter) return false;
      const open =
        d.kind === "raffle"
          ? isRaffleOpenNow(d, nowSec, paused)
          : isSlotOpenNow(d, nowSec, paused);
      if (statusFilter === "open") return open;
      if (statusFilter === "ended") return !open;
      return true;
    });
  }, [drops, kindFilter, statusFilter, nowSec, paused]);

  // Fetch terms for visible drops independently of catalog loading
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

  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 28 }}>
      <div
        style={{
          display: "flex",
          alignItems: "flex-end",
          justifyContent: "space-between",
          gap: 16,
          flexWrap: "wrap",
        }}
      >
        <div>
          <h1 className="display" style={{ fontSize: "clamp(44px, 6vw, 64px)" }}>
            Drops rack
          </h1>
          <p className="muted prose" style={{ margin: "8px 0 0", fontSize: 15 }}>
            Live raffles and slot drops read directly from the YellowSlot contract.
          </p>
        </div>
        <Link href="/create" className="btn btn-primary">
          Create a drop
        </Link>
      </div>

      {paused && (
        <div className="notice notice-error">
          The YellowSlot contract is currently paused. New entries and claims are temporarily
          halted.
        </div>
      )}

      {failedCount > 0 && (
        <div className="notice">
          {failedCount} drop(s) failed to load from RPC. Showing available drops.{" "}
          <button
            type="button"
            className="inline-link"
            style={{ background: "none", border: "none", color: "var(--yellow)", cursor: "pointer", padding: 0 }}
            onClick={() => load(false)}
          >
            Retry
          </button>
        </div>
      )}

      <div
        style={{
          display: "flex",
          alignItems: "center",
          justifyContent: "space-between",
          gap: 12,
          flexWrap: "wrap",
        }}
      >
        <div className="tab-row" role="group" aria-label="Filter by status">
          {(
            [
              ["open", "Open"],
              ["ended", "Ended"],
              ["all", "All"],
            ] as const
          ).map(([val, label]) => (
            <button
              key={val}
              type="button"
              aria-pressed={statusFilter === val}
              className={`tab-btn${statusFilter === val ? " active" : ""}`}
              onClick={() => setStatusFilter(val)}
            >
              {label}
            </button>
          ))}
        </div>

        <div className="tab-row" role="group" aria-label="Filter by kind">
          {(
            [
              ["all", "All types"],
              ["raffle", "Raffles"],
              ["slot", "Slot drops"],
            ] as const
          ).map(([val, label]) => (
            <button
              key={val}
              type="button"
              aria-pressed={kindFilter === val}
              className={`tab-btn${kindFilter === val ? " active" : ""}`}
              onClick={() => setKindFilter(val)}
            >
              {label}
            </button>
          ))}
        </div>
      </div>

      {loading ? (
        <StubSkeleton count={3} />
      ) : error ? (
        <ErrorState message={error} onRetry={() => load(false)} />
      ) : filtered.length === 0 ? (
        <EmptyState
          message={
            statusFilter === "open"
              ? "No open drops yet — create the first one"
              : "No drops match this filter."
          }
        />
      ) : (
        <div className="rack rack-multi">
          {filtered.map((d) =>
            d.kind === "raffle" ? (
              <RaffleStub
                key={dropKey(d)}
                raffle={d}
                nowSec={nowSec}
                paused={paused}
                description={descriptions[dropKey(d)]}
                href={`/raffle?id=${d.id.toString()}`}
              />
            ) : (
              <SlotStub
                key={dropKey(d)}
                slot={d}
                nowSec={nowSec}
                paused={paused}
                description={descriptions[dropKey(d)]}
                href={`/slot?id=${d.id.toString()}`}
              />
            )
          )}
        </div>
      )}
    </div>
  );
}
