"use client";

import { useCallback, useEffect, useState } from "react";
import Link from "next/link";
import {
  fetchAllDrops,
  isRaffleOpenNow,
  isSlotOpenNow,
  type DropSummary,
} from "@/lib/chain";
import { fetchAndVerifyTerms } from "@/lib/terms";
import { useNow } from "@/lib/useNow";
import { RaffleStub, SlotStub } from "@/components/TicketStub";
import { EmptyState, ErrorState, StubSkeleton } from "@/components/StateBlocks";

type StatusFilter = "open" | "ended" | "all";
type KindFilter = "all" | "raffle" | "slot";

export default function DropsPage() {
  const nowSec = useNow(1000);
  const [drops, setDrops] = useState<DropSummary[]>([]);
  const [descriptions, setDescriptions] = useState<Record<string, string>>({});
  const [statusFilter, setStatusFilter] = useState<StatusFilter>("open");
  const [kindFilter, setKindFilter] = useState<KindFilter>("all");
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const { raffles, slots } = await fetchAllDrops();
      const combined: DropSummary[] = [...raffles, ...slots].sort((a, b) => b.endTime - a.endTime);
      setDrops(combined);

      const hashes = Array.from(new Set(combined.map((d) => d.termsHash)));
      const entries = await Promise.all(
        hashes.map(async (h) => {
          const v = await fetchAndVerifyTerms(h);
          return [h, v.status === "verified" && v.doc ? v.doc.description : ""] as const;
        })
      );
      setDescriptions(Object.fromEntries(entries));
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    load();
  }, [load]);

  const filtered = drops.filter((d) => {
    if (kindFilter !== "all" && d.kind !== kindFilter) return false;
    const open = d.kind === "raffle" ? isRaffleOpenNow(d, nowSec) : isSlotOpenNow(d, nowSec);
    if (statusFilter === "open") return open;
    if (statusFilter === "ended") return !open;
    return true;
  });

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

      <div
        style={{
          display: "flex",
          alignItems: "center",
          justifyContent: "space-between",
          gap: 12,
          flexWrap: "wrap",
        }}
      >
        <div className="tab-row" role="tablist" aria-label="Filter by status">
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
              role="tab"
              aria-selected={statusFilter === val}
              className={`tab-btn${statusFilter === val ? " active" : ""}`}
              onClick={() => setStatusFilter(val)}
            >
              {label}
            </button>
          ))}
        </div>

        <div className="tab-row" role="tablist" aria-label="Filter by kind">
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
              role="tab"
              aria-selected={kindFilter === val}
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
        <ErrorState message={error} onRetry={load} />
      ) : filtered.length === 0 ? (
        <EmptyState
          message={
            statusFilter === "open"
              ? "No open drops yet — create the first one"
              : "No drops match this filter."
          }
        />
      ) : (
        <div className="rack">
          {filtered.map((d) =>
            d.kind === "raffle" ? (
              <RaffleStub
                key={`r-${d.id}`}
                raffle={d}
                nowSec={nowSec}
                description={descriptions[d.termsHash]}
                href={`/raffle?id=${d.id}`}
              />
            ) : (
              <SlotStub
                key={`s-${d.id}`}
                slot={d}
                nowSec={nowSec}
                description={descriptions[d.termsHash]}
                href={`/slot?id=${d.id}`}
              />
            )
          )}
        </div>
      )}
    </div>
  );
}
