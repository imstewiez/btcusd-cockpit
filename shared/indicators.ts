import type { Candle } from "./types";

/**
 * Rolling session VWAP series. Resets at 00:00 UTC each day.
 * Uses typical price (H+L+C)/3 weighted by bar volume.
 */
export function computeVwapSeries(candles: Candle[]): (number | null)[] {
  const out: (number | null)[] = new Array(candles.length).fill(null);
  let day = -1;
  let cumPV = 0;
  let cumVol = 0;
  for (let i = 0; i < candles.length; i++) {
    const c = candles[i] as Candle;
    const candleDay = Math.floor(c.time / 86_400);
    if (candleDay !== day) {
      day = candleDay;
      cumPV = 0;
      cumVol = 0;
    }
    const typical = (c.high + c.low + c.close) / 3;
    const vol = Number.isFinite(c.volume) && c.volume > 0 ? c.volume : 0;
    cumPV += typical * vol;
    cumVol += vol;
    out[i] = cumVol > 0 ? cumPV / cumVol : null;
  }
  return out;
}

export interface SessionLevels {
  sessionStart: number;
  sessionDate: string;
  sessionHigh: number | null;
  sessionLow: number | null;
  previousDayHigh: number | null;
  previousDayLow: number | null;
  vwap: number | null;
}

/**
 * Session high/low + session VWAP from M5 bars of the current UTC day, and
 * previous-day high/low from the last completed D1 bar.
 *
 * Returns incomplete fields as null when candle coverage does not include the
 * full active session (never invents a level).
 */
export function computeSessionLevels(m5: Candle[], d1: Candle[], nowMs: number): SessionLevels {
  const dayStartSec = Math.floor(nowMs / 86_400_000) * 86_400;
  const sessionDate = new Date(dayStartSec * 1000).toISOString().slice(0, 10);

  let sessionHigh: number | null = null;
  let sessionLow: number | null = null;
  let vwap: number | null = null;

  const first = m5[0];
  const last = m5[m5.length - 1];
  // Coverage: oldest M5 bar must start at or before the session open, and the
  // most recent bar must be reasonably current.
  const covered =
    first !== undefined &&
    last !== undefined &&
    first.time <= dayStartSec &&
    Math.abs(nowMs / 1000 - (last.time + 300)) <= 1800;

  if (covered) {
    let hi = -Infinity;
    let lo = Infinity;
    let pv = 0;
    let vol = 0;
    let found = false;
    for (const c of m5) {
      if (c.time + 300 <= dayStartSec) continue; // belongs to previous session
      if (c.time >= dayStartSec + 86_400) break;
      found = true;
      if (c.high > hi) hi = c.high;
      if (c.low < lo) lo = c.low;
      const v = Number.isFinite(c.volume) && c.volume > 0 ? c.volume : 0;
      pv += ((c.high + c.low + c.close) / 3) * v;
      vol += v;
    }
    if (found && Number.isFinite(hi) && Number.isFinite(lo)) {
      sessionHigh = hi;
      sessionLow = lo;
      vwap = vol > 0 ? pv / vol : null;
    }
  }

  let previousDayHigh: number | null = null;
  let previousDayLow: number | null = null;
  for (let i = d1.length - 1; i >= 0; i--) {
    const c = d1[i] as Candle;
    if (c.time < dayStartSec) {
      // Accept only a bar that is the immediately preceding UTC day.
      if (dayStartSec - c.time <= 2 * 86_400) {
        previousDayHigh = c.high;
        previousDayLow = c.low;
      }
      break;
    }
  }

  return {
    sessionStart: dayStartSec,
    sessionDate,
    sessionHigh,
    sessionLow,
    previousDayHigh,
    previousDayLow,
    vwap,
  };
}

/**
 * Percent price change over the last `minutes` from M1 closes.
 * Returns null if candle coverage is insufficient or price data is stale.
 */
export function priceChangePct(m1: Candle[], nowMs: number, minutes: number): number | null {
  if (m1.length < 2) return null;
  const nowSec = Math.floor(nowMs / 1000);
  const last = m1[m1.length - 1] as Candle;
  // Reject if the series has not been updated for more than 3 minutes.
  if (nowSec - (last.time + 60) > 180) return null;
  const targetSec = Math.floor((nowMs - minutes * 60_000) / 60_000) * 60;
  const first = m1[0] as Candle;
  if (first.time > targetSec) return null;
  let ref: Candle | null = null;
  for (let i = m1.length - 1; i >= 0; i--) {
    const c = m1[i] as Candle;
    if (c.time <= targetSec) {
      ref = c;
      break;
    }
  }
  if (!ref || ref.close <= 0) return null;
  return ((last.close - ref.close) / ref.close) * 100;
}

export function lastDefined(series: (number | null)[]): number | null {
  for (let i = series.length - 1; i >= 0; i--) {
    const v = series[i];
    if (v !== undefined && v !== null && Number.isFinite(v)) return v;
  }
  return null;
}
