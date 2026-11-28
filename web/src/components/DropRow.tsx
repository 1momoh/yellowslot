"use client";

import Link from "next/link";
import type { DropSummary } from "@/lib/chain";
import { formatCountdown, formatSerial, formatTokenAmount } from "@/lib/format";
import { getRaffleStatus, getSlotStatus } from "@/lib/dropStatus";

export function DropRow({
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

  const valueText = isRaffle
    ? formatTokenAmount(drop.prizeAmount, drop.prizeToken)
    : drop.price === 0n
    ? "Free"
    : formatTokenAmount(drop.price, drop.payToken);

  const winners = isRaffle ? Math.max(1, drop.winnerCount) : 0;
  const valueSubText = isRaffle
    ? winners === 1
      ? "1 winner"
      : `${winners} winners · ${formatTokenAmount(drop.prizeAmount / BigInt(winners), drop.prizeToken)} ea`
    : null;

  const capacityText = isRaffle
    ? `${drop.entrants} ${drop.entrants === 1 ? "in" : "in"}`
    : `${Math.max(0, drop.maxSlots - drop.claimedCount)} / ${drop.maxSlots} left`;

  const title =
    description ||
    (isRaffle ? `Raffle #${drop.id.toString()}` : `Spot drop #${drop.id.toString()}`);

  return (
    <article className={`drop-row${status.isEnded ? " is-ended" : ""}`}>
      <div className="drop-row-id mono">
        <span>{serial}</span>
        <span className={`drop-type-tag${isRaffle ? "" : " is-slot"}`}>
          {isRaffle ? "RAFFLE" : "SPOTS"}
        </span>
      </div>

      <div className="drop-row-title-col">
        <Link href={href} className="drop-row-title wrap-anywhere">
          {title}
        </Link>
        <span className="drop-row-sub muted">{closingLabel}</span>
      </div>

      <div className="drop-row-value mono tabular wrap-anywhere">
        <span className="drop-row-label-mobile muted">
          {isRaffle ? "Prize" : "Price"}
        </span>
        <span className={isRaffle || drop.price === 0n ? "text-yellow" : ""}>
          {valueText}
        </span>
        {valueSubText && (
          <span className="muted" style={{ fontSize: 11, fontWeight: 400 }}>
            {valueSubText}
          </span>
        )}
      </div>

      <div className="drop-row-countdown mono tabular">
        <span className="drop-row-label-mobile muted">
          {status.isOpen ? "Closes in" : "Status"}
        </span>
        <span className={status.isOpen ? "text-yellow" : "muted"}>
          {countdown}
        </span>
      </div>

      <div className="drop-row-capacity mono tabular">
        <span className="drop-row-label-mobile muted">
          {isRaffle ? "Entrants" : "Spots"}
        </span>
        <span>{capacityText}</span>
      </div>

      <div className="drop-row-action">
        <Link
          href={href}
          className={`btn btn-sm drop-row-cta${
            status.isOpen ? " btn-primary" : " btn-ghost"
          }`}
        >
          {status.isOpen ? (isRaffle ? "Enter" : "Claim") : "View"}
        </Link>
      </div>
    </article>
  );
}
