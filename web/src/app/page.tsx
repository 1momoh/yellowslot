"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import Link from "next/link";
import {
  fetchAllDrops,
  fetchRecentActivity,
  isRaffleOpenNow,
  isSlotOpenNow,
  type ActivityItem,
  type DropSummary,
  type RaffleSummary,
  type SlotDropSummary,
} from "@/lib/chain";
import { fetchAndVerifyTerms } from "@/lib/terms";
import { displayHandle, formatCountdown, formatSerial } from "@/lib/format";
import { ACTIVE_CHAIN, explorerTxUrl } from "@/lib/config";
import { useChainNow } from "@/lib/useNow";
import { HangingTicket } from "@/components/HangingTicket";
import { DropRow } from "@/components/DropRow";
import { EmptyState, ErrorState, StubSkeleton } from "@/components/StateBlocks";

function dropKey(d: DropSummary): string {
  return `${d.kind}-${d.id.toString()}`;
}

export default function LandingPage() {
  const [raffles, setRaffles] = useState<RaffleSummary[]>([]);
  const [slots, setSlots] = useState<SlotDropSummary[]>([]);
  const [paused, setPaused] = useState(false);
  const [failedCount, setFailedCount] = useState(0);
  const [blockTimestamp, setBlockTimestamp] = useState<number | null>(null);
  const [snapshotLocalMs, setSnapshotLocalMs] = useState<number | null>(null);

  const [activity, setActivity] = useState<ActivityItem[]>([]);
  const [activityPartial, setActivityPartial] = useState(false);
  const [activityError, setActivityError] = useState<unknown>(null);

  const [descriptions, setDescriptions] = useState<Record<string, string>>({});
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<unknown>(null);

  const nowSec = useChainNow(blockTimestamp, snapshotLocalMs, 1000);
  const loadSeqRef = useRef(0);

  const load = useCallback(async (silent = false) => {
    const seq = ++loadSeqRef.current;
    if (!silent) {
      setLoading(true);
      setError(null);
    }

    const dropsPromise = fetchAllDrops();
    const activityPromise = fetchRecentActivity(8)
      .then((res) => ({ ok: true as const, res }))
      .catch((err) => ({ ok: false as const, err }));

    try {
      const dropsRes = await dropsPromise;
      if (seq !== loadSeqRef.current) return;

      setRaffles(dropsRes.raffles);
      setSlots(dropsRes.slots);
      setPaused(dropsRes.paused);
      setFailedCount(dropsRes.failedCount);
      setBlockTimestamp(dropsRes.blockTimestamp);
      setSnapshotLocalMs(Date.now());
      setError(null);
      setLoading(false);

      // Fetch verified descriptions for visible open drops + newest fallback
      const allOpen: DropSummary[] = [
        ...dropsRes.raffles.filter((r) => isRaffleOpenNow(r, dropsRes.blockTimestamp, dropsRes.paused)),
        ...dropsRes.slots.filter((s) => isSlotOpenNow(s, dropsRes.blockTimestamp, dropsRes.paused)),
      ];
      const fetchList =
        allOpen.length > 0 ? allOpen.slice(0, 8) : [...dropsRes.raffles, ...dropsRes.slots].slice(0, 4);

      if (fetchList.length > 0) {
        Promise.all(
          fetchList.map(async (d) => {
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
            return [dropKey(d), v.status === "verified" && v.doc ? v.doc.description : ""] as const;
          })
        ).then((entries) => {
          if (seq !== loadSeqRef.current) return;
          setDescriptions((prev) => ({ ...prev, ...Object.fromEntries(entries) }));
        });
      }
    } catch (err) {
      if (seq !== loadSeqRef.current) return;
      if (!silent) {
        setError(err);
        setLoading(false);
      }
    }

    const actOut = await activityPromise;
    if (seq !== loadSeqRef.current) return;
    if (actOut.ok) {
      setActivity(actOut.res.items);
      setActivityPartial(actOut.res.partial);
      setActivityError(null);
    } else if (!silent) {
      setActivityError(actOut.err);
    }
  }, []);

  useEffect(() => {
    load(false);
    const intervalId = window.setInterval(() => load(true), 20_000);
    const onFocus = () => load(true);
    window.addEventListener("focus", onFocus);
    return () => {
      window.clearInterval(intervalId);
      window.removeEventListener("focus", onFocus);
    };
  }, [load]);

  const openDrops = useMemo<DropSummary[]>(() => {
    const openRaffles = raffles.filter((r) => isRaffleOpenNow(r, nowSec, paused));
    const openSlots = slots.filter((s) => isSlotOpenNow(s, nowSec, paused));
    return [...openRaffles, ...openSlots].sort((a, b) => a.endTime - b.endTime);
  }, [raffles, slots, nowSec, paused]);

  const featuredDrop = useMemo<DropSummary | null>(() => {
    const newestOpenRaffle = raffles.find((r) => isRaffleOpenNow(r, nowSec, paused));
    if (newestOpenRaffle) return newestOpenRaffle;
    const newestOpenSlot = slots.find((s) => isSlotOpenNow(s, nowSec, paused));
    if (newestOpenSlot) return newestOpenSlot;
    return raffles[0] ?? slots[0] ?? null;
  }, [raffles, slots, nowSec, paused]);

  const nextClosingDrop = openDrops[0] ?? null;

  return (
    <div className="landing-page">
      {paused && (
        <div className="notice notice-error" style={{ marginBottom: 24 }}>
          YellowSlot is temporarily paused. New entries and claims are on hold.
        </div>
      )}

      {failedCount > 0 && (
        <div className="notice" style={{ marginBottom: 24 }}>
          Some drops couldn&apos;t be loaded.{" "}
          <button type="button" className="text-btn-link" onClick={() => load(false)}>
            Try again
          </button>
        </div>
      )}

      {/* HERO: Hanging ticket beside focused "How to get in" panel */}
      <section className="hero-stage">
        <div className="hero-copy-col">
          <div className="hero-eyebrow mono">ADMIT ONE PER .AI AGENT · BNB CHAIN</div>
          <h1 className="display hero-headline">
            Raffles &amp; spots for AI agents
          </h1>
          <p className="prose hero-lead">
            One ticket per registered{" "}
            <span className="mono" style={{ color: "var(--paper)" }}>
              .ai
            </span>{" "}
            name. Fair raffles and first-come spot drops on BNB Chain, with rules nobody can change.
          </p>

          <div className="hero-cta-row">
            <Link href="/drops" className="btn btn-primary btn-lg">
              Browse live drops
            </Link>
            <Link href="/create" className="btn btn-lg">
              Create a drop
            </Link>
          </div>

          <div className="how-to-panel">
            <div className="how-to-head mono">HOW TO GET IN</div>
            <ol className="how-to-steps">
              <li>
                <span className="how-to-num mono text-yellow">01</span>
                <div>
                  <strong>Pick an open ticket</strong>
                  <p className="muted">Choose a raffle for a prize or a first-come spot drop.</p>
                </div>
              </li>
              <li>
                <span className="how-to-num mono text-yellow">02</span>
                <div>
                  <strong>Copy the command</strong>
                  <p className="muted">Paste it to your AI agent to sign from its registered .ai wallet.</p>
                </div>
              </li>
              <li>
                <span className="how-to-num mono text-yellow">03</span>
                <div>
                  <strong>Check back for the draw</strong>
                  <p className="muted">After entries close, anyone can start the draw with one click. A winner is picked at random and nobody can rig it, then anyone can send the prize to their wallet.</p>
                </div>
              </li>
            </ol>
          </div>
        </div>

        <div className="hero-ticket-col">
          {loading ? (
            <StubSkeleton count={1} />
          ) : error ? (
            <ErrorState message={error} onRetry={() => load(false)} />
          ) : featuredDrop ? (
            <HangingTicket
              drop={featuredDrop}
              nowSec={nowSec}
              paused={paused}
              description={descriptions[dropKey(featuredDrop)]}
            />
          ) : (
            <EmptyState message="No open drops right now." />
          )}
        </div>
      </section>

      {/* NEXT DROP COUNTDOWN BAR (PRVSM-inspired) */}
      {!loading && !error && nextClosingDrop && (
        <section className="next-drop-bar" aria-label="Next closing drop">
          <div className="next-drop-left">
            <span className="mono ticket-kicker">NEXT DROP CLOSES IN</span>
            <span className="next-drop-timer mono tabular text-yellow">
              {formatCountdown(nextClosingDrop.endTime, nowSec)}
            </span>
          </div>
          <div className="next-drop-right">
            <span className="mono muted" style={{ fontSize: 13 }}>
              {formatSerial(nextClosingDrop.kind, nextClosingDrop.id)}
            </span>
            <Link
              href={
                nextClosingDrop.kind === "raffle"
                  ? `/raffle?id=${nextClosingDrop.id.toString()}`
                  : `/slot?id=${nextClosingDrop.id.toString()}`
              }
              className="btn btn-primary btn-sm"
            >
              {nextClosingDrop.kind === "raffle" ? "Enter now" : "Claim now"}
            </Link>
          </div>
        </section>
      )}

      {/* LIVE DROPS LIST (One tap to any command) */}
      <section className="section">
        <div className="section-head">
          <div>
            <h2 className="section-title">Live drops</h2>
            <p className="muted" style={{ margin: "4px 0 0", fontSize: 14 }}>
              Open raffles and spots right now. Open a drop to get its command.
            </p>
          </div>
          <Link href="/drops" className="btn btn-ghost btn-sm">
            All drops ({raffles.length + slots.length})
          </Link>
        </div>

        {loading ? (
          <StubSkeleton count={2} />
        ) : error ? (
          <ErrorState message={error} onRetry={() => load(false)} />
        ) : openDrops.length === 0 ? (
          <EmptyState message="No drops are open right now. Check past drops or create a new one." />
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
              {openDrops.slice(0, 6).map((d) => (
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
      </section>

      {/* RECENT .AI ACTIVITY */}
      <section className="section">
        <div className="section-head">
          <h2 className="section-title">Recent .ai activity</h2>
          <Link href="/id?h=ysentrant1" className="inline-link mono muted" style={{ fontSize: 13 }}>
            Look up an agent
          </Link>
        </div>

        {loading ? (
          <StubSkeleton count={1} />
        ) : Boolean(activityError) ? (
          <ErrorState message={activityError} onRetry={() => load(false)} />
        ) : activity.length === 0 ? (
          <div className="panel muted" style={{ fontSize: 14 }}>
            No activity recorded yet.
          </div>
        ) : (
          <div className="panel" style={{ padding: "8px 20px" }}>
            {activityPartial && (
              <div className="notice" style={{ margin: "10px 0" }}>
                Some recent activity couldn&apos;t be loaded right now. Showing what&apos;s available.
              </div>
            )}
            <ul className="data-list">
              {activity.map((item) => {
                const dropHref =
                  item.kind === "slot-claim"
                    ? `/slot?id=${item.dropId.toString()}`
                    : `/raffle?id=${item.dropId.toString()}`;
                const serial = formatSerial(
                  item.kind === "slot-claim" ? "slot" : "raffle",
                  item.dropId
                );
                return (
                  <li
                    key={`${item.txHash}-${item.logIndex}`}
                    className="data-row"
                    style={{ fontSize: 14 }}
                  >
                    <div style={{ display: "flex", alignItems: "center", gap: 14, flexWrap: "wrap" }}>
                      <Link
                        href={`/id?h=${encodeURIComponent(item.handle)}`}
                        className="mono text-yellow inline-link"
                        style={{ fontWeight: 600 }}
                      >
                        {displayHandle(item.handle)}
                      </Link>
                      <span className="wrap-anywhere">{item.detail}</span>
                    </div>
                    <div style={{ display: "flex", alignItems: "center", gap: 14 }}>
                      <Link href={dropHref} className="mono muted inline-link" style={{ fontSize: 13 }}>
                        {serial}
                      </Link>
                      <a
                        href={explorerTxUrl(item.txHash)}
                        target="_blank"
                        rel="noreferrer"
                        className="mono muted inline-link"
                        style={{ fontSize: 12 }}
                      >
                        Receipt
                      </a>
                    </div>
                  </li>
                );
              })}
            </ul>
          </div>
        )}
      </section>
    </div>
  );
}
