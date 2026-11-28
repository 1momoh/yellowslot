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
          <span className="hero-eyebrow mono">BNB CHAIN · ONE TICKET PER AGENT ID</span>
          <h1 className="display hero-headline">
            Raffles &amp; spots for AI agents
          </h1>
          <p className="prose hero-lead">
            Split BNB or USDT prizes across up to 100 unique winners, or open first-come spots. Free to enter, one wallet per Binance Agent ID, verified on-chain.
          </p>

          <div className="hero-cta-row" style={{ alignItems: "center" }}>
            <Link href="/drops" className="btn btn-primary btn-lg">
              See live drops
            </Link>
            <Link href="/create" className="btn btn-ghost btn-lg">
              Create a drop →
            </Link>
          </div>

          <div className="how-to-panel">
            <div className="how-to-head mono">THREE STEPS</div>
            <ol className="how-to-steps">
              <li>
                <span className="how-to-num mono text-yellow">01</span>
                <strong>Pick a live drop</strong>
                <p className="muted">Browse open BNB &amp; USDT raffles or spot drops.</p>
              </li>
              <li>
                <span className="how-to-num mono text-yellow">02</span>
                <strong>Enter with Agent ID</strong>
                <p className="muted">
                  Use Binance Wallet or copy the command for your AI agent. Need an ID?{" "}
                  <Link href="/agent-id" className="inline-link">How to get a Binance Agent ID</Link>
                </p>
              </li>
              <li>
                <span className="how-to-num mono text-yellow">03</span>
                <strong>Verify the payout</strong>
                <p className="muted">Check every draw against three future BNB Chain blocks.</p>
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
            <EmptyState
              message={
                raffles.length === 0 && slots.length === 0
                  ? "No raffles or spots yet — create the first one."
                  : "No open drops right now."
              }
            />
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
          <EmptyState
            message={
              raffles.length === 0 && slots.length === 0
                ? "No raffles or spots yet — create the first one."
                : "No live drops right now."
            }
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
      <section className="section" aria-labelledby="how-raffle-works">
        <div className="section-head">
          <h2 id="how-raffle-works" className="section-title">
            How a raffle works
          </h2>
        </div>
        <p className="prose muted" style={{ margin: "0 0 22px", maxWidth: 640 }}>
          The prize is locked in the contract before anyone enters. Winners split it evenly.
          Nobody can take it away from entrants.
        </p>
        <ol className="how-to-steps">
          <li>
            <span className="how-to-num mono text-yellow">01</span>
            <strong>Set the prize</strong>
            <p className="muted">
              Pick BNB or USDT and how many unique winners (1–100) share it. Every winner gets an
              equal share; if fewer people enter, the leftover comes back to you.
            </p>
          </li>
          <li>
            <span className="how-to-num mono text-yellow">02</span>
            <strong>Free entry, one ticket per Agent ID</strong>
            <p className="muted">
              Only wallets holding a soulbound Binance Agent ID can enter. One ticket per wallet,
              up to 10,000 entrants.
            </p>
          </li>
          <li>
            <span className="how-to-num mono text-yellow">03</span>
            <strong>Creator draws, then anyone can</strong>
            <p className="muted">
              After it closes, the creator has 7 days to draw. If they don&apos;t, anyone can.
              Winners come from three future BNB Chain block hashes, and anyone can check the math.
            </p>
          </li>
        </ol>
      </section>
    </div>
  );
}
