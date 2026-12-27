import type { Timeframe } from "./types";

export const TIMEFRAMES: Timeframe[] = ["M1", "M5", "M15", "H1", "D1"];

export const TF_SECONDS: Record<Timeframe, number> = {
  M1: 60,
  M5: 300,
  M15: 900,
  H1: 3600,
  D1: 86_400,
};

export const TF_LABEL: Record<Timeframe, string> = {
  M1: "1m",
  M5: "5m",
  M15: "15m",
  H1: "1H",
  D1: "1D",
};

/** Coinbase Exchange candle granularities (seconds) supported for backfill. */
export const COINBASE_GRANULARITY: Record<Timeframe, number> = {
  M1: 60,
  M5: 300,
  M15: 900,
  H1: 3600,
  D1: 86_400,
};

/** Number of bars kept per timeframe. */
export const CANDLE_LIMITS: Record<Timeframe, number> = {
  M1: 300,
  // Two days keep today's and yesterday's 00:00 UTC VWAP anchors available.
  M5: 576,
  M15: 300,
  H1: 300,
  D1: 200,
};

export function floorToTimeframe(ms: number, tf: Timeframe): number {
  const stepMs = TF_SECONDS[tf] * 1000;
  return Math.floor(ms / stepMs) * stepMs;
}
