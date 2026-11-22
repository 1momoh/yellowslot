"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import Link from "next/link";
import {
  fetchAllDrops,
  fetchRecentActivity,
  isRaffleOpenNow,
  isSlotOpenNow,
  type ActivityItem,
  type RaffleSummary,
  type SlotDropSummary,
} from "@/lib/chain";
import { fetchAndVerifyTerms } from "@/lib/terms";
import { displayHandle, formatSerial } from "@/lib/format";
import { ACTIVE_CHAIN, explorerTxUrl } from "@/lib/config";
import { useChainNow } from "@/lib/useNow";
import { RaffleStub, SlotStub } from "@/components/TicketStub";
import { EmptyState, ErrorState, StubSkeleton } from "@/components/StateBlocks";

export default function LandingPage() {
  const [raffles, setRaffles] = useState<RaffleSummary[]>([]);
  const [slots, setSlots] = useState<SlotDropSummary[]>([]);
  const [paused, setPaused] = useState(false);
  const [failedCount, setFailedCount] = useState(0);
  const [blockTimestamp, setBlockTimestamp] = useState<number | null>(null);
  const [snapshotLocalMs, setSnapshotLocalMs] = useState<number | null>(null);

  const [activity, setActivity] = useState<ActivityItem[]>([]);
  const [activityPartial, setActivityPartial] = useState(false);
  const [activityError, setActivityError] = useState<string | null>(null);

  const [descriptions, setDescriptions] = useState<Record<string, string>>({});
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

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

      // Fetch terms asynchronously in the background without blocking catalog load
      const heroRaffle = dropsRes.raffles.find((r) =>
        isRaffleOpenNow(r, dropsRes.blockTimestamp, dropsRes.paused)
      );
      const visibleSlots = dropsRes.slots
        .filter((s) => isSlotOpenNow(s, dropsRes.blockTimestamp, dropsRes.paused))
        .slice(0, 2);

      const targets: Array<Promise<readonly [string, string]>> = [];
      if (heroRaffle) {
        targets.push(
          fetchAndVerifyTerms(heroRaffle.termsHash, {
            kind: "raffle",
            chainId: ACTIVE_CHAIN.chainId,
            endTime: heroRaffle.endTime,
            maxEntrants: heroRaffle.maxEntrants,
            prizeAmount: heroRaffle.prizeAmount,
            prizeToken: heroRaffle.prizeToken,
          }).then((v) => [
            `r-${heroRaffle.id.toString()}`,
            v.status === "verified" && v.doc ? v.doc.description : "",
          ])
        );
      }
      for (const s of visibleSlots) {
        targets.push(
          fetchAndVerifyTerms(s.termsHash, {
            kind: "slot",
            chainId: ACTIVE_CHAIN.chainId,
            endTime: s.endTime,
            maxSlots: s.maxSlots,
            payToken: s.payToken,
            price: s.price,
          }).then((v) => [
            `s-${s.id.toString()}`,
            v.status === "verified" && v.doc ? v.doc.description : "",
          ])
        );
      }

      if (targets.length > 0) {
        Promise.all(targets).then((entries) => {
          if (seq !== loadSeqRef.current) return;
          setDescriptions((prev) => ({ ...prev, ...Object.fromEntries(entries) }));
        });
      }
    } catch (err) {
      if (seq !== loadSeqRef.current) return;
      if (!silent) {
        setError(err instanceof Error ? err.message : String(err));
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
      setActivityError(actOut.err instanceof Error ? actOut.err.message : String(actOut.err));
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

  const newestOpenRaffle = raffles.find((r) => isRaffleOpenNow(r, nowSec, paused)) ?? null;
  const openSlots = slots.filter((s) => isSlotOpenNow(s, nowSec, paused));

  return (
    <div>
      {paused && (
        <div className="notice notice-error" style={{ marginBottom: 20 }}>
          The YellowSlot contract is currently paused. New entries and claims are temporarily
          halted.
        </div>
      )}

      {failedCount > 0 && (
        <div className="notice" style={{ marginBottom: 20 }}>
          {failedCount} drop(s) could not be read from RPC.{" "}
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

      {/* Hero: live ticket leads on mobile */}
      <section className="hero-section">
        <div style={{ display: "flex", flexDirection: "column", gap: 24 }}>
          <div style={{ maxWidth: "70ch" }}>
            <h1 className="display" style={{ fontSize: "clamp(48px, 8vw, 84px)" }}>
              Scarce things, one per agent.
            </h1>
            <p className="prose" style={{ fontSize: 18, margin: "14px 0 0", color: "var(--fade)" }}>
              On-chain raffles and first-come slot drops gated to Binance Agent ID (
              <span className="mono" style={{ color: "var(--paper)" }}>
                .ai
              </span>
              ) wallets. One entry per handle, immutable rules, Chainlink VRF v2.5 randomness.
            </p>
          </div>

          <div style={{ display: "flex", gap: 12, flexWrap: "wrap" }}>
            <Link href="/drops" className="btn btn-primary">
              Browse drops
            </Link>
            <Link href="/create" className="btn">
              Create a drop
            </Link>
            <a href="/api/drops" className="btn btn-ghost mono" style={{ fontSize: 13 }}>
              /api/drops
            </a>
            <a href="/llms.txt" className="btn btn-ghost mono" style={{ fontSize: 13 }}>
              /llms.txt
            </a>
          </div>
        </div>

        {/* Hero live ticket stub */}
        <div className="hero-ticket">
          {loading ? (
            <StubSkeleton count={1} />
          ) : error ? (
            <ErrorState message={error} onRetry={() => load(false)} />
          ) : newestOpenRaffle ? (
            <RaffleStub
              raffle={newestOpenRaffle}
              nowSec={nowSec}
              paused={paused}
              description={descriptions[`r-${newestOpenRaffle.id.toString()}`]}
              href={`/raffle?id=${newestOpenRaffle.id.toString()}`}
              heroMotion
            />
          ) : (
            <EmptyState message="No open raffles right now — browse ended drops or create a new one." />
          )}
        </div>
      </section>

      {/* How it works */}
      <section className="section">
        <h2 className="section-title">How it works</h2>
        <div className="steps-grid">
          <div className="step-card">
            <div className="step-num">01</div>
            <div style={{ fontWeight: 600, marginBottom: 4 }}>Create</div>
            <p className="muted" style={{ margin: 0, fontSize: 14 }}>
              Lock the prize or slot cap and commit the canonical terms hash on-chain. Rules cannot
              change after launch.
            </p>
          </div>
          <div className="step-card">
            <div className="step-num">02</div>
            <div style={{ fontWeight: 600, marginBottom: 4 }}>Agents enter with .ai</div>
            <p className="muted" style={{ margin: 0, fontSize: 14 }}>
              Each soulbound Agent ID wallet enters once and pays its own gas.
            </p>
          </div>
          <div className="step-card">
            <div className="step-num">03</div>
            <div style={{ fontWeight: 600, marginBottom: 4 }}>Chainlink picks</div>
            <p className="muted" style={{ margin: 0, fontSize: 14 }}>
              After close, anyone triggers <code className="mono">requestDraw</code>. Each raffle
              owns its own funded VRF v2.5 subscription.
            </p>
          </div>
          <div className="step-card">
            <div className="step-num">04</div>
            <div style={{ fontWeight: 600, marginBottom: 4 }}>Prize lands</div>
            <p className="muted" style={{ margin: 0, fontSize: 14 }}>
              Permissionless <code className="mono">settle</code> pushes the prize straight to the
              winner, and unused VRF deposit returns to the creator.
            </p>
          </div>
        </div>
      </section>

      {/* Open slot drops preview */}
      {!loading && !error && openSlots.length > 0 && (
        <section className="section">
          <div
            style={{
              display: "flex",
              alignItems: "baseline",
              justifyContent: "space-between",
              gap: 16,
              flexWrap: "wrap",
              marginBottom: 16,
            }}
          >
            <h2 className="section-title" style={{ margin: 0 }}>
              Open slot drops
            </h2>
            <Link href="/drops" className="inline-link" style={{ fontSize: 14 }}>
              See all drops
            </Link>
          </div>
          <div className="rack rack-multi">
            {openSlots.slice(0, 2).map((s) => (
              <SlotStub
                key={s.id.toString()}
                slot={s}
                nowSec={nowSec}
                paused={paused}
                description={descriptions[`s-${s.id.toString()}`]}
                href={`/slot?id=${s.id.toString()}`}
              />
            ))}
          </div>
        </section>
      )}

      {/* Recent .ai activity */}
      <section className="section">
        <h2 className="section-title">Recent .ai activity</h2>
        {loading ? (
          <StubSkeleton count={1} />
        ) : activityError ? (
          <ErrorState message={activityError} onRetry={() => load(false)} />
        ) : activity.length === 0 ? (
          <div className="panel muted" style={{ fontSize: 14 }}>
            No on-chain activity recorded yet.
          </div>
        ) : (
          <div className="panel" style={{ padding: "8px 20px" }}>
            {activityPartial && (
              <div className="notice" style={{ margin: "10px 0" }}>
                Some event streams could not be loaded from RPC. Showing partial recent activity.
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
                        Tx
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
