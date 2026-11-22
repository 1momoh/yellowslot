import { formatUnits } from "viem";
import { ACTIVE_CHAIN, tokenSymbol, ZERO_ADDRESS } from "./config";

export const RAFFLE_STATES = [
  "None",
  "Open",
  "Drawing",
  "Drawn",
  "Completed",
  "Refunded",
] as const;

export type RaffleStateName = (typeof RAFFLE_STATES)[number];

export function raffleStateName(state: number): RaffleStateName {
  return RAFFLE_STATES[state] ?? "None";
}

export function raffleStampLabel(state: number, endTime: number, nowSec: number): string {
  if (state === 1) {
    return nowSec >= endTime ? "Awaiting draw" : "Open";
  }
  if (state === 2) return "Drawing";
  if (state === 3) return "Drawn";
  if (state === 4) return "Won";
  if (state === 5) return "Refunded";
  return "Unknown";
}

export function slotStampLabel(
  closed: boolean,
  claimed: number,
  maxSlots: number,
  endTime: number,
  nowSec: number
): string {
  if (closed) return "Closed";
  if (claimed >= maxSlots) return "Sold out";
  if (nowSec >= endTime) return "Ended";
  return "Open";
}

export function formatSerial(kind: "raffle" | "slot", id: number | bigint): string {
  const prefix = kind === "raffle" ? "YS-R" : "YS-S";
  return `${prefix}-${String(id).padStart(4, "0")}`;
}

export function shortAddress(address: string): string {
  if (!address || address.length < 12) return address;
  return `${address.slice(0, 6)}…${address.slice(-4)}`;
}

export function shortHash(hash: string, lead = 10, tail = 6): string {
  if (!hash || hash.length <= lead + tail + 1) return hash;
  return `${hash.slice(0, lead)}…${hash.slice(-tail)}`;
}

export function normalizeHandle(raw: string): string {
  const trimmed = raw.trim().toLowerCase();
  return trimmed.endsWith(".ai") ? trimmed.slice(0, -3) : trimmed;
}

export function displayHandle(handle: string): string {
  const clean = normalizeHandle(handle);
  return clean ? `${clean}.ai` : "";
}

export function formatTokenAmount(amount: bigint, token: string = ZERO_ADDRESS): string {
  const decimals =
    token.toLowerCase() === ZERO_ADDRESS ? ACTIVE_CHAIN.nativeDecimals : ACTIVE_CHAIN.usdtDecimals;
  const raw = formatUnits(amount, decimals);
  const [whole, frac] = raw.split(".");
  if (!frac) return `${whole} ${tokenSymbol(token)}`;
  const trimmed = frac.slice(0, 6).replace(/0+$/, "");
  const formatted = trimmed ? `${whole}.${trimmed}` : whole;
  return `${formatted} ${tokenSymbol(token)}`;
}

export function formatCountdown(endTimeSec: number, nowSec: number): string {
  const diff = endTimeSec - nowSec;
  if (diff <= 0) return "Closed";
  const days = Math.floor(diff / 86400);
  const hours = Math.floor((diff % 86400) / 3600);
  const mins = Math.floor((diff % 3600) / 60);
  const secs = diff % 60;
  const pad = (n: number) => String(n).padStart(2, "0");
  if (days > 0) return `${days}d ${pad(hours)}h ${pad(mins)}m`;
  if (hours > 0) return `${hours}h ${pad(mins)}m ${pad(secs)}s`;
  return `${mins}m ${pad(secs)}s`;
}

export function formatUtcDate(sec: number): string {
  if (!sec) return "—";
  const d = new Date(sec * 1000);
  return d.toISOString().replace("T", " ").slice(0, 16) + " UTC";
}
