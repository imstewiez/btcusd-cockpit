import { describe, expect, it } from "vitest";
import { OiTracker } from "../src/state/oi";

const T = Date.UTC(2026, 11, 25, 12, 0, 0);

describe("OiTracker", () => {
  it("starts empty with all windows unready", () => {
    const t = new OiTracker();
    expect(t.latest()).toBeNull();
    const w = t.windows(T);
    for (const k of ["1m", "5m", "15m", "1h"] as const) {
      expect(w[k]).toEqual({ ready: false, windowSec: { "1m": 60, "5m": 300, "15m": 900, "1h": 3600 }[k], spanSec: null, deltaBtc: null, deltaPct: null });
    }
  });

  it("computes rolling deltas against the newest sample at or before the window target", () => {
    const t = new OiTracker();
    t.record(T - 3_600_000, 100);
    t.record(T - 1_800_000, 105);
    t.record(T - 900_000, 110);
    t.record(T - 60_000, 108);
    t.record(T, 112);

    const w = t.windows(T);
    // 1m target = T-60s: exact sample at T-60s (108)
    expect(w["1m"]).toEqual({ ready: true, windowSec: 60, spanSec: 60, deltaBtc: 4, deltaPct: (4 / 108) * 100 });
    // 5m target = T-5m: newest sample <= target is T-15m (110); actual span 15m is reported
    expect(w["5m"]).toEqual({ ready: true, windowSec: 300, spanSec: 900, deltaBtc: 2, deltaPct: (2 / 110) * 100 });
    // 15m target = T-15m: exact sample (110)
    expect(w["15m"]).toEqual({ ready: true, windowSec: 900, spanSec: 900, deltaBtc: 2, deltaPct: (2 / 110) * 100 });
    // 1h target = T-60m: exact sample (100)
    expect(w["1h"]).toEqual({ ready: true, windowSec: 3600, spanSec: 3600, deltaBtc: 12, deltaPct: 12 });
  });

  it("reports negative deltas", () => {
    const t = new OiTracker();
    t.record(T - 60_000, 200);
    t.record(T, 190);
    const w = t.windows(T);
    expect(w["1m"]).toMatchObject({ ready: true, deltaBtc: -10, deltaPct: -5 });
  });

  it("keeps windows unready until a sample older than the window exists", () => {
    const t = new OiTracker();
    t.record(T - 60_000, 100);
    t.record(T, 105);
    const w = t.windows(T);
    expect(w["1m"]).toMatchObject({ ready: true, deltaBtc: 5, spanSec: 60 });
    expect(w["5m"].ready).toBe(false);
    expect(w["15m"].ready).toBe(false);
    expect(w["1h"].ready).toBe(false);
  });

  it("ignores invalid samples and out-of-order/duplicate timestamps", () => {
    const t = new OiTracker();
    t.record(Number.NaN, 100);
    t.record(T, Number.NaN);
    t.record(T, -5);
    t.record(T, 0);
    expect(t.latest()).toBeNull();

    t.record(T, 100);
    t.record(T, 101); // same timestamp replaces the value
    expect(t.latest()).toEqual({ ts: T, oiBtc: 101 });
    t.record(T - 1000, 50); // older timestamp ignored
    expect(t.latest()).toEqual({ ts: T, oiBtc: 101 });
    t.record(T + 1000, 103);
    expect(t.latest()).toEqual({ ts: T + 1000, oiBtc: 103 });
  });

  it("keeps a comparison sample up to 1h + 15m old and reports its actual span", () => {
    const t = new OiTracker();
    t.record(T - 4_500_000, 100);
    t.record(T, 110);
    const w = t.windows(T);
    // 1h target = T-3600s: the comparison sample is 15m older than the target.
    expect(w["1h"]).toEqual({
      ready: true,
      windowSec: 3600,
      spanSec: 4500,
      deltaBtc: 10,
      deltaPct: 10,
    });
    expect(w["15m"]).toMatchObject({ ready: true, spanSec: 4500 });
  });

  it("prunes samples older than 1h + 15m as newer samples arrive", () => {
    const t = new OiTracker();
    t.seed([{ ts: T - 6_000_000, oiBtc: 50 }]); // 100 min before T: kept by seed until a newer sample arrives
    t.record(T - 60_000, 104); // prunes anything older than (T-60s) - 75m, dropping the 50 seed
    t.record(T, 110);
    const w = t.windows(T);
    expect(w["1m"]).toEqual({ ready: true, windowSec: 60, spanSec: 60, deltaBtc: 6, deltaPct: (6 / 104) * 100 });
    // The 100-minute-old seed is gone, so wider windows have no comparison sample.
    expect(w["5m"].ready).toBe(false);
    expect(w["15m"].ready).toBe(false);
    expect(w["1h"].ready).toBe(false);
  });

  it("seeds from persisted samples, merging, deduplicating and filtering", () => {
    const t = new OiTracker();
    t.record(T - 30_000, 100);
    t.seed([
      { ts: T - 600_000, oiBtc: 80 },
      { ts: T - 120_000, oiBtc: 90 },
      { ts: T - 30_000, oiBtc: 101 }, // duplicate ts: the already-recorded value in memory wins
      { ts: T - 60_000, oiBtc: 95 },
      { ts: T - 60_000, oiBtc: 96 }, // duplicate inside seed: last wins
      { ts: Number.NaN, oiBtc: 5 },
      { ts: T, oiBtc: 0 }, // non-positive OI dropped
    ]);
    expect(t.latest()).toEqual({ ts: T - 30_000, oiBtc: 100 });
    t.record(T, 110);
    const w = t.windows(T);
    // 1m target T-60s -> 96, latest 110
    expect(w["1m"]).toMatchObject({ ready: true, deltaBtc: 14, spanSec: 60, deltaPct: (14 / 96) * 100 });
    // 5m target T-5m -> newest sample <= target is T-10m (80); actual span 600s
    expect(w["5m"]).toMatchObject({ ready: true, deltaBtc: 30, spanSec: 600, deltaPct: (30 / 80) * 100 });
    expect(w["15m"].ready).toBe(false);
  });
});
