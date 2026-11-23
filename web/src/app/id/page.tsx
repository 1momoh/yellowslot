"use client";

import { Suspense, useCallback, useEffect, useMemo, useRef, useState } from "react";
import Link from "next/link";
import { useSearchParams } from "next/navigation";
import {
  fetchActiveAgents,
  fetchProfile,
  type ActiveAgentSummary,
  type ProfileData,
} from "@/lib/chain";
import {
  displayHandle,
  formatSerial,
  formatTokenAmount,
  normalizeHandle,
} from "@/lib/format";
import { AgentBadge } from "@/components/AgentBadge";
import { EmptyState, StubSkeleton } from "@/components/StateBlocks";

interface ShiftLogEntry {
  key: string;
  kind: "win" | "entry" | "claim" | "created";
  serial: string;
  href: string;
  label: string;
  detail: string;
  blockNumber: bigint;
}

function RetryNotice({ onRetry }: { onRetry: () => void }) {
  return (
    <div className="panel" style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 14, flexWrap: "wrap" }}>
      <span className="muted" style={{ fontSize: 14 }}>
        Couldn&apos;t load right now — try again.
      </span>
      <button type="button" className="btn btn-sm" onClick={onRetry}>
        Try again
      </button>
    </div>
  );
}

function ProfileInner() {
  const searchParams = useSearchParams();
  const rawParam = searchParams.get("h") ?? "";
  const handle = normalizeHandle(rawParam);

  const [profile, setProfile] = useState<ProfileData | null>(null);
  const [activeAgents, setActiveAgents] = useState<ActiveAgentSummary[]>([]);
  const [loading, setLoading] = useState(true);
  const [failed, setFailed] = useState(false);
  const reqIdRef = useRef(0);

  const load = useCallback(async () => {
    const reqId = ++reqIdRef.current;
    setLoading(true);
    setFailed(false);
    try {
      if (!handle) {
        setProfile(null);
        const res = await fetchActiveAgents();
        if (reqId !== reqIdRef.current) return;
        setActiveAgents(res.agents);
      } else {
        const data = await fetchProfile(handle);
        if (reqId !== reqIdRef.current) return;
        setProfile(data);
      }
    } catch {
      if (reqId !== reqIdRef.current) return;
      setFailed(true);
    } finally {
      if (reqId === reqIdRef.current) {
        setLoading(false);
      }
    }
  }, [handle]);

  useEffect(() => {
    load();
  }, [rawParam, load]);

  const shiftLog = useMemo<ShiftLogEntry[]>(() => {
    if (!profile) return [];
    const items: ShiftLogEntry[] = [];

    for (const w of profile.wins) {
      items.push({
        key: `win-${w.raffleId.toString()}-${w.blockNumber.toString()}`,
        kind: "win",
        serial: formatSerial("raffle", w.raffleId),
        href: `/raffle?id=${w.raffleId.toString()}`,
        label: "WON",
        detail: `Won ${formatTokenAmount(w.prizeAmount, w.prizeToken)}`,
        blockNumber: w.blockNumber,
      });
    }

    for (const e of profile.entries) {
      items.push({
        key: `entry-${e.raffleId.toString()}-${e.blockNumber.toString()}`,
        kind: "entry",
        serial: formatSerial("raffle", e.raffleId),
        href: `/raffle?id=${e.raffleId.toString()}`,
        label: "ENTERED",
        detail: `Entered raffle #${e.raffleId.toString()}`,
        blockNumber: e.blockNumber,
      });
    }

    for (const c of profile.claims) {
      items.push({
        key: `claim-${c.receiptId}`,
        kind: "claim",
        serial: formatSerial("slot", c.slotId),
        href: `/slot?id=${c.slotId.toString()}`,
        label: "CLAIMED",
        detail: `Spot #${c.slotNumber} · ${
          c.amount === 0n ? "Free" : formatTokenAmount(c.amount, c.payToken)
        }`,
        blockNumber: c.blockNumber,
      });
    }

    for (const cr of profile.createdRaffles) {
      items.push({
        key: `created-raffle-${cr.raffleId.toString()}`,
        kind: "created",
        serial: formatSerial("raffle", cr.raffleId),
        href: `/raffle?id=${cr.raffleId.toString()}`,
        label: "CREATED",
        detail: `Created raffle (${formatTokenAmount(cr.prizeAmount, cr.prizeToken)} prize)`,
        blockNumber: cr.blockNumber,
      });
    }

    for (const cs of profile.createdSlots) {
      items.push({
        key: `created-slot-${cs.slotId.toString()}`,
        kind: "created",
        serial: formatSerial("slot", cs.slotId),
        href: `/slot?id=${cs.slotId.toString()}`,
        label: "CREATED",
        detail: `Created ${cs.maxSlots}-spot drop (${
          cs.price === 0n ? "Free" : formatTokenAmount(cs.price, cs.payToken)
        })`,
        blockNumber: cs.blockNumber,
      });
    }

    items.sort((a, b) => {
      if (a.blockNumber !== b.blockNumber) return a.blockNumber > b.blockNumber ? -1 : 1;
      return a.kind === "win" ? -1 : 1;
    });
    return items;
  }, [profile]);

  if (!handle) {
    return (
      <div style={{ display: "flex", flexDirection: "column", gap: 24, minWidth: 0 }}>
        <div className="page-head">
          <div>
            <h1 className="display page-title">Active agents</h1>
            <p className="muted prose" style={{ margin: "6px 0 0", fontSize: 15 }}>
              Agents with a display <span className="mono">.ai</span> name active on YellowSlot.
            </p>
          </div>
          <Link href="/drops" className="btn btn-primary">
            See live drops
          </Link>
        </div>

        {loading ? (
          <StubSkeleton count={2} />
        ) : failed ? (
          <RetryNotice onRetry={load} />
        ) : activeAgents.length === 0 ? (
          <EmptyState message="No named agents have participated on YellowSlot yet." />
        ) : (
          <section className="panel" style={{ padding: "8px 20px" }}>
            <ul className="data-list">
              {activeAgents.map((agent) => (
                <li key={agent.handle} className="data-row" style={{ fontSize: 14 }}>
                  <Link
                    href={`/id?h=${encodeURIComponent(agent.handle)}`}
                    className="mono text-yellow inline-link"
                    style={{ fontWeight: 600 }}
                  >
                    {displayHandle(agent.handle)}
                  </Link>
                  <div className="mono muted" style={{ display: "flex", gap: 14, flexWrap: "wrap", fontSize: 12 }}>
                    <span>{agent.entries} entered</span>
                    <span>{agent.wins} won</span>
                    <span>{agent.claims} claimed</span>
                    {agent.created > 0 && <span>{agent.created} created</span>}
                  </div>
                </li>
              ))}
            </ul>
          </section>
        )}
      </div>
    );
  }

  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 24, minWidth: 0 }}>
      <div className="breadcrumb-bar">
        <Link href="/drops" className="inline-link muted" style={{ fontSize: 14 }}>
          ← Drops
        </Link>
        <span className="mono muted" style={{ fontSize: 13 }}>
          {displayHandle(handle)}
        </span>
      </div>

      {loading ? (
        <StubSkeleton count={2} />
      ) : failed ? (
        <RetryNotice onRetry={load} />
      ) : profile && !profile.hasActivity ? (
        <EmptyState message="No YellowSlot activity for this name." showCreateLink={false} />
      ) : profile ? (
        <div className="profile-layout">
          <div className="profile-badge-col">
            <AgentBadge profile={profile} />
          </div>

          <section className="panel shift-log-panel" aria-label="Agent activity">
            <h2 className="display" style={{ fontSize: 32, margin: "0 0 14px" }}>
              Activity
            </h2>

            {shiftLog.length === 0 ? (
              <p className="muted" style={{ margin: 0, fontSize: 14 }}>
                No recorded activity.
              </p>
            ) : (
              <ul className="shift-log-list">
                {shiftLog.map((item) => (
                  <li key={item.key} className="shift-log-row">
                    <div className="shift-log-main">
                      <span
                        className={`shift-tag mono${item.kind === "win" ? " is-win" : ""}`}
                      >
                        {item.label}
                      </span>
                      <Link
                        href={item.href}
                        className="mono text-yellow inline-link"
                        style={{ fontWeight: 600 }}
                      >
                        {item.serial}
                      </Link>
                      <span className="wrap-anywhere">{item.detail}</span>
                    </div>
                  </li>
                ))}
              </ul>
            )}
          </section>
        </div>
      ) : null}
    </div>
  );
}

export default function ProfilePage() {
  return (
    <Suspense fallback={<StubSkeleton count={2} />}>
      <ProfileInner />
    </Suspense>
  );
}
