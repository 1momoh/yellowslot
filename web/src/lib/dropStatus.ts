import type { RaffleSummary, SlotDropSummary } from "./chain";
import { isUnsafeAmountWei, MAX_ENTRANTS } from "./config";
import { formatUtcDate } from "./format";

export interface DropDisplayStatus {
  isOpen: boolean;
  isPaused: boolean;
  isEnded: boolean;
  stamp: string;
  closingLabel: string;
  panelHeading: string;
  panelMessage: string;
}

/**
 * Single source of truth for raffle status, precedence, and user-facing copy
 * across tickets, drop rows, tabs, and the command panel.
 */
export function getRaffleStatus(
  r: Pick<RaffleSummary, "state" | "endTime" | "entrants">,
  nowSec: number,
  paused = false
): DropDisplayStatus {
  if (r.state === 3) {
    return {
      isOpen: false,
      isPaused: false,
      isEnded: true,
      stamp: "Drawn",
      closingLabel: "Draw complete",
      panelHeading: "Winners picked",
      panelMessage:
        "This raffle is settled. If a direct transfer failed, winners or the creator can withdraw from their balance.",
    };
  }
  if (r.state === 4) {
    return {
      isOpen: false,
      isPaused: false,
      isEnded: true,
      stamp: "Refunded",
      closingLabel: "Refunded",
      panelHeading: "Refunded — no entries",
      panelMessage:
        "Nobody entered before the deadline. The full prize was returned to the creator (or credited to withdraw from their balance).",
    };
  }
  if (r.state === 2) {
    return {
      isOpen: false,
      isPaused: false,
      isEnded: true,
      stamp: "Committed",
      closingLabel: "Draw locked in",
      panelHeading: "Draw is locked in",
      panelMessage:
        "Entries are frozen and waiting for the future BNB Chain blocks to settle the draw.",
    };
  }
  if (r.state !== 1) {
    return {
      isOpen: false,
      isPaused: false,
      isEnded: true,
      stamp: "Closed",
      closingLabel: "Entries closed",
      panelHeading: "Entries are closed",
      panelMessage: "This raffle is no longer accepting new entries.",
    };
  }
  if (nowSec >= r.endTime) {
    return {
      isOpen: false,
      isPaused: false,
      isEnded: true,
      stamp: "Awaiting draw",
      closingLabel: "Entries closed",
      panelHeading: "Entries are closed",
      panelMessage:
        r.entrants === 0
          ? "Nobody entered before the deadline. Anyone can return the prize to the creator."
          : "Entries are closed. The creator has 7 days to draw the winners, after which anyone can.",
    };
  }
  if (r.entrants >= MAX_ENTRANTS) {
    return {
      isOpen: false,
      isPaused: false,
      isEnded: true,
      stamp: "Full",
      closingLabel: "Full",
      panelHeading: "Raffle is full",
      panelMessage:
        "This raffle reached the 10,000-entrant protocol limit. The creator can lock in the draw now.",
    };
  }
  if (paused) {
    return {
      isOpen: false,
      isPaused: true,
      isEnded: false,
      stamp: "Paused",
      closingLabel: "Paused",
      panelHeading: "Temporarily paused",
      panelMessage:
        "YellowSlot is temporarily paused. Entries are on hold and will resume once the pause is lifted.",
    };
  }
  return {
    isOpen: true,
    isPaused: false,
    isEnded: false,
    stamp: "Open",
    closingLabel: `Closes ${formatUtcDate(r.endTime)}`,
    panelHeading: "Enter this raffle",
    panelMessage: "",
  };
}

/**
 * Single source of truth for slot drop status, precedence, and user-facing copy
 * across tickets, drop rows, tabs, and the command panel.
 */
export function getSlotStatus(
  s: Pick<SlotDropSummary, "closed" | "claimedCount" | "maxSlots" | "endTime" | "tokenAllowed" | "price">,
  nowSec: number,
  paused = false
): DropDisplayStatus {
  if (s.claimedCount >= s.maxSlots) {
    return {
      isOpen: false,
      isPaused: false,
      isEnded: true,
      stamp: "Sold out",
      closingLabel: "Sold out",
      panelHeading: "Sold out",
      panelMessage: "All spots in this drop have been claimed.",
    };
  }
  if (s.closed) {
    return {
      isOpen: false,
      isPaused: false,
      isEnded: true,
      stamp: "Closed",
      closingLabel: "Closed",
      panelHeading: "Claiming is closed",
      panelMessage: "The creator closed this spot drop early.",
    };
  }
  if (nowSec >= s.endTime) {
    return {
      isOpen: false,
      isPaused: false,
      isEnded: true,
      stamp: "Ended",
      closingLabel: `Closed ${formatUtcDate(s.endTime)}`,
      panelHeading: "Claiming is closed",
      panelMessage: "The claiming window for this spot drop has ended.",
    };
  }
  if (paused) {
    return {
      isOpen: false,
      isPaused: true,
      isEnded: false,
      stamp: "Paused",
      closingLabel: "Paused",
      panelHeading: "Temporarily paused",
      panelMessage:
        "YellowSlot is temporarily paused. Claiming is on hold and will resume once the pause is lifted.",
    };
  }
  if (!s.tokenAllowed) {
    return {
      isOpen: false,
      isPaused: false,
      isEnded: false,
      stamp: "Unavailable",
      closingLabel: "Unavailable",
      panelHeading: "Temporarily unavailable",
      panelMessage: "This drop's payment currency is currently unavailable.",
    };
  }
  if (isUnsafeAmountWei(s.price)) {
    return {
      isOpen: false,
      isPaused: false,
      isEnded: false,
      stamp: "Unavailable",
      closingLabel: "Unavailable",
      panelHeading: "Temporarily unavailable",
      panelMessage: "This drop's price exceeds the supported limit.",
    };
  }
  return {
    isOpen: true,
    isPaused: false,
    isEnded: false,
    stamp: "Open",
    closingLabel: `Closes ${formatUtcDate(s.endTime)}`,
    panelHeading: "Claim a spot",
    panelMessage: "",
  };
}

export function getRaffleClosingLabel(
  r: Pick<RaffleSummary, "state" | "endTime" | "entrants">,
  nowSec: number,
  paused = false
): string {
  return getRaffleStatus(r, nowSec, paused).closingLabel;
}

export function getSlotClosingLabel(
  s: Pick<SlotDropSummary, "closed" | "claimedCount" | "maxSlots" | "endTime" | "tokenAllowed" | "price">,
  nowSec: number,
  paused = false
): string {
  return getSlotStatus(s, nowSec, paused).closingLabel;
}

export function getSlotDisplayStamp(
  s: Pick<SlotDropSummary, "closed" | "claimedCount" | "maxSlots" | "endTime" | "tokenAllowed" | "price">,
  nowSec: number,
  paused = false
): string {
  return getSlotStatus(s, nowSec, paused).stamp;
}
