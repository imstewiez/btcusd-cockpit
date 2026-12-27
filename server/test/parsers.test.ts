import { describe, expect, it } from "vitest";
import {
  isCoinbaseHeartbeat,
  isRecord,
  num,
  parseBinanceAggTrade,
  parseBinanceForceOrder,
  parseBinanceMarkPrice,
  parseBybitLiquidations,
  parseBybitRestTicker,
  parseBybitTicker,
  parseBybitTrades,
  parseCoinbaseBookSnapshot,
  parseCoinbaseBookUpdate,
  parseCoinbaseRestCandles,
  parseCoinbaseTicker,
  parseCoinbaseTrades,
  parseDeribitSubscription,
  parseJson,
  positive,
} from "../src/normalize/parsers";

describe("generic guards", () => {
  it("num accepts finite numbers and numeric strings only", () => {
    expect(num(12.5)).toBe(12.5);
    expect(num(" 1.5 ")).toBe(1.5);
    expect(num("")).toBeNull();
    expect(num("abc")).toBeNull();
    expect(num(null)).toBeNull();
    expect(num(undefined)).toBeNull();
    expect(num(true)).toBeNull();
    expect(num(Number.POSITIVE_INFINITY)).toBeNull();
    expect(num(Number.NaN)).toBeNull();
  });

  it("positive requires > 0", () => {
    expect(positive("2")).toBe(2);
    expect(positive(0)).toBeNull();
    expect(positive(-1)).toBeNull();
    expect(positive("x")).toBeNull();
  });

  it("parseJson and isRecord are defensive", () => {
    expect(parseJson('{"a":1}')).toEqual({ a: 1 });
    expect(parseJson("not json")).toBeNull();
    expect(isRecord({})).toBe(true);
    expect(isRecord([])).toBe(false);
    expect(isRecord(null)).toBe(false);
  });
});

describe("Binance USD-M parsers", () => {
  it("parses aggTrade inside a combined stream wrapper", () => {
    const raw = {
      stream: "btcusdt@aggTrade",
      data: { e: "aggTrade", s: "BTCUSDT", p: "49370.10", q: "0.25", T: 1_798_232_400_000, m: true },
    };
    expect(parseBinanceAggTrade(raw, "BTCUSDT")).toEqual({
      price: 49370.1,
      qty: 0.25,
      ts: 1_798_232_400_000,
      buyerMaker: true,
    });
    // Direct payload works too, and m=false means the buyer was the taker (aggressive buy).
    const direct = { e: "aggTrade", s: "BTCUSDT", p: 1, q: 2, T: 3, m: false };
    expect(parseBinanceAggTrade(direct, "BTCUSDT")).toMatchObject({ buyerMaker: false, ts: 3 });
  });

  it("rejects other symbols, event types and non-positive sizes", () => {
    expect(parseBinanceAggTrade({ e: "aggTrade", s: "ETHUSDT", p: 1, q: 1, T: 1 }, "BTCUSDT")).toBeNull();
    expect(parseBinanceAggTrade({ e: "depthUpdate", s: "BTCUSDT", p: 1, q: 1, T: 1 }, "BTCUSDT")).toBeNull();
    expect(parseBinanceAggTrade({ e: "aggTrade", s: "BTCUSDT", p: 1, q: 0, T: 1, m: true }, "BTCUSDT")).toBeNull();
    // m is required: unknown maker/taker side is rejected rather than guessed.
    expect(parseBinanceAggTrade({ e: "aggTrade", s: "BTCUSDT", p: 1, q: 1, T: 1 }, "BTCUSDT")).toBeNull();
    expect(parseBinanceAggTrade(null, "BTCUSDT")).toBeNull();
  });

  it("parses markPriceUpdate", () => {
    const raw = {
      e: "markPriceUpdate",
      s: "BTCUSDT",
      p: "49374.4",
      i: "49370.1",
      r: "0.0001",
      T: 1_798_243_200_000,
      E: 1_798_232_400_000,
    };
    expect(parseBinanceMarkPrice(raw, "BTCUSDT")).toEqual({
      mark: 49374.4,
      index: 49370.1,
      fundingRate: 0.0001,
      nextFundingTime: 1_798_243_200_000,
      ts: 1_798_232_400_000,
    });
    // Funding fields are optional.
    expect(parseBinanceMarkPrice({ e: "markPriceUpdate", s: "BTCUSDT", p: 1, E: 2 }, "BTCUSDT")).toMatchObject({
      fundingRate: null,
      nextFundingTime: null,
      ts: 2,
    });
    // Missing event time E must not fall back to next-funding time T.
    expect(parseBinanceMarkPrice({ e: "markPriceUpdate", s: "BTCUSDT", p: 1, T: 99 }, "BTCUSDT")).toBeNull();
    expect(parseBinanceMarkPrice({ e: "markPriceUpdate", s: "ETHUSDT", p: 1, E: 2 }, "BTCUSDT")).toBeNull();
  });

  it("maps forceOrder SELL to long liquidation and BUY to short liquidation", () => {
    const make = (S: string, s = "BTCUSDT", o: Record<string, unknown> = {}) => ({
      stream: "!forceOrder@arr",
      data: {
        e: "forceOrder",
        E: 111,
        o: { s, S, q: "0.5", p: "49000", ap: "48950", z: "0.5", T: 222, ...o },
      },
    });
    expect(parseBinanceForceOrder(make("SELL"), "BTCUSDT")).toEqual({
      ts: 222,
      exchange: "Binance",
      side: "long",
      price: 48950,
      qty: 0.5,
      notionalUsd: 24_475,
    });
    expect(parseBinanceForceOrder(make("BUY"), "BTCUSDT")).toMatchObject({ side: "short", price: 48950 });
    // Snapshot symbol filter: other symbols are dropped.
    expect(parseBinanceForceOrder(make("SELL", "ETHUSDT"), "BTCUSDT")).toBeNull();
    // Uses average price when present, else order price; uses cumulative qty when present.
    expect(parseBinanceForceOrder(make("SELL", "BTCUSDT", { ap: "0", p: "48000", z: "0", q: "0.25" }), "BTCUSDT")).toMatchObject({
      price: 48000,
      qty: 0.25,
    });
    expect(parseBinanceForceOrder(make("HOLD"), "BTCUSDT")).toBeNull();
    expect(parseBinanceForceOrder(make("SELL", "BTCUSDT", { ap: "0", p: "0" }), "BTCUSDT")).toBeNull();
  });
});

describe("Bybit V5 parsers", () => {
  const TOPIC = "tickers.BTCUSDT";

  it("parses a ticker snapshot, exposing unparsable keys as null", () => {
    const raw = {
      topic: TOPIC,
      type: "snapshot",
      ts: 100,
      data: {
        symbol: "BTCUSDT",
        markPrice: "49370.5",
        openInterest: "71147.123",
        fundingRate: "0.0001",
        nextFundingTime: "1798243200000",
        fundingIntervalHour: "8",
        lastPrice: "",
        highPrice24h: "bad",
      },
    };
    const msg = parseBybitTicker(raw, "BTCUSDT");
    expect(msg).not.toBeNull();
    expect(msg?.kind).toBe("snapshot");
    expect(msg?.fields).toMatchObject({
      markPrice: 49370.5,
      openInterest: 71147.123,
      fundingRate: 0.0001,
      nextFundingTime: 1_798_243_200_000,
      fundingIntervalHour: 8,
      lastPrice: null,
      highPrice24h: null,
      indexPrice: null,
    });
    // Snapshot is authoritative for every field so old values are cleared.
    expect("indexPrice" in (msg?.fields ?? {})).toBe(true);
    expect(Object.keys(msg?.fields ?? {})).toHaveLength(13);
  });

  it("parses a ticker delta without letting malformed fields wipe values", () => {
    const raw = {
      topic: TOPIC,
      type: "delta",
      ts: 101,
      data: { symbol: "BTCUSDT", markPrice: "49380.1", openInterest: "not-a-number", lastPrice: "49380" },
    };
    const msg = parseBybitTicker(raw, "BTCUSDT");
    expect(msg?.kind).toBe("delta");
    expect(msg?.fields).toEqual({ markPrice: 49380.1, lastPrice: 49380 });
  });

  it("rejects wrong topic, type, symbol or non-object payloads", () => {
    expect(parseBybitTicker({ topic: "tickers.ETHUSDT", type: "snapshot", data: { symbol: "ETHUSDT" } }, "BTCUSDT")).toBeNull();
    expect(parseBybitTicker({ topic: TOPIC, type: "other", data: { symbol: "BTCUSDT" } }, "BTCUSDT")).toBeNull();
    expect(parseBybitTicker({ topic: TOPIC, type: "snapshot", data: { symbol: "ETHUSDT" } }, "BTCUSDT")).toBeNull();
    expect(parseBybitTicker({ topic: TOPIC, type: "snapshot", data: "x" }, "BTCUSDT")).toBeNull();
    expect(parseBybitTicker(null, "BTCUSDT")).toBeNull();
  });

  it("parses publicTrade items and skips invalid ones", () => {
    const raw = {
      topic: "publicTrade.BTCUSDT",
      ts: 999,
      data: [
        { s: "BTCUSDT", S: "Buy", p: "49370.5", v: "0.25", T: 1000, i: "t1" },
        { s: "BTCUSDT", S: "Sell", p: "49371", v: "0.1", T: 1001 }, // no trade id -> derived id
        { s: "BTCUSDT", S: "Buy", p: "0", v: "1", T: 1002 },
        { s: "ETHUSDT", S: "Buy", p: "1", v: "1", T: 1003 },
        { s: "BTCUSDT", S: "Unknown", p: "1", v: "1", T: 1004 },
      ],
    };
    const trades = parseBybitTrades(raw, "BTCUSDT");
    expect(trades).toHaveLength(2);
    expect(trades[0]).toEqual({ id: "t1", price: 49370.5, qty: 0.25, ts: 1000, isBuy: true });
    expect(trades[1]).toMatchObject({ price: 49371, qty: 0.1, ts: 1001, isBuy: false });
    expect(trades[1]?.id).toContain("1001");
    expect(parseBybitTrades({ topic: "publicTrade.ETHUSDT", data: [] }, "BTCUSDT")).toEqual([]);
  });

  it("maps allLiquidation S=Buy to long and S=Sell to short with bankruptcy-price notional", () => {
    const raw = {
      topic: "allLiquidation.BTCUSDT",
      data: [
        { s: "BTCUSDT", S: "Buy", v: "0.1", p: "49000", T: 1000 },
        { s: "BTCUSDT", S: "Sell", v: "2", p: "49100", T: 1001 },
        { s: "ETHUSDT", S: "Buy", v: "1", p: "1", T: 1002 },
      ],
    };
    const out = parseBybitLiquidations(raw, "BTCUSDT");
    expect(out).toHaveLength(2);
    expect(out[0]).toEqual({
      ts: 1000,
      exchange: "Bybit",
      side: "long",
      price: 49000,
      qty: 0.1,
      notionalUsd: 4900,
    });
    expect(out[1]).toMatchObject({ side: "short", notionalUsd: 98_200 });
    expect(parseBybitLiquidations({ topic: "allLiquidation.ETHUSDT", data: [] }, "BTCUSDT")).toEqual([]);
  });

  it("parses the REST tickers response", () => {
    const raw = {
      retCode: 0,
      result: { list: [{ symbol: "BTCUSDT", markPrice: "49370.5", openInterest: "71147" }] },
    };
    const f = parseBybitRestTicker(raw, "BTCUSDT");
    expect(f).toMatchObject({ markPrice: 49370.5, openInterest: 71147 });
    expect(f?.fundingRate).toBeNull();
    expect(f?.openInterestValue).toBeNull();
    expect(parseBybitRestTicker({ ...raw, retCode: 10001 }, "BTCUSDT")).toBeNull();
    expect(parseBybitRestTicker({ retCode: 0, result: { list: [{ symbol: "ETHUSDT" }] } }, "BTCUSDT")).toBeNull();
    expect(parseBybitRestTicker({ retCode: 0, result: { list: [] } }, "BTCUSDT")).toBeNull();
    // A ticker without a usable mark price is rejected instead of clearing fields.
    expect(parseBybitRestTicker({ retCode: 0, result: { list: [{ symbol: "BTCUSDT", openInterest: "71147" }] } }, "BTCUSDT")).toBeNull();
    expect(parseBybitRestTicker({ retCode: 0, result: { list: [{ symbol: "BTCUSDT", markPrice: "0" }] } }, "BTCUSDT")).toBeNull();
  });
});

describe("Coinbase parsers", () => {
  const PRODUCT = "BTC-USD";

  it("parses Advanced Trade ticker messages", () => {
    const raw = {
      channel: "ticker",
      timestamp: "2026-12-25T12:00:00.000Z",
      events: [
        {
          type: "snapshot",
          tickers: [{ product_id: PRODUCT, price: "49370.5", best_bid: "49370.1", best_ask: "49370.9" }],
        },
      ],
    };
    const t = parseCoinbaseTicker(raw, PRODUCT);
    expect(t).toEqual({
      price: 49370.5,
      bid: 49370.1,
      ask: 49370.9,
      ts: Date.parse("2026-12-25T12:00:00.000Z"),
    });
    expect(parseCoinbaseTicker({ ...raw, channel: "heartbeats" }, PRODUCT)).toBeNull();
    expect(
      parseCoinbaseTicker(
        { channel: "ticker", events: [{ tickers: [{ product_id: "ETH-USD", price: "1" }] }] },
        PRODUCT,
      ),
    ).toBeNull();
  });

  it("detects heartbeats", () => {
    expect(isCoinbaseHeartbeat({ channel: "heartbeats", timestamp: "x" })).toBe(true);
    expect(isCoinbaseHeartbeat({ channel: "ticker" })).toBe(false);
    expect(isCoinbaseHeartbeat("x")).toBe(false);
  });

  it("parses market_trades and skips trades with missing or invalid timestamps", () => {
    const raw = {
      channel: "market_trades",
      events: [
        {
          trades: [
            { product_id: PRODUCT, price: "50000", size: "0.1", time: "2026-12-25T12:00:00.000Z", trade_id: "abc" },
            { product_id: PRODUCT, price: "50001", size: "0.2", trade_id: 77, time: "garbage" },
            { product_id: PRODUCT, price: "50002", size: "0.2", trade_id: 78 },
            { product_id: PRODUCT, price: "50003", size: "0.3", time: "2026-12-25T12:00:01.000Z" },
            { product_id: PRODUCT, price: "0", size: "1", trade_id: "bad" },
            { product_id: "ETH-USD", price: "1", size: "1", trade_id: "other" },
          ],
        },
      ],
    };
    const now = 1_798_232_400_000;
    const trades = parseCoinbaseTrades(raw, PRODUCT, now);
    expect(trades).toHaveLength(2);
    expect(trades[0]).toEqual({
      id: "abc",
      price: 50000,
      qty: 0.1,
      ts: Date.parse("2026-12-25T12:00:00.000Z"),
    });
    // No trade_id: emit an empty id so the hub does not dedupe distinct trades
    // that merely share time/price/size.
    expect(trades[1]).toMatchObject({ id: "", price: 50003, qty: 0.3 });
    expect(parseCoinbaseTrades({ channel: "ticker", events: [] }, PRODUCT, now)).toEqual([]);
  });

  it("parses full-book snapshots", () => {
    const snap = parseCoinbaseBookSnapshot(
      {
        type: "snapshot",
        product_id: PRODUCT,
        bids: [
          ["49370.1", "0.5"],
          [49370.0, 2],
          ["bad", "1"],
          ["49369.9", "-1"],
        ],
        asks: [[49370.9, "1.2"]],
      },
      PRODUCT,
    );
    expect(snap).toEqual({
      bids: [
        [49370.1, 0.5],
        [49370.0, 2],
      ],
      asks: [[49370.9, 1.2]],
    });
    expect(parseCoinbaseBookSnapshot({ type: "snapshot", product_id: PRODUCT, bids: [], asks: [] }, PRODUCT)).toBeNull();
    expect(parseCoinbaseBookSnapshot({ type: "snapshot", product_id: "ETH-USD", bids: [[1, 1]], asks: [] }, PRODUCT)).toBeNull();
  });

  it("parses l2update changes and keeps zero sizes (deletions)", () => {
    const upd = parseCoinbaseBookUpdate(
      {
        type: "l2update",
        product_id: PRODUCT,
        changes: [
          ["buy", "49370.1", "0"],
          ["sell", "49370.9", "0.3"],
          ["weird", "49370.9", "0.3"],
          ["sell", "0", "1"],
          ["sell", "49371.0", "-5"],
        ],
      },
      PRODUCT,
    );
    expect(upd).toEqual([
      { side: "bid", price: 49370.1, size: 0 },
      { side: "ask", price: 49370.9, size: 0.3 },
    ]);
    expect(parseCoinbaseBookUpdate({ type: "l2update", product_id: PRODUCT, changes: [["bad"]] }, PRODUCT)).toBeNull();
    expect(parseCoinbaseBookUpdate({ type: "snapshot", product_id: PRODUCT, changes: [] }, PRODUCT)).toBeNull();
  });

  it("maps Coinbase Exchange REST candles in [time, low, high, open, close, volume] order", () => {
    const rows = [
      // newest first; regression fixture guarding against swapped close/volume
      [1_798_232_700, 101, 111, 102, 109, 7.5],
      [1_798_232_400, 100, 110, 101, 105, 12.25],
    ];
    const out = parseCoinbaseRestCandles(rows);
    expect(out).toEqual([
      { time: 1_798_232_400, open: 101, high: 110, low: 100, close: 105, volume: 12.25 },
      { time: 1_798_232_700, open: 102, high: 111, low: 101, close: 109, volume: 7.5 },
    ]);
    // close must come from index 4 and volume from index 5, never transposed
    expect(out[0]?.close).toBe(105);
    expect(out[0]?.volume).toBe(12.25);
  });

  it("sorts ascending, floors timestamps to whole minutes, dedupes and validates rows", () => {
    const out = parseCoinbaseRestCandles([
      [1_798_232_461, 100, 110, 101, 105, 2], // floors to ...460? see below
      [1_798_232_700, 100, 110, 101, 106, 3],
      [1_798_232_400, 100, 110, 101, 104, 1],
      [1_798_232_400, 100, 110, 101, 108, 9], // duplicate minute: last wins
      [1_798_232_400, 100, 110, 101, 999, 9], // close above high -> rejected
      [1_798_232_000, 110, 100, 101, 105, 1], // high < low -> rejected
      [1_798_232_000, 100, 110, 101, 0, 1], // non-positive close -> rejected
      [1_798_232_000, 100, 110, 101, 105], // too short -> rejected
      [1_798_232_000, 100, 110, 101, 105, -3], // negative volume -> rejected (not clamped)
      [1_798_232_000, 100, 104, 101, 105, 1], // close above high -> rejected
      [1_798_232_000, 106, 110, 100, 105, 1], // open below low -> rejected
      "garbage",
    ]);
    expect(out.map((c) => c.close)).toEqual([108, 105, 106]);
    expect(out[0]).toMatchObject({ time: 1_798_232_400, close: 108, volume: 9 });
    expect(out[1]).toMatchObject({ time: 1_798_232_460, close: 105, volume: 2 });
    expect(out[2]).toMatchObject({ time: 1_798_232_700, close: 106, volume: 3 });
    expect(parseCoinbaseRestCandles({})).toEqual([]);
  });
});

describe("Deribit parsers", () => {
  it("parses DVOL subscription messages", () => {
    const msg = parseDeribitSubscription({
      method: "subscription",
      params: {
        channel: "deribit_volatility_index.btc_usd",
        data: { timestamp: 1_798_232_400_000, volatility: 60.34 },
      },
    });
    expect(msg).toEqual({ channel: "dvol", volatility: 60.34, ts: 1_798_232_400_000 });
  });

  it("parses estimated expiration price messages", () => {
    const msg = parseDeribitSubscription({
      method: "subscription",
      params: {
        channel: "estimated_expiration_price.btc_usd",
        data: { timestamp: 1_798_232_400_000, price: 49408.2, is_estimated: true },
      },
    });
    expect(msg).toEqual({ channel: "expiry", price: 49408.2, ts: 1_798_232_400_000, estimated: true });
  });

  it("ignores unrelated channels, methods and malformed data", () => {
    expect(parseDeribitSubscription({ method: "subscription", params: { channel: "ticker.btc_usd", data: {} } })).toBeNull();
    expect(
      parseDeribitSubscription({
        method: "subscription",
        params: { channel: "deribit_volatility_index.btc_usd", data: { timestamp: 1, volatility: 0 } },
      }),
    ).toBeNull();
    expect(parseDeribitSubscription({ method: "result", params: {} })).toBeNull();
    expect(parseDeribitSubscription(null)).toBeNull();
  });
});
