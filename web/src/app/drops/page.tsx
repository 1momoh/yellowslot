"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import Link from "next/link";
import { fetchDropsFast, type DropSummary } from "@/lib/chain";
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

function mergeDropLists(existing: DropSummary[], fresh: DropSummary[]): DropSummary[] {
  const byKey = new Map<string, DropSummary>();
  for (const d of existing) {
    byKey.set(dropKey(d), d);
  }
  for (const d of fresh) {
    byKey.set(dropKey(d), d);
  }
  return Array.from(byKey.values());
}

export default function DropsPage() {
  const [liveDrops, setLiveDrops] = useState<DropSummary[]>([]);
  const [endedDrops, setEndedDrops] = useState<DropSummary[]>([]);
  const [liveNextCursor, setLiveNextCursor] = useState<string | null>(null);
  const [endedNextCursor, setEndedNextCursor] = useState<string | null>(null);
  const [loadingMore, setLoadingMore] = useState(false);
  const [loadMoreError, setLoadMoreError] = useState<string | null>(null);
  const [paused, setPaused] = useState(false);
  const [failedCount, setFailedCount] = useState(0);
  const [blockTimestamp, setBlockTimestamp] = useState<number | null>(null);
  const [snapshotLocalMs, setSnapshotLocalMs] = useState<number | null>(null);
  const [descriptions, setDescriptions] = useState<Record<string, string>>({});
  const [activeTab, setActiveTab] = useState<DropsTab>("live");
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<unknown>(null);

  const nowSec = useChainNow(blockTimestamp, snapshotLocalMs, 1000);
  const mountedRef = useRef(true);
  const loadSeqRef = useRef(0);
  const loadMoreSeqRef = useRef(0);
  const inFlightRef = useRef(false);
  const loadMoreInFlightRef = useRef(false);
  const hasLoadedRef = useRef(false);
  const liveExpandedRef = useRef(false);
  const endedExpandedRef = useRef(false);

  const load = useCallback(async (silent = false) => {
    if (silent && loadMoreInFlightRef.current) return;
    const seq = ++loadSeqRef.current;
    inFlightRef.current = true;
    if (!silent) {
      loadMoreSeqRef.current += 1;
      setLoading(true);
      setError(null);
      setLoadMoreError(null);
      liveExpandedRef.current = false;
      endedExpandedRef.current = false;
    }
    try {
      // Request each tab with its own status filter (notended keeps paused/unavailable non-ended drops in Live)
      const [liveRes, endedRes] = await Promise.all([
        fetchDropsFast("notended", { bypassMemo: silent, maxPages: 5 }),
        fetchDropsFast("ended", { bypassMemo: silent, maxPages: 5 }),
      ]);
      if (seq !== loadSeqRef.current) return;

      const isPaused = liveRes.paused || endedRes.paused;
      const snapTs = Math.max(liveRes.blockTimestamp, endedRes.blockTimestamp);

      const nextLive: DropSummary[] = [...liveRes.raffles, ...liveRes.slots];
      const nextEnded: DropSummary[] = [...endedRes.raffles, ...endedRes.slots];

      if (silent && (liveExpandedRef.current || loadMoreInFlightRef.current)) {
        // A retained Live row that the refresh now reports as ended must be replaced by the fresh Ended row.
        const endedKeys = new Set(nextEnded.map((d) => dropKey(d)));
        setLiveDrops((prev) =>
          mergeDropLists(
            prev.filter((d) => !endedKeys.has(dropKey(d))),
            nextLive.filter((d) => !endedKeys.has(dropKey(d)))
          )
        );
      } else {
        const endedKeysFresh = new Set(nextEnded.map((d) => dropKey(d)));
        setLiveDrops(nextLive.filter((d) => !endedKeysFresh.has(dropKey(d))));
        setLiveNextCursor(liveRes.truncated ? liveRes.nextCursor : null);
      }

      if (silent && (endedExpandedRef.current || loadMoreInFlightRef.current)) {
        setEndedDrops((prev) => mergeDropLists(prev, nextEnded));
      } else {
        setEndedDrops(nextEnded);
        setEndedNextCursor(endedRes.truncated ? endedRes.nextCursor : null);
      }

      setPaused(isPaused);
      setFailedCount(Math.max(liveRes.failedCount, endedRes.failedCount));
      setBlockTimestamp(snapTs);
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

  const handleLoadMore = useCallback(async () => {
    const tab = activeTab;
    const cursor = tab === "live" ? liveNextCursor : endedNextCursor;
    if (!cursor || loadMoreInFlightRef.current) return;

    const moreSeq = ++loadMoreSeqRef.current;
    const status = tab === "live" ? "notended" : "ended";
    loadMoreInFlightRef.current = true;
    setLoadingMore(true);
    setLoadMoreError(null);
    try {
      const res = await fetchDropsFast(status, { bypassMemo: true, maxPages: 5, cursor });
      if (!mountedRef.current || moreSeq !== loadMoreSeqRef.current) return;

      const moreDrops: DropSummary[] = [...res.raffles, ...res.slots];
      if (tab === "live") {
        liveExpandedRef.current = true;
        setLiveDrops((prev) => mergeDropLists(prev, moreDrops));
        setLiveNextCursor(res.truncated ? res.nextCursor : null);
      } else {
        endedExpandedRef.current = true;
        setEndedDrops((prev) => mergeDropLists(prev, moreDrops));
        setEndedNextCursor(res.truncated ? res.nextCursor : null);
      }
      if (res.paused) setPaused(true);
      if (res.blockTimestamp > 0) {
        setBlockTimestamp((prev) => (prev === null ? res.blockTimestamp : Math.max(prev, res.blockTimestamp)));
        setSnapshotLocalMs(Date.now());
      }
    } catch {
      if (mountedRef.current && moreSeq === loadMoreSeqRef.current) {
        setLoadMoreError("Couldn't load more drops right now — try again.");
      }
    } finally {
      loadMoreInFlightRef.current = false;
      if (mountedRef.current) {
        setLoadingMore(false);
      }
    }
  }, [activeTab, liveNextCursor, endedNextCursor]);

  useEffect(() => {
    mountedRef.current = true;
    load(false);
    const refreshIfIdle = () => {
      if (!inFlightRef.current && !loadMoreInFlightRef.current) {
        void load(true);
      }
    };
    const intervalId = window.setInterval(refreshIfIdle, 20_000);
    window.addEventListener("focus", refreshIfIdle);
    return () => {
      mountedRef.current = false;
      loadSeqRef.current += 1;
      loadMoreSeqRef.current += 1;
      inFlightRef.current = false;
      loadMoreInFlightRef.current = false;
      window.clearInterval(intervalId);
      window.removeEventListener("focus", refreshIfIdle);
    };
  }, [load]);

  const { liveList, endedList } = useMemo(() => {
    const liveByKey = new Map<string, DropSummary>();
    const endedByKey = new Map<string, DropSummary>();

    for (const d of liveDrops) {
      if (isEndedDrop(d, nowSec, paused)) {
        endedByKey.set(dropKey(d), d);
      } else {
        liveByKey.set(dropKey(d), d);
      }
    }
    for (const d of endedDrops) {
      const k = dropKey(d);
      if (isEndedDrop(d, nowSec, paused) && !liveByKey.has(k)) {
        endedByKey.set(k, d);
      }
    }

    const liveSorted = Array.from(liveByKey.values()).sort((a, b) => a.endTime - b.endTime);
    const endedSorted = Array.from(endedByKey.values()).sort(
      (a, b) => (b.id > a.id ? 1 : b.id < a.id ? -1 : a.kind.localeCompare(b.kind))
    );
    return { liveList: liveSorted, endedList: endedSorted };
  }, [liveDrops, endedDrops, nowSec, paused]);

  const counts = useMemo(
    () => ({ live: liveList.length, ended: endedList.length }),
    [liveList.length, endedList.length]
  );

  const filtered = activeTab === "live" ? liveList : endedList;
  const activeNextCursor = activeTab === "live" ? liveNextCursor : endedNextCursor;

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
                prizeAmount: d.prizeAmount,
                prizeToken: d.prizeToken,
                winnerCount: d.winnerCount,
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
            onClick={() => {
              setActiveTab(t.id);
              setLoadMoreError(null);
            }}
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
        <div style={{ display: "flex", flexDirection: "column", gap: 16 }}>
          <EmptyState
            message={
              activeTab === "live"
                ? counts.live === 0 && counts.ended === 0
                  ? "No raffles or spots yet — create the first one."
                  : "No live drops right now."
                : "No ended drops yet."
            }
          />
          {activeNextCursor && (
            <div style={{ display: "flex", flexDirection: "column", alignItems: "center", gap: 8 }}>
              <button
                type="button"
                className="btn"
                disabled={loadingMore}
                onClick={() => void handleLoadMore()}
              >
                {loadingMore ? "Loading more…" : "Show more"}
              </button>
              {loadMoreError && (
                <span className="muted" style={{ fontSize: 13 }}>
                  {loadMoreError}
                </span>
              )}
            </div>
          )}
        </div>
      ) : (
        <div style={{ display: "flex", flexDirection: "column", gap: 16 }}>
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
          {activeNextCursor && (
            <div style={{ display: "flex", flexDirection: "column", alignItems: "center", gap: 8 }}>
              <button
                type="button"
                className="btn"
                disabled={loadingMore}
                onClick={() => void handleLoadMore()}
              >
                {loadingMore ? "Loading more…" : "Show more"}
              </button>
              {loadMoreError && (
                <span className="muted" style={{ fontSize: 13 }}>
                  {loadMoreError}
                </span>
              )}
            </div>
          )}
        </div>
      )}
    </div>
  );
}
