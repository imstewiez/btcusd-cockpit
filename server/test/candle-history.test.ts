import { afterEach, describe, expect, it, vi } from "vitest";
import { CoinbaseHistory } from "../src/feeds/candle-history";
import { CoinbaseSpotFeed } from "../src/feeds/coinbase";
import type { Logger } from "../src/logger";
import { CandleStore } from "../src/state/candles";
import { HealthRegistry } from "../src/state/health";

const NOW = Date.UTC(2026, 11, 25, 23, 58, 30);
const logger: Logger = { debug() {}, info() {}, warn() {}, error() {} };

function fakeHistory() {
  vi.useFakeTimers();
  vi.setSystemTime(NOW);
  const requests: { step: number; count: number; end: number }[] = [];
  const store = new CandleStore();
  const fetcher = vi.fn(async (url: string) => {
    const args = new URL(url).searchParams;
    const step = Number(args.get("granularity"));
    const start = Date.parse(args.get("start")!) / 1000;
    const end = Date.parse(args.get("end")!) / 1000;
    const count = Math.floor((end - start) / step) + 1;
    requests.push({ step, count, end });
    const data = Array.from({ length: count }, (_, i) => [start + i * step, 95, 105, 99, 101, 2]);
    // Out-of-range rows must not modify the active bucket.
    data.push([start + count * step, 90, 110, 97, 109, 20]);
    return Response.json(data.reverse());
  });
  vi.stubGlobal("fetch", fetcher);
  const history = new CoinbaseHistory({
    baseUrl: "https://example.test", logger,
    onBars: (tf, bars) => { store.applyBackfill(tf, bars, Date.now()); },
  });
  return { history, requests, fetcher, store };
}

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe("CoinbaseHistory", () => {
  it("pages M5 in bounded windows, keeping both UTC anchors and all 24h closes", async () => {
    const { history, requests, store } = fakeHistory();
    history.start();
    await vi.advanceTimersByTimeAsync(1_000);
    expect(requests.map((r) => r.count)).toEqual([300, 300, 276, 300, 300, 200]);
    const m5 = store.getCandles("M5");
    expect(m5).toHaveLength(576);
    expect(m5.every((bar, i) => !i || bar.time === m5[i - 1]!.time + 300)).toBe(true);
    expect(m5.at(-1)!.time - m5.at(-289)!.time).toBe(86_400);
    expect(store.getVwap("M5").every((price) => price !== null)).toBe(true);
    history.stop();
    expect(vi.getTimerCount()).toBe(0);
  });

  it("repairs closed buckets after rollover and leaves the current WS bar alone", async () => {
    const { history, requests, store } = fakeHistory();
    history.start();
    await vi.advanceTimersByTimeAsync(31_000);
    store.applyLiveTrade({ ts: Date.now(), price: 106, qty: 1 }, Date.now());
    await vi.advanceTimersByTimeAsync(5_000);
    expect(requests.at(-1)).toMatchObject({ step: 60, count: 3, end: (NOW + 30_000 - 1) / 1000 });
    expect(store.last("M1")).toMatchObject({ close: 106, volume: 1 });
    history.stop();
  });

  it("retries an empty page, coalesces reconnects and stops scheduled work", async () => {
    const { history, requests, store, fetcher } = fakeHistory();
    fetcher.mockResolvedValueOnce(Response.json([]));
    history.start();
    await vi.advanceTimersByTimeAsync(1_000);
    expect(store.isBackfilled.M1).toBe(false);
    await vi.advanceTimersByTimeAsync(10_000);
    expect(store.isBackfilled.M1).toBe(true);
    const count = requests.length;
    history.recover();
    history.recover();
    await vi.advanceTimersByTimeAsync(11_000);
    expect(requests.length - count).toBe(6);
    history.stop();
    const stopped = requests.length;
    await vi.advanceTimersByTimeAsync(86_400_000);
    expect(requests).toHaveLength(stopped);
  });

  it("uses a short M5 page while retrying for the full lookback", async () => {
    const { history, store, fetcher } = fakeHistory();
    history.start();
    await vi.advanceTimersByTimeAsync(250);
    fetcher.mockResolvedValueOnce(Response.json([[Math.floor(NOW / 300_000) * 300, 90, 100, 92, 99, 2]]));
    await vi.advanceTimersByTimeAsync(1_000);
    expect(store.getCandles("M5")).toHaveLength(1);
    expect(store.getVwap("M5")).toEqual([null]);
    await vi.advanceTimersByTimeAsync(10_000);
    expect(store.getCandles("M5")).toHaveLength(576);
    history.stop();
  });
});

it("orders newest-first Coinbase batches by exchange timestamp and numeric ID", () => {
  vi.useFakeTimers();
  vi.setSystemTime(NOW);
  const health = new HealthRegistry();
  health.register("coinbase_spot", "Coinbase", 15_000);
  const store = new CandleStore();
  const feed = new CoinbaseSpotFeed({
    url: "ws://localhost", logger, health, onTicker() {},
    onTrades: (trades) => { for (const trade of trades) store.applyLiveTrade(trade, NOW); },
  });
  const trades = [10, 9, 8].map((id) => ({
    product_id: "BTC-USD", trade_id: String(id), price: String(id + 100), size: "1",
    time: new Date(id === 8 ? NOW - 100 : NOW).toISOString(),
  }));
  (feed as unknown as { handle: (raw: string) => void }).handle(
    JSON.stringify({ channel: "market_trades", events: [{ type: "snapshot", trades }] }),
  );
  expect(store.last("M1")).toMatchObject({ open: 108, close: 110, volume: 3 });
});

it("ignores stale snapshots and requests a fresh backfill after a trade stream gap", () => {
  vi.useFakeTimers();
  vi.setSystemTime(NOW);
  const health = new HealthRegistry();
  health.register("coinbase_spot", "Coinbase", 15_000);
  const onTrades = vi.fn();
  const onReconnect = vi.fn();
  const onTicker = vi.fn();
  const feed = new CoinbaseSpotFeed({
    url: "ws://localhost", logger, health, onTicker, onTrades, onReconnect,
  }) as unknown as { handle: (raw: string) => void };
  const trade = (ts: number) => JSON.stringify({
    channel: "market_trades", events: [{ trades: [{
      product_id: "BTC-USD", time: new Date(ts).toISOString(), price: "100", size: "1",
    }] }],
  });
  feed.handle(trade(NOW));
  vi.advanceTimersByTime(16_000);
  feed.handle(trade(NOW));
  feed.handle(JSON.stringify({
    channel: "ticker", timestamp: new Date(NOW).toISOString(),
    events: [{ tickers: [{ product_id: "BTC-USD", price: "101" }] }],
  }));
  expect(onTicker).not.toHaveBeenCalled();
  expect(onTrades).toHaveBeenCalledTimes(1);
  expect(health.isFresh("coinbase_spot")).toBe(false);
  feed.handle(trade(Date.now()));
  expect(onReconnect).toHaveBeenCalledTimes(1);
  expect(onTrades).toHaveBeenCalledTimes(2);
  expect(health.isFresh("coinbase_spot")).toBe(true);
});
