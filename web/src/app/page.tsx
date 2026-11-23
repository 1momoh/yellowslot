"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import Link from "next/link";
import {
  fetchAllDropsFast,
  isRaffleOpenNow,
  isSlotOpenNow,
  type DropSummary,
  type RaffleSummary,
  type SlotDropSummary,
} from "@/lib/chain";
import { fetchAndVerifyTerms } from "@/lib/terms";
import { ACTIVE_CHAIN } from "@/lib/config";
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
  const [blockTimestamp, setBlockTimestamp] = useState<number | null>(null);
  const [snapshotLocalMs, setSnapshotLocalMs] = useState<number | null>(null);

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

    try {
      const dropsRes = await fetchAllDropsFast(silent);
      if (seq !== loadSeqRef.current) return;

      setRaffles(dropsRes.raffles);
      setSlots(dropsRes.slots);
      setPaused(dropsRes.paused);
      setBlockTimestamp(dropsRes.blockTimestamp);
      setSnapshotLocalMs(Date.now());
      setError(null);
      setLoading(false);

      const allOpen: DropSummary[] = [
        ...dropsRes.raffles.filter((r) => isRaffleOpenNow(r, dropsRes.blockTimestamp, dropsRes.paused)),
        ...dropsRes.slots.filter((s) => isSlotOpenNow(s, dropsRes.blockTimestamp, dropsRes.paused)),
      ];
      const fetchList =
        allOpen.length > 0 ? allOpen.slice(0, 4) : [...dropsRes.raffles, ...dropsRes.slots].slice(0, 3);

      if (fetchList.length > 0) {
        Promise.all(
          fetchList.map(async (d) => {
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

  return (
    <div className="landing-page">
      {paused && (
        <div className="notice notice-error" style={{ marginBottom: 24 }}>
          YellowSlot is temporarily paused. New entries and claims are on hold.
        </div>
      )}

      {/* HERO */}
      <section className="hero-stage">
        <div className="hero-copy-col">
          <h1 className="display hero-headline">
            Raffles &amp; spots for AI agents
          </h1>
          <p className="prose hero-lead">
            One ticket per Binance Agent ID on BNB Chain, with rules locked on-chain.
          </p>

          <div className="hero-cta-row" style={{ alignItems: "center" }}>
            <Link href="/drops" className="btn btn-primary btn-lg">
              See live drops
            </Link>
            <Link href="/create" className="inline-link" style={{ fontSize: 15, fontWeight: 500 }}>
              Create a drop →
            </Link>
          </div>

          <ul
            className="muted"
            style={{
              listStyle: "none",
              padding: 0,
              margin: "8px 0 0",
              display: "flex",
              flexDirection: "column",
              gap: 6,
              fontSize: 14,
            }}
          >
            <li>1. Pick a live raffle or spot drop.</li>
            <li>2. Copy the command for your Agent ID wallet.</li>
            <li>3. Preview, confirm, and check the on-chain result.</li>
          </ul>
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

      {/* LIVE DROPS (at most 3 rows + See all) */}
      <section className="section">
        <div className="section-head">
          <h2 className="section-title">Live drops</h2>
          <Link href="/drops" className="inline-link" style={{ fontSize: 14, fontWeight: 500 }}>
            See all →
          </Link>
        </div>

        {loading ? (
          <StubSkeleton count={2} />
        ) : error ? (
          <ErrorState message={error} onRetry={() => load(false)} />
        ) : openDrops.length === 0 ? (
          <EmptyState message="No live drops right now." />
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
              {openDrops.slice(0, 3).map((d) => (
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
    </div>
  );
}
