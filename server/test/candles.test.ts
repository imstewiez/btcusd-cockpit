import { describe, expect, it } from "vitest";
import type { RestCandle } from "../src/normalize/parsers";
import { CandleStore } from "../src/state/candles";
import type { Timeframe } from "../../shared/types";

const BASE = Date.UTC(2026, 11, 25, 12, 0, 0); // ms, aligned to minute/5m/15m/hour
const S = BASE / 1000; // seconds
const DAY_START_S = Date.UTC(2026, 11, 25) / 1000;

function rest(time: number, o = 100, h = 110, l = 90, c = 105, v = 10): RestCandle {
  return { time, open: o, high: h, low: l, close: c, volume: v };
}

const ALL_TFS: Timeframe[] = ["M1", "M5", "M15", "H1", "D1"];

describe("CandleStore — live trades", () => {
  it("builds OHLCV bars for every timeframe from live trades", () => {
    const store = new CandleStore();
    expect(store.isBackfilled).toEqual({ M1: false, M5: false, M15: false, H1: false, D1: false });

    const changed = store.applyLiveTrade({ ts: BASE + 1_000, price: 100, qty: 1 }, BASE + 2_000);
    expect(changed).toEqual(ALL_TFS);
    for (const tf of ALL_TFS) {
      expect(store.getCandles(tf)).toHaveLength(1);
    }
    expect(store.last("M1")).toEqual({ time: S, open: 100, high: 100, low: 100, close: 100, volume: 1 });
    expect(store.last("D1")?.time).toBe(DAY_START_S);

    // Same bucket: updates high/low/close/volume.
    store.applyLiveTrade({ ts: BASE + 2_000, price: 105, qty: 0.5 }, BASE + 2_500);
    store.applyLiveTrade({ ts: BASE + 3_000, price: 95, qty: 0.25 }, BASE + 3_500);
    expect(store.getCandles("M1")).toHaveLength(1);
    expect(store.last("M1")).toEqual({ time: S, open: 100, high: 105, low: 95, close: 95, volume: 1.75 });

    // New minute bucket: appended for M1/M5; still inside the same 15m/hour buckets.
    store.applyLiveTrade({ ts: BASE + 301_000, price: 200, qty: 1 }, BASE + 302_000);
    expect(store.getCandles("M1").map((c) => c.time)).toEqual([S, S + 300]);
    expect(store.last("M1")).toEqual({ time: S + 300, open: 200, high: 200, low: 200, close: 200, volume: 1 });
    expect(store.getCandles("M5").map((c) => c.time)).toEqual([S, S + 300]);
    expect(store.getCandles("M15")).toHaveLength(1);
    expect(store.last("M15")).toMatchObject({ time: S, open: 100, high: 200, low: 95, close: 200, volume: 2.75 });
    expect(store.getCandles("H1")).toHaveLength(1);
    expect(store.last("H1")).toMatchObject({ high: 200, volume: 2.75 });
  });

  it("rejects invalid and out-of-window trades", () => {
    const store = new CandleStore();
    expect(store.applyLiveTrade({ ts: BASE, price: 0, qty: 1 }, BASE)).toEqual([]);
    expect(store.applyLiveTrade({ ts: BASE, price: 100, qty: 0 }, BASE)).toEqual([]);
    expect(store.applyLiveTrade({ ts: BASE, price: 100, qty: -1 }, BASE)).toEqual([]);
    expect(store.applyLiveTrade({ ts: BASE, price: Number.NaN, qty: 1 }, BASE)).toEqual([]);
    // Older than 15 minutes relative to receive time
    expect(store.applyLiveTrade({ ts: BASE - 16 * 60_000, price: 100, qty: 1 }, BASE)).toEqual([]);
    // Too far in the future
    expect(store.applyLiveTrade({ ts: BASE + 6_000, price: 100, qty: 1 }, BASE)).toEqual([]);
    expect(store.getCandles("M1")).toEqual([]);
    expect(store.bufferedTrades).toBe(0);
  });

  it("rejects trades with unusable timestamps instead of fabricating receive time", () => {
    const store = new CandleStore();
    expect(store.applyLiveTrade({ ts: Number.NaN, price: 101, qty: 2 }, BASE + 4_000)).toEqual([]);
    expect(store.applyLiveTrade({ ts: 0, price: 101, qty: 2 }, BASE + 4_000)).toEqual([]);
    expect(store.getCandles("M1")).toEqual([]);
    expect(store.bufferedTrades).toBe(0);
  });

  it("withholds partial-session VWAP before midnight history is available", () => {
    const store = new CandleStore();
    store.applyLiveTrade({ ts: BASE + 1_000, price: 100, qty: 2 }, BASE + 1_000);
    store.applyLiveTrade({ ts: BASE + 61_000, price: 130, qty: 1 }, BASE + 61_000);
    expect(store.getVwap("M1")).toEqual([null, null]);
    const earlier = Array.from({ length: 144 }, (_, i) => rest(DAY_START_S + i * 300, 100, 100, 100, 100, 1));
    store.applyBackfill("M5", earlier, BASE + 62_000);
    // At 12:00 the second minute must not leak into VWAP. After 12:01 the
    // live HLC3 is (130 + 100 + 130) / 3 = 120 across every intraday chart.
    expect(store.getVwap("M1")[0]).toBe(100);
    for (const tf of ["M1", "M5", "M15", "H1"] as const) {
      expect(store.getVwap(tf).at(-1)).toBeCloseTo((100 * 144 + 120 * 3) / 147, 10);
    }
    expect(store.getVwap("D1")).toEqual([null]);
  });

  it("deduplicates snapshot IDs and counts late ticks without regressing the close", () => {
    const store = new CandleStore();
    const latest = { ts: BASE + 5_000, price: 105, qty: 1, id: "101" };
    store.applyLiveTrade(latest, BASE + 6_000);
    expect(store.applyLiveTrade(latest, BASE + 7_000)).toEqual([]);
    store.applyLiveTrade({ ts: BASE + 4_000, price: 99, qty: 2, id: "100" }, BASE + 8_000);
    expect(store.last("M5")).toMatchObject({ high: 105, low: 99, close: 105, volume: 3 });
  });

  it("prevents a reconnect snapshot from re-adding trades included in the REST bar", () => {
    const store = new CandleStore();
    store.applyBackfill("M5", [rest(S)], BASE + 20_000);
    store.applyLiveTrade({ ts: BASE + 5_000, price: 97, qty: 2, id: "1" }, BASE + 21_000);
    expect(store.last("M5")).toEqual(rest(S));
    expect(store.last("M1")?.volume).toBe(2);
    store.applyLiveTrade({ ts: BASE + 21_000, price: 102, qty: 1, id: "2" }, BASE + 22_000);
    expect(store.last("M5")).toMatchObject({ close: 102, volume: 11 });
  });

  it("repairs closed bars without duplicating them or truncating live history", () => {
    const store = new CandleStore();
    store.applyBackfill("M5", [rest(S - 900), rest(S - 300), rest(S)], BASE);
    store.applyLiveTrade({ ts: BASE + 500, price: 111, qty: 1 }, BASE + 1_000);
    const repair = [rest(S - 600), rest(S - 300, 100, 115, 95, 107, 12)];
    expect(store.applyBackfill("M5", repair, BASE + 2_000)).toBe(true);
    expect(store.applyBackfill("M5", repair, BASE + 2_000)).toBe(false);
    expect(store.getCandles("M5").map((b) => b.time)).toEqual([S - 900, S - 600, S - 300, S]);
    expect(store.getCandles("M5").at(-2)).toMatchObject({ high: 115, volume: 12, close: 107 });
    expect(store.last("M5")).toMatchObject({ close: 111, volume: 11 });
  });
});

describe("CandleStore — REST backfill merge", () => {
  it("replaces history with REST bars (sorted ascending) and enforces the per-timeframe limit", () => {
    const store = new CandleStore();
    const hist: RestCandle[] = [];
    for (let i = 0; i < 305; i++) hist.push(rest(S - i * 60, 100 + i, 110 + i, 90 + i, 105 + i, 1 + i));
    hist.push(rest(S + 60, 1, 1, 1, 1, 1)); // future bucket beyond current -> filtered
    store.applyBackfill("M1", hist, BASE + 10_000);

    const m1 = store.getCandles("M1");
    expect(m1).toHaveLength(300);
    expect(m1[0]?.time).toBe(S - 299 * 60);
    expect(m1[299]?.time).toBe(S);
    expect(m1[299]?.close).toBe(105); // newest REST bar (i=0)
    expect(m1[0]?.close).toBe(105 + 299);
    expect(store.isBackfilled.M1).toBe(true);
    expect(store.isBackfilled.M5).toBe(false);

    // D1 keeps 200 bars.
    const d1Hist: RestCandle[] = [];
    for (let i = 0; i < 250; i++) d1Hist.push(rest(DAY_START_S - i * 86_400, 1, 2, 0.5, 1.5, 10));
    store.applyBackfill("D1", d1Hist, BASE);
    expect(store.getCandles("D1")).toHaveLength(200);
    expect(store.getCandles("D1")[0]?.time).toBe(DAY_START_S - 199 * 86_400);
    expect(store.getCandles("D1")[199]?.time).toBe(DAY_START_S);
  });

  it("treats REST as authoritative for the in-progress bucket (no double counting)", () => {
    const store = new CandleStore();
    store.applyLiveTrade({ ts: BASE + 2_000, price: 100, qty: 1 }, BASE + 2_000);
    store.applyLiveTrade({ ts: BASE + 4_000, price: 102, qty: 1 }, BASE + 4_000);
    expect(store.last("M1")).toMatchObject({ time: S, volume: 2, high: 102 });

    // REST's current-bar bar already contains the earlier part of the bucket.
    store.applyBackfill(
      "M1",
      [rest(S - 60, 90, 95, 85, 92, 10), rest(S, 100, 103, 99, 101, 5)],
      BASE + 5_000,
    );
    const m1 = store.getCandles("M1");
    expect(m1).toHaveLength(2);
    expect(m1[1]).toMatchObject({ time: S, open: 100, high: 103, low: 99, close: 101, volume: 5 });

    // Subsequent live trades extend the REST in-progress bar normally.
    store.applyLiveTrade({ ts: BASE + 6_000, price: 104, qty: 0.5 }, BASE + 6_000);
    expect(store.last("M1")).toMatchObject({ time: S, high: 104, close: 104, volume: 5.5 });
  });

  it("preserves live bars when REST lacks them", () => {
    const store = new CandleStore();
    store.applyLiveTrade({ ts: BASE + 2_000, price: 100, qty: 1 }, BASE + 2_000); // bucket S (covered by REST below)
    store.applyLiveTrade({ ts: BASE + 124_000, price: 120, qty: 3 }, BASE + 124_000); // bucket S+120 (current)

    store.applyBackfill("M1", [rest(S - 60, 90, 95, 85, 92, 10), rest(S, 100, 103, 99, 101, 5)], BASE + 125_000);
    const m1 = store.getCandles("M1");
    expect(m1.map((c) => c.time)).toEqual([S - 60, S, S + 120]);
    // bucket S came from REST (volume 5), not REST+live (6)
    expect(m1[1]?.volume).toBe(5);
    // bucket S+120 exists only via WS
    expect(m1[2]).toEqual({ time: S + 120, open: 120, high: 120, low: 120, close: 120, volume: 3 });

    // Live trades keep extending and rolling after the merge.
    store.applyLiveTrade({ ts: BASE + 127_000, price: 121, qty: 2 }, BASE + 127_000);
    expect(store.last("M1")).toMatchObject({ time: S + 120, high: 121, close: 121, volume: 5 });
    store.applyLiveTrade({ ts: BASE + 181_000, price: 130, qty: 1 }, BASE + 181_000);
    expect(store.getCandles("M1").map((c) => c.time)).toEqual([S - 60, S, S + 120, S + 180]);
    expect(store.last("M1")).toMatchObject({ time: S + 180, open: 130, close: 130, volume: 1 });
  });

  it("retains the current bucket when REST history is older", () => {
    const store = new CandleStore();
    store.applyLiveTrade({ ts: BASE + 5_000, price: 100, qty: 2 }, BASE + 5_000);
    store.applyBackfill("M1", [rest(S - 60, 90, 95, 85, 92, 10)], BASE + 10_000);
    const m1 = store.getCandles("M1");
    expect(m1.map((c) => c.time)).toEqual([S - 60, S]);
    expect(m1[1]).toMatchObject({ time: S, open: 100, close: 100, volume: 2 });
    expect(store.last("M1")?.volume).toBe(2);
  });

  it("handles live trades that arrive before any backfill on an empty store", () => {
    const store = new CandleStore();
    store.applyLiveTrade({ ts: BASE + 62_000, price: 50, qty: 1 }, BASE + 62_000); // M1 bucket S+60
    // Backfill for M1 arrives covering up to S only (current bucket is S+60).
    store.applyBackfill("M1", [rest(S, 100, 110, 90, 105, 7)], BASE + 63_000);
    const m1 = store.getCandles("M1");
    expect(m1.map((c) => c.time)).toEqual([S, S + 60]);
    expect(m1[1]).toMatchObject({ time: S + 60, open: 50, close: 50, volume: 1 });
  });

  it("drops buffered trades older than 15 minutes when new live trades arrive", () => {
    const store = new CandleStore();
    store.applyLiveTrade({ ts: BASE + 1_000, price: 100, qty: 1 }, BASE + 1_000);
    expect(store.bufferedTrades).toBe(1);
    store.applyLiveTrade({ ts: BASE + 16 * 60_000, price: 110, qty: 1 }, BASE + 16 * 60_000);
    expect(store.bufferedTrades).toBe(1);
  });
});
