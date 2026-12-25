import { describe, expect, it } from "vitest";
import { LIQUIDATION_COVERAGE_NOTE, LIQUIDATION_SOURCES, LiquidationTracker } from "../src/state/liquidations";
import type { Liquidation } from "../../shared/types";

const NOW = Date.UTC(2026, 11, 25, 12, 0, 0);

function liq(over: Partial<Liquidation> = {}): Liquidation {
  return {
    ts: NOW - 10_000,
    exchange: "Binance",
    side: "long",
    price: 49_000,
    qty: 0.1,
    notionalUsd: 4_900,
    ...over,
  };
}

describe("LiquidationTracker", () => {
  it("starts empty and always labelled observed/partial", () => {
    const t = new LiquidationTracker();
    const s = t.snapshot(NOW);
    expect(s.observed).toBe(true);
    expect(s.coverageNote).toBe(LIQUIDATION_COVERAGE_NOTE);
    expect(s.sources).toEqual(LIQUIDATION_SOURCES);
    expect(s.ts).toBeNull();
    expect(s.recent).toEqual([]);
    expect(s.longUsd5m).toBe(0);
    expect(s.shortUsd5m).toBe(0);
    expect(s.longUsd1h).toBe(0);
    expect(s.shortUsd1h).toBe(0);
    expect(s.longCount1h).toBe(0);
    expect(s.shortCount1h).toBe(0);
    expect(s.coverageNote).toContain("Observed samples only");
    expect(s.coverageNote).toContain("notional estimated");
  });

  it("splits long vs short totals across the 5m and 1h windows", () => {
    const t = new LiquidationTracker();
    t.add(liq({ ts: NOW - 10_000, side: "long", notionalUsd: 1_000 }), NOW);
    t.add(liq({ ts: NOW - 20_000, side: "short", notionalUsd: 2_000, exchange: "Bybit" }), NOW);
    t.add(liq({ ts: NOW - 400_000, side: "long", notionalUsd: 500 }), NOW); // 6.6m ago: 1h only
    t.add(liq({ ts: NOW - 3_000_000, side: "short", notionalUsd: 700 }), NOW); // 50m ago: 1h only

    const s = t.snapshot(NOW);
    expect(s.longUsd5m).toBe(1_000);
    expect(s.shortUsd5m).toBe(2_000);
    expect(s.longUsd1h).toBe(1_500);
    expect(s.shortUsd1h).toBe(2_700);
    expect(s.longCount1h).toBe(2);
    expect(s.shortCount1h).toBe(2);
    expect(s.ts).toBe(NOW - 10_000); // latest event timestamp
    expect(s.recent.map((e) => e.notionalUsd)).toEqual([1_000, 2_000, 500, 700]); // newest first
  });

  it("drops events older than one hour as time advances and ignores late events", () => {
    const t = new LiquidationTracker();
    t.add(liq({ ts: NOW - 10_000, side: "long", notionalUsd: 1_000 }), NOW);
    t.add(liq({ ts: NOW - 3_000_000, side: "short", notionalUsd: 2_000 }), NOW);
    // Snapshot 6 minutes later: 5m window is empty, 1h window still holds both.
    const s1 = t.snapshot(NOW + 360_000);
    expect(s1.longUsd5m).toBe(0);
    expect(s1.shortUsd5m).toBe(0);
    expect(s1.longUsd1h).toBe(1_000);
    expect(s1.shortUsd1h).toBe(2_000);
    // Snapshot 61 minutes later: both are outside the 1h window.
    const s2 = t.snapshot(NOW + 3_650_000);
    expect(s2).toEqual({
      observed: true,
      coverageNote: LIQUIDATION_COVERAGE_NOTE,
      sources: LIQUIDATION_SOURCES,
      ts: null,
      recent: [],
      longUsd5m: 0,
      shortUsd5m: 0,
      longUsd1h: 0,
      shortUsd1h: 0,
      longCount1h: 0,
      shortCount1h: 0,
    });
    // Events older than the 1h window (+1 min grace) are rejected at ingestion.
    t.add(liq({ ts: NOW - 3_700_000, side: "long", notionalUsd: 9_999 }), NOW);
    const s3 = t.snapshot(NOW + 3_650_000);
    expect(s3.recent).toEqual([]);
    expect(s3.longUsd1h).toBe(0);
    expect(s3.ts).toBeNull();
  });

  it("keeps only the 8 most recent events in newest-first order", () => {
    const t = new LiquidationTracker();
    for (let i = 0; i < 12; i++) {
      t.add(liq({ ts: NOW - 60_000 + i * 1_000, side: i % 2 === 0 ? "long" : "short", notionalUsd: i + 1 }), NOW);
    }
    const s = t.snapshot(NOW);
    expect(s.recent).toHaveLength(8);
    expect(s.recent.map((e) => e.notionalUsd)).toEqual([12, 11, 10, 9, 8, 7, 6, 5]);
    expect(s.ts).toBe(NOW - 60_000 + 11_000);
  });

  it("ignores invalid events", () => {
    const t = new LiquidationTracker();
    t.add(liq({ qty: 0 }), NOW);
    t.add(liq({ price: 0 }), NOW);
    t.add(liq({ notionalUsd: 0 }), NOW);
    t.add(liq({ ts: Number.NaN }), NOW);
    t.add(liq({ notionalUsd: Number.POSITIVE_INFINITY }), NOW);
    expect(t.snapshot(NOW).ts).toBeNull();
  });
});
