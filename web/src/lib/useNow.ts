"use client";

import { useEffect, useState } from "react";

export function useNow(intervalMs = 1000): number {
  const [now, setNow] = useState<number>(() => Math.floor(Date.now() / 1000));

  useEffect(() => {
    const id = window.setInterval(() => {
      setNow(Math.floor(Date.now() / 1000));
    }, intervalMs);
    return () => window.clearInterval(id);
  }, [intervalMs]);

  return now;
}

/**
 * Extrapolates the current chain timestamp from a recent block snapshot
 * (blockTimestamp + elapsed local seconds since snapshot), falling back to
 * local wall time only until the first block timestamp arrives.
 */
export function useChainNow(
  blockTimestampSec: number | null,
  snapshotLocalMs: number | null,
  intervalMs = 1000
): number {
  const [tick, setTick] = useState<number>(() => Date.now());

  useEffect(() => {
    const id = window.setInterval(() => {
      setTick(Date.now());
    }, intervalMs);
    return () => window.clearInterval(id);
  }, [intervalMs]);

  if (blockTimestampSec !== null && snapshotLocalMs !== null) {
    const elapsedSec = Math.max(0, Math.floor((tick - snapshotLocalMs) / 1000));
    return blockTimestampSec + elapsedSec;
  }

  return Math.floor(tick / 1000);
}
