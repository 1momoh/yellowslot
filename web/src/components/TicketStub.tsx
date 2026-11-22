"use client";

import type { RaffleSummary, SlotDropSummary } from "@/lib/chain";
import { RaffleTicketCard, SlotTicketCard } from "./TicketCard";

export function RaffleStub({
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
  heroMotion?: boolean;
}) {
  return (
    <RaffleTicketCard
      raffle={raffle}
      nowSec={nowSec}
      paused={paused}
      description={description}
      href={href}
    />
  );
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
  return (
    <SlotTicketCard
      slot={slot}
      nowSec={nowSec}
      paused={paused}
      description={description}
      href={href}
    />
  );
}
