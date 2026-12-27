import { TF_SECONDS } from "./timeframes";
import type { Candle, Timeframe } from "./types";

/**
 * Rolling session VWAP series. Resets at 00:00 UTC each day.
 * Uses typical price (H+L+C)/3 weighted by bar volume. A partial session
 * or a gap invalidates the remaining values through the next UTC reset.
 */
export function computeVwapSeries(m5: Candle[]): (number | null)[] {
  const totals = sessionTotals(m5);
  return m5.map((c) => average(totals.get(c.time)));
}

interface VwapTotal { pv: number; volume: number }

function average(total: VwapTotal | undefined): number | null {
  return total && total.volume > 0 ? total.pv / total.volume : null;
}

function accumulate(prev: VwapTotal, bar: Candle): VwapTotal {
  const v = Number.isFinite(bar.volume) && bar.volume > 0 ? bar.volume : 0;
  return { pv: prev.pv + ((bar.high + bar.low + bar.close) / 3) * v, volume: prev.volume + v };
}

function sessionTotals(m5: Candle[]): Map<number, VwapTotal> {
  const totals = new Map<number, VwapTotal>();
  for (const bar of m5) {
    const previous = bar.time % 86_400 === 0 ? { pv: 0, volume: 0 } : totals.get(bar.time - 300);
    if (previous) totals.set(bar.time, accumulate(previous, bar));
  }
  return totals;
}

/** Project one UTC-session benchmark onto all intraday charts. */
export function chartVwap(m5: Candle[], bars: Candle[], tf: Timeframe): (number | null)[] {
  if (tf === "M5") return computeVwapSeries(m5);
  const latest = m5.at(-1);
  if (!latest || tf === "D1") return bars.map(() => null);
  const totals = sessionTotals(m5);
  const step = TF_SECONDS[tf];
  return bars.map((bar, i) => {
    // The active candle includes the live M5 bucket at all chart resolutions.
    if (i === bars.length - 1 && Math.floor(bar.time / 300) * 300 <= latest.time && latest.time < bar.time + step) {
      return average(totals.get(latest.time));
    }
    if (tf !== "M1") return average(totals.get(bar.time + step - 300));
    if ((bar.time + 60) % 300 === 0) return average(totals.get(bar.time - 240));

    // Historical M1 bars must not see the final high, low or volume of an
    // unfinished M5 candle. Rebuild only its elapsed minutes (at most four).
    const start = Math.floor(bar.time / 300) * 300;
    const prev = start % 86_400 === 0 ? { pv: 0, volume: 0 } : totals.get(start - 300);
    if (!prev || !totals.has(start)) return null;
    const partial = { ...bar };
    for (let t = bar.time - 60, j = i - 1; t >= start; t -= 60, j--) {
      const minute = bars[j];
      if (!minute || minute.time !== t) return null;
      partial.high = Math.max(partial.high, minute.high);
      partial.low = Math.min(partial.low, minute.low);
      partial.volume += minute.volume;
    }
    return average(accumulate(prev, partial));
  });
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
  // Coverage: at least one earlier bar, M5 buckets continuous from the 00:00
  // UTC session open through the newest bar (no gap at open or intraday), and
  // the newest bar recent. Sparse or gapped coverage withholds session fields.
  const times = new Set(m5.map((c) => c.time));
  let contiguous = last !== undefined && last.time >= dayStartSec && last.time < dayStartSec + 86_400;
  for (let t = dayStartSec; contiguous && t <= (last as Candle).time; t += 300) {
    if (!times.has(t)) contiguous = false;
  }
  const covered =
    first !== undefined &&
    last !== undefined &&
    first.time <= dayStartSec &&
    contiguous &&
    last.time <= nowMs / 1000 &&
    nowMs / 1000 - (last.time + 300) <= 15;

  if (covered) {
    let hi = -Infinity;
    let lo = Infinity;
    let totals = { pv: 0, volume: 0 };
    let found = false;
    for (const c of m5) {
      if (c.time + 300 <= dayStartSec) continue; // belongs to previous session
      if (c.time >= dayStartSec + 86_400) break;
      found = true;
      if (c.high > hi) hi = c.high;
      if (c.low < lo) lo = c.low;
      totals = accumulate(totals, c);
    }
    if (found && Number.isFinite(hi) && Number.isFinite(lo)) {
      sessionHigh = hi;
      sessionLow = lo;
      vwap = average(totals);
    }
  }

  let previousDayHigh: number | null = null;
  let previousDayLow: number | null = null;
  for (let i = d1.length - 1; i >= 0; i--) {
    const c = d1[i] as Candle;
    if (c.time < dayStartSec) {
      // Accept only a bar that is the immediately preceding UTC day (never 2 days ago).
      if (dayStartSec - c.time === 86_400) {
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
  if (!Number.isFinite(last.close) || last.close <= 0) return null;
  if (!Number.isFinite(last.time) || last.time > nowSec) return null;
  // Reject if the series has not been updated for more than 3 minutes.
  if (nowSec - (last.time + 60) > 180) return null;
  const targetSec = Math.floor((nowMs - minutes * 60_000) / 60_000) * 60;
  const ref = m1.find((c) => c.time === targetSec);
  // Require the exact target-minute bar; falling back to an older bar after a
  // gap would misreport a longer-span change as the requested window.
  if (!ref || !Number.isFinite(ref.close) || ref.close <= 0) return null;
  return ((last.close - ref.close) / ref.close) * 100;
}

export function lastDefined(series: (number | null)[]): number | null {
  for (let i = series.length - 1; i >= 0; i--) {
    const v = series[i];
    if (v !== undefined && v !== null && Number.isFinite(v)) return v;
  }
  return null;
}

export interface LeverageLevel {
  leverage: number;
  /** Isolated-margin long liquidation price for an entry at the reference price. */
  longPrice: number;
  /** Isolated-margin short liquidation price for an entry at the reference price. */
  shortPrice: number;
  /** Signed distance from entry in percent (negative below, positive above). */
  longDistancePct: number;
  shortDistancePct: number;
}

/**
 * Theoretical isolated-margin liquidation prices for entries at `price`,
 * ignoring maintenance margin, fees and funding. A 1/L adverse move wipes the
 * margin. Pure arithmetic: these are not observed positions or predictions.
 */
export function theoreticalLiquidationLevels(price: number, leverages: readonly number[] = [10, 25, 50, 100]): LeverageLevel[] {
  if (!Number.isFinite(price) || price <= 0) return [];
  const out: LeverageLevel[] = [];
  for (const L of leverages) {
    if (!Number.isFinite(L) || L <= 1) continue;
    out.push({
      leverage: L,
      longPrice: price - price / L,
      shortPrice: price + price / L,
      longDistancePct: -100 / L,
      shortDistancePct: 100 / L,
    });
  }
  return out;
}
