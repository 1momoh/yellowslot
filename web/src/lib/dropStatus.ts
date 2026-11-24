import type { RaffleSummary, SlotDropSummary } from "./chain";
import { isUnsafeAmountWei } from "./config";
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
  r: Pick<RaffleSummary, "state" | "endTime" | "entrants" | "maxEntrants">,
  nowSec: number,
  paused = false
): DropDisplayStatus {
  if (r.state === 3) {
    return {
      isOpen: false,
      isPaused: false,
      isEnded: true,
      stamp: "Won",
      closingLabel: "Entries closed",
      panelHeading: "Entries are closed",
      panelMessage:
        "This raffle is settled. If direct transfer failed, the winner can withdraw from their balance.",
    };
  }
  if (r.state === 4) {
    return {
      isOpen: false,
      isPaused: false,
      isEnded: true,
      stamp: "Cancelled",
      closingLabel: "Cancelled",
      panelHeading: "Cancelled — draw window expired",
      panelMessage:
        "Nobody ran the draw before the reveal window ended. The prize and draw bounty were returned to the creator (or credited to withdraw from their balance).",
    };
  }
  if (r.state === 5) {
    return {
      isOpen: false,
      isPaused: false,
      isEnded: true,
      stamp: "Refunded",
      closingLabel: "Refunded",
      panelHeading: "Refunded — no entries",
      panelMessage:
        "No one entered before the deadline. The prize and draw bounty were returned to the creator (or credited to withdraw from their balance).",
    };
  }
  if (r.state === 2) {
    return {
      isOpen: false,
      isPaused: false,
      isEnded: true,
      stamp: "Committed",
      closingLabel: "Entries locked",
      panelHeading: "Entries are locked",
      panelMessage: "Entries are locked and waiting for the future-block draw.",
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
      panelMessage: "The entry window has closed. Anyone can lock entries to start the draw.",
    };
  }
  if (r.entrants >= r.maxEntrants) {
    return {
      isOpen: false,
      isPaused: false,
      isEnded: true,
      stamp: "Full",
      closingLabel: "Full",
      panelHeading: "Raffle is full",
      panelMessage: "All entry spots have been taken. Anyone can lock entries to start the draw now.",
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
  r: Pick<RaffleSummary, "state" | "endTime" | "entrants" | "maxEntrants">,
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
