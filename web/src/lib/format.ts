import { formatUnits, maxUint256, parseUnits } from "viem";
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

export function raffleStampLabel(
  state: number,
  endTime: number,
  nowSec: number,
  opts?: { entrants?: number; maxEntrants?: number; paused?: boolean; tokenAllowed?: boolean }
): string {
  if (state === 1) {
    if (opts?.paused) return "Paused";
    if (opts?.tokenAllowed === false) return "Delisted";
    if (nowSec >= endTime) return "Awaiting draw";
    if (
      opts?.entrants !== undefined &&
      opts?.maxEntrants !== undefined &&
      opts.entrants >= opts.maxEntrants
    ) {
      return "Full";
    }
    return "Open";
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
  nowSec: number,
  opts?: { paused?: boolean; tokenAllowed?: boolean }
): string {
  if (closed) return "Closed";
  if (claimed >= maxSlots) return "Sold out";
  if (opts?.paused) return "Paused";
  if (opts?.tokenAllowed === false) return "Delisted";
  if (nowSec >= endTime) return "Ended";
  return "Open";
}

export function formatSerial(kind: "raffle" | "slot", id: number | bigint): string {
  const prefix = kind === "raffle" ? "YS-R" : "YS-S";
  return `${prefix}-${id.toString().padStart(4, "0")}`;
}

export function parsePositiveBigIntId(raw: string | null | undefined): bigint | null {
  if (!raw) return null;
  if (!/^[1-9]\d*$/.test(raw)) return null;
  try {
    const value = BigInt(raw);
    return value > 0n ? value : null;
  } catch {
    return null;
  }
}

export function parseStrictDecimal(input: string, decimals = 18): bigint | null {
  const trimmed = input.trim();
  if (!/^\d+(\.\d+)?$/.test(trimmed)) return null;
  const parts = trimmed.split(".");
  if (parts.length === 2 && parts[1].length > decimals) return null;
  try {
    const parsed = parseUnits(trimmed, decimals);
    if (parsed <= 0n || parsed > maxUint256) return null;
    return parsed;
  } catch {
    return null;
  }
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

export function formatTokenAmount(
  amount: bigint,
  token: string = ZERO_ADDRESS,
  options?: { exact?: boolean; decimals?: number }
): string {
  const lower = token.toLowerCase();
  const isNative = lower === ZERO_ADDRESS;
  const isKnownUsdt = Boolean(
    ACTIVE_CHAIN.usdtAddress && lower === ACTIVE_CHAIN.usdtAddress.toLowerCase()
  );

  let decimals: number | null = options?.decimals ?? null;
  if (decimals === null) {
    if (isNative) {
      decimals = ACTIVE_CHAIN.nativeDecimals;
    } else if (isKnownUsdt) {
      decimals = ACTIVE_CHAIN.usdtDecimals;
    }
  }

  const symbol = tokenSymbol(token);
  if (decimals === null) {
    return `${amount.toString()} raw units (${symbol})`;
  }

  const raw = formatUnits(amount, decimals);
  const [whole, frac] = raw.split(".");
  if (!frac) return `${whole} ${symbol}`;

  const fullTrimmed = frac.replace(/0+$/, "");
  if (!fullTrimmed) return `${whole} ${symbol}`;

  if (options?.exact) {
    return `${whole}.${fullTrimmed} ${symbol}`;
  }

  const sixTrimmed = frac.slice(0, 6).replace(/0+$/, "");
  if (sixTrimmed) {
    return `${whole}.${sixTrimmed} ${symbol}`;
  }

  // Positive sub-1e-6 amount: never truncate to "0"
  if (amount > 0n && whole === "0") {
    return `${whole}.${fullTrimmed} ${symbol}`;
  }

  return `${whole} ${symbol}`;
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
