import { describe, expect, it } from "vitest";
import {
  computeSessionLevels,
  computeVwapSeries,
  lastDefined,
  priceChangePct,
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
  const sessionBars = [
    bar(DAY - 300, 50, 200, 50, 60, 99), // previous session, ignored in H/L/VWAP
    bar(DAY, 100, 110, 95, 105, 10), // typical 103.333…
    bar(DAY + 18_000, 105, 115, 100, 112, 20), // typical 109
    bar(DAY + 35_700, 112, 130, 90, 128, 30), // typical 116, last bar of the 10:00 bucket
  ];
  const d1 = [bar(DAY - 2 * 86_400, 70, 90, 60, 80, 1), bar(DAY - 86_400, 90, 140, 80, 120, 1)];
  const expectedVwap = (103.33333333333333 * 10 + 109 * 20 + 116 * 30) / 60;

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

  it("withholds session fields when the newest bar is stale", () => {
    const staleNow = (DAY + 10 * 3600 + 2400) * 1000; // 40 min after last bar closed
    const lv = computeSessionLevels(sessionBars, d1, staleNow);
    expect(lv.sessionHigh).toBeNull();
    expect(lv.sessionLow).toBeNull();
    expect(lv.vwap).toBeNull();
  });

  it("withholds previous-day levels when the last D1 bar is older than the prior day", () => {
    const oldD1 = [bar(DAY - 3 * 86_400, 70, 90, 60, 80, 1)];
    const lv = computeSessionLevels(sessionBars, oldD1, nowMs);
    expect(lv.previousDayHigh).toBeNull();
    expect(lv.previousDayLow).toBeNull();
    expect(lv.sessionHigh).toBe(130);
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
});

describe("lastDefined", () => {
  it("returns the last finite non-null value", () => {
    expect(lastDefined([1, null, 2, null])).toBe(2);
    expect(lastDefined([1, null, Number.NaN])).toBe(1);
    expect(lastDefined([null, null])).toBeNull();
    expect(lastDefined([])).toBeNull();
  });
});
