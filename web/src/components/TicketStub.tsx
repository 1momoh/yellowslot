"use client";

import Link from "next/link";
import {
  getRaffleAvailability,
  getSlotAvailability,
  type RaffleSummary,
  type SlotDropSummary,
} from "@/lib/chain";
import {
  formatCountdown,
  formatSerial,
  formatTokenAmount,
  formatUtcDate,
} from "@/lib/format";

function stampClass(label: string): string {
  if (label === "Open" || label === "Drawing" || label === "Drawn" || label === "Won") {
    return "stamp";
  }
  return "stamp stamp-muted";
}

export function RaffleStub({
  raffle,
  nowSec,
  paused = false,
  description,
  href,
  heroMotion = false,
}: {
  raffle: RaffleSummary;
  nowSec: number;
  paused?: boolean;
  description?: string;
  href?: string;
  heroMotion?: boolean;
}) {
  const availability = getRaffleAvailability(raffle, nowSec, paused);
  const stamp = availability.stamp;
  const countdown = availability.isOpen ? formatCountdown(raffle.endTime, nowSec) : stamp;
  const serial = formatSerial("raffle", raffle.id);

  const inner = (
    <article
      className={`ticket-stub kind-raffle${href ? " is-clickable" : ""}${
        heroMotion ? " hero-tear-motion" : ""
      }`}
    >
      <div className="ticket-body">
        <div className="ticket-serial-row">
          <span className="ticket-serial">{serial}</span>
          <span className="muted" style={{ fontSize: 13 }}>
            Raffle
          </span>
        </div>

        <div>
          <div className="ticket-figure tabular wrap-anywhere">
            {formatTokenAmount(raffle.prizeAmount, raffle.prizeToken)}
          </div>
          {description && (
            <p
              className="prose wrap-anywhere"
              style={{ margin: "8px 0 0", fontSize: 15, color: "var(--fade)" }}
            >
              {description}
            </p>
          )}
        </div>

        <div
          style={{
            display: "flex",
            flexWrap: "wrap",
            gap: "8px 18px",
            fontSize: 14,
            color: "var(--fade)",
          }}
        >
          <div>
            <span className="mono tabular" style={{ color: "var(--paper)" }}>
              {raffle.entrants} / {raffle.maxEntrants}
            </span>{" "}
            entrants
          </div>
          <div>Closes {formatUtcDate(raffle.endTime)}</div>
        </div>
      </div>

      <div className="ticket-tear">
        <div className="ticket-serial-row">
          <span className={stampClass(stamp)}>{stamp}</span>
          <span className="punch-hole" aria-hidden="true" />
        </div>

        <div style={{ display: "flex", flexDirection: "column", gap: 4 }}>
          <span className="muted" style={{ fontSize: 12 }}>
            {availability.isOpen ? "Time left" : "Status"}
          </span>
          <span className="ticket-countdown tabular">{countdown}</span>
        </div>

        <div className="mono" style={{ fontSize: 12, color: "var(--fade)" }}>
          One entry per registered .ai name
        </div>
      </div>
    </article>
  );

  if (href) {
    return (
      <Link href={href} style={{ display: "block", minWidth: 0 }}>
        {inner}
      </Link>
    );
  }
  return inner;
}

export function SlotStub({
  slot,
  nowSec,
  paused = false,
  description,
  href,
}: {
  slot: SlotDropSummary;
  nowSec: number;
  paused?: boolean;
  description?: string;
  href?: string;
}) {
  const availability = getSlotAvailability(slot, nowSec, paused);
  const stamp = availability.stamp;
  const serial = formatSerial("slot", slot.id);
  const isFree = slot.price === 0n;
  const pct =
    slot.maxSlots > 0 ? Math.min(100, Math.round((slot.claimedCount / slot.maxSlots) * 100)) : 0;

  const inner = (
    <article className={`ticket-stub kind-slot${href ? " is-clickable" : ""}`}>
      <div className="ticket-tear">
        <div className="ticket-serial-row">
          <span className="punch-hole" aria-hidden="true" />
          <span className={stampClass(stamp)}>{stamp}</span>
        </div>

        <div style={{ display: "flex", flexDirection: "column", gap: 2 }}>
          <span className="muted" style={{ fontSize: 12 }}>
            {isFree ? "Free spot" : "Paid spot"}
          </span>
          <span
            className="display tabular ticket-slot-price wrap-anywhere"
            style={{ color: isFree ? "var(--yellow)" : "var(--paper)" }}
          >
            {isFree ? "Free" : formatTokenAmount(slot.price, slot.payToken)}
          </span>
        </div>

        <div className="mono" style={{ fontSize: 12, color: "var(--fade)" }}>
          {serial}
        </div>
      </div>

      <div className="ticket-body">
        <div className="ticket-serial-row">
          <span className="muted" style={{ fontSize: 13 }}>
            First come, first served
          </span>
          <span className="mono tabular" style={{ fontSize: 13, color: "var(--yellow)" }}>
            {availability.isOpen ? formatCountdown(slot.endTime, nowSec) : stamp}
          </span>
        </div>

        <div>
          <div style={{ display: "flex", alignItems: "baseline", gap: 10, flexWrap: "wrap" }}>
            <span className="display tabular" style={{ fontSize: "clamp(32px, 5vw, 44px)" }}>
              {Math.max(0, slot.maxSlots - slot.claimedCount)}
            </span>
            <span className="muted" style={{ fontSize: 15 }}>
              of {slot.maxSlots} spots left
            </span>
          </div>
          {description && (
            <p
              className="prose wrap-anywhere"
              style={{ margin: "6px 0 0", fontSize: 15, color: "var(--fade)" }}
            >
              {description}
            </p>
          )}
        </div>

        <div style={{ display: "flex", flexDirection: "column", gap: 8 }}>
          <div className="slot-bar-track" aria-hidden="true">
            <div className="slot-bar-fill" style={{ width: `${pct}%` }} />
          </div>
          <div
            style={{
              display: "flex",
              justifyContent: "space-between",
              gap: 12,
              fontSize: 13,
              color: "var(--fade)",
              flexWrap: "wrap",
            }}
          >
            <span className="mono tabular">{slot.claimedCount} claimed</span>
            <span>Closes {formatUtcDate(slot.endTime)}</span>
          </div>
        </div>
      </div>
    </article>
  );

  if (href) {
    return (
      <Link href={href} style={{ display: "block", minWidth: 0 }}>
        {inner}
      </Link>
    );
  }
  return inner;
}
