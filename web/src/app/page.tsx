"use client";

import { useCallback, useEffect, useState } from "react";
import Link from "next/link";
import {
  fetchAllDrops,
  fetchRecentActivity,
  isRaffleOpenNow,
  type ActivityItem,
  type RaffleSummary,
  type SlotDropSummary,
} from "@/lib/chain";
import { fetchAndVerifyTerms } from "@/lib/terms";
import { displayHandle, formatSerial } from "@/lib/format";
import { explorerTxUrl } from "@/lib/config";
import { useNow } from "@/lib/useNow";
import { RaffleStub, SlotStub } from "@/components/TicketStub";
import { EmptyState, ErrorState, StubSkeleton } from "@/components/StateBlocks";

export default function LandingPage() {
  const nowSec = useNow(1000);
  const [raffles, setRaffles] = useState<RaffleSummary[]>([]);
  const [slots, setSlots] = useState<SlotDropSummary[]>([]);
  const [activity, setActivity] = useState<ActivityItem[]>([]);
  const [descriptions, setDescriptions] = useState<Record<string, string>>({});
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const [dropsRes, actRes] = await Promise.all([
        fetchAllDrops(),
        fetchRecentActivity(8),
      ]);
      setRaffles(dropsRes.raffles);
      setSlots(dropsRes.slots);
      setActivity(actRes);

      const hashes = new Set<string>();
      for (const r of dropsRes.raffles) hashes.add(r.termsHash);
      for (const s of dropsRes.slots) hashes.add(s.termsHash);

      const entries = await Promise.all(
        Array.from(hashes).map(async (h) => {
          const v = await fetchAndVerifyTerms(h as `0x${string}`);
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

  const newestOpenRaffle =
    raffles.find((r) => isRaffleOpenNow(r, nowSec)) ?? raffles[0] ?? null;

  const openSlots = slots.filter(
    (s) => !s.closed && nowSec < s.endTime && s.claimedCount < s.maxSlots
  );

  return (
    <div>
      {/* Hero */}
      <section style={{ display: "flex", flexDirection: "column", gap: 28 }}>
        <div style={{ maxWidth: "70ch" }}>
          <h1 className="display" style={{ fontSize: "clamp(52px, 8vw, 84px)" }}>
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

        {/* Hero live ticket stub */}
        <div>
          {loading ? (
            <StubSkeleton count={1} />
          ) : error ? (
            <ErrorState message={error} onRetry={load} />
          ) : newestOpenRaffle ? (
            <RaffleStub
              raffle={newestOpenRaffle}
              nowSec={nowSec}
              description={descriptions[newestOpenRaffle.termsHash]}
              href={`/raffle?id=${newestOpenRaffle.id}`}
              heroMotion
            />
          ) : (
            <EmptyState />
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
              Each soulbound Agent ID wallet enters once via the <code className="mono">baw</code>{" "}
              CLI and pays its own gas.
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
          <div className="rack">
            {openSlots.slice(0, 2).map((s) => (
              <SlotStub
                key={s.id}
                slot={s}
                nowSec={nowSec}
                description={descriptions[s.termsHash]}
                href={`/slot?id=${s.id}`}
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
        ) : activity.length === 0 ? (
          <div className="panel muted" style={{ fontSize: 14 }}>
            No on-chain activity recorded yet.
          </div>
        ) : (
          <div className="panel" style={{ padding: "8px 20px" }}>
            <ul className="data-list">
              {activity.map((item) => {
                const dropHref =
                  item.kind === "slot-claim"
                    ? `/slot?id=${item.dropId}`
                    : `/raffle?id=${item.dropId}`;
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
                      <span>{item.detail}</span>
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
