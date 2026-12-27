import { describe, expect, it } from "vitest";
import { comparisonSeries } from "../comparison";
import type { ContextQuote } from "../context";
import type { Candle, Timeframe } from "../types";

const start = Date.UTC(2026, 11, 24, 15);
const now = start + 24 * 3_600_000;
const step = 15 * 60_000;

function data(interval = step, tf: Timeframe = "M15") {
  const candles: Record<Timeframe, Candle[]> = { M1: [], M5: [], M15: [], H1: [], D1: [] };
  const points = [100, 103, 105, 94].map((value, i) => ({ ts: start + i * interval, value }));
  const quote: ContextQuote = {
    id: "NDX", label: "Nasdaq 100", url: "", source: "Yahoo Finance", period: "session",
    points, ts: points.at(-1)!.ts, value: 94, changePct: -6, unit: "index", status: "delayed",
  };
  candles[tf] = [50, 51, 53, 54].map((close, i) => ({
    time: (start - interval + i * interval) / 1000,
    open: close, close, high: close + 1, low: close - 1, volume: 5,
  }));
  return { quote, candles };
}

describe("comparisonSeries", () => {
  it("uses close timestamps, not opens, and indexes both series to the first match", () => {
    const { quote, candles } = data();
    quote.points.unshift({ ts: start - step, value: 130 });
    const { points, stepMs } = comparisonSeries(quote, candles, now);
    expect(stepMs).toBe(step);
    expect(points).toHaveLength(4);
    expect(points[0]).toMatchObject({ ts: start, value: 100, btc: 50, btcPct: 0, valuePct: 0 });
    expect(points[3]!.btcPct).toBeCloseTo(8);
    expect(points[3]!.valuePct).toBeCloseTo(-6);
  });

  it("compares ETH on exact 5m closes and never fills in a missing sample", () => {
    const { quote, candles } = data(step / 3, "M5");
    quote.period = "24h";
    quote.unit = "usd";
    candles.M5.splice(1, 1);
    const { points, stepMs } = comparisonSeries(quote, candles, now);
    expect(stepMs).toBe(300_000);
    expect(points.map((p) => p.btc)).toEqual([50, 53, 54]);
    expect(points.map((p) => p.value)).toEqual([100, 105, 94]);
  });

  it("excludes future buckets and previous trading sessions", () => {
    const { quote, candles } = data();
    quote.points.unshift({ ts: start - 20 * step, value: 1000 });
    candles.M15.unshift({ ...candles.M15[0]!, time: (start - 21 * step) / 1000 });
    const { points } = comparisonSeries(quote, candles, start + 3 * step - 1);
    expect(points.map((p) => p.ts)).toEqual([start, start + step, start + 2 * step]);
  });

  it("ignores an isolated metadata quote even when it happens to sit on a BTC close", () => {
    const { quote, candles } = data();
    quote.ts = start + step * 20;
    quote.points.push({ ts: quote.ts, value: 998 });
    candles.M15.push({ ...candles.M15[0]!, time: (quote.ts - step) / 1000 });
    const { points } = comparisonSeries(quote, candles, now);
    expect(points).toHaveLength(4);
    expect(points.at(-1)).toMatchObject({ ts: start + 3 * step, value: 94, btc: 54 });
  });

  it("does not round timestamps, double count adjacent closes or present too few matches as a comparison", () => {
    const { quote, candles } = data();
    quote.points[0]!.ts += 1000;
    quote.points[2]!.ts -= 1000;
    const { points } = comparisonSeries(quote, candles, now);
    expect(points.map((p) => p.value)).toEqual([100, 103, 105, 94]);
    expect(points.every((p) => p.btc === null && p.valuePct === null)).toBe(true);
  });

  it("keeps yield, sentiment and stale history in original units and hides unavailable data", () => {
    const { quote, candles } = data();
    const raw = (patch: Partial<ContextQuote>) => comparisonSeries({ ...quote, ...patch }, candles, now).points;
    expect(raw({ unit: "percent" })[0]).toMatchObject({ btc: null, value: 100, valuePct: null });
    expect(raw({ status: "stale" })[0]).toMatchObject({ btc: null, value: 100, valuePct: null });
    expect(raw({ status: "unavailable" })).toEqual([]);
    const points = [0, 20, 33].map((value, i) => ({ ts: start - (2 - i) * 86_400_000, value }));
    expect(raw({ period: "daily", unit: "score", points }).map((p) => p.value)).toEqual([0, 20, 33]);
  });
});
