import { floorToTimeframe, TF_SECONDS } from "./timeframes";
import type { Candle, Timeframe } from "./types";

export interface MarketRead {
  /** Consecutive, fully elapsed candles ending at the last expected close. */
  closedBars: number;
  closeTime: number | null; // Unix seconds
  close: number | null;
  trend: "up" | "down" | "mixed" | null;
  ema20: number | null;
  ema50: number | null;
  rsi: number | null;
  atr: number | null;
  /** Last completed volume divided by the mean of the 20 bars before it. */
  volumeRatio: number | null;
  support: number | null;
  resistance: number | null;
  /** High and low of the last 20 closed bars, for the next candle to test. */
  rangeHigh: number | null;
  rangeLow: number | null;
  /** Last close versus the 20 bars *before* that close. */
  rangeBreak: "above" | "below" | "inside" | null;
}

export interface DayStats {
  open: number;
  high: number;
  low: number;
  close: number;
  closeTime: number; // Unix seconds
  volume: number; // BTC
  change: number;
  changePct: number;
}

function validBar(c: Candle, offset: number): boolean {
  return Number.isFinite(c.high + offset) && c.low > 0 && c.low + offset > 0 &&
    c.low <= Math.min(c.open, c.close) && Math.max(c.open, c.close) <= c.high &&
    Number.isFinite(c.volume) && c.volume >= 0;
}

/** Skip unfinished candles. A gap resets every study that spans it. */
function closedRun(candles: readonly Candle[], tf: Timeframe, nowMs: number, offset: number): Candle[] {
  const boundary = floorToTimeframe(nowMs, tf) / 1000;
  const step = TF_SECONDS[tf];
  let end = candles.length;
  while (end && candles[end - 1]!.time >= boundary) end--;
  let start = end;
  let expected = boundary - step;
  while (start) {
    const bar = candles[start - 1]!;
    if (bar.time !== expected || !validBar(bar, offset)) break;
    start--;
    expected -= step;
  }
  return candles.slice(start, end);
}

/** SMA seed, then EMA with alpha = 2/(period+1). */
function movingAverage(period: number) {
  let count = 0;
  let value = 0;
  return (price: number): number | null => {
    count++;
    const alpha = count <= period ? 1 / count : 2 / (period + 1);
    value += (price - value) * alpha;
    return count < period ? null : value;
  };
}

/** Chart values align one-to-one with the source candles. Gaps restart the seed. */
export function emaSeries(
  candles: readonly Candle[], period: number, tf: Timeframe, nowMs: number, offset = 0,
): (number | null)[] {
  const boundary = floorToTimeframe(nowMs, tf) / 1000;
  const step = TF_SECONDS[tf];
  if (!Number.isInteger(period) || period < 1) return candles.map(() => null);
  let average = movingAverage(period);
  let prevTime: number | null = null;
  return candles.map((bar) => {
    if (!(bar.time < boundary) || bar.time % step !== 0 || !validBar(bar, offset)) {
      prevTime = null;
      return null;
    }
    if (prevTime === null || bar.time !== prevTime + step) average = movingAverage(period);
    prevTime = bar.time;
    const value = average(bar.close);
    return value === null ? null : value + offset;
  });
}

function wilderStudies(bars: Candle[]) {
  // Both studies need a prior close, then 14 complete changes to seed the average.
  const period = 14;
  if (bars.length <= period) return { rsi: null, atr: null };
  let gain = 0;
  let loss = 0;
  let atr = 0;
  for (let i = 1; i < bars.length; i++) {
    const bar = bars[i]!;
    const prev = bars[i - 1]!.close;
    const change = bar.close - prev;
    const tr = Math.max(prev, bar.high) - Math.min(prev, bar.low);
    // Arithmetic mean for the first 14 observations, then Wilder smoothing.
    const divisor = Math.min(i, period);
    gain += (Math.max(0, change) - gain) / divisor;
    loss += (Math.max(0, -change) - loss) / divisor;
    atr += (tr - atr) / divisor;
  }
  return { rsi: gain + loss > 0 ? 100 * (gain / (gain + loss)) : null, atr };
}

/** A pivot needs two closed neighbors on each side. Any later close through it invalidates it. */
function swings(bars: Candle[], offset: number) {
  const last = bars.at(-1)!.close;
  let support: number | null = null;
  let resistance: number | null = null;
  let minClose = last;
  let maxClose = last;
  const start = Math.max(0, bars.length - 60);
  for (let i = bars.length - 1; i >= start + 2; i--) {
    const { high, low, close } = bars[i]!;
    if (i + 2 < bars.length) {
      const neighbors = [bars[i - 2]!, bars[i - 1]!, bars[i + 1]!, bars[i + 2]!];
      if (low < last && low <= minClose && neighbors.every((bar) => bar.low > low)) {
        support = Math.max(support ?? -Infinity, low + offset);
      }
      if (high > last && high >= maxClose && neighbors.every((bar) => bar.high < high)) {
        resistance = Math.min(resistance ?? Infinity, high + offset);
      }
    }
    minClose = Math.min(minClose, close);
    maxClose = Math.max(maxClose, close);
  }
  return { support, resistance };
}

function extremes(bars: Candle[]) {
  return {
    high: Math.max(...bars.map((bar) => bar.high)),
    low: Math.min(...bars.map((bar) => bar.low)),
  };
}

/**
 * Takes raw spot candles. Add the manual MT5 offset only to absolute prices.
 * The UI separately gates live readings on spot and hub connection health.
 */
export function analyzeMarket(
  candles: readonly Candle[], tf: Timeframe, nowMs: number, offset = 0,
): MarketRead {
  const bars = closedRun(candles, tf, nowMs, offset);
  const last = bars.at(-1);
  const read: MarketRead = {
    closedBars: bars.length, closeTime: null, close: null, trend: null,
    ema20: null, ema50: null, rsi: null, atr: null, volumeRatio: null,
    support: null, resistance: null, rangeHigh: null, rangeLow: null, rangeBreak: null,
  };
  if (!last) return read;
  read.closeTime = last.time + TF_SECONDS[tf];
  read.close = last.close + offset;
  const fast = movingAverage(20);
  const slow = movingAverage(50);
  for (const bar of bars) {
    read.ema20 = fast(bar.close);
    read.ema50 = slow(bar.close);
  }
  if (read.ema20 !== null && read.ema50 !== null) {
    if (last.close > read.ema20 && read.ema20 > read.ema50) read.trend = "up";
    else if (last.close < read.ema20 && read.ema20 < read.ema50) read.trend = "down";
    else read.trend = "mixed";
  }
  if (read.ema20 !== null) read.ema20 += offset;
  if (read.ema50 !== null) read.ema50 += offset;
  if (bars.length >= 20) {
    const range = extremes(bars.slice(-20));
    read.rangeHigh = range.high + offset;
    read.rangeLow = range.low + offset;
  }
  if (bars.length >= 21) {
    const prior = bars.slice(-21, -1);
    const { high, low } = extremes(prior);
    read.rangeBreak = last.close > high ? "above" : last.close < low ? "below" : "inside";
    const mean = prior.reduce((sum, bar) => sum + bar.volume, 0) / prior.length;
    if (mean > 0) read.volumeRatio = last.volume / mean;
  }
  return { ...read, ...wilderStudies(bars), ...swings(bars, offset) };
}

/** Rolling 24h to the last 5m close. A partial window is never extrapolated. */
export function dayStats(m5: readonly Candle[], nowMs: number, offset = 0): DayStats | null {
  const count = TF_SECONDS.D1 / TF_SECONDS.M5;
  const bars = closedRun(m5, "M5", nowMs, offset).slice(-count);
  if (bars.length !== count) return null;
  const { high, low } = extremes(bars);
  const last = bars.at(-1)!;
  const open = bars[0]!.open + offset;
  const change = last.close - bars[0]!.open;
  return {
    open, high: high + offset, low: low + offset, close: last.close + offset,
    closeTime: last.time + TF_SECONDS.M5, change, changePct: 100 * change / open,
    volume: bars.reduce((sum, bar) => sum + bar.volume, 0),
  };
}
