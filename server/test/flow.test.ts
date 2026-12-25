import { describe, expect, it } from "vitest";
import { FLOW_SOURCE_LABELS, FlowTracker } from "../src/state/flow";

const T0 = Date.UTC(2026, 11, 25, 12, 0, 0); // aligned to a whole second
const OPTS_BINANCE = { sourceLabel: FLOW_SOURCE_LABELS.binance as string, healthSource: "binance" };
const OPTS_BYBIT = { sourceLabel: FLOW_SOURCE_LABELS.bybit as string, healthSource: "bybit" };

const buy = (price: number, qtyBtc: number) => ({ price, qtyBtc, isBuy: true });
const sell = (price: number, qtyBtc: number) => ({ price, qtyBtc, isBuy: false });

describe("FlowTracker", () => {
  it("starts empty and waiting", () => {
    const t = new FlowTracker();
    const s = t.snapshot(T0, OPTS_BINANCE);
    expect(s.source).toBe("waiting for taker trades");
    expect(s.ts).toBeNull();
    expect(s.observedSince).toBeNull();
    for (const k of ["1m", "5m", "15m"] as const) {
      expect(s.windows[k]).toMatchObject({
        ready: false,
        coverageSec: 0,
        buyBtc: 0,
        sellBtc: 0,
        deltaBtc: 0,
        deltaPct: null,
      });
    }
    expect(s.tradeCount).toBe(0);
    expect(s.cvdBtc).toBe(0);
    expect(s.cvdUsd).toBe(0);
  });

  it("aggregates taker buys/sells, USD notional, delta and CVD as trades arrive", () => {
    const t = new FlowTracker();
    t.ingest("binance", buy(50_000, 0.01), T0);
    let s = t.snapshot(T0 + 1_000, OPTS_BINANCE);
    expect(s.source).toBe("Binance USD-M perp aggTrade");
    expect(s.healthSource).toBe("binance");
    expect(s.ts).toBe(T0);
    expect(s.observedSince).toBe(T0);
    expect(s.tradeCount).toBe(1);
    expect(s.cvdBtc).toBeCloseTo(0.01, 12);
    expect(s.cvdUsd).toBeCloseTo(500, 9);
    const w = s.windows["1m"];
    expect(w.ready).toBe(false);
    expect(w.coverageSec).toBe(1);
    expect(w.windowSec).toBe(60);
    expect(w.buyBtc).toBeCloseTo(0.01, 12);
    expect(w.sellBtc).toBe(0);
    expect(w.deltaBtc).toBeCloseTo(0.01, 12);
    expect(w.buyUsd).toBeCloseTo(500, 9);
    expect(w.deltaUsd).toBeCloseTo(500, 9);
    expect(w.deltaPct).toBe(100);

    t.ingest("binance", sell(50_200, 0.01), T0 + 3_000);
    s = t.snapshot(T0 + 4_000, OPTS_BINANCE);
    expect(s.tradeCount).toBe(2);
    expect(s.cvdBtc).toBeCloseTo(0, 12);
    expect(s.cvdUsd).toBeCloseTo(-2, 9);
    const w1 = s.windows["1m"];
    expect(w1.buyBtc).toBeCloseTo(0.01, 12);
    expect(w1.sellBtc).toBeCloseTo(0.01, 12);
    expect(w1.deltaBtc).toBeCloseTo(0, 12);
    expect(w1.buyUsd).toBeCloseTo(500, 9);
    expect(w1.sellUsd).toBeCloseTo(502, 9);
    expect(w1.deltaUsd).toBeCloseTo(-2, 9);
    expect(w1.deltaPct).toBeCloseTo(0, 9);
    expect(w1.coverageSec).toBe(4);
    expect(w1.ready).toBe(false);
  });

  it("marks a window ready only after its full span and drops buckets outside the rolling window", () => {
    const t = new FlowTracker();
    t.ingest("binance", buy(50_000, 0.01), T0); // bucket sec = T0/1000
    t.ingest("binance", sell(50_100, 0.02), T0 + 2_000); // bucket sec + 2

    // At exactly 60s after the first trade the 1m window is ready, but the
    // bucket from exactly 60s ago has rolled out of the rolling window.
    const s = t.snapshot(T0 + 60_000, OPTS_BINANCE);
    const w1 = s.windows["1m"];
    expect(w1.ready).toBe(true);
    expect(w1.coverageSec).toBe(60);
    expect(w1.buyBtc).toBe(0);
    expect(w1.sellBtc).toBeCloseTo(0.02, 12);
    expect(w1.deltaBtc).toBeCloseTo(-0.02, 12);
    expect(w1.deltaPct).toBe(-100);

    const w5 = s.windows["5m"];
    expect(w5.ready).toBe(false);
    expect(w5.coverageSec).toBe(60);
    expect(w5.buyBtc).toBeCloseTo(0.01, 12);
    expect(w5.sellBtc).toBeCloseTo(0.02, 12);
    expect(w5.deltaBtc).toBeCloseTo(-0.01, 12);
    expect(w5.deltaPct).toBeCloseTo(((0.01 - 0.02) / 0.03) * 100, 9);

    const s5 = t.snapshot(T0 + 300_000, OPTS_BINANCE);
    expect(s5.windows["5m"].ready).toBe(true);
    expect(s5.windows["5m"].coverageSec).toBe(300);
    expect(s5.windows["5m"].buyBtc).toBe(0);
    expect(s5.windows["5m"].sellBtc).toBeCloseTo(0.02, 12);
    expect(s5.windows["15m"].ready).toBe(false);
    expect(s5.windows["15m"].coverageSec).toBe(300);
    expect(s5.windows["1m"].buyBtc).toBe(0);
    expect(s5.windows["1m"].deltaPct).toBeNull();

    const s15 = t.snapshot(T0 + 900_000, OPTS_BINANCE);
    expect(s15.windows["15m"].ready).toBe(true);
    expect(s15.windows["15m"].coverageSec).toBe(900);
    // Only the trade from T0+2s is still inside the 15m rolling window.
    expect(s15.windows["15m"].buyBtc).toBe(0);
    expect(s15.windows["15m"].sellBtc).toBeCloseTo(0.02, 12);
    expect(s15.windows["15m"].deltaPct).toBe(-100);
    expect(s15.tradeCount).toBe(2); // cumulative counters are not reset by quiet periods
  });

  it("resets windows and CVD after a feed gap longer than 5s", () => {
    const t = new FlowTracker();
    t.ingest("binance", buy(50_000, 0.01), T0);
    t.ingest("binance", buy(50_000, 0.02), T0 + 5_000); // exactly 5s: still continuous
    let s = t.snapshot(T0 + 5_500, OPTS_BINANCE);
    expect(s.tradeCount).toBe(2);
    expect(s.observedSince).toBe(T0);
    expect(s.cvdBtc).toBeCloseTo(0.03, 12);

    t.ingest("binance", sell(49_000, 0.03), T0 + 11_000); // 6s gap -> reset
    s = t.snapshot(T0 + 11_500, OPTS_BINANCE);
    expect(s.tradeCount).toBe(1);
    expect(s.observedSince).toBe(T0 + 11_000);
    expect(s.ts).toBe(T0 + 11_000);
    expect(s.cvdBtc).toBeCloseTo(-0.03, 12);
    expect(s.cvdUsd).toBeCloseTo(-1470, 9);
    expect(s.windows["1m"].buyBtc).toBe(0);
    expect(s.windows["1m"].sellBtc).toBeCloseTo(0.03, 12);
    expect(s.windows["1m"].coverageSec).toBe(0.5);
    expect(s.windows["15m"].ready).toBe(false);
  });

  it("resets when the active venue switches (never blends venues)", () => {
    const t = new FlowTracker();
    t.ingest("binance", buy(50_000, 0.01), T0);
    t.ingest("binance", buy(50_000, 0.01), T0 + 2_000);
    t.ingest("bybit", sell(50_000, 0.04), T0 + 3_000);
    const s = t.snapshot(T0 + 3_500, OPTS_BYBIT);
    expect(s.source).toBe(FLOW_SOURCE_LABELS.bybit);
    expect(s.healthSource).toBe("bybit");
    expect(s.tradeCount).toBe(1);
    expect(s.observedSince).toBe(T0 + 3_000);
    expect(s.cvdBtc).toBeCloseTo(-0.04, 12);
    expect(s.windows["1m"].buyBtc).toBe(0);
    expect(s.windows["1m"].sellBtc).toBeCloseTo(0.04, 12);
  });

  it("ignores invalid trades", () => {
    const t = new FlowTracker();
    t.ingest("binance", { price: 0, qtyBtc: 1, isBuy: true }, T0);
    t.ingest("binance", { price: 50_000, qtyBtc: 0, isBuy: true }, T0);
    t.ingest("binance", { price: 50_000, qtyBtc: -1, isBuy: false }, T0);
    t.ingest("binance", { price: Number.NaN, qtyBtc: 1, isBuy: true }, T0);
    const s = t.snapshot(T0, OPTS_BINANCE);
    expect(s.ts).toBeNull();
    expect(s.observedSince).toBeNull();
    expect(s.tradeCount).toBe(0);
    expect(s.source).toBe("waiting for taker trades");
  });

  it("keeps bucket memory bounded while preserving recent windows", () => {
    const t = new FlowTracker();
    for (let i = 0; i < 1500; i++) {
      t.ingest("binance", buy(100, 1), T0 + i * 1000);
    }
    const s = t.snapshot(T0 + 1_499_000, OPTS_BINANCE);
    expect(s.windows["1m"].buyBtc).toBe(60); // buckets now-59s .. now
    expect(s.windows["5m"].buyBtc).toBe(300);
    expect(s.windows["15m"].buyBtc).toBe(900);
    expect(s.tradeCount).toBe(1500);
  });

  it("exposes source labels for the two venues", () => {
    expect(FLOW_SOURCE_LABELS.binance).toContain("Binance");
    expect(FLOW_SOURCE_LABELS.bybit).toContain("Bybit");
  });
});
