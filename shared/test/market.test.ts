import { describe, expect, it } from "vitest";
import { analyzeMarket, dayStats, emaSeries } from "../market";
import { TF_SECONDS, TIMEFRAMES } from "../timeframes";
import type { Candle, Timeframe } from "../types";

const END = Date.UTC(2026, 11, 25) / 1000;
const NOW = END * 1000 + 1_000;

function bar(time: number, close = 100): Candle {
  return { time, open: close, close, high: close + 1, low: close - 1, volume: 10 };
}

function history(count: number, getClose = (_i: number) => 100, tf: Timeframe = "M5"): Candle[] {
  return Array.from({ length: count }, (_, i) => bar(END - (count - i) * TF_SECONDS[tf], getClose(i)));
}

describe("analyzeMarket", () => {
  it.each(TIMEFRAMES)("uses the last closed %s candle even when a new one is forming", (tf) => {
    const closed = history(60, (i) => 100 + i, tf);
    const read = analyzeMarket([...closed, bar(END, 50)], tf, NOW);
    expect(read).toEqual(analyzeMarket(closed, tf, NOW));
    expect(read).toMatchObject({
      trend: "up", close: 159, closedBars: 60, closeTime: END,
      ema20: 149.5, ema50: 134.5, atr: 2, rsi: 100, volumeRatio: 1,
      rangeHigh: 160, rangeLow: 139, support: null, resistance: null,
    });
  });

  it("only labels a downtrend when price and both averages agree", () => {
    const bars = history(55, (i) => 100 - i);
    expect(analyzeMarket(bars, "M5", NOW)).toMatchObject({ trend: "down", rsi: 0 });
    const bounce = [...bars.slice(0, -1), bar(END - 300, 58)];
    expect(analyzeMarket(bounce, "M5", NOW).trend).toBe("mixed");
    // Decimal prices must not produce a trend through floating point drift.
    const flat = analyzeMarket(history(50, () => 70_000.04), "M5", NOW);
    expect(flat.trend).toBe("mixed");
    expect(flat.rsi).toBeNull(); // no movement, ratio undefined
  });

  it("uses 14 changes for the Wilder seed, then includes gaps from the previous close in ATR", () => {
    const bars = history(16, (i) => i <= 14 ? 100 + i : 100);
    // 14 gains of 1, followed by a loss of 14. Last true range = 114 - 99 = 15.
    const read = analyzeMarket(bars, "M5", NOW);
    expect(read.rsi).toBeCloseTo(100 * 13 / 27, 9);
    expect(read.atr).toBeCloseTo((13 * 2 + 15) / 14, 9);
    expect(analyzeMarket(bars.slice(-14), "M5", NOW)).toMatchObject({ rsi: null, atr: null });
  });

  it("compares the latest close and volume against 20 earlier bars, then updates the range", () => {
    const bars = history(21);
    bars[20] = { ...bar(END - 300, 110), volume: 35 };
    expect(analyzeMarket(bars, "M5", NOW, -10)).toMatchObject({
      rangeHigh: 101, rangeLow: 89, close: 100, volumeRatio: 3.5, rangeBreak: "above",
    });
    bars[20] = bar(END - 300, 99);
    expect(analyzeMarket(bars, "M5", NOW).rangeBreak).toBe("inside"); // equality
    bars[20] = bar(END - 300, 98);
    expect(analyzeMarket(bars, "M5", NOW).rangeBreak).toBe("below");
    expect(analyzeMarket(bars.slice(1), "M5", NOW)).toMatchObject({
      rangeBreak: null, volumeRatio: null, rangeHigh: 101, rangeLow: 97,
    });
    for (const b of bars.slice(0, 20)) b.volume = 0;
    expect(analyzeMarket(bars, "M5", NOW).volumeRatio).toBeNull();
  });

  it("finds the nearest strictly confirmed pivots and ignores the open candle for confirmation", () => {
    const bars = history(12);
    bars[2]!.low = 90;
    bars[2]!.high = 110;
    bars[5]!.low = 95;
    bars[5]!.high = 105;
    bars[10]!.high = 102;
    bars[10]!.low = 98;
    expect(analyzeMarket([...bars, bar(END)], "M5", NOW, 3)).toMatchObject({
      support: 98, resistance: 108,
    });
    // Broken pivots stay invalid even after price returns. Tied lows/highs are not pivots.
    for (const i of [8, 9]) bars[i] = bar(bars[i]!.time, 94);
    for (const i of [10, 11]) bars[i] = bar(bars[i]!.time, 106);
    expect(analyzeMarket(bars, "M5", NOW)).toMatchObject({ support: 90, resistance: 110 });
  });

  it("drops pivots outside the 60-bar lookback", () => {
    const bars = history(65);
    bars[3]!.low = 95;
    bars[3]!.high = 105;
    expect(analyzeMarket(bars, "M5", NOW)).toMatchObject({ support: null, resistance: null });
  });

  it("restarts studies after missing or malformed candles and withholds stale reads", () => {
    const bars = history(100);
    const empty = analyzeMarket([], "M5", NOW);
    expect(empty).toMatchObject({ closedBars: 0, closeTime: null, close: null, trend: null });
    expect(analyzeMarket(bars, "M5", NOW + 300_000)).toEqual(empty);
    expect(analyzeMarket(bars, "M5", NaN)).toEqual(empty);
    expect(analyzeMarket(bars, "M5", NOW, -100)).toEqual(empty);
    bars.splice(50, 1);
    expect(analyzeMarket(bars, "M5", NOW)).toMatchObject({
      closedBars: 49, ema20: 100, ema50: null, trend: null,
    });
    bars.at(-4)!.high = 80;
    expect(analyzeMarket(bars, "M5", NOW)).toMatchObject({
      closedBars: 3, ema20: null, rangeHigh: null, atr: null,
    });
    bars.at(-1)!.volume = NaN;
    expect(analyzeMarket(bars, "M5", NOW)).toEqual(empty);
  });
});

describe("emaSeries", () => {
  it("seeds with the SMA, applies the offset once and aligns with the chart across a gap", () => {
    const bars = history(8, (i) => i === 3 ? 110 : 100 + i);
    bars.splice(4, 1);
    bars.push(bar(END));
    expect(emaSeries(bars, 3, "M5", NOW, 2)).toEqual([null, null, 103, 107.5, null, null, 108, null]);
    expect(emaSeries(bars, 0, "M5", NOW)).toEqual(bars.map(() => null));
  });

  it("agrees with the summary for irregular real-valued price changes", () => {
    const bars = history(100, (i) => 100 + Math.sin(i));
    bars[44]!.low = NaN;
    const read = analyzeMarket(bars, "M5", NOW, -2);
    expect(emaSeries(bars, 20, "M5", NOW, -2).at(-1)).toEqual(read.ema20);
    expect(emaSeries(bars, 50, "M5", NOW, -2).at(-1)).toEqual(read.ema50);
  });
});

describe("dayStats", () => {
  it("uses the last 288 completed 5m bars, excludes the live candle and adjusts absolute prices", () => {
    const bars = history(300);
    bars[11] = bar(bars[11]!.time, 500);
    bars[12]!.open = 99;
    bars[299] = bar(END - 300, 104);
    bars.push(bar(END, 600));
    expect(dayStats(bars, NOW, 1)).toEqual({
      open: 100, high: 106, low: 100, close: 105, change: 5, changePct: 5, volume: 2880, closeTime: END,
    });
  });

  it("withholds partial, stale or nonconsecutive windows", () => {
    expect(dayStats(history(287), NOW)).toBeNull();
    expect(dayStats(history(288), NOW + 300_000)).toBeNull();
    const bars = history(300);
    bars.splice(13, 1);
    expect(dayStats(bars, NOW)).toBeNull();
  });
});
