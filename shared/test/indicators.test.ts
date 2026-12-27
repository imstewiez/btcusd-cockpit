import { describe, expect, it } from "vitest";
import {
  chartVwap,
  computeSessionLevels,
  computeVwapSeries,
  lastDefined,
  priceChangePct,
  theoreticalLiquidationLevels,
} from "../indicators";
import type { Candle } from "../types";

const DAY = Date.UTC(2026, 11, 25) / 1000; // 2026-12-25T00:00:00Z in Unix seconds

function bar(time: number, o: number, h: number, l: number, c: number, v: number): Candle {
  return { time, open: o, high: h, low: l, close: c, volume: v };
}

describe("computeVwapSeries", () => {
  it("weights typical price by volume", () => {
    const candles = [
      bar(DAY, 100, 110, 100, 108, 10), // typical = 106
      bar(DAY + 300, 110, 120, 110, 118, 30), // typical = 116
    ];
    const series = computeVwapSeries(candles);
    expect(series[0]).toBeCloseTo(106, 10);
    expect(series[1]).toBeCloseTo((106 * 10 + 116 * 30) / 40, 10);
  });

  it("resets at each UTC day boundary", () => {
    const series = computeVwapSeries([
      bar(DAY, 100, 110, 100, 108, 10),
      bar(DAY + 86_400, 190, 210, 190, 200, 5), // next day, typical = 200
      bar(DAY + 86_400 + 300, 200, 220, 200, 210, 5), // typical = 210
    ]);
    expect(series[0]).toBeCloseTo(106, 10);
    expect(series[1]).toBeCloseTo(200, 10);
    expect(series[2]).toBeCloseTo(205, 10);
  });

  it("does not restart at a history boundary or bridge a missing M5 bucket", () => {
    const m5 = [-300, 0, 300, 900, 1200, 86400].map((t) => bar(DAY + t, 100, 100, 100, 100, 10));
    expect(computeVwapSeries(m5)).toEqual([null, 100, 100, null, null, 100]);
    const m15 = [0, 900, 86400].map((t) => bar(DAY + t, 100, 100, 100, 100, 10));
    expect(chartVwap(m5, m15, "M15")).toEqual([null, null, 100]);
  });

  it("uses each 15m close's own as-of VWAP and the latest forming M5 benchmark", () => {
    const m5 = [90, 100, 110, 140].map((p, i) => bar(DAY + 300 * i, p, p, p, p, 10));
    const m15 = [bar(DAY, 90, 110, 90, 110, 30), bar(DAY + 900, 140, 140, 140, 140, 10)];
    expect(chartVwap(m5, m15, "M15")).toEqual([100, 110]);
    expect(chartVwap(m5, [bar(DAY, 90, 140, 90, 140, 40)], "H1")).toEqual([110]);
    expect(computeSessionLevels(m5, [], (DAY + 910) * 1000).vwap).toBe(110);
  });

  it("ignores zero/invalid volume and returns null without volume", () => {
    const series = computeVwapSeries([
      bar(DAY, 100, 110, 100, 108, 0),
      bar(DAY + 300, 100, 110, 100, 108, Number.NaN),
      bar(DAY + 600, 100, 110, 100, 108, 10),
      bar(DAY + 900, 100, 140, 100, 130, 0),
    ]);
    expect(series[0]).toBeNull();
    expect(series[1]).toBeNull();
    expect(series[2]).toBeCloseTo(106, 10);
    expect(series[3]).toBeCloseTo(106, 10);
  });
});

describe("computeSessionLevels", () => {
  const nowMs = (DAY + 10 * 3600) * 1000; // 10:00 UTC
  // Continuous M5 coverage from the previous session through the current
  // bucket (09:55–10:00 UTC), with three marked bars carrying the extremes.
  const sessionBars: Candle[] = [bar(DAY - 300, 50, 200, 50, 60, 99)]; // previous session, ignored
  for (let t = DAY; t <= DAY + 35_700; t += 300) {
    if (t === DAY) sessionBars.push(bar(t, 100, 110, 95, 105, 10)); // typical 310/3
    else if (t === DAY + 18_000) sessionBars.push(bar(t, 105, 115, 100, 112, 20)); // typical 109
    else if (t === DAY + 35_700) sessionBars.push(bar(t, 112, 130, 90, 128, 30)); // typical 116
    else sessionBars.push(bar(t, 100, 101, 99, 100, 1)); // typical 100
  }
  const d1 = [bar(DAY - 2 * 86_400, 70, 90, 60, 80, 1), bar(DAY - 86_400, 90, 140, 80, 120, 1)];
  const expectedVwap = (103.33333333333333 * 10 + 100 * 117 + 109 * 20 + 116 * 30) / 177;

  it("computes session high/low/VWAP and previous-day high/low", () => {
    const lv = computeSessionLevels(sessionBars, d1, nowMs);
    expect(lv.sessionDate).toBe("2026-12-25");
    expect(lv.sessionStart).toBe(DAY);
    expect(lv.sessionHigh).toBe(130);
    expect(lv.sessionLow).toBe(90);
    expect(lv.vwap).toBeCloseTo(expectedVwap, 9);
    expect(lv.previousDayHigh).toBe(140);
    expect(lv.previousDayLow).toBe(80);
  });

  it("withholds session fields when candle coverage starts after the session open", () => {
    const lv = computeSessionLevels(sessionBars.slice(2), d1, nowMs); // first bar is 05:00 UTC
    expect(lv.sessionHigh).toBeNull();
    expect(lv.sessionLow).toBeNull();
    expect(lv.vwap).toBeNull();
    // Previous-day levels do not depend on intraday coverage.
    expect(lv.previousDayHigh).toBe(140);
    expect(lv.previousDayLow).toBe(80);
  });

  it("withholds session fields when the 00:00 UTC opening bar is missing", () => {
    // Previous-day bar exists and newest bar is current, but the bar opening
    // at midnight is absent: the session would be silently partial.
    const gapped = [sessionBars[0] as Candle, ...sessionBars.slice(2)];
    const lv = computeSessionLevels(gapped, d1, nowMs);
    expect(lv.sessionHigh).toBeNull();
    expect(lv.sessionLow).toBeNull();
    expect(lv.vwap).toBeNull();
  });

  it("withholds session fields when an intraday M5 bucket is missing", () => {
    // Remove a mid-session bar while keeping the open, the edges and recency.
    const gapped = sessionBars.filter((c) => c.time !== DAY + 6 * 3600);
    const lv = computeSessionLevels(gapped, d1, nowMs);
    expect(lv.sessionHigh).toBeNull();
    expect(lv.sessionLow).toBeNull();
    expect(lv.vwap).toBeNull();
  });

  it("withholds session fields when the newest bar is stale", () => {
    const staleNow = (DAY + 10 * 3600 + 2400) * 1000; // 40 min after last bar closed
    const lv = computeSessionLevels(sessionBars, d1, staleNow);
    expect(lv.sessionHigh).toBeNull();
    expect(lv.sessionLow).toBeNull();
    expect(lv.vwap).toBeNull();
    expect(computeSessionLevels(sessionBars, d1, nowMs + 16_000).vwap).toBeNull();
    expect(computeSessionLevels(sessionBars, d1, nowMs - 301_000).vwap).toBeNull();
  });

  it("withholds previous-day levels when the last D1 bar is older than the prior day", () => {
    const oldD1 = [bar(DAY - 3 * 86_400, 70, 90, 60, 80, 1)];
    const lv = computeSessionLevels(sessionBars, oldD1, nowMs);
    expect(lv.previousDayHigh).toBeNull();
    expect(lv.previousDayLow).toBeNull();
    expect(lv.sessionHigh).toBe(130);
    // A bar from exactly two days ago (~172800s old) must also be withheld.
    const twoDaysOld = [bar(DAY - 2 * 86_400, 70, 90, 60, 80, 1)];
    const lv2 = computeSessionLevels(sessionBars, twoDaysOld, nowMs);
    expect(lv2.previousDayHigh).toBeNull();
    expect(lv2.previousDayLow).toBeNull();
  });

  it("ignores an in-progress D1 bar stamped with the current day", () => {
    const withToday = [...d1, bar(DAY, 100, 999, 1, 128, 1)];
    const lv = computeSessionLevels(sessionBars, withToday, nowMs);
    expect(lv.previousDayHigh).toBe(140);
    expect(lv.previousDayLow).toBe(80);
  });
});

describe("priceChangePct", () => {
  const nowSec = DAY + 3600;
  const nowMs = nowSec * 1000;
  const m1: Candle[] = [];
  for (let i = 0; i < 60; i++) {
    const close = i === 45 ? 100 : i === 59 ? 105 : 100 + i * 0.01;
    m1.push(bar(DAY + i * 60, 100, 105, 99, close, 1));
  }
  // bar index 45 = DAY+2700 (15m before "now" target), index 59 = DAY+3540 (last bar)

  it("measures change from the bar at/before now - minutes", () => {
    expect(priceChangePct(m1, nowMs, 15)).toBeCloseTo(5, 10);
  });

  it("returns null when the series is stale", () => {
    expect(priceChangePct(m1, nowMs + 600_000, 15)).toBeNull();
  });

  it("returns null when coverage is shorter than the requested window", () => {
    expect(priceChangePct(m1.slice(50), nowMs, 15)).toBeNull();
  });

  it("returns null with fewer than two bars", () => {
    expect(priceChangePct([], nowMs, 15)).toBeNull();
    expect(priceChangePct([m1[0] as Candle], nowMs, 15)).toBeNull();
  });

  it("returns null when the target bar is missing rather than using an older bar", () => {
    const gapped = m1.filter((c) => c.time !== DAY + 2700);
    expect(priceChangePct(gapped, nowMs, 15)).toBeNull();
  });
});

describe("lastDefined", () => {
  it("returns the last finite non-null value", () => {
    expect(lastDefined([1, null, 2, null])).toBe(2);
    expect(lastDefined([1, null, Number.NaN])).toBe(1);
    expect(lastDefined([null, null])).toBeNull();
    expect(lastDefined([])).toBeNull();
  });
});

describe("theoreticalLiquidationLevels", () => {
  it("computes isolated 1/L adverse moves from the reference price", () => {
    const levels = theoreticalLiquidationLevels(100_000, [10, 25]);
    expect(levels).toEqual([
      { leverage: 10, longPrice: 90_000, shortPrice: 110_000, longDistancePct: -10, shortDistancePct: 10 },
      { leverage: 25, longPrice: 96_000, shortPrice: 104_000, longDistancePct: -4, shortDistancePct: 4 },
    ]);
  });

  it("ignores invalid prices and non-positive/non-finite leverage", () => {
    expect(theoreticalLiquidationLevels(0)).toEqual([]);
    expect(theoreticalLiquidationLevels(Number.NaN)).toEqual([]);
    expect(
      theoreticalLiquidationLevels(50_000, [0, 1, -5, Number.NaN, Number.POSITIVE_INFINITY]),
    ).toEqual([]);
  });
});
