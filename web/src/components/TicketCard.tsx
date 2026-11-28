"use client";

import Link from "next/link";
import type { RaffleSummary, SlotDropSummary } from "@/lib/chain";
import {
  formatCountdown,
  formatSerial,
  formatTokenAmount,
} from "@/lib/format";
import { getRaffleStatus, getSlotStatus } from "@/lib/dropStatus";
import { TicketBarcode } from "./TicketBarcode";

function stampTone(label: string): string {
  if (label === "Open") return "stamp stamp-solid";
  if (label === "Committed" || label === "Drawn") return "stamp";
  return "stamp stamp-muted";
}

export function RaffleTicketCard({
  raffle,
  nowSec,
  paused = false,
  description,
  href,
}: {
  raffle: RaffleSummary;
  nowSec: number;
  paused?: boolean;
  description?: string;
  href?: string;
}) {
  const status = getRaffleStatus(raffle, nowSec, paused);
  const stamp = status.stamp;
  const countdown = status.isOpen ? formatCountdown(raffle.endTime, nowSec) : stamp;
  const serial = formatSerial("raffle", raffle.id);
  const closingLabel = status.closingLabel;
  const winners = Math.max(1, raffle.winnerCount);
  const shareWei = raffle.prizeAmount / BigInt(winners);
  const splitLabel =
    winners === 1
      ? "1 winner takes all"
      : `${winners} winners · ${formatTokenAmount(shareWei, raffle.prizeToken)} each`;

  const content = (
    <div className={`ticket-frame${href ? " is-clickable" : ""}`}>
      <article className="ticket-card ticket-card-raffle">
        <div className="ticket-card-main">
          <div className="ticket-meta-row">
            <span className="ticket-kicker mono">ADMIT ONE · RAFFLE</span>
            <span className="ticket-serial mono">{serial}</span>
          </div>

          <div className="ticket-primary">
            <div className="ticket-slot-headline">
              <span className="ticket-amount display tabular wrap-anywhere">
                {formatTokenAmount(raffle.prizeAmount, raffle.prizeToken)}
              </span>
              <span className="ticket-spots-pill mono tabular">
                {winners === 1 ? "1 WINNER" : `${winners} WINNERS`}
              </span>
            </div>
            <p className="ticket-title wrap-anywhere">
              {description || `Raffle #${raffle.id.toString()}`}
            </p>
          </div>

          <div className="ticket-footer-meta">
            <div className="ticket-progress-wrap">
              <div className="ticket-stats-line">
                <span>
                  <strong className="mono tabular">{raffle.entrants}</strong>
                  <span className="muted">
                    {" "}
                    {raffle.entrants === 1 ? "entrant" : "entrants"} · {splitLabel}
                  </span>
                </span>
                <span className="muted">{closingLabel}</span>
              </div>
            </div>
          </div>
        </div>

        <div className="ticket-card-stub">
          <div className="ticket-stub-top">
            <span className={stampTone(stamp)}>{stamp}</span>
            <span className="ticket-serial mono">{serial}</span>
          </div>

          <div className="ticket-stub-timer">
            <span className="ticket-micro mono">
              {status.isOpen ? "CLOSES IN" : "STATUS"}
            </span>
            <span
              className={`ticket-countdown mono tabular${
                status.isOpen ? " text-yellow" : ""
              }`}
            >
              {countdown}
            </span>
          </div>

          <div className="ticket-stub-code">
            <TicketBarcode hash={raffle.termsHash} variant="bars" width={160} height={26} />
            <span className="ticket-micro mono">FREE ENTRY · 1 / .AI</span>
          </div>
        </div>
      </article>
    </div>
  );

  if (href) {
    return (
      <Link href={href} className="ticket-link-wrap">
        {content}
      </Link>
    );
  }
  return content;
}

export function SlotTicketCard({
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
  const status = getSlotStatus(slot, nowSec, paused);
  const stamp = status.stamp;
  const serial = formatSerial("slot", slot.id);
  const isFree = slot.price === 0n;
  const remaining = Math.max(0, slot.maxSlots - slot.claimedCount);
  const pct =
    slot.maxSlots > 0 ? Math.min(100, Math.round((slot.claimedCount / slot.maxSlots) * 100)) : 0;
  const closingLabel = status.closingLabel;
  const countdown = status.isOpen ? formatCountdown(slot.endTime, nowSec) : stamp;

  const content = (
    <div className={`ticket-frame${href ? " is-clickable" : ""}`}>
      <article className="ticket-card ticket-card-slot">
        <div className="ticket-card-main">
          <div className="ticket-meta-row">
            <span className="ticket-kicker mono">
              ADMIT ONE · {isFree ? "FREE SPOTS" : "PAID SPOTS"}
            </span>
            <span className="ticket-serial mono">{serial}</span>
          </div>

          <div className="ticket-primary">
            <div className="ticket-slot-headline">
              <span className="ticket-amount display tabular wrap-anywhere">
                {isFree ? "FREE" : formatTokenAmount(slot.price, slot.payToken)}
              </span>
              <span className="ticket-spots-pill mono tabular">
                {remaining === 0 ? "SOLD OUT" : `${remaining} OF ${slot.maxSlots} LEFT`}
              </span>
            </div>
            <p className="ticket-title wrap-anywhere">
              {description || `Spot drop #${slot.id.toString()}`}
            </p>
          </div>

          <div className="ticket-footer-meta">
            <div className="ticket-progress-wrap">
              <div className="slot-bar-track" aria-hidden="true">
                <div className="slot-bar-fill" style={{ width: `${pct}%` }} />
              </div>
              <div className="ticket-stats-line">
                <span>
                  <strong className="mono tabular">{slot.claimedCount}</strong>
                  <span className="muted"> / {slot.maxSlots} claimed</span>
                </span>
                <span className="muted">{closingLabel}</span>
              </div>
            </div>
          </div>
        </div>

        <div className="ticket-card-stub">
          <div className="ticket-stub-top">
            <span className={stampTone(stamp)}>{stamp}</span>
            <span className="ticket-serial mono">{serial}</span>
          </div>

          <div className="ticket-stub-timer">
            <span className="ticket-micro mono">
              {status.isOpen ? "CLOSES IN" : "STATUS"}
            </span>
            <span
              className={`ticket-countdown mono tabular${
                status.isOpen ? " text-yellow" : ""
              }`}
            >
              {countdown}
            </span>
          </div>

          <div className="ticket-stub-code">
            <TicketBarcode hash={slot.termsHash} variant="bars" width={160} height={26} />
            <span className="ticket-micro mono">FIRST COME · 1 / .AI</span>
          </div>
        </div>
      </article>
    </div>
  );

  if (href) {
    return (
      <Link href={href} className="ticket-link-wrap">
        {content}
      </Link>
    );
  }
  return content;
}
