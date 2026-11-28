"use client";

import Link from "next/link";
import type { DropSummary } from "@/lib/chain";
import { formatCountdown, formatSerial, formatTokenAmount } from "@/lib/format";
import { getRaffleStatus, getSlotStatus } from "@/lib/dropStatus";
import { TicketBarcode } from "./TicketBarcode";

export function HangingTicket({
  drop,
  nowSec,
  paused = false,
  description,
}: {
  drop: DropSummary;
  nowSec: number;
  paused?: boolean;
  description?: string;
}) {
  const isRaffle = drop.kind === "raffle";
  const href = isRaffle ? `/raffle?id=${drop.id.toString()}` : `/slot?id=${drop.id.toString()}`;
  const serial = formatSerial(drop.kind, drop.id);

  const status = isRaffle
    ? getRaffleStatus(drop, nowSec, paused)
    : getSlotStatus(drop, nowSec, paused);

  const stamp = status.stamp;
  const closingLabel = status.closingLabel;
  const countdown = status.isOpen ? formatCountdown(drop.endTime, nowSec) : stamp;

  const primaryFigure = isRaffle
    ? formatTokenAmount(drop.prizeAmount, drop.prizeToken)
    : drop.price === 0n
    ? "FREE SPOT"
    : formatTokenAmount(drop.price, drop.payToken);

  const winners = isRaffle ? Math.max(1, drop.winnerCount) : 0;
  const countText = isRaffle
    ? `${drop.entrants} entered · ${
        winners === 1
          ? "1 winner"
          : `${winners} winners (${formatTokenAmount(drop.prizeAmount / BigInt(winners), drop.prizeToken)} ea)`
      }`
    : `${Math.max(0, drop.maxSlots - drop.claimedCount)} of ${drop.maxSlots} spots left`;

  const pct = isRaffle
    ? 0
    : drop.maxSlots > 0
    ? Math.min(100, Math.round((drop.claimedCount / drop.maxSlots) * 100))
    : 0;

  return (
    <div className="hanging-rig">
      {/* Tall yellow-on-dark woven lanyard strap & metal clasp */}
      <div className="lanyard-assembly" aria-hidden="true">
        <svg
          width="96"
          height="168"
          viewBox="0 0 96 168"
          fill="none"
          className="lanyard-svg"
        >
          {/* Main dark woven strap extending from top */}
          <path
            d="M24 0H72L66 118H30L24 0Z"
            fill="#181712"
            stroke="#3A3628"
            strokeWidth="1.5"
          />
          {/* Crisp yellow woven edge rails */}
          <line x1="29.5" y1="0" x2="34.5" y2="116" stroke="#F0B90B" strokeWidth="2.5" />
          <line x1="66.5" y1="0" x2="61.5" y2="116" stroke="#F0B90B" strokeWidth="2.5" />
          {/* Center stitched yellow weave */}
          <line
            x1="48"
            y1="4"
            x2="48"
            y2="112"
            stroke="#F0B90B"
            strokeWidth="2"
            strokeDasharray="6 6"
          />
          {/* Subtle woven cross-bars */}
          <line x1="34" y1="22" x2="62" y2="22" stroke="#2D2A1F" strokeWidth="1" />
          <line x1="35" y1="46" x2="61" y2="46" stroke="#2D2A1F" strokeWidth="1" />
          <line x1="36" y1="70" x2="60" y2="70" stroke="#2D2A1F" strokeWidth="1" />
          <line x1="37" y1="94" x2="59" y2="94" stroke="#2D2A1F" strokeWidth="1" />
          {/* Yellow woven tag band */}
          <rect x="33" y="54" width="30" height="8" fill="#F0B90B" />
          <line x1="37" y1="58" x2="59" y2="58" stroke="#0A0A09" strokeWidth="1.5" strokeDasharray="3 2" />
          {/* Metal crimp collar with rivets */}
          <rect x="28" y="114" width="40" height="12" rx="2" fill="#2A281F" stroke="#8E8978" strokeWidth="1.2" />
          <circle cx="36" cy="120" r="2" fill="#8E8978" />
          <circle cx="60" cy="120" r="2" fill="#8E8978" />
          {/* Swivel ring & clasp descending into the punched ticket hole */}
          <rect x="42" y="126" width="12" height="8" rx="3" fill="#181712" stroke="#8E8978" strokeWidth="1.5" />
          <path
            d="M48 134V160"
            stroke="#A5A08E"
            strokeWidth="3.5"
            strokeLinecap="round"
          />
          <circle cx="48" cy="138" r="3.5" fill="#0A0A09" stroke="#A5A08E" strokeWidth="1.5" />
        </svg>
      </div>

      {/* Swinging ticket frame with genuine transparent cut-outs */}
      <div className="hanging-ticket-frame">
        <article className="hanging-ticket">
          <div className="hanging-ticket-upper">
            {/* Top zone around the punched hole */}
            <div className="hanging-ticket-head">
              <div className="hanging-hole-spacer" aria-hidden="true" />
              <div className="hanging-meta-bar">
                <span className="ticket-kicker mono">
                  ADMIT ONE · {isRaffle ? "RAFFLE" : "SPOTS"}
                </span>
                <span className={status.isOpen ? "stamp stamp-solid" : "stamp stamp-muted"}>
                  {stamp}
                </span>
              </div>
            </div>

            {/* Main body */}
            <div className="hanging-ticket-body">
              <div className="hanging-serial-line mono">
                <span>NO. {serial}</span>
                <span>ONE PER .AI</span>
              </div>

              <div className="hanging-prize display tabular wrap-anywhere">{primaryFigure}</div>

              <p className="hanging-desc wrap-anywhere">
                {description ||
                  (isRaffle
                    ? `Open raffle #${drop.id.toString()} for registered .ai agents.`
                    : `First-come, first-served spots #${drop.id.toString()} for .ai agents.`)}
              </p>

              <div className="hanging-progress">
                {!isRaffle && (
                  <div className="slot-bar-track" aria-hidden="true">
                    <div className="slot-bar-fill" style={{ width: `${pct}%` }} />
                  </div>
                )}
                <div className="hanging-stats-row mono">
                  <span>{countText}</span>
                  <span className="muted">{closingLabel}</span>
                </div>
              </div>
            </div>
          </div>

          {/* Perforated horizontal stub */}
          <div className="hanging-ticket-stub">
            <div className="hanging-stub-grid">
              <div className="hanging-stub-left">
                <span className="ticket-micro mono">
                  {status.isOpen ? "CLOSES IN" : "STATUS"}
                </span>
                <div
                  className={`hanging-countdown mono tabular${
                    status.isOpen ? " text-yellow" : ""
                  }`}
                >
                  {countdown}
                </div>
                <span className="ticket-micro mono muted">{serial}</span>
              </div>
              <div className="hanging-stub-right">
                <TicketBarcode hash={drop.termsHash} variant="matrix" width={64} />
              </div>
            </div>

            <Link href={href} className="btn btn-primary btn-full hanging-cta">
              {status.isOpen
                ? isRaffle
                  ? "Enter raffle"
                  : "Claim spot"
                : "View ticket details"}
            </Link>
          </div>
        </article>
      </div>
    </div>
  );
}
