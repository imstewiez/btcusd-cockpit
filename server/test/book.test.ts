import { describe, expect, it } from "vitest";
import { BOOK_BANDS, OrderBookTracker } from "../src/state/book";

const SNAP = {
  bids: [
    [99.98, 2], // 0.02% -> band 0
    [99.97, 1], // 0.03% -> band 0
    [99.9, 1], // 0.10% -> band 1
    [99.8, 1], // 0.20% -> band 2
    [99.6, 1], // 0.40% -> band 3
    [99.2, 1], // 0.80% -> band 4
    [97.0, 1], // 3.00% -> band 5
  ] as [number, number][],
  asks: [
    [100.02, 1], // 0.02% -> band 0
    [100.1, 1], // 0.10% -> band 1
    [100.2, 1], // 0.20% -> band 2
    [100.4, 1], // 0.40% -> band 3
    [100.8, 1], // 0.80% -> band 4
    [103.0, 1], // 3.00% -> band 5
  ] as [number, number][],
};

describe("OrderBookTracker", () => {
  it("defines six percent-distance bands", () => {
    expect(BOOK_BANDS.map((b) => b.label)).toEqual([
      "0–0.05%",
      "0.05–0.15%",
      "0.15–0.30%",
      "0.30–0.60%",
      "0.60–1.00%",
      "> 1.00%",
    ]);
    expect(BOOK_BANDS[5]?.toPct).toBeNull();
  });

  it("returns null before any snapshot", () => {
    const t = new OrderBookTracker();
    expect(t.levelCount).toBe(0);
    expect(t.getState(1_000)).toBeNull();
    t.applyChanges([{ side: "bid", price: 100, size: 1 }], 1_000); // ignored without snapshot
    expect(t.getState(1_500)).toBeNull();
  });

  it("computes mid, spread, top levels and USD bands from a full snapshot", () => {
    const t = new OrderBookTracker();
    t.applySnapshot(SNAP, 1_000);
    const s = t.getState(1_000);
    expect(s).not.toBeNull();
    if (!s) return;

    expect(s.source).toBe("Coinbase Exchange BTC-USD level2");
    expect(s.healthSource).toBe("coinbase_book");
    expect(s.ts).toBe(1_000);
    expect(s.mid).toBeCloseTo(100, 10);
    expect(s.spread).toBeCloseTo(0.04, 10);
    expect(s.levelCount).toBe(13);

    // Levels sorted by price: bids descending, asks ascending.
    expect(s.bids.map((l) => l.price)).toEqual([99.98, 99.97, 99.9, 99.8, 99.6, 99.2, 97]);
    expect(s.asks.map((l) => l.price)).toEqual([100.02, 100.1, 100.2, 100.4, 100.8, 103]);
    expect(s.bids[0]).toEqual({ price: 99.98, qty: 2, usd: 199.96 });
    expect(s.asks[0]?.usd).toBeCloseTo(100.02, 10);

    // Band 0 aggregates the two best bids and the best ask.
    const b0 = s.bands[0]!;
    expect(s.bands).toHaveLength(6);
    expect(b0.label).toBe("0–0.05%");
    expect(b0.fromPct).toBe(0);
    expect(b0.toPct).toBe(0.05);
    expect(b0.bidUsd).toBeCloseTo(99.98 * 2 + 99.97, 9);
    expect(b0.askUsd).toBeCloseTo(100.02, 9);
    expect(b0.imbalance).toBeCloseTo((299.93 - 100.02) / (299.93 + 100.02), 10);

    // Each remaining band holds exactly one bid and one ask.
    const expected: [number, number, number][] = [
      [99.9, 100.1, 1],
      [99.8, 100.2, 2],
      [99.6, 100.4, 3],
      [99.2, 100.8, 4],
      [97.0, 103.0, 5],
    ];
    for (const [bid, ask, idx] of expected) {
      const b = s.bands[idx]!;
      expect(b.bidUsd).toBeCloseTo(bid, 9);
      expect(b.askUsd).toBeCloseTo(ask, 9);
      expect(b.imbalance).toBeCloseTo((bid - ask) / (bid + ask), 10);
    }
  });

  it("caps top levels at 12 per side and keeps the closest levels", () => {
    const t = new OrderBookTracker();
    const bids: [number, number][] = [];
    for (let i = 0; i < 20; i++) bids.push([99.99 - i * 0.01, 1]);
    t.applySnapshot({ bids, asks: [[100.01, 1], [100.05, 2]] }, 1_000);
    const s = t.getState(1_000)!;
    expect(s.bids).toHaveLength(12);
    expect(s.bids[0]?.price).toBeCloseTo(99.99, 10);
    expect(s.bids[11]?.price).toBeCloseTo(99.88, 10);
    expect(s.asks).toHaveLength(2);
    expect(s.levelCount).toBe(22);
  });

  it("returns null when either side is empty", () => {
    const t = new OrderBookTracker();
    t.applySnapshot({ bids: [[99.9, 1]], asks: [] }, 1_000);
    expect(t.getState(1_000)).toBeNull();
  });

  it("marks empty bands with null imbalance when only one side has liquidity", () => {
    const t = new OrderBookTracker();
    t.applySnapshot({ bids: [[99.99, 1]], asks: [[102.0, 1]] }, 1_000);
    const s = t.getState(1_000)!;
    // mid = 100.995; bid is ~1% away (>0.6-1.0 band?), ask is within 1.00-? compute from labels present
    const emptyBands = s.bands.filter((b) => b.bidUsd === 0 && b.askUsd === 0);
    for (const b of emptyBands) expect(b.imbalance).toBeNull();
    const nonEmpty = s.bands.filter((b) => b.bidUsd + b.askUsd > 0);
    expect(nonEmpty.length).toBeGreaterThanOrEqual(1);
    for (const b of nonEmpty) {
      const expected = (b.bidUsd - b.askUsd) / (b.bidUsd + b.askUsd);
      expect(b.imbalance).toBeCloseTo(expected, 10);
    }
  });

  it("recomputes at most every minIntervalMs and applies l2 updates (including deletions)", () => {
    const t = new OrderBookTracker();
    t.applySnapshot({ bids: [[99.98, 1], [99.9, 1]], asks: [[100.02, 1]] }, 1_000);
    const first = t.getState(1_000, 500);
    expect(first?.levelCount).toBe(3);

    // Update the best bid upwards at t=1_100.
    t.applyChanges([{ side: "bid", price: 99.99, size: 4 }], 1_100);
    expect(t.levelCount).toBe(4);
    // Too soon: cached object returned until 500ms have elapsed since last compute.
    expect(t.getState(1_200, 500)).toBe(first);
    const second = t.getState(1_500, 500);
    expect(second).not.toBe(first);
    expect(second?.mid).toBeCloseTo((99.99 + 100.02) / 2, 10);
    expect(second?.spread).toBeCloseTo(0.03, 10);
    expect(second?.bids[0]).toEqual({ price: 99.99, qty: 4, usd: 399.96 });
    expect(second?.levelCount).toBe(4);

    // Zero size deletes a level; unchanged cache while no change is pending.
    t.applyChanges([{ side: "bid", price: 99.9, size: 0 }], 2_000);
    expect(t.levelCount).toBe(3);
    const third = t.getState(2_000, 500);
    expect(third?.bids.map((l) => l.price)).toEqual([99.99, 99.98]);
    expect(third?.levelCount).toBe(3);
    // No dirty flag: same cached object even much later.
    expect(t.getState(9_999, 500)).toBe(third);

    // Updating an existing level to a new size does not add a level.
    t.applyChanges([{ side: "ask", price: 100.02, size: 5 }], 9_999);
    const fourth = t.getState(10_500, 500);
    expect(fourth?.levelCount).toBe(3);
    expect(fourth?.asks[0]?.qty).toBe(5);
  });

  it("ignores a fresh applySnapshot replacing the book completely", () => {
    const t = new OrderBookTracker();
    t.applySnapshot({ bids: [[99.0, 1]], asks: [[101.0, 1]] }, 1_000);
    t.getState(1_000);
    t.applySnapshot({ bids: [[50.0, 2]], asks: [[50.1, 2]] }, 2_000);
    const s = t.getState(2_000, 500);
    expect(s).not.toBeNull();
    if (!s) return;
    expect(s.levelCount).toBe(2); // one bid level + one ask level
    expect(s.mid).toBeCloseTo(50.05, 10);
    expect(s.spread).toBeCloseTo(0.1, 10);
    expect(s.bids.map((l) => l.price)).toEqual([50.0]);
    expect(s.asks.map((l) => l.price)).toEqual([50.1]);
  });
});
