import { describe, expect, it } from "vitest";
import type { OptionsState } from "../../shared/types";
import { Hub } from "../src/hub";
import type { Logger } from "../src/logger";
import type { BinanceMarkPrice, BybitTickerFields, RatioPoint } from "../src/normalize/parsers";
import type { OiTracker } from "../src/state/oi";

const silent: Logger = { debug() {}, info() {}, warn() {}, error() {} };
const T0 = 1_800_000_000_000;

function bybitFields(over: Partial<BybitTickerFields> = {}): BybitTickerFields {
  return {
    markPrice: 50_000,
    indexPrice: 49_990,
    lastPrice: 49_999,
    bid1Price: 49_999,
    ask1Price: 50_001,
    openInterest: 3_000,
    openInterestValue: 150_000_000,
    fundingRate: 0.0001,
    nextFundingTime: T0 + 3_600_000,
    fundingIntervalHour: 8,
    highPrice24h: 51_000,
    lowPrice24h: 49_000,
    volume24h: 1_234,
    ...over,
  };
}

function mark(fundingRate: number | null): BinanceMarkPrice {
  return {
    mark: 50_010,
    index: 50_000,
    fundingRate,
    nextFundingTime: T0 + 2_400_000,
    ts: T0,
  };
}

function point(ts: number, ratio: number): RatioPoint {
  const primaryPct = (ratio / (1 + ratio)) * 100;
  return { ts, ratio, primaryPct, secondaryPct: 100 - primaryPct };
}

const options: OptionsState = {
  source: "Deribit",
  ts: T0,
  expiryCount: 1,
  putOiBtc: 20,
  callOiBtc: 65,
  totalOiBtc: 85,
  putCallRatio: 20 / 65,
  putVolumeBtc: 10,
  callVolumeBtc: 7,
  volumePutCallRatio: 10 / 7,
  nearestExpiry: "26DEC26",
  nearestExpiryTs: T0 + 3_600_000,
  maxPainStrike: 90_000,
  atmStrike: 90_000,
  atmIvPct: 60,
  underlyingPrice: 90_000,
  strikes: [{ strike: 90_000, callOi: 5, putOi: 15 }],
};

interface AnalyticsInternals {
  bybit: BybitTickerFields;
  bybitUpdatedAt: number;
  binanceMark: { mark: BinanceMarkPrice; receivedAt: number } | null;
  binanceOi: { oiBtc: number; ts: number } | null;
  okx: { oiBtc: number; oiUsd: number; fundingPct: number; nextFundingTime: number; ts: number } | null;
  binanceStats: {
    snap: {
      globalAccounts: RatioPoint[] | null;
      topAccounts: RatioPoint[] | null;
      topPositions: RatioPoint[] | null;
      taker: RatioPoint[] | null;
    };
    ts: number;
  } | null;
  bybitAccounts: { points: RatioPoint[]; ts: number } | null;
  options: OptionsState | null;
  fearGreed: { value: number; label: string; ts: number } | null;
  aggregateOiTracker: OiTracker;
}

function makeHub() {
  const hub = new Hub({ dbPath: ":memory:", now: T0, logger: silent });
  const inner = hub as unknown as AnalyticsInternals;
  return { hub, inner };
}

function seedAnalytics(hub: Hub, inner: AnalyticsInternals): void {
  for (const src of [
    "binance_oi",
    "binance_stats",
    "bybit",
    "bybit_ratio",
    "okx",
    "binance",
    "deribit_options",
    "fear_greed",
  ]) {
    hub.health.beat(src, { receivedAt: T0 });
  }
  inner.bybit = bybitFields();
  inner.bybitUpdatedAt = T0;
  inner.binanceMark = { mark: mark(0.0002), receivedAt: T0 };
  inner.binanceOi = { oiBtc: 1_000, ts: T0 };
  inner.okx = { oiBtc: 2_000, oiUsd: 100_000_000, fundingPct: 0.01, nextFundingTime: T0 + 3_600_000, ts: T0 };
  inner.binanceStats = {
    snap: {
      globalAccounts: [point(T0 - 300_000, 1.2), point(T0, 1.5)],
      topAccounts: null,
      topPositions: [point(T0, 2.0)],
      taker: [point(T0, 3.0)],
    },
    ts: T0,
  };
  inner.bybitAccounts = { points: [point(T0 - 300_000, 1.6), point(T0, 2.0)], ts: T0 };
  inner.options = options;
  inner.fearGreed = { value: 15, label: "Extreme Fear", ts: T0 };
}

describe("Hub analytics: aggregate OI and funding gates", () => {
  it("emits totals and mean only when all three venues are fresh, then withholds them", () => {
    const { hub, inner } = makeHub();
    try {
      seedAnalytics(hub, inner);
      inner.aggregateOiTracker.record(T0 - 60_000, 5_000);
      inner.aggregateOiTracker.record(T0, 6_000);

      const snap = hub.buildSnapshot(T0);
      expect(snap.oiAggregate).toMatchObject({ complete: true, totalBtc: 6_000, totalUsd: 300_000_000 });
      expect(snap.oiAggregate.venues.map((v) => [v.venue, v.openInterestBtc, v.fresh])).toEqual([
        ["Binance", 1_000, true],
        ["Bybit", 3_000, true],
        ["OKX", 2_000, true],
      ]);
      expect(snap.oiAggregate.windows["1m"]).toMatchObject({ ready: true, deltaBtc: 1_000, deltaPct: 20 });

      expect(snap.fundingOverview.complete).toBe(true);
      expect(snap.fundingOverview.meanPct).toBeCloseTo((0.02 + 0.01 + 0.01) / 3, 10);
      expect(snap.fundingOverview.venues.map((v) => [v.venue, v.ratePct])).toEqual([
        ["Binance", 0.02],
        ["Bybit", 0.01],
        ["OKX", 0.01],
      ]);

      // One venue reconnecting: aggregate totals, windows and funding mean vanish.
      hub.health.setReconnecting(["okx"], "socket closed");
      const partial = hub.buildSnapshot(T0 + 1_000);
      expect(partial.oiAggregate.complete).toBe(false);
      expect(partial.oiAggregate.totalBtc).toBeNull();
      expect(partial.oiAggregate.totalUsd).toBeNull();
      expect(partial.oiAggregate.windows["1m"]).toMatchObject({ ready: false, deltaBtc: null, deltaPct: null });
      expect(partial.oiAggregate.venues.find((v) => v.venue === "OKX")).toMatchObject({
        openInterestBtc: null,
        openInterestUsd: null,
        fresh: false,
      });
      // Remaining venues still show their own fresh OI (never presented as a total).
      expect(partial.oiAggregate.venues.find((v) => v.venue === "Binance")).toMatchObject({
        openInterestBtc: 1_000,
        openInterestUsd: 50_000_000,
        fresh: true,
      });
      expect(partial.fundingOverview.complete).toBe(false);
      expect(partial.fundingOverview.meanPct).toBeNull();
      expect(partial.fundingOverview.venues.find((v) => v.venue === "OKX")).toMatchObject({
        ratePct: null,
        fresh: false,
      });
      expect(partial.fundingOverview.venues.find((v) => v.venue === "Bybit")?.ratePct).toBe(0.01);
    } finally {
      hub.stop();
    }
  });

  it("ages each venue out after its own freshness window", () => {
    const { hub, inner } = makeHub();
    try {
      seedAnalytics(hub, inner);
      // Transport polls still succeed at T0+20s, but the underlying venue data
      // timestamps remain T0: at T0+26s Binance/OKX (25s) are stale while Bybit (30s) is fresh.
      for (const src of ["binance_oi", "bybit", "okx", "binance"]) {
        hub.health.beat(src, { receivedAt: T0 + 20_000 });
      }
      const snap = hub.buildSnapshot(T0 + 26_000);
      expect(snap.oiAggregate.complete).toBe(false);
      expect(snap.oiAggregate.totalBtc).toBeNull();
      expect(snap.oiAggregate.venues).toMatchObject([
        { venue: "Binance", fresh: false, openInterestBtc: null },
        { venue: "Bybit", fresh: true, openInterestBtc: 3_000 },
        { venue: "OKX", fresh: false, openInterestBtc: null },
      ]);
      // Funding: Binance mark (15s) stale; Bybit (30s) and OKX (25s) still fresh.
      expect(snap.fundingOverview.complete).toBe(false);
      expect(snap.fundingOverview.meanPct).toBeNull();
      expect(snap.fundingOverview.venues).toMatchObject([
        { venue: "Binance", fresh: false, ratePct: null },
        { venue: "Bybit", fresh: true, ratePct: 0.01 },
        { venue: "OKX", fresh: false, ratePct: null },
      ]);
    } finally {
      hub.stop();
    }
  });
});

describe("Hub analytics: ratios, options and sentiment freshness", () => {
  it("builds five ratio rows with 5m histories and withholds stale rows individually", () => {
    const { hub, inner } = makeHub();
    try {
      seedAnalytics(hub, inner);
      const snap = hub.buildSnapshot(T0);
      const rows = Object.fromEntries(snap.longShort.rows.map((r) => [r.key, r]));
      expect(snap.longShort.rows).toHaveLength(5);
      expect(rows.binance_global_accounts).toMatchObject({ fresh: true, ratio: 1.5, series: [1.2, 1.5] });
      expect(rows.binance_global_accounts?.longPct).toBeCloseTo(60, 6);
      expect(rows.binance_global_accounts?.shortPct).toBeCloseTo(40, 6);
      expect(rows.binance_top_accounts).toMatchObject({ fresh: false, ratio: null, longPct: null, series: [] });
      expect(rows.binance_top_positions).toMatchObject({ fresh: true, ratio: 2 });
      expect(rows.binance_taker).toMatchObject({ fresh: true, ratio: 3 });
      expect(rows.binance_taker?.longPct).toBeCloseTo(75, 6);
      expect(rows.bybit_accounts).toMatchObject({ fresh: true, ratio: 2, series: [1.6, 2] });

      // Binance ratio source drops: Binance rows withheld, Bybit row stays fresh.
      hub.health.setReconnecting(["binance_stats"], "HTTP 429");
      const partial = hub.buildSnapshot(T0 + 1_000);
      const pRows = Object.fromEntries(partial.longShort.rows.map((r) => [r.key, r]));
      expect(pRows.binance_global_accounts).toMatchObject({ fresh: false, ratio: null, ts: null, series: [] });
      expect(pRows.binance_taker).toMatchObject({ fresh: false, ratio: null });
      expect(pRows.bybit_accounts).toMatchObject({ fresh: true, ratio: 2 });
    } finally {
      hub.stop();
    }
  });

  it("withholds ratio rows when the newest 5m bar is older than 30 minutes", () => {
    const { hub, inner } = makeHub();
    try {
      seedAnalytics(hub, inner);
      const staleBar = T0 - 31 * 60_000;
      inner.binanceStats = {
        snap: {
          globalAccounts: [point(staleBar - 300_000, 1.2), point(staleBar, 1.5)],
          topAccounts: null,
          topPositions: null,
          taker: null,
        },
        ts: T0,
      };
      const snap = hub.buildSnapshot(T0);
      const row = snap.longShort.rows.find((r) => r.key === "binance_global_accounts");
      expect(row).toMatchObject({ fresh: false, ratio: null, series: [] });
    } finally {
      hub.stop();
    }
  });

  it("serves options and Fear & Greed only while fresh and withholds them on reconnect", () => {
    const { hub, inner } = makeHub();
    try {
      seedAnalytics(hub, inner);
      const live = hub.buildSnapshot(T0 + 1_000);
      expect(live.options).toEqual(options);
      expect(live.fearGreed).toEqual({ value: 15, label: "Extreme Fear", ts: T0 });

      hub.health.setReconnecting(["deribit_options", "fear_greed"], "socket closed");
      const down = hub.buildSnapshot(T0 + 2_000);
      expect(down.options).toBeNull();
      expect(down.fearGreed).toBeNull();

      hub.health.beat("deribit_options", { receivedAt: T0 + 3_000 });
      hub.health.beat("fear_greed", { receivedAt: T0 + 3_000 });
      // Options state timestamp itself is T0; 181s later it is withheld even if health beat once.
      const oldOptions = hub.buildSnapshot(T0 + 181_000);
      expect(oldOptions.options).toBeNull();
      expect(oldOptions.fearGreed).toEqual({ value: 15, label: "Extreme Fear", ts: T0 });
    } finally {
      hub.stop();
    }
  });
});
